//! Windows Settings pages and Control Panel applets as a result source.
//!
//! SI-11 (row, identity, actions), SI-35 … SI-44 (the catalogue, its format,
//! gating and invocation). The catalogue itself is data — `resources/settings-index.toml`,
//! compiled to `settings-index.json` by `build.rs` — and everything here is
//! about which of it applies to *this* machine and how a row is launched.
//!
//! Two commands cross the bridge: `get_settings_index` hands the frontend the
//! entries that survived gating, and `open_setting` opens one by id. The
//! frontend never sees an invocation string it could pass to a shell, which is
//! most of what makes SI-44 hold.

#[path = "catalogue.rs"]
mod catalogue;

pub use catalogue::Entry;
use catalogue::{cpl_file_name, sanitize, Catalogue, SCHEMA};

use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};

use serde::Serialize;

/// The compiled catalogue, baked into the binary.
///
/// SI-37 calls it a bundled resource; it is also compiled in, because a
/// resource that fails to resolve is a launcher with no settings rows and the
/// file is 200 KB. The resource copy on disk stays authoritative for anyone
/// inspecting or patching a build — `load_shipped` reads it when it is there
/// and falls back to this — and this copy means the fallback always exists.
const EMBEDDED: &str = include_str!("../resources/settings-index.json");

/// Where a user's own additions live (SI-40). Same schema; an entry whose `id`
/// matches a shipped one replaces it, a new id is appended. No network, ever.
const OVERLAY_FILE: &str = "settings-index.user.json";

/// What this machine can do, probed once (SI-41).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Capabilities {
    pub build: u32,
    pub battery: bool,
    pub bluetooth: bool,
    pub touch: bool,
    pub pen: bool,
    pub domain_joined: bool,
}

impl Capabilities {
    /// True when this machine satisfies `predicate`. An unknown predicate is
    /// false rather than true: the compile step rejects unknown predicates, so
    /// one reaching here came from a user overlay, and hiding a row the machine
    /// may not have is the safe direction.
    pub fn satisfies(&self, predicate: &str) -> bool {
        match predicate {
            "battery" => self.battery,
            "bluetooth" => self.bluetooth,
            "touch" => self.touch,
            "pen" => self.pen,
            "domain-joined" => self.domain_joined,
            _ => false,
        }
    }
}

/// One row's worth of catalogue, as the frontend reads it. The invocation is
/// deliberately absent from everything but `command`, which is the *display*
/// form for the copy-to-clipboard action (SI-11) — launching goes by `id`.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct SettingRow {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub title: String,
    pub group: String,
    pub glyph: String,
    pub path: Vec<String>,
    pub aliases: Vec<String>,
    pub keywords: Vec<String>,
    /// What `Ctrl+Enter` copies: the URI, or the command line that would run.
    pub command: String,
}

/// The command line a `setting` row stands for, in the form a person would
/// type it. Display only — `open` never builds a string like this.
pub fn command_line(entry: &Entry) -> String {
    match entry.kind.as_str() {
        "ms-settings" => entry.invoke.clone(),
        "cpl-canonical" => format!("control.exe /name {}", entry.invoke),
        "cpl-file" => format!("control.exe {}", entry.invoke),
        "shell-folder" => format!("explorer.exe {}", entry.invoke),
        _ => entry.invoke.clone(),
    }
}

fn row(entry: &Entry) -> SettingRow {
    SettingRow {
        id: entry.id.clone(),
        kind: entry.kind.clone(),
        title: entry.title.clone(),
        group: entry.group.clone(),
        glyph: entry.glyph.clone(),
        path: entry.path.clone(),
        aliases: entry.aliases.clone(),
        keywords: entry.keywords.clone(),
        command: command_line(entry),
    }
}

/// Applies build-number and capability gating, and the `.cpl` existence probe.
///
/// `present_cpls` is the set of `.cpl` names found in `%SystemRoot%\System32`
/// (SI-41 clause 3); `None` skips that clause entirely, which is what the unit
/// tests use and what a non-Windows build would do. `cpl-canonical` entries are
/// never probed — clause 4.
pub fn available(
    entries: &[Entry],
    caps: &Capabilities,
    present_cpls: Option<&HashSet<String>>,
) -> Vec<Entry> {
    entries
        .iter()
        .filter(|e| caps.build >= e.min_build)
        .filter(|e| e.max_build.is_none_or(|max| caps.build < max))
        .filter(|e| e.requires.iter().all(|p| caps.satisfies(p)))
        .filter(|e| match (present_cpls, cpl_file_name(e)) {
            (Some(present), Some(file)) => present.contains(&file.to_lowercase()),
            _ => true,
        })
        .cloned()
        .collect()
}

/// Merges a user overlay over the shipped entries (SI-40): a matching `id`
/// replaces, a new one is appended, and shipped order is otherwise preserved.
pub fn merge_overlay(shipped: Vec<Entry>, overlay: Vec<Entry>) -> Vec<Entry> {
    let mut out = shipped;
    for entry in overlay {
        match out.iter_mut().find(|e| e.id == entry.id) {
            Some(existing) => *existing = entry,
            None => out.push(entry),
        }
    }
    out
}

/// Parses a catalogue file, refusing a schema this build does not know.
///
/// A refusal is zero entries and one log line, never a partial parse (SI-40):
/// a newer schema's fields could mean anything, and guessing at them is how a
/// row ends up launching the wrong thing.
pub fn parse(source: &str, what: &str) -> Vec<Entry> {
    let parsed: Catalogue = match serde_json::from_str(source) {
        Ok(parsed) => parsed,
        Err(e) => {
            tracing::warn!("flux: {what} is not a readable settings catalogue ({e}); ignoring it");
            return Vec::new();
        }
    };
    if parsed.schema != SCHEMA {
        tracing::warn!(
            "flux: {what} declares schema {} and this build knows {SCHEMA}; ignoring it",
            parsed.schema
        );
        return Vec::new();
    }

    let (kept, errors) = sanitize(parsed.entries);
    for error in &errors {
        tracing::warn!("flux: {what}: dropping an entry — {error}");
    }
    kept
}

