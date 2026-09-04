//! The window store and its refresh (WS-21–WS-23, SI-6).
//!
//! Two threads and no polling on the hot path:
//!
//! * a **hook thread** that installs `SetWinEventHook` and runs its own message
//!   pump — an out-of-context `WinEventProc` is delivered by the message loop of
//!   the installing thread and will simply never fire without one — whose
//!   callback does nothing but post `(event, hwnd)` to a bounded queue (PA-19:
//!   the callback is on a foreign thread's critical path and may not block,
//!   allocate or emit, and a full queue drops rather than waits);
//! * a **pump thread** that applies each event to the store one window at a
//!   time, emits at most one `flux:windows-changed` every 100 ms (WS-22) and
//!   runs the reconciliation sweep (WS-23), because hooks are lossy and the
//!   sweep is the correctness backstop rather than an optimisation.
//!
//! The 1 Hz `useVisiblePoll` in the frontend stops being the source of truth;
//! `LiveWindows` subscribes to the event and calls `list_windows` when it fires.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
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

/// How many `(event, hwnd)` pairs may be in flight between the hook callback
/// and the pump.
///
/// Bounded and non-blocking on purpose (PA-19): the callback runs on a foreign
/// application's message pump, so it must never wait — a full queue drops the
/// event, and WS-23's sweep is the documented backstop for exactly that. Deep
/// enough that a drag's `LOCATIONCHANGE` burst between two 50 ms drains fits.
const EVENT_QUEUE: usize = 512;

type EventPair = (u32, isize);

/// Both ends behind mutexes because the sender is shared by every hooked
/// thread's callback and the receiver by the pump; neither is `Sync` on its own.
struct EventChannel {
    tx: Mutex<std::sync::mpsc::SyncSender<EventPair>>,
    rx: Mutex<std::sync::mpsc::Receiver<EventPair>>,
}

fn event_channel() -> &'static EventChannel {
    static CHANNEL: OnceLock<EventChannel> = OnceLock::new();
    CHANNEL.get_or_init(|| {
        let (tx, rx) = std::sync::mpsc::sync_channel(EVENT_QUEUE);
        EventChannel {
            tx: Mutex::new(tx),
            rx: Mutex::new(rx),
        }
    })
}

fn events_rx() -> &'static Mutex<std::sync::mpsc::Receiver<EventPair>> {
    &event_channel().rx
}

/// Posts one event to the pump, or drops it. Never blocks and never allocates
/// past the send itself — see `EVENT_QUEUE`.
fn post_event(event: u32, hwnd: isize) {
    if let Ok(tx) = event_channel().tx.lock() {
        let _ = tx.try_send((event, hwnd));
    }
}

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

/// The last executable each frame window's content was seen to belong to
/// (WS-17).
///
/// A suspended UWP app has no `CoreWindow` child, so the frame's own pid is
/// ApplicationFrameHost.exe and asking it is how every UWP row ends up called
/// "Application Frame Host". The store remembers what the app *was*, which is
/// the first fallback the spec names; the AUMID's display name is the second.
fn exe_memory() -> &'static Mutex<HashMap<isize, String>> {
    static EXES: OnceLock<Mutex<HashMap<isize, String>>> = OnceLock::new();
    EXES.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Bounded on the same terms as the MRU ledger: handles recycle, so the map is
/// trimmed rather than trusted to shrink.
const EXE_MEMORY_CAP: usize = 256;

pub fn remember_exe(hwnd: isize, exe: &str) {
    if hwnd == 0 || exe.is_empty() {
        return;
    }
    if let Ok(mut map) = exe_memory().lock() {
        insert_exe(&mut map, hwnd, exe);
    }
}

