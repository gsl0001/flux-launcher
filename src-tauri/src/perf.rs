//! The Rust half of the performance budgets (PA-27 through PA-31).
//!
//! Three things live here, and only three: the process-start clock the frontend
//! aligns to, the cold-invoke stamp the hotkey handler leaves for the visibility
//! event to carry, and the memory reading PA-29 defines. The ring buffers and
//! percentiles are in `src/lib/perf.ts`, in the UI process, because PA-27's two
//! timestamps have to be on the same clock in the same process and that process
//! is the webview.

/// WS-20, WS-59 and the cost of PA-29's reading, gated on `FLUX_BENCH=1`.
/// See the module's own header for why the harness is a test rather than a
/// `[[bench]]` target or a second binary.
#[cfg(test)]
mod bench;

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::Instant;

use serde::Serialize;

/// When `run()` started. Every number the frontend receives is microseconds
/// since this, so the two processes share one epoch without a clock-skew term.
static START: OnceLock<Instant> = OnceLock::new();

/// The cold-invoke start, in microseconds since `START`.
///
/// `u64::MAX` is "no invoke pending" — a sentinel rather than an `Option` in a
/// `Mutex`, because this is written from the global-shortcut handler, which runs
/// inside the plugin's registry lock on the message-pumping main thread and must
/// not block on anything (see `request_view`).
static INVOKE_AT: AtomicU64 = AtomicU64::new(u64::MAX);

/// Called as the first statement of `run()`.
pub fn init() {
    let _ = START.set(Instant::now());
}

/// Microseconds since process start. Zero before `init`, which is only reachable
/// from a test.
pub fn now_us() -> u64 {
    START
        .get()
        .map(|start| start.elapsed().as_micros() as u64)
        .unwrap_or(0)
}

/// PA-28's timer start: the first statement of the global-shortcut closure.
///
/// A second press before the first showing has painted overwrites the stamp
/// rather than queueing, which is right: the user is asking again, and the
/// invoke being measured is the one that is about to paint.
pub fn mark_invoke() {
    INVOKE_AT.store(now_us(), Ordering::Relaxed);
}

/// How old a pending stamp may be and still describe *this* showing.
///
/// A hotkey that has not produced a painted overlay within two seconds has
/// already blown the 200 ms failure threshold by an order of magnitude; whatever
/// the next showing is, it is not that one. The floor exists because a stamp
/// that is never consumed would otherwise sit in the atomic indefinitely and be
/// attributed to some unrelated showing minutes later, reported as a
/// multi-minute cold invoke.
const STALE_INVOKE_US: u64 = 2_000_000;

/// Takes the pending invoke stamp, or the current instant when the showing came
/// from somewhere that is not the hotkey — the tray, or a rebind.
///
/// A tray showing measured against `now` reports a near-zero Rust-side leg and a
/// frontend leg that is the honest paint cost. That is the truthful reading:
/// there was no hotkey, so there is no hotkey latency to attribute.
///
/// A stamp older than `STALE_INVOKE_US` is discarded the same way, for the same
/// reason: reporting it would be a number, and a number nobody can act on is
/// worse than an honest absence.
pub fn take_invoke() -> u64 {
    let now = now_us();
    resolve_invoke(INVOKE_AT.swap(u64::MAX, Ordering::Relaxed), now)
}

/// The rule `take_invoke` applies, with the clock passed in so it can be tested
/// without waiting two seconds.
fn resolve_invoke(pending: u64, now: u64) -> u64 {
    if pending == u64::MAX || now.saturating_sub(pending) > STALE_INVOKE_US {
        now
    } else {
        pending
    }
}

/// The payload `flux:visibility` now carries (PA-28).
///
/// It was a bare `true`. The frontend accepts both shapes, so this struct and a
/// boolean are interchangeable for anything that only wants the visibility bit.
#[derive(Serialize, Clone, Copy)]
pub struct Visibility {
    pub visible: bool,
    /// Microseconds since process start, at the moment the invoke began.
    pub at_us: u64,
}

/// The handshake PA-28 describes: called once at startup so the frontend can put
/// `performance.now()` and this clock on the same base.
#[tauri::command]
pub fn perf_epoch() -> u64 {
    now_us()
}

// ---------------------------------------------------------------------------
// Memory (PA-29)
// ---------------------------------------------------------------------------

/// One process, reduced to what PA-29 needs of it.
#[derive(Clone, Debug, PartialEq)]
pub struct ProcSample {
    pub pid: u32,
    pub parent: Option<u32>,
    pub name: String,
    /// `PROCESS_MEMORY_COUNTERS_EX::PrivateUsage`.
    pub private_bytes: u64,
}