// ----------------------------------------------------------------- Windows --

#[cfg(windows)]
mod probe {
    use super::Capabilities;
    use std::collections::HashSet;

    use windows::Win32::Devices::Bluetooth::{
        BluetoothFindFirstRadio, BluetoothFindRadioClose, BLUETOOTH_FIND_RADIO_PARAMS,
    };
    use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_DIGITIZER, SM_TABLETPC};

    /// `NID_INTEGRATED_TOUCH` / `NID_EXTERNAL_TOUCH` and their pen counterparts,
    /// as returned by `GetSystemMetrics(SM_DIGITIZER)`.
    const NID_INTEGRATED_TOUCH: i32 = 0x01;
    const NID_EXTERNAL_TOUCH: i32 = 0x02;
    const NID_INTEGRATED_PEN: i32 = 0x04;
    const NID_EXTERNAL_PEN: i32 = 0x08;

    /// The OS build number, from `RtlGetVersion` (SI-41 clause 1).
    ///
    /// Not `GetVersionEx`, which lies to a process whose manifest does not claim
    /// the current Windows — the entire build table would then read 9200 and
    /// every Windows 11 page would be filtered out. Resolved through
    /// `GetProcAddress` rather than the `Wdk` bindings so this needs no
    /// kernel-mode feature on the `windows` crate.
    pub fn build_number() -> u32 {
        #[repr(C)]
        struct OsVersionInfoW {
            size: u32,
            major: u32,
            minor: u32,
            build: u32,
            platform: u32,
            csd: [u16; 128],
        }
        type RtlGetVersion = unsafe extern "system" fn(*mut OsVersionInfoW) -> i32;

        use windows::core::s;
        use windows::Win32::System::LibraryLoader::{GetModuleHandleA, GetProcAddress};

        // SAFETY: `GetModuleHandleA` does not take a reference on the module,
        // so the handle would dangle if ntdll could be unloaded — it cannot.
        // ntdll is mapped into every Win32 process before any user code runs
        // and is never freed, so the handle outlives this function and the
        // pointer resolved from it stays valid for the call below.
        //
        // The `transmute` reinterprets the `FARPROC` that `GetProcAddress`
        // returns as the documented signature of `RtlGetVersion`:
        // `NTSTATUS (*)(PRTL_OSVERSIONINFOW)`, `extern "system"`. That is what
        // ntdll exports under that name, and `OsVersionInfoW` below is
        // `#[repr(C)]` and field-for-field `RTL_OSVERSIONINFOW` — `u32` size,
        // major, minor, build and platform, then `[u16; 128]` for
        // `szCSDVersion` — with `size` set to its own byte length, which is the
        // contract the function documents. A `None` from `GetProcAddress` is
        // handled above rather than transmuted.
        unsafe {
            let Ok(ntdll) = GetModuleHandleA(s!("ntdll.dll")) else {
                return 0;
            };
            let Some(symbol) = GetProcAddress(ntdll, s!("RtlGetVersion")) else {
                return 0;
            };
            let get: RtlGetVersion = std::mem::transmute(symbol);
            let mut info = OsVersionInfoW {
                size: std::mem::size_of::<OsVersionInfoW>() as u32,
                major: 0,
                minor: 0,
                build: 0,
                platform: 0,
                csd: [0; 128],
            };
            if get(&mut info) != 0 {
                return 0;
            }
            info.build
        }
    }

    fn has_battery() -> bool {
        // BatteryFlag 128 is "no system battery"; 255 is "unknown", which on a
        // desktop is common enough that treating it as a battery would put three
        // dead rows in front of every desktop user.
        let mut status = SYSTEM_POWER_STATUS::default();
        // SAFETY: `GetSystemPowerStatus` writes one `SYSTEM_POWER_STATUS`
        // through the pointer. `status` is a live, correctly sized, correctly
        // aligned local, and the call does not retain the pointer.
        let read = unsafe { GetSystemPowerStatus(&mut status) };
        read.is_ok() && status.BatteryFlag != 128 && status.BatteryFlag != 255
    }

    /// Whether the machine has a Bluetooth radio at all — not whether one is on.
    /// A radio that is switched off still makes the Bluetooth pages worth
    /// offering; a machine with no radio makes them a dead end.
    fn has_bluetooth() -> bool {
        let params = BLUETOOTH_FIND_RADIO_PARAMS {
            dwSize: std::mem::size_of::<BLUETOOTH_FIND_RADIO_PARAMS>() as u32,
        };
        let mut radio = Default::default();
        // SAFETY: both pointers are to live locals of the right type, `dwSize`
        // is set as the API requires, and the search handle returned on success
        // is closed on the same line it is observed — the failure arm returns
        // no handle to close.
        unsafe {
            match BluetoothFindFirstRadio(&params, &mut radio) {
                Ok(find) => {
                    let _ = BluetoothFindRadioClose(find);
                    true
                }
                Err(_) => false,
            }
        }
    }

    /// `%SystemRoot%\System32`. Read from the environment rather than through
    /// `GetSystemDirectoryW`: the variable is set by the OS on every session,
    /// and a fixed-size wide buffer is not worth writing for a directory name.
    pub fn system_directory() -> Option<String> {
        std::env::var("SystemRoot")
            .ok()
            .map(|root| format!("{}\\System32", root.trim_end_matches('\\')))
    }

    /// The `.cpl` files actually present in System32, lowercased (SI-41 clause 3).
    /// One directory read rather than ~40 stats, and a failure reads as "probe
    /// nothing" rather than as "nothing is present".
    pub fn present_cpls() -> Option<HashSet<String>> {
        let dir = system_directory()?;
        let read = std::fs::read_dir(dir).ok()?;
        Some(
            read.flatten()
                .filter_map(|e| e.file_name().into_string().ok())
                .map(|n| n.to_lowercase())
                .filter(|n| n.ends_with(".cpl"))
                .collect(),
        )
    }

    pub fn capabilities() -> Capabilities {
        // SAFETY: `GetSystemMetrics` reads one integer system metric. It takes
        // no pointers, allocates nothing and cannot fail — an unsupported index
        // returns 0 — so the only reason these are `unsafe` at all is that the
        // binding is `extern "system"`.
        let digitizer = unsafe { GetSystemMetrics(SM_DIGITIZER) };
        Capabilities {
            build: build_number(),
            battery: has_battery(),
            bluetooth: has_bluetooth(),
            touch: digitizer & (NID_INTEGRATED_TOUCH | NID_EXTERNAL_TOUCH) != 0,
            pen: digitizer & (NID_INTEGRATED_PEN | NID_EXTERNAL_PEN) != 0
                || unsafe { GetSystemMetrics(SM_TABLETPC) } != 0,
            domain_joined: std::env::var("USERDNSDOMAIN").is_ok(),
        }
    }
}