/// The mutation, over a map the caller owns, so the bound is testable without
/// the process-wide singleton.
pub fn insert_exe(map: &mut HashMap<isize, String>, hwnd: isize, exe: &str) {
    map.insert(hwnd, exe.to_string());
    if map.len() > EXE_MEMORY_CAP {
        // No timestamps here and none worth keeping: this is a fallback for a
        // window that is *currently* suspended, so a handle that is not in the
        // live enumeration cannot be asked about anyway. Halve it and move on.
        let doomed: Vec<isize> = map.keys().copied().take(EXE_MEMORY_CAP / 2).collect();
        for hwnd in doomed {
            map.remove(&hwnd);
        }
    }
}

pub fn recall_exe(hwnd: isize) -> Option<String> {
    exe_memory().lock().ok()?.get(&hwnd).cloned()
}

/// The window store itself (WS-21): an ordered map from `hwnd` to `WindowInfo`.
///
/// **Why a map and not a dirty bit.** The first cut of this marked itself dirty
/// on any event and re-enumerated on the next 100 ms boundary. Measured on the
/// reference desk (`measures_what_a_five_second_drag_costs`), a full
/// `EnumWindows` pass with its DWM round-trips costs a **mean of 10.5–11.9 ms**,
/// so the ten passes a second a window drag buys are **10.5–11.9% of one core**
/// against WS-22's 2% budget. Applying one event to one window is a single
/// `window_for` call — **0.072 ms mean, 0.15 ms worst, 0.07% of one core** for
/// the same drag — and the sweep is what keeps the map honest (WS-23).
///
/// Order is z-order: the sweep sets it from `EnumWindows`, and
/// `EVENT_SYSTEM_FOREGROUND` moves a window to the front of it. `z_order` is
/// stamped from the position at snapshot time, so it is never stored stale.
#[derive(Debug, Default)]
pub struct Store {
    order: Vec<isize>,
    by_hwnd: HashMap<isize, WindowInfo>,
}

impl Store {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_empty(&self) -> bool {
        self.order.is_empty()
    }

    /// The reconciliation sweep's result (WS-23): whatever `EnumWindows` says,
    /// wholesale. Anything the hooks missed appears and anything whose window
    /// is gone disappears, which is the point — hooks are lossy.
    pub fn replace_all(&mut self, windows: Vec<WindowInfo>) {
        self.order = windows.iter().map(|w| w.hwnd).collect();
        self.by_hwnd = windows.into_iter().map(|w| (w.hwnd, w)).collect();
    }

    /// A window created, shown or uncloaked. An hwnd already held keeps its
    /// place in the order — a title change must not reshuffle the list.
    pub fn upsert(&mut self, window: WindowInfo) {
        if !self.by_hwnd.contains_key(&window.hwnd) {
            self.order.push(window.hwnd);
        }
        self.by_hwnd.insert(window.hwnd, window);
    }

    pub fn remove(&mut self, hwnd: isize) -> bool {
        if self.by_hwnd.remove(&hwnd).is_none() {
            return false;
        }
        self.order.retain(|held| *held != hwnd);
        true
    }

    pub fn contains(&self, hwnd: isize) -> bool {
        self.by_hwnd.contains_key(&hwnd)
    }

    /// `EVENT_SYSTEM_FOREGROUND`: stamp `last_focused_at` and move to z-order 0.
    /// Returns false for a window the store does not hold, which is the pump's
    /// cue to read it in.
    pub fn promote(&mut self, hwnd: isize, at: u64) -> bool {
        let Some(window) = self.by_hwnd.get_mut(&hwnd) else {
            return false;
        };
        window.last_focused_at = at;
        self.order.retain(|held| *held != hwnd);
        self.order.insert(0, hwnd);
        true
    }

    /// What the frontend gets: the map in order, with `z_order` stamped from
    /// the position rather than carried on each entry.
    pub fn snapshot(&self) -> Vec<WindowInfo> {
        self.order
            .iter()
            .enumerate()
            .filter_map(|(i, hwnd)| {
                let mut window = self.by_hwnd.get(hwnd)?.clone();
                window.z_order = i as u32;
                Some(window)
            })
            .collect()
    }

