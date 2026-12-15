use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Instant;
use sysinfo::{DiskRefreshKind, Disks, MemoryRefreshKind, Networks, System};
use tauri::State;

use crate::gpu::Gpu;

#[derive(Serialize, Clone, Debug)]
pub struct Stats {
    pub cpu_pct: f32,
    pub ram_pct: f32,
    pub disk_pct: f32,
    /// `None` means no associated Wi-Fi network, which is not the same as being
    /// offline — an Ethernet machine reports `None` while perfectly online. This
    /// is deliberately the only connectivity signal: a companion `connected` flag
    /// derived from it reads as "has internet" and would be wrong on every desktop.
    pub wifi_ssid: Option<String>,
    /// The same three readings again, as the quantities behind the percentages.
    /// A meter answers "is it full"; these answer "how much is left", which is
    /// the question the moment you care enough to look twice. GiB, because that
    /// is the unit Windows itself prints.
    pub ram_used_gb: f32,
    pub ram_total_gb: f32,
    pub disk_free_gb: f32,
    pub disk_total_gb: f32,
    /// Seconds since boot. Formatted by the caller — how coarse it should be
    /// depends on how much room there is to print it.
    pub uptime_s: u64,
    /// How busy the graphics adapter is, or `None` on a machine that publishes
    /// no counter for it — a virtual machine, a remote session, a driver that
    /// does not register one. `None` means "no answer", and the card draws no
    /// GPU row rather than a zero that would read as "idle".
    pub gpu_pct: Option<f32>,
    /// Bytes per second across every interface, since the previous poll. A
    /// rate rather than a total: what a widget can say about a network is
    /// whether anything is moving through it right now.
    pub net_down_bps: f64,
    pub net_up_bps: f64,
}

/// Bytes as the unit a storage figure is read in.
fn gib(bytes: u64) -> f32 {
    bytes as f32 / (1024.0 * 1024.0 * 1024.0)
}

/// The probes that must outlive a single poll. sysinfo derives CPU usage from the
/// delta between two refreshes of the *same* `System`, so a fresh instance per call
/// would report 0% forever; `Disks` rides along so the per-volume storage read is
/// the only work each poll does, without re-probing disk *kind* (an IOCTL per
/// device) the way a freshly built list would.
pub struct Monitor {
    system: System,
    disks: Disks,
    networks: Networks,
    /// When the last poll happened, which is what turns the byte counts below
    /// into a rate. Measured rather than assumed from the poll interval: a
    /// widget that has been asleep, or a machine that has been busy, does not
    /// call this every two seconds on the dot.
    last: Option<Instant>,
    /// `None` when this machine publishes no GPU counter. Opened once, because
    /// a PDH query is a subscription and re-opening it each poll would throw
    /// away the baseline every reading is measured against.
    ///
    /// The outer `None` is "not opened yet". Opening the query is the slow part
    /// of this struct, hundreds of milliseconds on a cold machine, and it used
    /// to happen in `setup` on the main thread before the tray icon existed.
    /// It now happens on the first poll, which is already on a worker.
    gpu: Option<Option<Gpu>>,
}

impl Monitor {
    fn new() -> Self {
        Self {
            // Nothing is refreshed at construction: the first poll takes the CPU
            // baseline and so reads 0%, every poll after it is real.
            system: System::new(),
            disks: Disks::new(),
            networks: Networks::new_with_refreshed_list(),
            last: None,
            gpu: None,
        }
    }
}

/// Built here rather than in `lib.rs` so the managed type stays this module's business.
pub fn init_state() -> Mutex<Monitor> {
    Mutex::new(Monitor::new())
}

/// `used / total` as a percentage, with an unreadable device (total 0) reading 0
/// rather than dividing by zero.
fn used_pct(used: u64, total: u64) -> f32 {
    if total == 0 {
        return 0.0;
    }
    (used as f64 / total as f64 * 100.0) as f32
}

/// `C:\` on all but the most unusual installs, but Windows will boot from another
/// letter perfectly happily and the mount point has to match exactly below.
fn system_drive() -> PathBuf {
    let drive = std::env::var("SystemDrive").unwrap_or_else(|_| "C:".to_string());
    PathBuf::from(format!("{}\\", drive.trim_end_matches('\\')))
}

