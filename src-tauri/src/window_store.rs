//! The window store and its refresh (WS-21–WS-23, SI-6).
//!
//! Two threads and no polling on the hot path:
//!
//! * a **hook thread** that installs `SetWinEventHook` and runs its own message
//!   pump — an out-of-context `WinEventProc` is delivered by the message loop of
//!   the installing thread and will simply never fire without one — whose
//!   callback does nothing but set an atomic (PA-19: the callback is on a
//!   foreign thread's critical path and may not block, allocate or emit);
//! * a **pump thread** that turns those marks into at most one
//!   `flux:windows-changed` every 100 ms (WS-22) and runs the reconciliation
//!   sweep (WS-23), because hooks are lossy and the sweep is the correctness
//!   backstop rather than an optimisation.
//!
//! The 1 Hz `useVisiblePoll` in the frontend stops being the source of truth;
//! `LiveWindows` subscribes to the event and calls `list_windows` when it fires.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager};

use crate::windows_list::WindowInfo;

/// The event the frontend listens for. Half of a contract with
/// `src/lib/commands.ts`, and pinned by a test on each side.
pub const WINDOWS_CHANGED_EVENT: &str = "flux:windows-changed";

/// At most one emission per this many ms, however many hooks fired (WS-22).
pub const COALESCE_MS: u64 = 100;

/// The reconciliation sweep's two cadences (WS-23).
pub const SWEEP_VISIBLE_MS: u64 = 5_000;
pub const SWEEP_HIDDEN_MS: u64 = 60_000;

/// Set by the hook callback; cleared by the pump. An atomic rather than a lock
/// because the callback runs on the hooked thread's message pump and a
/// contended lock there is a stall in someone else's app (PA-19).
static DIRTY: AtomicBool = AtomicBool::new(false);

/// The most recent `EVENT_SYSTEM_FOREGROUND`, handed to the pump as two atomics
/// so the callback never touches the map.
static LAST_FOREGROUND: AtomicIsize = AtomicIsize::new(0);
static LAST_FOREGROUND_AT: AtomicU64 = AtomicU64::new(0);

/// Monotonic ms since Flux started — the clock `last_focused_at` is measured on.
fn epoch() -> &'static Instant {
    static EPOCH: OnceLock<Instant> = OnceLock::new();
    EPOCH.get_or_init(Instant::now)
}

pub fn now_ms() -> u64 {
    epoch().elapsed().as_millis() as u64
}

/// Per-hwnd MRU, maintained across enumeration passes (WS-2). Small, bounded by
/// the trim below, and the only thing a fresh `EnumWindows` cannot recompute.
fn mru() -> &'static Mutex<HashMap<isize, u64>> {
    static MRU: OnceLock<Mutex<HashMap<isize, u64>>> = OnceLock::new();
    MRU.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Handles recycle, so the ledger is bounded rather than trusted to shrink.
const MRU_CAP: usize = 512;

/// Records a foreground change. Called by the pump from the atomics above, and
/// directly by the switch path so a switch Flux performed is MRU immediately
/// rather than a hook round-trip later.
pub fn record_foreground(hwnd: isize) {
    let stamp = now_ms();
    if let Ok(mut map) = mru().lock() {
        insert_mru(&mut map, hwnd, stamp);
    }
}

/// The ledger's one mutation, as a free function over the map so its bound can
/// be tested without the process-wide singleton — two tests sharing that
/// singleton is two tests that pass alone and fail together.
pub fn insert_mru(map: &mut HashMap<isize, u64>, hwnd: isize, at: u64) {
    if hwnd == 0 {
        return;
    }
    map.insert(hwnd, at);
    if map.len() > MRU_CAP {
        // Drop the oldest half rather than one entry per insert: this runs at
        // most once per foreground change and the map is a ranking hint.
        let mut entries: Vec<_> = map.iter().map(|(k, v)| (*k, *v)).collect();
        entries.sort_by_key(|(_, at)| *at);
        for (hwnd, _) in entries.iter().take(MRU_CAP / 2) {
            map.remove(hwnd);
        }
    }
}