// --------------------------------------------------------------- The state --

struct Loaded {
    /// Everything the catalogue holds, shipped plus user overlay. Kept whole
    /// because `open_setting` must find an entry by id even after gating or a
    /// launch failure has taken it out of the offered list.
    entries: Vec<Entry>,
    /// The rows that survived gating, built once. Everything gating depends on
    /// — the OS build, the hardware, the contents of System32 — is fixed for
    /// the life of the process, so recomputing it per call meant a `read_dir`
    /// over ~4,800 System32 entries and ~325 row clones on the keystroke path.
    /// The retired set (SI-43) is the one thing that changes, and it is a
    /// `HashSet` lookup per row over this.
    offered: Vec<SettingRow>,
}

static LOADED: OnceLock<Loaded> = OnceLock::new();

fn overlay_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    use tauri::Manager;
    app.path()
        .app_config_dir()
        .ok()
        .map(|d| d.join(OVERLAY_FILE))
}

/// Reads the shipped catalogue: the bundled resource when it resolves *and*
/// yields entries, the compiled-in copy otherwise.
///
/// The fallback is on the entries and not merely on the read, because the two
/// failures that matter both parse: a resource file from a newer schema (SI-40
/// refuses it) and one that has been truncated or hand-edited into nonsense.
/// Either way the answer must be the catalogue this binary was built with, not
/// an empty list — a launcher with no settings rows and a copy of them sitting
/// unused inside the executable is the worst of both.
///
/// A resolve or read failure is logged rather than swallowed. In a dev build
/// there is no resource directory at all and this is the ordinary path, so it
/// says so once at the level it is: a note, not a warning.
fn load_shipped(app: &tauri::AppHandle) -> Vec<Entry> {
    use tauri::Manager;

    let resolved = app
        .path()
        .resolve(
            "resources/settings-index.json",
            tauri::path::BaseDirectory::Resource,
        )
        .map_err(|e| format!("could not resolve the resource ({e})"))
        .and_then(|path| {
            std::fs::read_to_string(&path)
                .map_err(|e| format!("could not read {} ({e})", path.display()))
        });

    match resolved {
        Ok(source) => {
            let entries = parse(&source, "the settings catalogue resource");
            if !entries.is_empty() {
                return entries;
            }
            tracing::warn!(
                "flux: the settings catalogue resource yielded no entries; \
                 using the copy built into this binary"
            );
        }
        Err(why) => {
            tracing::warn!("flux: {why}; using the settings catalogue built into this binary")
        }
    }

    parse(EMBEDDED, "the built-in settings catalogue")
}

fn loaded(app: &tauri::AppHandle) -> &'static Loaded {
    LOADED.get_or_init(|| {
        let shipped = load_shipped(app);
        let overlay = overlay_path(app)
            .and_then(|path| std::fs::read_to_string(path).ok())
            .map(|source| parse(&source, "the user settings catalogue"))
            .unwrap_or_default();

        let entries = merge_overlay(shipped, overlay);
        let offered = available(&entries, &capabilities(), present_cpls().as_ref())
            .iter()
            .map(row)
            .collect();

        Loaded { entries, offered }
    })
}

#[cfg(windows)]
fn capabilities() -> Capabilities {
    probe::capabilities()
}

#[cfg(not(windows))]
fn capabilities() -> Capabilities {
    Capabilities {
        build: 0,
        battery: false,
        bluetooth: false,
        touch: false,
        pen: false,
        domain_joined: false,
    }
}

#[cfg(windows)]
fn present_cpls() -> Option<HashSet<String>> {
    probe::present_cpls()
}

#[cfg(not(windows))]
fn present_cpls() -> Option<HashSet<String>> {
    None
}

/// The entries whose invocation failed during this run of the tray process.
///
/// SI-43: a `cpl-*` row whose `control.exe` refused it is marked unavailable
/// **for the remainder of the session** and stops being offered, so the user
/// cannot pick the same dead row twice. Session-lifetime and not persisted on
/// purpose: the usual cause is a feature that is not installed *yet*, and a
/// failure written to disk would outlive the reason for it.
fn unavailable() -> &'static Mutex<HashSet<String>> {
    static UNAVAILABLE: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    UNAVAILABLE.get_or_init(|| Mutex::new(HashSet::new()))
}

/// Takes the unavailable-set lock, stepping over poisoning — the same reasoning
/// as `lock_hotkeys` in `lib.rs`. There is one `HashSet` behind it with no
/// invariant a panic could leave half-written, and refusing the data would cost
/// the user every settings row for the rest of the session.
fn lock(set: &Mutex<HashSet<String>>) -> std::sync::MutexGuard<'_, HashSet<String>> {
    set.lock().unwrap_or_else(|e| e.into_inner())
}