/// Usage of the volume Windows is installed on. sysinfo reports *available* space,
/// so used is the difference. A mount point that is not in the list reads 0, which
/// the ring draws as empty — better than failing a whole poll over one of four
/// numbers.
fn disk_usage(disks: &Disks, mount: &Path) -> (f32, f32, f32) {
    disks
        .list()
        .iter()
        .find(|d| d.mount_point() == mount)
        .map(|d| {
            let total = d.total_space();
            let free = d.available_space();
            (
                used_pct(total.saturating_sub(free), total),
                gib(free),
                gib(total),
            )
        })
        .unwrap_or((0.0, 0.0, 0.0))
}

/// Pulls the connected network name out of `netsh wlan show interfaces`.
///
/// The scan is line-based and keyed on the label left of the first colon, because
/// an SSID may itself contain a colon and because neighbouring labels end in the
/// same four letters — `BSSID` and `AP BSSID` both have to lose to `SSID`.
/// Disconnected and adapter-less machines print no `SSID` label at all.
///
/// ponytail: netsh parse, swap to WlanQueryInterface if locale breaks it
pub fn parse_ssid(output: &str) -> Option<String> {
    for line in output.lines() {
        let Some((label, value)) = line.split_once(':') else {
            continue;
        };
        if !label.trim().eq_ignore_ascii_case("SSID") {
            continue;
        }
        let value = value.trim();
        if !value.is_empty() {
            return Some(value.to_string());
        }
    }
    None
}

/// How long a network name is trusted before it is asked for again.
///
/// The reading below spawns a process and waits tens of milliseconds for it.
/// The poll it hangs off runs every two seconds and — since the desktop widget
/// layer — runs all day rather than only while the overlay is up, so this was
/// eighteen hundred `netsh` invocations an hour to re-learn a string that
/// changes when you carry the machine to a different building.
///
/// Thirty seconds is well inside how long it takes to notice you have moved,
/// and it takes the spawn rate down by a factor of fifteen.
const SSID_TTL: std::time::Duration = std::time::Duration::from_secs(30);

/// The last network name read, and when.
///
/// Its own lock rather than a field on `Monitor`, because this has to be read
/// *outside* the Monitor's lock — that is the whole reason `get_stats` resolves
/// it before locking, and moving it inside would serialise every poll behind a
/// process spawn.
static SSID_CACHE: Mutex<Option<(Option<String>, Instant)>> = Mutex::new(None);

/// The network name, from the last reading while it is still fresh.
fn cached_ssid() -> Option<String> {
    {
        let cache = SSID_CACHE.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((ssid, read_at)) = cache.as_ref() {
            if read_at.elapsed() < SSID_TTL {
                return ssid.clone();
            }
        }
    }

    // Read with the lock released. Two polls arriving together both spawn
    // `netsh` and both store the same answer, which costs one extra process and
    // yields the right reading; holding the lock across the spawn would make
    // every other poll wait behind it, which is what this exists to stop.
    let fresh = wifi_ssid();
    let mut cache = SSID_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    *cache = Some((fresh.clone(), Instant::now()));
    fresh
}

fn wifi_ssid() -> Option<String> {
    // Without CREATE_NO_WINDOW a console flashes over the overlay every poll.
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    use std::os::windows::process::CommandExt;

    let mut child = std::process::Command::new("netsh")
        .args(["wlan", "show", "interfaces"])
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .ok()?;

    // Read on a thread of its own so the wait below can give up. `netsh` asks
    // the WLAN service, and one that has hung would otherwise hold the runtime
    // worker this poll runs on, and the next poll's, until none were left.
    let mut stdout = child.stdout.take()?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        use std::io::Read;
        let mut bytes = Vec::new();
        let _ = stdout.read_to_end(&mut bytes);
        let _ = tx.send(bytes);
    });
    let bytes = match rx.recv_timeout(SSID_DEADLINE) {
        Ok(bytes) => bytes,
        Err(_) => {
            tracing::warn!("flux: netsh did not answer in time; leaving the network name blank");
            // Ends the reader too: killing the child closes its end of the pipe.
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
    };
    let _ = child.wait();

    // netsh writes in the console code page, not UTF-8. Lossy is the right call: a
    // mangled byte in an exotic SSID beats dropping the row, and the labels the
    // parser keys on are ASCII either way.
    parse_ssid(&String::from_utf8_lossy(&bytes))
}