    /// Carries what only the store knows across a re-read of one window: its
    /// MRU stamp and, so the disk is not touched again, its icon.
    pub fn carry_over(&self, next: &mut WindowInfo) {
        if let Some(held) = self.by_hwnd.get(&next.hwnd) {
            next.last_focused_at = held.last_focused_at;
            if next.icon.is_none() {
                next.icon = held.icon.clone();
            }
        }
    }
}

fn store() -> &'static Mutex<Store> {
    static STORE: OnceLock<Mutex<Store>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(Store::new()))
}

/// The store's current view, or `None` before the first sweep has landed.
pub fn snapshot() -> Option<Vec<WindowInfo>> {
    let held = store().lock().ok()?;
    (!held.is_empty()).then(|| held.snapshot())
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

/// The per-hwnd trailing coalescer for `EVENT_OBJECT_LOCATIONCHANGE` (WS-22).
///
/// A drag fires several hundred location changes a second, and every one of
/// them would otherwise mark the store dirty and buy a full emission at the
/// next 100 ms boundary. This caps each *window* at one mark per 100 ms, which
/// is the "roughly ten store writes a second" the requirement asks for — a
/// window being dragged is a window whose rect the strip does want to follow,
/// so the timer is an interval per hwnd rather than a quiet period after the
/// drag ends, which would show nothing until the user let go.
#[derive(Debug, Default)]
pub struct LocationCoalescer {
    last: HashMap<isize, u64>,
}

/// How many hwnds the location map may hold before the stale half is dropped.
/// Dragging touches one window at a time; this is a leak guard, not a budget.
const LOCATION_CAP: usize = 256;

impl LocationCoalescer {
    pub fn new() -> Self {
        Self::default()
    }

    /// True when this window's rect change is worth a store mark.
    pub fn accept(&mut self, hwnd: isize, now: u64, interval: u64) -> bool {
        if hwnd == 0 {
            return false;
        }
        if let Some(last) = self.last.get(&hwnd) {
            if now.saturating_sub(*last) < interval {
                return false;
            }
        }
        if self.last.len() >= LOCATION_CAP {
            self.last
                .retain(|_, at| now.saturating_sub(*at) < interval * 10);
        }
        self.last.insert(hwnd, now);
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
        let mut locations = LocationCoalescer::new();
        // Swept immediately: the store is what `list_windows` answers from, and
        // SI-6 wants the pool warm before the first hotkey rather than
        // enumerated on the first keystroke.
        let mut last_sweep = 0u64;
        sweep(&app);
        loop {
            std::thread::sleep(Duration::from_millis(COALESCE_MS / 2));
            let now = now_ms();
            let watching = anyone_watching(&app);

            if drain_events(&app, &mut locations, now) {
                coalescer.mark();
            }

            if sweep_due(last_sweep, now, watching) {
                last_sweep = now;
                // Hooks are lossy — a callback that is too slow is silently
                // dropped, and a process started before Flux under another
                // desktop is never seen at all — so the sweep is the
                // correctness backstop rather than an optimisation (WS-23).
                if sweep(&app) {
                    coalescer.mark();
                }
            }

            // WS-22: nothing is emitted while nobody is listening.
            if !watching {
                continue;
            }
            if coalescer.take(now) {
                emit(&app);
            }
        }
    });
}

/// Applies every event waiting in the queue, one window each. Returns whether
/// anything actually changed — an event about a window that fails the filter,
/// or a rect change inside its window's 100 ms limit, changes nothing and must
/// not buy an emission.
fn drain_events(app: &AppHandle, locations: &mut LocationCoalescer, now: u64) -> bool {
    let Some(rx) = events_rx().lock().ok() else {
        return false;
    };
    let mut pending: Vec<(u32, isize)> = Vec::new();
    while let Ok(event) = rx.try_recv() {
        pending.push(event);
    }
    drop(rx);
    if pending.is_empty() {
        return false;
    }

    // COM for the AUMID and virtual-desktop queries each read makes, taken once
    // for the whole batch rather than per window.
    let _com = crate::actions::ComGuard::new();
    let screens = crate::windows_list::monitor_rects();
    let mut changed = false;
    for (event, hwnd) in pending {
        changed |= apply_event(app, event, hwnd, locations, now, &screens);
    }
    changed
}