/// What `process_stats` reports, and what Settings → Diagnostics renders
/// (PA-31).
///
/// Every figure here is **private commit** — `PROCESS_MEMORY_COUNTERS_EX`'s
/// `PrivateUsage` — and not the resident private working set. The two differ by
/// about two to one on a WebView2 tree, nearly all of it in the GPU process,
/// which commits around 100 MB and keeps under 20 MB of it in RAM.
///
/// PA-29 names no API field. Its acceptance is "idle working set, UI process
/// tree", with a 150 MB ceiling and a 200 MB hard fail, and a working set is
/// the resident number: `scripts/verify-release.ps1` takes that one, after the
/// idle wait, and gates on it. This struct is the panel's, and what it reports
/// is a live commit total — a different quantity, not the budgeted one seen at
/// a different moment. It has its own field in the report fixture
/// (`live_memory_ui_tree_commit_bytes`) and carries no ceiling, because
/// PA-29's was written for the other one.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct TreeTotals {
    /// Private commit of `flux.exe` alone.
    pub host_bytes: u64,
    /// Private commit of the `msedgewebview2.exe` children, summed.
    pub webview_bytes: u64,
    /// The whole tree, which is what PA-29 sums.
    pub total_bytes: u64,
    /// How many processes went into `total_bytes`, so a reading of zero can be
    /// told apart from a reading that found nothing to read.
    pub process_count: u32,
}

/// Sums private commit over the process tree rooted at `root`.
///
/// Split from the Win32 enumeration so the rule PA-29 actually cares about —
/// *the WebView2 children count* — is testable without a running webview. That
/// omission is the whole reason the requirement is worded the way it is:
/// attributing only `flux.exe` reports roughly a third of the truth.
///
/// Transitive, not just direct children: WebView2's renderer processes are
/// grandchildren of the host, parented to the browser process. A pid cycle
/// cannot loop this — every process is visited at most once.
pub fn sum_tree(procs: &[ProcSample], root: u32) -> TreeTotals {
    let mut totals = TreeTotals::default();
    let mut seen = std::collections::HashSet::new();
    let mut queue = vec![root];

    while let Some(pid) = queue.pop() {
        if !seen.insert(pid) {
            continue;
        }
        let Some(proc) = procs.iter().find(|p| p.pid == pid) else {
            continue;
        };
        totals.process_count += 1;
        totals.total_bytes += proc.private_bytes;
        if pid == root {
            totals.host_bytes += proc.private_bytes;
        } else if proc.name.eq_ignore_ascii_case("msedgewebview2.exe") {
            totals.webview_bytes += proc.private_bytes;
        }
        for child in procs.iter().filter(|p| p.parent == Some(pid)) {
            queue.push(child.pid);
        }
    }
    totals
}

/// Everything Settings → Diagnostics needs in one round trip (PA-31).
#[derive(Serialize, Clone, Debug, Default)]
pub struct ProcessStats {
    #[serde(flatten)]
    pub memory: TreeTotals,
    /// Bytes across every retained log file.
    pub log_bytes: u64,
    /// How long this process has been up.
    pub uptime_ms: u64,
    /// PA-22's build metadata, so the panel and the copy block agree.
    pub version: &'static str,
    /// PA-31's build SHA. `build.rs` sets it; a build from a tarball with no
    /// git history reports `unknown` rather than failing.
    pub commit: &'static str,
}

#[tauri::command(async)]
pub fn process_stats() -> ProcessStats {
    ProcessStats {
        memory: sum_tree(&sample_processes(), std::process::id()),
        log_bytes: crate::diag::log_bytes(),
        uptime_ms: now_us() / 1000,
        version: env!("CARGO_PKG_VERSION"),
        commit: crate::diagnostics::build_sha(),
    }
}

/// Enumerates every process, with its parent and its private commit.
///
/// `sysinfo` is already in the tree and gives the pid/parent/name graph cheaply.
/// It does **not** give `PrivateUsage` — its `memory()` is the working set,
/// which is a different and larger number — so the private figure is read
/// per-process through `GetProcessMemoryInfo`, which PA-29 names by API.
#[cfg(windows)]
fn sample_processes() -> Vec<ProcSample> {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};

    let mut sys = System::new();
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing());
    sys.processes()
        .iter()
        .map(|(pid, proc)| {
            let pid = pid.as_u32();
            ProcSample {
                pid,
                parent: proc.parent().map(|p| p.as_u32()),
                name: proc.name().to_string_lossy().to_string(),
                private_bytes: private_bytes(pid),
            }
        })
        .collect()
}

#[cfg(not(windows))]
fn sample_processes() -> Vec<ProcSample> {
    Vec::new()
}

/// `PROCESS_MEMORY_COUNTERS_EX::PrivateUsage` for one pid, or zero when the
/// process cannot be opened.
///
/// Zero rather than an error: a machine will always hold processes this one has
/// no business opening, and the tree we care about is our own — which we can
/// always open.
#[cfg(windows)]
fn private_bytes(pid: u32) -> u64 {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::ProcessStatus::{
        GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX,
    };
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};

    unsafe {
        let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
            return 0;
        };
        let mut counters = PROCESS_MEMORY_COUNTERS_EX::default();
        let ok = GetProcessMemoryInfo(
            handle,
            &mut counters as *mut _ as *mut PROCESS_MEMORY_COUNTERS,
            std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32,
        )
        .is_ok();
        let _ = CloseHandle(handle);
        if ok {
            counters.PrivateUsage as u64
        } else {
            0
        }
    }
}