/// How long `netsh` gets. It normally answers in tens of milliseconds.
const SSID_DEADLINE: std::time::Duration = std::time::Duration::from_secs(2);

/// One poll. Refreshes only CPU usage, RAM and disk storage — never `refresh_all`,
/// which would walk every process on the machine twice a second.
///
/// The SSID arrives already resolved because reading it spawns a process and waits
/// on it; that wait must not happen while the lock this needs is held.
///
/// Split out from the command so the smoke test can drive it without a Tauri app.
fn sample(monitor: &mut Monitor, wifi_ssid: Option<String>) -> Stats {
    monitor.system.refresh_cpu_usage();
    monitor
        .system
        .refresh_memory_specifics(MemoryRefreshKind::nothing().with_ram());
    // `true` drops volumes that have gone away, so an ejected drive cannot leave a
    // frozen reading behind.
    monitor
        .disks
        .refresh_specifics(true, DiskRefreshKind::nothing().with_storage());

    let (disk_pct, disk_free_gb, disk_total_gb) = disk_usage(&monitor.disks, &system_drive());

    // Networks report bytes since the previous refresh, so the rate needs the
    // gap between the two. The first poll has no previous refresh to measure
    // against and reports nothing moving, exactly as the first CPU reading does.
    monitor.networks.refresh(true);
    let now = Instant::now();
    let elapsed = monitor.last.replace(now).map(|then| now - then);
    let (net_down_bps, net_up_bps) = match elapsed {
        Some(gap) if gap.as_secs_f64() > 0.0 => {
            let seconds = gap.as_secs_f64();
            let down: u64 = monitor.networks.values().map(|n| n.received()).sum();
            let up: u64 = monitor.networks.values().map(|n| n.transmitted()).sum();
            (down as f64 / seconds, up as f64 / seconds)
        }
        _ => (0.0, 0.0),
    };

    let gpu_pct = monitor
        .gpu
        .get_or_insert_with(Gpu::new)
        .as_mut()
        .and_then(Gpu::read);

    Stats {
        cpu_pct: monitor.system.global_cpu_usage(),
        ram_pct: used_pct(monitor.system.used_memory(), monitor.system.total_memory()),
        disk_pct,
        wifi_ssid,
        ram_used_gb: gib(monitor.system.used_memory()),
        ram_total_gb: gib(monitor.system.total_memory()),
        disk_free_gb,
        disk_total_gb,
        // Not part of the refresh above: sysinfo reads it from the OS on every
        // call rather than from the `System` it keeps.
        uptime_s: System::uptime(),
        gpu_pct,
        net_down_bps,
        net_up_bps,
    }
}