fn apply_event(
    app: &AppHandle,
    event: u32,
    hwnd: isize,
    locations: &mut LocationCoalescer,
    now: u64,
    screens: &[[i32; 4]],
) -> bool {
    let Ok(mut held) = store().lock() else {
        return false;
    };
    match event {
        // A rect change is held to one read per window per 100 ms, so dragging
        // costs ten single-window reads a second rather than one per event.
        EVENT_OBJECT_LOCATIONCHANGE => {
            if !held.contains(hwnd) || !locations.accept(hwnd, now, COALESCE_MS) {
                return false;
            }
            reread(app, &mut held, hwnd, screens)
        }
        EVENT_OBJECT_DESTROY | EVENT_OBJECT_HIDE => held.remove(hwnd),
        EVENT_SYSTEM_FOREGROUND => {
            if let Ok(mut ledger) = mru().lock() {
                insert_mru(&mut ledger, hwnd, now);
            }
            // A window Flux has never seen focused is one the hooks may have
            // missed being created, so it is read in rather than ignored.
            if held.promote(hwnd, now) {
                true
            } else {
                reread(app, &mut held, hwnd, screens)
            }
        }
        // Create, show, uncloak, cloak, name change, minimize start and end all
        // mean the same thing to a store that reads one window: look again. The
        // filter decides whether the answer is "keep it" or "drop it", which is
        // what makes WS-12's cloaked split and WS-16's denylist apply to the
        // event path and the sweep alike.
        _ => reread(app, &mut held, hwnd, screens),
    }
}

/// Reads one window and files the answer. Dropping it is a change too: that is
/// how a window that cloaks itself onto this desktop leaves the list.
fn reread(app: &AppHandle, held: &mut Store, hwnd: isize, screens: &[[i32; 4]]) -> bool {
    match crate::windows_list::window_for(hwnd, screens) {
        None => held.remove(hwnd),
        Some(mut window) => {
            held.carry_over(&mut window);
            crate::windows_list::fill_icon(&mut window, app);
            let unchanged = held
                .snapshot()
                .iter()
                .any(|existing| existing.hwnd == hwnd && same_row(existing, &window));
            held.upsert(window);
            !unchanged
        }
    }
}

/// Whether a re-read says anything the frontend would render differently.
///
/// `z_order` and `last_focused_at` are excluded because the store owns them and
/// a re-read never carries them; everything else is what a row draws.
fn same_row(a: &WindowInfo, b: &WindowInfo) -> bool {
    a.title == b.title
        && a.exe == b.exe
        && a.rect == b.rect
        && a.window_rect == b.window_rect
        && a.monitor == b.monitor
        && a.monitor_id == b.monitor_id
        && a.minimized == b.minimized
        && a.maximized == b.maximized
        && a.cloaked == b.cloaked
        && a.on_current_desktop == b.on_current_desktop
        && a.off_screen == b.off_screen
        && a.restricted == b.restricted
}

/// The reconciliation pass (WS-23). Returns whether it changed anything, so a
/// quiet desktop's 5 s sweep does not emit an identical list every 5 s.
fn sweep(app: &AppHandle) -> bool {
    let windows = match crate::windows_list::list_windows_for(app) {
        Ok(windows) => windows,
        // WS-53: a background failure stays in the log. The red strip is for
        // things the user just did.
        Err(e) => {
            tracing::warn!("flux: window sweep failed: {e}");
            return false;
        }
    };
    let Ok(mut held) = store().lock() else {
        return false;
    };
    let before = held.snapshot();
    let changed = before.len() != windows.len()
        || before
            .iter()
            .zip(&windows)
            .any(|(a, b)| a.hwnd != b.hwnd || !same_row(a, b));
    // Icons are the store's memory, not the sweep's: `list_windows_for` fills
    // what it can, and this keeps what was already extracted for the rest.
    let mut windows = windows;
    for window in &mut windows {
        held.carry_over(window);
    }
    held.replace_all(windows);
    changed
}