/// Stamps `last_focused_at` onto a fresh enumeration (WS-2).
///
/// The enumeration owns everything read in one pass; this owns the one field
/// maintained across passes. Mixing the two is how `last_focused_at` ends up
/// meaning "when we last looked".
pub fn stamp_from_store(windows: &mut [WindowInfo]) {
    if let Ok(map) = mru().lock() {
        stamp(&map, windows);
    }
}

/// The stamping itself, over a map the caller owns — see `insert_mru`.
pub fn stamp(map: &HashMap<isize, u64>, windows: &mut [WindowInfo]) {
    for window in windows {
        window.last_focused_at = map.get(&window.hwnd).copied().unwrap_or(0);
    }
}

/// The 100 ms coalescer (WS-22), as a value so it can be tested without threads.
///
/// Dragging a window fires `EVENT_OBJECT_LOCATIONCHANGE` hundreds of times a
/// second; this is what turns that into roughly ten emissions.
#[derive(Debug)]
pub struct Coalescer {
    dirty: bool,
    last_emit: u64,
    interval: u64,
}

impl Coalescer {
    pub fn new(interval: u64) -> Self {
        Self {
            dirty: false,
            last_emit: 0,
            interval,
        }
    }

    pub fn mark(&mut self) {
        self.dirty = true;
    }

    /// True — exactly once per interval — when something changed since the last
    /// emission. Clears the mark, so a burst inside one interval is one answer.
    pub fn take(&mut self, now: u64) -> bool {
        if !self.dirty || now.saturating_sub(self.last_emit) < self.interval {
            return false;
        }
        self.dirty = false;
        self.last_emit = now;
        true
    }
}

/// The sweep cadence, which depends only on whether anything is watching
/// (WS-23). Separated from the thread so the arithmetic is testable.
pub fn sweep_due(last_sweep: u64, now: u64, overlay_visible: bool) -> bool {
    let interval = if overlay_visible {
        SWEEP_VISIBLE_MS
    } else {
        SWEEP_HIDDEN_MS
    };
    now.saturating_sub(last_sweep) >= interval
}

/// Starts the hook thread and the pump. Idempotent: a second call is a no-op,
/// because two hook sets would double every emission.
pub fn start(app: &AppHandle) {
    static STARTED: AtomicBool = AtomicBool::new(false);
    if STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    let _ = epoch();
    spawn_hook_thread();
    spawn_pump_thread(app.clone());
}

fn spawn_pump_thread(app: AppHandle) {
    std::thread::spawn(move || {
        let mut coalescer = Coalescer::new(COALESCE_MS);
        let mut last_sweep = 0u64;
        loop {
            std::thread::sleep(Duration::from_millis(COALESCE_MS / 2));
            let now = now_ms();

            // The foreground stamp the callback left, moved into the map here so
            // the callback itself never takes a lock.
            let fg = LAST_FOREGROUND.swap(0, Ordering::AcqRel);
            if fg != 0 {
                let at = LAST_FOREGROUND_AT.load(Ordering::Acquire);
                if let Ok(mut map) = mru().lock() {
                    insert_mru(&mut map, fg, at);
                }
            }

            if DIRTY.swap(false, Ordering::AcqRel) {
                coalescer.mark();
            }

            let visible = overlay_visible(&app);
            if sweep_due(last_sweep, now, visible) {
                last_sweep = now;
                // Hooks are lossy — a callback that is too slow is silently
                // dropped, and a process started before Flux under another
                // desktop is never seen at all — so the sweep marks
                // unconditionally and the coalescer decides whether it emits.
                coalescer.mark();
            }

            // WS-22: nothing is emitted while nobody is listening.
            if !visible {
                continue;
            }
            if coalescer.take(now) {
                emit(&app);
            }
        }
    });
}

fn overlay_visible(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}