/// `(async)` matters more than it looks: a plain sync command runs on the main
/// thread, so the netsh wait below would stall the event loop every two seconds —
/// precisely while the overlay is on screen and animating. This form hands the work
/// to Tauri's thread pool instead.
#[tauri::command(async)]
pub fn get_stats(monitor: State<'_, Mutex<Monitor>>) -> Result<Stats, String> {
    // Resolved before the lock is taken: netsh spawns a process and waits tens of
    // milliseconds for it, and holding the Monitor across that would serialise
    // every other poll behind it. Most polls answer from the cache instead — see
    // `SSID_TTL`.
    let wifi_ssid = cached_ssid();
    let mut monitor = monitor.lock().map_err(|e| format!("stats lock: {e}"))?;
    Ok(sample(&mut monitor, wifi_ssid))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Captured verbatim from `netsh wlan show interfaces` on the development
    /// machine. Note `AP BSSID`, which the label match must not mistake for the
    /// SSID, and `Profile`, which repeats the network name further down — the
    /// parser has to take the first match, not the last.
    const REAL_OUTPUT: &str = r"
There is 1 interface on the system:

    Name                   : Wi-Fi 3
    Description            : Intel(R) Dual Band Wireless-AC 7265 #2
    GUID                   : bc32c403-68b3-4e44-830f-6ea098d01643
    Physical address       : 5c:e4:2a:09:d1:57
    Interface type         : Primary
    State                  : connected
    SSID                   : TELUS1229
    AP BSSID               : 8a:15:db:8a:d8:a7
    Band                   : 2.4 GHz
    Channel                : 6
    Network type           : Infrastructure
    Radio type             : 802.11n
    Authentication         : WPA2-Personal
    Cipher                 : CCMP
    Connection mode        : Profile
    Receive rate (Mbps)    : 104
    Transmit rate (Mbps)   : 104
    Signal                 : 99%
    Profile                : TELUS1229
    QoS MSCS Configured         : 0
    QoS Map Configured          : 0
    QoS Map Allowed by Policy   : 0
";

    /// What netsh prints while the adapter is up but not associated: no `SSID`
    /// label anywhere, only `BSSID`-shaped neighbours are absent too.
    const DISCONNECTED_OUTPUT: &str = r"
There is 1 interface on the system:

    Name                   : Wi-Fi 3
    Description            : Intel(R) Dual Band Wireless-AC 7265 #2
    GUID                   : bc32c403-68b3-4e44-830f-6ea098d01643
    Physical address       : 5c:e4:2a:09:d1:57
    Interface type         : Primary
    State                  : disconnected
    Radio status           : Hardware On
                             Software On

    Hosted network status  : Not available
";

    #[test]
    fn parses_the_ssid_out_of_real_netsh_output() {
        assert_eq!(parse_ssid(REAL_OUTPUT).as_deref(), Some("TELUS1229"));
    }

    #[test]
    fn no_ssid_when_there_is_nothing_to_parse() {
        assert_eq!(parse_ssid(""), None, "empty output is not a connection");
        assert_eq!(
            parse_ssid(DISCONNECTED_OUTPUT),
            None,
            "a disconnected adapter prints no SSID label"
        );
        assert_eq!(
            parse_ssid("There is no wireless interface on the system.\n"),
            None,
            "a machine with no Wi-Fi adapter at all"
        );
    }

    #[test]
    fn bssid_labels_never_win_and_colons_in_the_name_survive() {
        assert_eq!(
            parse_ssid("    AP BSSID  : 8a:15:db:8a:d8:a7\n    SSID  : Home\n").as_deref(),
            Some("Home"),
            "a BSSID line ends in SSID but is not one, whatever order it appears in"
        );
        assert_eq!(
            parse_ssid("    SSID  : Guest: 5GHz\n").as_deref(),
            Some("Guest: 5GHz"),
            "only the first colon separates label from value"
        );
        assert_eq!(
            parse_ssid("    SSID  : \n"),
            None,
            "a blank value is not a network name"
        );
    }

    #[test]
    fn percentages_are_bounded_and_survive_an_unreadable_device() {
        assert_eq!(used_pct(0, 0), 0.0, "no divide by zero on a total of 0");
        assert_eq!(used_pct(0, 16), 0.0);
        assert_eq!(used_pct(4, 16), 25.0);
        assert_eq!(used_pct(16, 16), 100.0);
    }

    /// Reads the real machine, so it is opt-in: `cargo test -- --ignored`.
    /// Two refreshes with a gap between them, because the first only takes the
    /// CPU baseline.
    #[test]
    #[ignore]
    fn live_stats_are_in_range() {
        let mut monitor = Monitor::new();
        let _first = sample(&mut monitor, wifi_ssid());
        std::thread::sleep(sysinfo::MINIMUM_CPU_UPDATE_INTERVAL);
        let stats = sample(&mut monitor, wifi_ssid());

        println!(
            "cpu {:.1}%  ram {:.1}%  disk {:.1}%  ssid {:?}",
            stats.cpu_pct, stats.ram_pct, stats.disk_pct, stats.wifi_ssid
        );

        assert!(
            (0.0..=100.0).contains(&stats.cpu_pct),
            "cpu_pct out of range: {}",
            stats.cpu_pct
        );
        assert!(
            (0.0..=100.0).contains(&stats.ram_pct),
            "ram_pct out of range: {}",
            stats.ram_pct
        );
        assert!(
            (0.0..=100.0).contains(&stats.disk_pct),
            "disk_pct out of range: {}",
            stats.disk_pct
        );
    }
}