/// Whether any Flux window is on screen (WS-22).
///
/// Not `main` alone: the desktop widget layer subscribes to the same event and
/// draws the same window list, and a widget showing an hour-old list because
/// the overlay happened to be down is the defect the event exists to fix.
fn anyone_watching(app: &AppHandle) -> bool {
    app.webview_windows()
        .values()
        .any(|w| w.is_visible().unwrap_or(false))
}

/// Hands the store's current view to whoever is watching. No enumeration: that
/// is the whole point of the store (WS-21) and of the measurement in `Store`'s
/// own doc comment.
fn emit(app: &AppHandle) {
    let Ok(held) = store().lock() else {
        return;
    };
    let windows = held.snapshot();
    drop(held);
    if let Err(e) = app.emit(WINDOWS_CHANGED_EVENT, windows) {
        tracing::warn!("flux: could not emit {WINDOWS_CHANGED_EVENT}: {e}");
    }
}

// --- the hook thread --------------------------------------------------------

use windows::Win32::Foundation::HWND;
use windows::Win32::UI::Accessibility::{SetWinEventHook, HWINEVENTHOOK};
use windows::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, GetMessageW, TranslateMessage, CHILDID_SELF, EVENT_OBJECT_CLOAKED,
    EVENT_OBJECT_CREATE, EVENT_OBJECT_DESTROY, EVENT_OBJECT_HIDE, EVENT_OBJECT_LOCATIONCHANGE,
    EVENT_OBJECT_NAMECHANGE, EVENT_OBJECT_UNCLOAKED, EVENT_SYSTEM_FOREGROUND,
    EVENT_SYSTEM_MINIMIZEEND, EVENT_SYSTEM_MINIMIZESTART, MSG, OBJID_WINDOW, WINEVENT_OUTOFCONTEXT,
    WINEVENT_SKIPOWNPROCESS,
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
    // Posted, not handled: which window changed and how is all the pump needs,
    // and reading a window here would put a DWM round-trip on someone else's
    // message pump.
    post_event(event, hwnd.0 as isize);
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
        assert!(
            !c.take(150),
            "nothing marked since, and the interval is not up"
        );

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

    /// WS-22's acceptance, through the path a drag actually takes: the
    /// per-window rate limit first, then the shared 100 ms coalescer.
    ///
    /// Five seconds of continuous dragging at one event per millisecond — well
    /// above what Windows produces — is fifty emissions, under the sixty the
    /// budget allows.
    #[test]
    fn five_seconds_of_dragging_stays_under_the_budget() {
        let mut locations = LocationCoalescer::new();
        let mut c = Coalescer::new(COALESCE_MS);
        let mut emissions = 0;
        let mut marks = 0;
        for ms in 0..5_000 {
            if locations.accept(0x1234, ms, COALESCE_MS) {
                marks += 1;
                c.mark();
            }
            if c.take(ms) {
                emissions += 1;
            }
        }
        assert_eq!(marks, 50, "one store mark per window per 100 ms");
        assert!(emissions <= 60, "{emissions} emissions in 5s");
    }

    /// The rate limit is per window, so two windows moving at once are two
    /// windows' worth of marks and not one.
    #[test]
    fn the_location_limit_is_per_window() {
        let mut locations = LocationCoalescer::new();
        assert!(locations.accept(0x1, 0, COALESCE_MS));
        assert!(locations.accept(0x2, 0, COALESCE_MS), "a different window");
        assert!(
            !locations.accept(0x1, 99, COALESCE_MS),
            "inside the interval"
        );
        assert!(locations.accept(0x1, 100, COALESCE_MS), "and once it is up");
        assert!(
            !locations.accept(0, 500, COALESCE_MS),
            "there is no window zero"
        );
    }

    /// WS-2's acceptance: focus A, wait, focus B, and a third read with no
    /// desktop activity changes neither.
    #[test]
    fn two_reads_with_no_activity_return_identical_timestamps() {
        let mut ledger = HashMap::new();
        let a = 0xa;
        let b = 0xb;
        insert_mru(&mut ledger, a, 1_000);
        insert_mru(&mut ledger, b, 1_200); // 200 ms later

        let mut first = vec![window(a), window(b)];
        stamp(&ledger, &mut first);
        assert!(first[1].last_focused_at > first[0].last_focused_at);
        assert!(first[0].last_focused_at > 0);

        // A second enumeration, no activity between: `last_focused_at` is the
        // store's and not "when we last looked", so nothing moved.
        let mut second = vec![window(a), window(b)];
        stamp(&ledger, &mut second);
        assert_eq!(second[0].last_focused_at, first[0].last_focused_at);
        assert_eq!(second[1].last_focused_at, first[1].last_focused_at);
    }

    /// WS-17's first fallback: what the store last saw this frame's content be.
    #[test]
    fn the_exe_memory_is_bounded_and_answers_for_a_known_frame() {
        let mut map = HashMap::new();
        insert_exe(&mut map, 0x1, "C:\\Windows\\SystemSettings.exe");
        assert_eq!(map.get(&0x1).unwrap(), "C:\\Windows\\SystemSettings.exe");

        for hwnd in 2..=(EXE_MEMORY_CAP as isize + 8) {
            insert_exe(&mut map, hwnd, "C:\\x.exe");
        }
        assert!(map.len() <= EXE_MEMORY_CAP, "{} entries", map.len());
    }

    #[test]
    fn the_process_wide_exe_memory_records_and_recalls() {
        remember_exe(0x4b1d, "C:\\Windows\\SystemSettings.exe");
        assert_eq!(
            recall_exe(0x4b1d).as_deref(),
            Some("C:\\Windows\\SystemSettings.exe")
        );
        remember_exe(0, "C:\\nope.exe");
        assert_eq!(recall_exe(0), None, "there is no window zero");
    }

    /// The store, applying one event at a time (WS-21).
    #[test]
    fn the_store_keeps_order_and_answers_in_z_order() {
        let mut store = Store::new();
        store.replace_all(vec![window(0xa), window(0xb), window(0xc)]);
        assert_eq!(store.snapshot().len(), 3);
        assert_eq!(
            store
                .snapshot()
                .iter()
                .map(|w| w.z_order)
                .collect::<Vec<_>>(),
            vec![0, 1, 2],
            "z_order is the position, stamped at snapshot rather than stored"
        );

        // A re-read of a window already held keeps its place: a title change
        // must not reshuffle the list under a cursor.
        let mut renamed = window(0xb);
        renamed.title = "renamed".into();
        store.upsert(renamed);
        assert_eq!(
            store.snapshot().iter().map(|w| w.hwnd).collect::<Vec<_>>(),
            vec![0xa, 0xb, 0xc]
        );
        assert_eq!(store.snapshot()[1].title, "renamed");

        // A new window joins at the back; z-order is what a foreground event
        // rearranges, not what a creation does.
        store.upsert(window(0xd));
        assert_eq!(store.snapshot().last().unwrap().hwnd, 0xd);

        assert!(store.remove(0xb));
        assert!(!store.remove(0xb), "removing twice is not a change");
        assert_eq!(
            store.snapshot().iter().map(|w| w.hwnd).collect::<Vec<_>>(),
            vec![0xa, 0xc, 0xd]
        );
    }

    /// `EVENT_SYSTEM_FOREGROUND`: to the front of the z-order, with a stamp.
    #[test]
    fn a_foreground_event_moves_a_window_to_z_order_zero() {
        let mut store = Store::new();
        store.replace_all(vec![window(0xa), window(0xb), window(0xc)]);

        assert!(store.promote(0xc, 4_200));
        let snapshot = store.snapshot();
        assert_eq!(snapshot[0].hwnd, 0xc);
        assert_eq!(snapshot[0].z_order, 0);
        assert_eq!(snapshot[0].last_focused_at, 4_200);
        assert_eq!(snapshot[1].hwnd, 0xa, "the rest keep their relative order");

        assert!(
            !store.promote(0xdead, 5_000),
            "a window the store does not hold is the pump's cue to read it in"
        );
    }

    /// What only the store knows survives a re-read of one window: its MRU
    /// stamp, and the icon it already paid the disk for.
    #[test]
    fn a_re_read_carries_over_the_stamp_and_the_icon() {
        let mut store = Store::new();
        let mut held = window(0xa);
        held.last_focused_at = 900;
        held.icon = Some("data:image/png;base64,x".into());
        store.replace_all(vec![held]);

        let mut fresh = window(0xa);
        fresh.title = "new title".into();
        store.carry_over(&mut fresh);
        assert_eq!(fresh.last_focused_at, 900);
        assert_eq!(fresh.icon.as_deref(), Some("data:image/png;base64,x"));
    }

    /// WS-22's CPU claim, measured rather than asserted (the ruling on item 7).
    ///
    /// `#[ignore]`: it reads the real desktop and its numbers are a property of
    /// the machine, not of the code. `cargo test -- --ignored --nocapture` runs
    /// it; the numbers it prints are what WS-22 now records.
    ///
    /// The first cut of the store re-enumerated per emission and measured
    /// **10.45 ms mean / 10.5% of one core** over a 5 s drag, against a 2%
    /// budget — which is why the store holds a map and the drag path reads one
    /// window.
    #[test]
    #[ignore]
    fn measures_what_a_five_second_drag_costs() {
        let passes = 50u32; // what a 5 s drag costs at ten a second

        // What the rejected design paid per emission.
        let mut sweep_total = std::time::Duration::ZERO;
        for _ in 0..passes {
            let started = Instant::now();
            let windows = crate::windows_list::active_windows().unwrap();
            sweep_total += started.elapsed();
            assert!(!windows.is_empty());
        }

        // What this design pays: one window, read once per 100 ms.
        let screens = crate::windows_list::monitor_rects();
        let hwnd = crate::windows_list::active_windows().unwrap()[0].hwnd;
        let mut single_total = std::time::Duration::ZERO;
        let mut worst = std::time::Duration::ZERO;
        for _ in 0..passes {
            let started = Instant::now();
            let _ = crate::windows_list::window_for(hwnd, &screens);
            let took = started.elapsed();
            single_total += took;
            worst = worst.max(took);
        }

        let pct = |d: std::time::Duration| d.as_secs_f64() / 5.0 * 100.0;
        println!(
            "WS-22 over a 5 s drag ({passes} updates):\n  \
             re-enumerating: mean {:.2} ms, {:.2}% of one core\n  \
             one window:     mean {:.3} ms, worst {:.3} ms, {:.3}% of one core",
            sweep_total.as_secs_f64() * 1000.0 / passes as f64,
            pct(sweep_total),
            single_total.as_secs_f64() * 1000.0 / passes as f64,
            worst.as_secs_f64() * 1000.0,
            pct(single_total),
        );
        assert!(
            pct(single_total) < 2.0,
            "WS-22 allows 2% of one core; measured {:.3}%",
            pct(single_total)
        );
    }

    /// WS-23's acceptance needs the hooks removed at runtime against a real
    /// desktop, which needs the `flux-testwin.exe` harness WS-57 specifies and
    /// this branch does not build. Recorded as a named gap rather than left
    /// unrepresented, so the harness task has somewhere to land.
    #[test]
    #[ignore]
    fn hook_loss_is_recovered_by_the_sweep_within_six_seconds() {
        unimplemented!(
            "WS-23 acceptance: needs the WS-57 synthetic-window harness to unhook \
             at runtime, open a window and assert it appears within 6 s"
        );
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
            off_screen: false,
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