fn emit(app: &AppHandle) {
    match crate::windows_list::list_windows_for(app) {
        // WS-53: a background failure stays on stderr. The red strip is for
        // things the user just did.
        Err(e) => tracing::warn!("flux: window sweep failed: {e}"),
        Ok(windows) => {
            if let Err(e) = app.emit(WINDOWS_CHANGED_EVENT, windows) {
                tracing::warn!("flux: could not emit {WINDOWS_CHANGED_EVENT}: {e}");
            }
        }
    }
}

// --- the hook thread --------------------------------------------------------

use windows::Win32::Foundation::HWND;
use windows::Win32::UI::Accessibility::{SetWinEventHook, HWINEVENTHOOK};
use windows::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, GetMessageW, TranslateMessage, CHILDID_SELF, EVENT_OBJECT_CLOAKED,
    EVENT_OBJECT_CREATE, EVENT_OBJECT_HIDE, EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_NAMECHANGE,
    EVENT_OBJECT_UNCLOAKED, EVENT_SYSTEM_FOREGROUND,
    EVENT_SYSTEM_MINIMIZEEND, EVENT_SYSTEM_MINIMIZESTART, MSG, OBJID_WINDOW,
    WINEVENT_OUTOFCONTEXT, WINEVENT_SKIPOWNPROCESS,
};

/// One hook per contiguous event range (WS-21).
const RANGES: &[(u32, u32)] = &[
    (EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND),
    (EVENT_SYSTEM_MINIMIZESTART, EVENT_SYSTEM_MINIMIZEEND),
    (EVENT_OBJECT_CREATE, EVENT_OBJECT_HIDE),
    (EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_NAMECHANGE),
    (EVENT_OBJECT_CLOAKED, EVENT_OBJECT_UNCLOAKED),
];

/// PA-19: the callback does nothing but mark. It runs on the hooked thread's
/// message pump, so anything that blocks, allocates or emits here is latency
/// charged to someone else's application — and a callback that is too slow has
/// its hook silently dropped, which is what the sweep exists to survive.
unsafe extern "system" fn on_event(
    _hook: HWINEVENTHOOK,
    event: u32,
    hwnd: HWND,
    id_object: i32,
    id_child: i32,
    _thread: u32,
    _time: u32,
) {
    // Without this, a single scrolling list view floods the callback thousands
    // of times a second (WS-21).
    if id_object != OBJID_WINDOW.0 || id_child != CHILDID_SELF as i32 {
        return;
    }
    if event == EVENT_SYSTEM_FOREGROUND {
        LAST_FOREGROUND.store(hwnd.0 as isize, Ordering::Release);
        LAST_FOREGROUND_AT.store(now_ms(), Ordering::Release);
    }
    DIRTY.store(true, Ordering::Release);
}