#[cfg(not(windows))]
fn private_bytes(_pid: u32) -> u64 {
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn proc(pid: u32, parent: Option<u32>, name: &str, bytes: u64) -> ProcSample {
        ProcSample {
            pid,
            parent,
            name: name.to_string(),
            private_bytes: bytes,
        }
    }

    /// PA-29's whole point: the renderer children are two thirds of the number,
    /// and they are grandchildren rather than children.
    #[test]
    fn the_webview_children_are_counted() {
        let procs = vec![
            proc(100, None, "flux.exe", 40_000_000),
            proc(200, Some(100), "msedgewebview2.exe", 30_000_000),
            proc(300, Some(200), "msedgewebview2.exe", 25_000_000),
            proc(400, Some(200), "msedgewebview2.exe", 20_000_000),
            proc(999, None, "explorer.exe", 900_000_000),
        ];
        let totals = sum_tree(&procs, 100);
        assert_eq!(totals.host_bytes, 40_000_000);
        assert_eq!(totals.webview_bytes, 75_000_000);
        assert_eq!(totals.total_bytes, 115_000_000);
        assert_eq!(totals.process_count, 4);
    }

    /// A stranger's process tree is not ours, however large.
    #[test]
    fn processes_outside_the_tree_are_ignored() {
        let procs = vec![
            proc(100, None, "flux.exe", 1_000),
            proc(500, Some(999), "msedgewebview2.exe", 999_000_000),
        ];
        assert_eq!(sum_tree(&procs, 100).total_bytes, 1_000);
    }

    /// A pid graph read from a live machine can contain a cycle — pids are
    /// reused, and a parent can die and be replaced while the list is being
    /// built. Looping here would hang the Diagnostics panel.
    #[test]
    fn a_parent_cycle_terminates() {
        let procs = vec![
            proc(1, Some(2), "flux.exe", 10),
            proc(2, Some(1), "msedgewebview2.exe", 20),
        ];
        let totals = sum_tree(&procs, 1);
        assert_eq!(totals.total_bytes, 30);
        assert_eq!(totals.process_count, 2);
    }

    #[test]
    fn a_root_that_is_not_there_reports_nothing() {
        assert_eq!(sum_tree(&[], 42), TreeTotals::default());
    }

    /// A child of the host that is not WebView2 counts toward the total but not
    /// toward the webview figure, so the split shown in Settings stays honest.
    #[test]
    fn non_webview_children_land_only_in_the_total() {
        let procs = vec![
            proc(1, None, "flux.exe", 10),
            proc(2, Some(1), "conhost.exe", 5),
        ];
        let totals = sum_tree(&procs, 1);
        assert_eq!(totals.webview_bytes, 0);
        assert_eq!(totals.total_bytes, 15);
    }

    /// A showing with no hotkey behind it — the tray, a rebind — measures from
    /// now, so its Rust-side leg is zero rather than somebody else's keystroke.
    #[test]
    fn a_showing_with_no_pending_hotkey_measures_from_now() {
        assert_eq!(resolve_invoke(u64::MAX, 5_000), 5_000);
    }

    /// A fresh stamp is used as it stands.
    #[test]
    fn a_recent_stamp_is_the_start_of_the_measurement() {
        assert_eq!(resolve_invoke(1_000, 1_000 + STALE_INVOKE_US), 1_000);
    }

    /// The belt to the guard's brace (PA-28).
    ///
    /// A stamp nothing consumed — a key release before the fix in `lib.rs`, or a
    /// hotkey whose showing failed — must not be attributed to the next showing
    /// minutes later and reported as a multi-minute cold invoke.
    #[test]
    fn a_stale_stamp_is_discarded_rather_than_reported() {
        let now = 10 * STALE_INVOKE_US;
        assert_eq!(resolve_invoke(1, now), now);
        // And exactly at the boundary the stamp still counts: the floor is
        // "older than", not "as old as".
        assert_eq!(
            resolve_invoke(now - STALE_INVOKE_US, now),
            now - STALE_INVOKE_US
        );
        assert_eq!(resolve_invoke(now - STALE_INVOKE_US - 1, now), now);
    }

    /// The sentinel, not a stamp: a showing with no hotkey behind it must not
    /// report the previous hotkey's timestamp and call the difference latency.
    #[test]
    fn taking_an_invoke_twice_gives_a_fresh_stamp_the_second_time() {
        init();
        mark_invoke();
        let first = take_invoke();
        let second = take_invoke();
        assert!(second >= first, "{second} < {first}");
        // Consumed, so the second read is `now`, which is strictly later than a
        // stamp taken before it — the point being that it is not the same value.
        assert_ne!(INVOKE_AT.load(Ordering::Relaxed), first);
    }
}