/// The catalogue entries this machine can actually open (SI-11, SI-41, SI-43).
///
/// `(async)` because the *first* call builds the whole thing: it reads the
/// resource, probes the capabilities and lists System32, and a synchronous
/// command runs inline on the thread that pumps the message loop. Every call
/// after it clones a prebuilt vector minus whatever this session has retired,
/// which is what keeps the source inside SI-84's 4 ms.
#[tauri::command(async)]
pub fn get_settings_index(app: tauri::AppHandle, generation: Option<u64>) -> Vec<SettingRow> {
    // PA-33. This command answers a `Vec` rather than a `Result`, so a
    // superseded epoch returns nothing rather than an error — which the pool
    // discards exactly as it discards a stale answer.
    let search = crate::search_gen::Search::begin(generation);
    if search.stale() {
        return Vec::new();
    }
    let state = loaded(&app);
    let dead = lock(unavailable());
    if dead.is_empty() {
        return state.offered.clone();
    }
    state
        .offered
        .iter()
        .filter(|row| !dead.contains(&row.id))
        .cloned()
        .collect()
}

/// Why a launch did not happen. A named reason rather than a bare string so the
/// frontend can say something true about it (SI-43).
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "reason", rename_all = "kebab-case")]
pub enum LaunchError {
    /// No entry with that id — a stale row from a previous catalogue, or one
    /// this session has already retired.
    UnknownSetting { id: String },
    /// The entry failed validation on the way out. Should be unreachable for a
    /// shipped entry; reachable for a user overlay.
    Rejected { id: String, detail: String },
    /// The shell or `control.exe` refused it. `retired` is true when the entry
    /// has been dropped from the catalogue for the rest of the session (SI-43),
    /// which is what lets the notice say so rather than invite a retry.
    Failed {
        id: String,
        detail: String,
        retired: bool,
    },
}

/// What one `control.exe` invocation did.
///
/// `Spawned` and `Exited(0)` are both success: `control.exe` hands the applet to
/// a host process and usually exits immediately, but not always, and a window
/// that is up must not be called a failure because the launcher outlived a
/// stopwatch.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ControlOutcome {
    /// Still running when the watch window closed — the applet is up.
    Spawned,
    /// Exited within the watch window, with this code.
    Exited(i32),
    /// Could not be started at all.
    Failed(String),
}

/// How long `open_setting` watches for an exit code before giving up on one.
///
/// SI-43 wants a non-zero exit detected; it does not want the launch path held
/// open. 1.5 s is longer than the applets measured here take to either exit or
/// put a window up. The wait itself runs on a blocking thread — see
/// `open_setting` — so neither the message pump nor a tokio worker is parked
/// for it, and an applet that outlives the window costs nothing.
const EXIT_WATCH: std::time::Duration = std::time::Duration::from_millis(1500);
const EXIT_POLL: std::time::Duration = std::time::Duration::from_millis(25);

/// The two ways out of this module, injected so the tests can watch what was
/// asked for without a Control Panel window opening on a developer's desktop.
pub struct Launcher<'a> {
    pub shell: &'a dyn Fn(&str) -> Result<(), String>,
    pub control: &'a dyn Fn(&[&str]) -> ControlOutcome,
}

/// Opens one catalogue entry (SI-44), reporting failure and retiring the entry
/// when the failure is one that will repeat (SI-43).
///
/// Four types, four code paths, and none of them builds a command line out of
/// catalogue text: `ms-settings:` and `shell:` go to `ShellExecuteW` as one
/// opaque string, and `control.exe` is spawned with an argument vector.
///
/// Only `cpl-*` entries are retired. An `ms-settings:` page that does not exist
/// opens Settings at its home screen and reports nothing (SI-43), so there is
/// no failure to observe there and none is invented.
pub fn open_with(
    entry: &Entry,
    launcher: &Launcher<'_>,
    dead: &Mutex<HashSet<String>>,
) -> Result<(), LaunchError> {
    catalogue::validate_invoke(&entry.kind, &entry.invoke).map_err(|detail| {
        LaunchError::Rejected {
            id: entry.id.clone(),
            detail,
        }
    })?;

    let outcome = match entry.kind.as_str() {
        "ms-settings" | "shell-folder" => {
            return (launcher.shell)(&entry.invoke).map_err(|detail| LaunchError::Failed {
                id: entry.id.clone(),
                detail,
                retired: false,
            })
        }
        "cpl-canonical" => (launcher.control)(&["/name", &entry.invoke]),
        "cpl-file" => (launcher.control)(&[&entry.invoke]),
        other => {
            return Err(LaunchError::Rejected {
                id: entry.id.clone(),
                detail: format!("unknown entry type `{other}`"),
            })
        }
    };

    let detail = match outcome {
        // An exit code is **not** evidence the applet failed to surface.
        // Measured on 2026-09-05 against Windows 11 build 26200: `control.exe`
        // returns 1 for every one of the forty `cpl-file` entries, including
        // the ones whose window is demonstrably on the screen (Power Options,
        // Mouse Properties, Sound), and a bare `control.exe` returns 1 too.
        // SI-43 was written when a non-zero exit meant a missing applet; on
        // this build, honouring it retires all forty working rows the first
        // time each is used. A launcher that never started is the one failure
        // still worth acting on, so that is the only one that retires a row.
        ControlOutcome::Spawned | ControlOutcome::Exited(_) => return Ok(()),
        ControlOutcome::Failed(detail) => detail,
    };

    // The row is gone for the rest of the session before the error is returned,
    // so the notice the user reads and the list they look at next agree.
    lock(dead).insert(entry.id.clone());
    tracing::warn!(
        "flux: {} could not be opened ({detail}); not offering it again this session",
        entry.id
    );
    Err(LaunchError::Failed {
        id: entry.id.clone(),
        detail,
        retired: true,
    })
}