fn spawn_hook_thread() {
    std::thread::spawn(|| {
        let mut hooks = Vec::new();
        for (first, last) in RANGES {
            // SAFETY: an out-of-context hook with no module and no thread: the
            // callback is called on this thread by the pump below, and nothing
            // is injected into another process.
            let hook = unsafe {
                SetWinEventHook(
                    *first,
                    *last,
                    None,
                    Some(on_event),
                    0,
                    0,
                    WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
                )
            };
            if hook.is_invalid() {
                tracing::warn!("flux: could not install the WinEvent hook {first:#x}..{last:#x}");
            } else {
                hooks.push(hook);
            }
        }
        if hooks.is_empty() {
            // The sweep still runs, so the list is correct and merely slower.
            tracing::warn!("flux: no WinEvent hooks installed; falling back to the sweep");
            return;
        }

        // The pump. An out-of-context WinEventProc is delivered by the message
        // loop of the installing thread; without one the hooks never fire.
        let mut msg = MSG::default();
        // SAFETY: `GetMessageW` blocks this dedicated thread until a message
        // arrives and returns 0 only on WM_QUIT, which nothing posts here.
        unsafe {
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_event_name_matches_the_frontend() {
        // Half of a contract with `src/lib/commands.ts`, whose own test pins the
        // same literal. A rename on one side alone stops the list refreshing.
        assert_eq!(WINDOWS_CHANGED_EVENT, "flux:windows-changed");
    }

    /// WS-22: a burst inside one interval is one emission.
    #[test]
    fn a_burst_of_marks_coalesces_into_one_emission() {
        let mut c = Coalescer::new(100);
        for _ in 0..500 {
            c.mark();
        }
        assert!(c.take(100), "the first interval emits");
        assert!(!c.take(150), "nothing marked since, and the interval is not up");

        for _ in 0..500 {
            c.mark();
        }
        assert!(!c.take(150), "still inside the same 100 ms window");
        assert!(c.take(200), "and exactly once when it is up");
    }

    #[test]
    fn an_unmarked_coalescer_never_emits() {
        let mut c = Coalescer::new(100);
        assert!(!c.take(10_000));
    }

    /// The acceptance arithmetic in WS-22: five seconds of dragging is at most
    /// fifty emissions, comfortably under the sixty the budget allows.
    #[test]
    fn five_seconds_of_dragging_stays_under_the_budget() {
        let mut c = Coalescer::new(COALESCE_MS);
        let mut emissions = 0;
        for ms in 0..5_000 {
            c.mark(); // a location change every millisecond
            if c.take(ms) {
                emissions += 1;
            }
        }
        assert!(emissions <= 60, "{emissions} emissions in 5s");
    }

    /// WS-23: 5 s while anything is watching, 60 s while nothing is.
    #[test]
    fn the_sweep_cadence_follows_the_overlay() {
        assert!(!sweep_due(0, 4_999, true));
        assert!(sweep_due(0, 5_000, true));
        assert!(!sweep_due(0, 59_999, false));
        assert!(sweep_due(0, 60_000, false));
    }

    #[test]
    fn the_mru_ledger_is_bounded_and_keeps_the_newest() {
        let mut map = HashMap::new();
        let last = MRU_CAP as isize + 10;
        for hwnd in 1..=last {
            insert_mru(&mut map, hwnd, hwnd as u64);
        }
        assert!(map.len() <= MRU_CAP, "the ledger is capped");
        assert!(
            map.contains_key(&last),
            "the most recent foreground survives the trim"
        );
        assert!(!map.contains_key(&1), "the oldest is what the trim drops");
        insert_mru(&mut map, 0, 1);
        assert!(!map.contains_key(&0), "there is no window zero");
    }

    /// WS-2: the store owns `last_focused_at`, not the enumeration.
    #[test]
    fn stamping_moves_the_ledger_onto_a_fresh_enumeration() {
        let mut map = HashMap::new();
        insert_mru(&mut map, 0x7ffff, 4_200);
        let mut windows = vec![window(0x7ffff), window(0x7fffe)];
        stamp(&map, &mut windows);
        assert_eq!(windows[0].last_focused_at, 4_200);
        assert_eq!(
            windows[1].last_focused_at, 0,
            "a window never seen focused this session stays at zero"
        );
    }

    /// The singleton path, exercised once so the wiring above is not merely
    /// tested in its pure form.
    #[test]
    fn the_process_wide_ledger_records_and_stamps() {
        // The clock starts at the first `now_ms`, so a stamp taken in the same
        // millisecond is a legitimate zero; this waits past it rather than
        // asserting something the clock cannot yet say.
        let _ = now_ms();
        std::thread::sleep(Duration::from_millis(2));
        record_foreground(0x5ea1);
        let mut windows = vec![window(0x5ea1)];
        stamp_from_store(&mut windows);
        assert!(windows[0].last_focused_at > 0);
    }

    fn window(hwnd: isize) -> WindowInfo {
        WindowInfo {
            hwnd,
            pid: 1,
            exe: String::new(),
            exe_name: String::new(),
            aumid: None,
            title: String::new(),
            class_name: String::new(),
            monitor_id: String::new(),
            rect: [0; 4],
            window_rect: [0; 4],
            monitor: [0; 4],
            minimized: false,
            maximized: false,
            cloaked: false,
            on_current_desktop: None,
            desktop_id: None,
            restricted: false,
            last_focused_at: 0,
            z_order: 0,
            identity_key: String::new(),
            icon: None,
        }
    }
}