/// `control.exe` with an argument vector — never a constructed command line, so
/// there is no shell between the catalogue and the applet (SI-44) — then a
/// bounded wait for an exit code (SI-43).
pub fn run_control(args: &[&str], watch: std::time::Duration) -> ControlOutcome {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        let mut child = match std::process::Command::new("control.exe")
            .args(args)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
        {
            Ok(child) => child,
            Err(e) => {
                return ControlOutcome::Failed(format!("control.exe {}: {e}", args.join(" ")))
            }
        };

        let until = std::time::Instant::now() + watch;
        loop {
            match child.try_wait() {
                Ok(Some(status)) => return ControlOutcome::Exited(status.code().unwrap_or(-1)),
                Ok(None) if std::time::Instant::now() >= until => return ControlOutcome::Spawned,
                Ok(None) => std::thread::sleep(EXIT_POLL),
                Err(e) => return ControlOutcome::Failed(format!("control.exe: {e}")),
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = watch;
        ControlOutcome::Failed(format!("control.exe {} is Windows-only", args.join(" ")))
    }
}

/// Opens a catalogue entry by id (SI-44).
///
/// A real `async fn` whose body is handed to `spawn_blocking`, rather than a
/// synchronous `#[tauri::command(async)]`. The difference matters: the `(async)`
/// attribute on a sync function is a plain `tokio::spawn`, so the `try_wait`
/// poll loop and its `thread::sleep` would park one of the runtime's worker
/// threads for up to 1.5 s — with a small worker pool, a few settings launches
/// in a row would stall every other command. `spawn_blocking` is the pool that
/// exists for exactly this, and the message pump is never involved either way.
#[tauri::command]
pub async fn open_setting(app: tauri::AppHandle, id: String) -> Result<(), LaunchError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = loaded(&app);
        let entry = state
            .entries
            .iter()
            .find(|e| e.id == id)
            .ok_or(LaunchError::UnknownSetting { id: id.clone() })?;

        let launcher = Launcher {
            shell: &crate::apps::shell_open,
            control: &|args| run_control(args, EXIT_WATCH),
        };
        open_with(entry, &launcher, unavailable())
    })
    .await
    .unwrap_or_else(|e| {
        // The blocking task panicked. Nothing above it can, but a panic that
        // vanished into a dropped join handle would look to the user like a
        // launch that silently did nothing.
        Err(LaunchError::Failed {
            id: "<unknown>".into(),
            detail: format!("the launch task did not finish ({e})"),
            retired: false,
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const WIN10_22H2: u32 = 19045;
    const WIN11_21H2: u32 = 22000;
    const WIN11_24H2: u32 = 26100;

    fn caps(build: u32) -> Capabilities {
        Capabilities {
            build,
            battery: false,
            bluetooth: false,
            touch: false,
            pen: false,
            domain_joined: false,
        }
    }

    fn entry(id: &str) -> Entry {
        Entry {
            id: id.into(),
            kind: "ms-settings".into(),
            invoke: format!("ms-settings:{id}"),
            title: id.into(),
            group: "System".into(),
            glyph: "system".into(),
            path: vec!["System".into(), id.into()],
            aliases: vec![],
            keywords: vec![],
            min_build: 0,
            max_build: None,
            requires: vec![],
        }
    }

    fn shipped() -> Catalogue {
        serde_json::from_str(EMBEDDED).expect("the shipped catalogue is valid JSON")
    }

    // ------------------------------------------------------------- gating --

    #[test]
    fn build_gating_is_a_half_open_range() {
        let mut win11_only = entry("controlcenter");
        win11_only.min_build = WIN11_21H2;
        let mut win10_only = entry("tabletmode");
        win10_only.max_build = Some(WIN11_21H2);
        let always = entry("about");
        let all = vec![win11_only, win10_only, always];

        let on_win10: Vec<_> = available(&all, &caps(WIN10_22H2), None)
            .into_iter()
            .map(|e| e.id)
            .collect();
        assert_eq!(on_win10, ["tabletmode", "about"]);

        let on_win11: Vec<_> = available(&all, &caps(WIN11_24H2), None)
            .into_iter()
            .map(|e| e.id)
            .collect();
        assert_eq!(on_win11, ["controlcenter", "about"]);

        // minBuild is inclusive, maxBuild exclusive — the boundary build itself.
        assert_eq!(available(&all, &caps(WIN11_21H2), None).len(), 2);
    }

    #[test]
    fn a_predicate_hides_an_entry_until_the_hardware_is_there() {
        let mut battery = entry("batterysaver");
        battery.requires = vec!["battery".into()];
        let mut both = entry("pen-and-touch");
        both.requires = vec!["pen".into(), "touch".into()];
        let all = vec![battery, both, entry("about")];

        assert_eq!(available(&all, &caps(WIN11_24H2), None).len(), 1);

        let mut has = caps(WIN11_24H2);
        has.battery = true;
        let ids: Vec<_> = available(&all, &has, None)
            .into_iter()
            .map(|e| e.id)
            .collect();
        assert_eq!(ids, ["batterysaver", "about"]);

        has.pen = true;
        assert_eq!(
            available(&all, &has, None).len(),
            2,
            "touch is still missing"
        );
        has.touch = true;
        assert_eq!(available(&all, &has, None).len(), 3);
    }

    #[test]
    fn an_unknown_predicate_hides_the_entry_rather_than_offering_it() {
        let mut wishful = entry("teleport");
        wishful.requires = vec!["teleporter".into()];
        assert!(available(&[wishful], &caps(WIN11_24H2), None).is_empty());
    }

    #[test]
    fn a_missing_cpl_removes_its_entry_and_nothing_else() {
        let mut present = entry("mouse");
        present.kind = "cpl-file".into();
        present.invoke = "main.cpl,,2".into();
        let mut absent = entry("infrared");
        absent.kind = "cpl-file".into();
        absent.invoke = "irprops.cpl".into();
        let mut canonical = entry("sound");
        canonical.kind = "cpl-canonical".into();
        canonical.invoke = "Microsoft.Sound".into();

        let probe: HashSet<String> = ["main.cpl".to_string()].into_iter().collect();
        let ids: Vec<_> = available(
            &[present, absent, canonical],
            &caps(WIN11_24H2),
            Some(&probe),
        )
        .into_iter()
        .map(|e| e.id)
        .collect();

        assert_eq!(
            ids,
            ["mouse", "sound"],
            "cpl-canonical entries are never probed (SI-41 clause 4)"
        );
    }

    // ------------------------------------------------------- schema, merge --

    #[test]
    fn a_schema_it_does_not_know_loads_nothing() {
        let future = r#"{"schema":2,"generated":"2030-01-01","entries":[]}"#;
        assert!(parse(future, "a future catalogue").is_empty());
        assert!(parse("{ not json", "a broken catalogue").is_empty());
    }

    #[test]
    fn a_user_overlay_replaces_by_id_and_appends_new_ones() {
        let shipped = vec![entry("about"), entry("clipboard")];
        let mut replacement = entry("clipboard");
        replacement.title = "Clipboard, my way".into();
        let overlay = vec![replacement, entry("my-own-page")];

        let merged = merge_overlay(shipped, overlay);
        assert_eq!(merged.len(), 3);
        assert_eq!(merged[1].title, "Clipboard, my way");
        assert_eq!(merged[2].id, "my-own-page");
    }

    #[test]
    fn a_bad_overlay_entry_is_dropped_and_the_rest_still_load() {
        let source = r#"{
          "schema": 1, "generated": "2026-09-03",
          "entries": [
            {"id":"good","type":"cpl-file","invoke":"main.cpl","title":"Good","group":"System",
             "glyph":"system","path":["System","Good"],"aliases":[],"keywords":[],
             "minBuild":0,"maxBuild":null,"requires":[]},
            {"id":"evil","type":"cpl-file","invoke":"main.cpl & calc.exe","title":"Evil","group":"System",
             "glyph":"system","path":["System","Evil"],"aliases":[],"keywords":[],
             "minBuild":0,"maxBuild":null,"requires":[]}
          ]
        }"#;
        let entries = parse(source, "a test catalogue");
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].id, "good");
    }

    // ------------------------------------------------------- the real file --

    /// The **local** compile check: the TOML still compiles, and what it compiles
    /// to is what the loader reads back.
    ///
    /// Deliberately not the drift guard for the committed JSON, which it cannot
    /// be: `build.rs` regenerates that file before this test binary is linked,
    /// so a hand-corrupted `settings-index.json` is repaired before anything
    /// here could notice. **`git diff --exit-code` on the file, after `cargo
    /// build`, is the guard** — see the `settings-index drift` step in
    /// `.github/workflows/ci.yml` and SI-39.
    #[test]
    fn the_toml_compiles_to_what_the_loader_reads() {
        let source = include_str!("../resources/settings-index.toml");
        let recompiled = catalogue::compile(source).expect("the shipped TOML compiles");
        assert_eq!(
            recompiled,
            shipped(),
            "resources/settings-index.json is stale; `cargo build` regenerates it"
        );
    }

    /// SI-36's other half: coverage measured page by page rather than by a
    /// count, so dropping one documented URI fails even if another is added.
    #[test]
    fn every_documented_ms_settings_uri_is_in_the_catalogue() {
        let documented: Vec<&str> = include_str!("../resources/documented-ms-settings.txt")
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty() && !line.starts_with('#'))
            .collect();

        let catalogue = shipped();
        let present: HashSet<&str> = catalogue
            .entries
            .iter()
            .filter(|e| e.kind == "ms-settings")
            .map(|e| e.invoke.as_str())
            .collect();

        let missing: Vec<&&str> = documented
            .iter()
            .filter(|uri| !present.contains(**uri))
            .collect();

        assert!(
            missing.is_empty(),
            "documented but not catalogued: {missing:?}"
        );
        assert_eq!(
            documented.len(),
            218,
            "the pinned transcription of the Microsoft Learn reference"
        );
    }

    /// SI-36's coverage target, pinned. Falling below any of these means a page
    /// was dropped, which is the exact defect this section exists to fix.
    #[test]
    fn the_shipped_catalogue_meets_its_coverage_minimums() {
        let entries = shipped().entries;
        let count = |kind: &str| entries.iter().filter(|e| e.kind == kind).count();

        assert!(count("ms-settings") >= 210, "{}", count("ms-settings"));
        assert!(count("cpl-canonical") >= 45, "{}", count("cpl-canonical"));
        assert!(count("cpl-file") >= 30, "{}", count("cpl-file"));
        assert!(count("shell-folder") >= 10, "{}", count("shell-folder"));
        assert!(entries.len() >= 300, "{}", entries.len());
    }

    /// SI-11's fixed set of fourteen, checked across the bridge.
    ///
    /// A glyph name is only useful if `AppIcon` has geometry for it; a group
    /// added here with no matching `SETTING_GLYPHS` entry would render every
    /// row of that group as a letter avatar. Reading the frontend source is
    /// crude but it is the only direction that can fail silently, and it fails
    /// here instead.
    #[test]
    fn every_glyph_is_one_the_frontend_can_draw() {
        let kinds_ts = include_str!("../../src/lib/kinds.ts");
        assert_eq!(
            catalogue::GROUPS.len(),
            14,
            "SI-11 fixes the set at fourteen"
        );

        for (group, glyph) in catalogue::GROUPS {
            assert!(
                kinds_ts.contains(&format!("\"{glyph}\"")),
                "{group} draws `{glyph}`, which SETTING_GLYPHS in kinds.ts does not list"
            );
        }

        let drawn: HashSet<&str> = catalogue::GROUPS.iter().map(|(_, g)| *g).collect();
        for entry in shipped().entries {
            assert!(drawn.contains(entry.glyph.as_str()), "{}", entry.id);
        }
    }

    /// SI-40's overlay is hand-written, so it has to be writable by hand.
    #[test]
    fn a_minimal_overlay_entry_loads_and_gets_its_derived_fields() {
        let source = r#"{
          "schema": 1, "generated": "2026-09-04",
          "entries": [
            {"id":"mine.vpn","type":"ms-settings","invoke":"ms-settings:network-vpn",
             "title":"My VPN","group":"Network"}
          ]
        }"#;

        let entries = parse(source, "a hand-written overlay");

        assert_eq!(entries.len(), 1, "five fields is a complete overlay entry");
        assert_eq!(entries[0].glyph, "network", "the glyph follows the group");
        assert_eq!(
            entries[0].path,
            vec!["Network", "My VPN"],
            "the breadcrumb follows the group and title"
        );
        assert!(entries[0].aliases.is_empty());
        assert_eq!(entries[0].min_build, 0);
        assert_eq!(entries[0].max_build, None);
    }

    #[test]
    fn every_shipped_entry_has_a_title_a_glyph_and_a_breadcrumb() {
        for entry in shipped().entries {
            assert!(!entry.title.trim().is_empty(), "{}", entry.id);
            assert!(!entry.glyph.is_empty(), "{}", entry.id);
            assert!(entry.path.len() >= 2, "{}", entry.id);
            assert!(!command_line(&entry).is_empty(), "{}", entry.id);
        }
    }

    #[test]
    fn the_spec_named_synonyms_are_aliases_and_not_keywords() {
        let entries = shipped().entries;
        let advanced = entries
            .iter()
            .find(|e| e.aliases.iter().any(|a| a == "usb selective suspend"))
            .expect("`usb selective suspend` is an alias somewhere (SI-38)");
        assert_eq!(advanced.invoke, "powercfg.cpl,,3");
        assert!(
            advanced.keywords.contains(&"battery".to_string()),
            "`battery` is a keyword, not an alias (SI-38)"
        );
        assert!(
            !advanced.aliases.iter().any(|a| a == "battery"),
            "`battery` must not be an alias"
        );
    }

    #[test]
    fn filtering_the_shipped_catalogue_by_build_moves_the_count() {
        let entries = shipped().entries;
        let win10 = available(&entries, &caps(WIN10_22H2), None);
        let win11 = available(&entries, &caps(WIN11_24H2), None);

        assert!(
            win10.iter().all(|e| e.min_build <= WIN10_22H2),
            "no Windows-11-only entry survives at 19045"
        );
        assert!(
            win11.iter().any(|e| e.min_build >= WIN11_21H2),
            "the Windows 11 additions are present at 26100"
        );
        assert!(
            !win10
                .iter()
                .any(|e| e.id == "ms-settings.easeofaccess-hearingaids"),
            "a 24H2 page must not be offered on Windows 10"
        );
        assert!(
            win10.iter().any(|e| e.id == "ms-settings.tabletmode"),
            "a Windows-10-only page is offered on Windows 10"
        );
        assert!(
            !win11.iter().any(|e| e.id == "ms-settings.tabletmode"),
            "…and not on Windows 11"
        );
    }

    #[test]
    fn every_shipped_invoke_survives_its_own_validation() {
        for entry in shipped().entries {
            assert!(
                catalogue::validate_invoke(&entry.kind, &entry.invoke).is_ok(),
                "{}: {}",
                entry.id,
                entry.invoke
            );
        }
    }

    #[test]
    fn the_display_command_names_the_right_launcher() {
        let mut e = entry("powersleep");
        assert_eq!(command_line(&e), "ms-settings:powersleep");

        e.kind = "cpl-canonical".into();
        e.invoke = "Microsoft.PowerOptions".into();
        assert_eq!(command_line(&e), "control.exe /name Microsoft.PowerOptions");

        e.kind = "cpl-file".into();
        e.invoke = "powercfg.cpl,,3".into();
        assert_eq!(command_line(&e), "control.exe powercfg.cpl,,3");

        e.kind = "shell-folder".into();
        e.invoke = "shell:ControlPanelFolder".into();
        assert_eq!(command_line(&e), "explorer.exe shell:ControlPanelFolder");
    }

    #[test]
    fn open_refuses_an_entry_that_failed_validation_before_touching_the_shell() {
        let mut evil = entry("evil");
        evil.kind = "cpl-file".into();
        evil.invoke = "main.cpl & calc.exe".into();

        let (launcher, seen) = recording(ControlOutcome::Spawned);
        let dead = Mutex::new(HashSet::new());
        assert!(matches!(
            open_with(&evil, &launcher, &dead),
            Err(LaunchError::Rejected { .. })
        ));
        assert!(seen.lock().unwrap().is_empty(), "nothing was spawned");
        assert!(lock(&dead).is_empty(), "a rejected entry is not retired");
    }

    // ------------------------------------------------- SI-43 failure feedback --

    /// The two halves of a fake `Launcher`, named so the signatures below read
    /// as what they are rather than as three lines of `Box<dyn Fn…>`.
    type FakeShell = Box<dyn Fn(&str) -> Result<(), String>>;
    type FakeControl = Box<dyn Fn(&[&str]) -> ControlOutcome>;
    /// What a fake control recorded: one entry per call, its argument vector.
    type Recorded = std::sync::Arc<Mutex<Vec<Vec<String>>>>;

    /// A launcher that records what it was asked for and answers with `outcome`.
    fn recording(outcome: ControlOutcome) -> (Launcher<'static>, Recorded) {
        let seen: Recorded = std::sync::Arc::new(Mutex::new(Vec::new()));
        let recorder = seen.clone();
        let control: FakeControl = Box::new(move |args| {
            recorder
                .lock()
                .unwrap()
                .push(args.iter().map(|a| a.to_string()).collect());
            outcome.clone()
        });
        let shell: FakeShell = Box::new(|_| Ok(()));
        (
            Launcher {
                // Leaked so the returned `Launcher` can outlive this call. One
                // pair per test, in a test binary that exits: not a leak that
                // grows.
                shell: Box::leak(shell),
                control: Box::leak(control),
            },
            seen,
        )
    }

    fn cpl(id: &str) -> Entry {
        let mut e = entry(id);
        e.kind = "cpl-file".into();
        e.invoke = "main.cpl".into();
        e
    }

    #[test]
    fn a_control_exe_that_will_not_start_retires_the_entry() {
        let (launcher, seen) = recording(ControlOutcome::Failed("no such file".into()));
        let dead = Mutex::new(HashSet::new());
        let entry = cpl("mouse");

        let err = open_with(&entry, &launcher, &dead).unwrap_err();

        assert_eq!(
            err,
            LaunchError::Failed {
                id: "mouse".into(),
                detail: "no such file".into(),
                retired: true,
            }
        );
        assert_eq!(
            seen.lock().unwrap().as_slice(),
            [vec!["main.cpl".to_string()]]
        );
        assert!(
            lock(&dead).contains("mouse"),
            "SI-43: retired for the session"
        );
    }

    /// The inverse of what SI-43 originally asked for, and the reason is in
    /// `open_with`: Windows 11 build 26200's `control.exe` exits 1 whether or
    /// not the applet opened, so retiring on the exit code would take away
    /// every Control Panel row the first time it was used.
    #[test]
    fn a_non_zero_exit_within_the_watch_window_does_not_retire_the_entry() {
        let (launcher, _) = recording(ControlOutcome::Exited(1));
        let dead = Mutex::new(HashSet::new());

        assert!(
            open_with(&cpl("mouse"), &launcher, &dead).is_ok(),
            "a non-zero exit is not evidence the applet failed to surface"
        );
        assert!(
            lock(&dead).is_empty(),
            "SI-43: the row stays offered for the rest of the session"
        );
    }

    #[test]
    fn a_clean_exit_and_a_still_running_applet_are_both_success() {
        for outcome in [ControlOutcome::Exited(0), ControlOutcome::Spawned] {
            let (launcher, _) = recording(outcome.clone());
            let dead = Mutex::new(HashSet::new());
            assert!(
                open_with(&cpl("mouse"), &launcher, &dead).is_ok(),
                "{outcome:?} is not a failure"
            );
            assert!(
                lock(&dead).is_empty(),
                "{outcome:?} must not retire the row"
            );
        }
    }

    #[test]
    fn a_canonical_entry_is_asked_for_by_name_and_retires_the_same_way() {
        // `Failed` and not `Exited(2)`: since SI-43's note, a launcher that ran
        // is a success whatever it exited with, and one that never started is
        // the only thing that retires a row. What this row is about is the
        // `/name` argument vector and that the retiring path is shared.
        let (launcher, seen) = recording(ControlOutcome::Failed("control.exe: not found".into()));
        let dead = Mutex::new(HashSet::new());
        let mut entry = cpl("sound");
        entry.kind = "cpl-canonical".into();
        entry.invoke = "Microsoft.Sound".into();

        assert!(open_with(&entry, &launcher, &dead).is_err());
        assert_eq!(
            seen.lock().unwrap().as_slice(),
            [vec!["/name".to_string(), "Microsoft.Sound".to_string()]]
        );
        assert!(lock(&dead).contains("sound"));
    }

    #[test]
    fn an_ms_settings_failure_is_reported_but_never_retires_the_page() {
        // SI-43: `ms-settings:` failures are undetectable — a missing page opens
        // Settings at its home screen — so a shell refusal is reported once and
        // the page stays in the catalogue.
        let shell: FakeShell = Box::new(|_| Err("the shell refused it".into()));
        let control: FakeControl =
            Box::new(|_| panic!("an ms-settings entry must not reach control.exe"));
        let launcher = Launcher {
            shell: Box::leak(shell),
            control: Box::leak(control),
        };
        let dead = Mutex::new(HashSet::new());

        let err = open_with(&entry("powersleep"), &launcher, &dead).unwrap_err();

        assert_eq!(
            err,
            LaunchError::Failed {
                id: "powersleep".into(),
                detail: "the shell refused it".into(),
                retired: false,
            }
        );
        assert!(lock(&dead).is_empty());
    }

    #[test]
    fn a_retired_entry_is_dropped_from_the_offered_catalogue() {
        let all = vec![cpl("mouse"), cpl("sound"), entry("about")];
        // As above: a launcher that never started is what retires a row now.
        let (launcher, _) = recording(ControlOutcome::Failed("control.exe: not found".into()));
        let dead = Mutex::new(HashSet::new());

        assert!(open_with(&all[0], &launcher, &dead).is_err());

        // The filter `get_settings_index` applies, over the same set.
        let retired = lock(&dead).clone();
        let offered: Vec<_> = available(&all, &caps(WIN11_24H2), None)
            .into_iter()
            .filter(|e| !retired.contains(&e.id))
            .map(|e| e.id)
            .collect();
        assert_eq!(offered, ["sound", "about"]);
    }

    /// SI-93's live check, and the measurement that revised SI-43.
    ///
    /// Ignored: it opens every Control Panel applet on the machine it runs on.
    ///
    /// It used to assert `Exited(0)`. It cannot: on Windows 11 build 26200
    /// `control.exe` exits 1 for all forty `cpl-file` entries, including the
    /// ones whose window is plainly on the screen, and a bare `control.exe`
    /// with no applet exits 1 as well (measured 2026-09-05). An exit code that
    /// is 1 whether or not the applet opened carries no information, so what
    /// is asserted is the part that still does, that the launcher starts, and
    /// the codes are printed rather than gated, so the next person to run this on
    /// a different build can see what that build does.
    ///
    /// Every window it opens is closed again, so a run leaves the desktop as
    /// it found it.
    #[test]
    #[ignore = "desktop: opens every Control Panel applet on this machine"]
    fn every_cpl_file_entry_launches_on_this_machine() {
        use crate::window_store::tests::live_windows;

        let watch = std::time::Duration::from_secs(20);
        let mut seen = Vec::new();
        for entry in shipped().entries.iter().filter(|e| e.kind == "cpl-file") {
            let before = live_windows::visible();
            let outcome = run_control(&[&entry.invoke], watch);
            assert!(
                !matches!(outcome, ControlOutcome::Failed(_)),
                "{}: {outcome:?}",
                entry.id
            );
            // The applet's window arrives after `control.exe` has already gone,
            // so the sweep has to wait for it before it can close it.
            std::thread::sleep(std::time::Duration::from_millis(1200));
            live_windows::close_new(&before);
            seen.push((entry.id.clone(), outcome));
        }
        for (id, outcome) in &seen {
            println!("{id}: {outcome:?}");
        }
    }
}
