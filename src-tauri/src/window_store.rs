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
use std::sync::mpsc::{Receiver, SyncSender};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager};

use crate::windows_list::WindowInfo;

/// Takes a lock, recovering from poison rather than dying with it.
///
/// Every mutex in this file guards a cache — the store's map, the MRU ledger,
/// the exe memory — and none of them has an invariant a panic mid-write could
/// break: the worst a poisoned map holds is one window's stale row, which the
/// next sweep replaces wholesale (WS-23). `unwrap()` here meant that one panic
/// anywhere disabled the window list for the rest of the session, silently,
/// because every caller of these helpers treats a failed lock as "nothing
/// changed". Recovering and saying so once is the honest trade.
fn lock<'a, T>(mutex: &'a Mutex<T>, what: &str) -> MutexGuard<'a, T> {
    mutex.lock().unwrap_or_else(|poisoned| {
        static SAID: AtomicBool = AtomicBool::new(false);
        if !SAID.swap(true, Ordering::Relaxed) {
            tracing::warn!(
                "flux: the window store's {what} lock was poisoned by a panic; recovering \
                 (the sweep re-reads the desktop every 5 s)"
            );
        }
        poisoned.into_inner()
    })
}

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

/// One reading of one window, injected so `apply_event` and `reread` can be
/// exercised against a scripted desktop rather than a real one. `Option` is the
/// WS-14–WS-20 filter's answer: `None` means "this is not a window Flux lists",
/// which is also what a window that has just been destroyed says.
type ReadWindow<'a> = dyn Fn(isize, &[[i32; 4]]) -> Option<WindowInfo> + 'a;

/// The sender, held bare (PA-19).
///
/// `SyncSender<T>` is itself `Sync` for `T: Send`, so every hooked thread's
/// callback can `try_send` through one `&'static` with no lock at all — which
/// matters, because a mutex is precisely the thing the callback is forbidden to
/// block on. The `Receiver` is *not* `Sync` and does not need to be: it is
/// handed to the pump thread once, at spawn, and lives there.
static EVENT_TX: OnceLock<SyncSender<EventPair>> = OnceLock::new();

/// Posts one event to the pump, or drops it. Never blocks and never allocates
/// past the send itself — see `EVENT_QUEUE`. Silent before `start`, which is
/// the window in which no hook is installed anyway.
fn post_event(event: u32, hwnd: isize) {
    if let Some(tx) = EVENT_TX.get() {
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
    insert_mru(&mut lock(mru(), "MRU"), hwnd, stamp);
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
    stamp(&lock(mru(), "MRU"), windows);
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
    insert_exe(&mut lock(exe_memory(), "exe memory"), hwnd, exe);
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
    lock(exe_memory(), "exe memory").get(&hwnd).cloned()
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

    /// The window the store holds under `hwnd`, borrowed.
    ///
    /// Borrowed rather than cloned, and one entry rather than the whole map:
    /// `reread` used to take a full `snapshot()` — a clone of every `WindowInfo`
    /// on the desktop, icons included — to answer "did this one window change?",
    /// ten times a second for the duration of a drag.
    pub fn get(&self, hwnd: isize) -> Option<&WindowInfo> {
        self.by_hwnd.get(&hwnd)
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
                next.row.icon = held.icon.clone();
            }
        }
    }

    /// Held windows that have an executable but no icon yet, as `(hwnd, exe)`.
    ///
    /// The store never extracts an icon itself: `icon_for` reaches the disk, and
    /// this map is on the event path of every window on the desktop. The pump
    /// asks for this list, does the extraction with no lock held, and hands the
    /// answers back through `set_icon`.
    pub fn iconless(&self) -> Vec<(isize, String)> {
        self.by_hwnd
            .values()
            .filter(|w| w.icon.is_none() && !w.exe.is_empty())
            .map(|w| (w.hwnd, w.exe.clone()))
            .collect()
    }

    /// Files an icon extracted outside the lock. False when the window has gone
    /// in the meantime, or already has one, which is not a change.
    pub fn set_icon(&mut self, hwnd: isize, icon: String) -> bool {
        match self.by_hwnd.get_mut(&hwnd) {
            Some(window) if window.icon.is_none() => {
                window.row.icon = Some(icon);
                true
            }
            _ => false,
        }
    }
}

fn store() -> &'static Mutex<Store> {
    static STORE: OnceLock<Mutex<Store>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(Store::new()))
}

/// The one way anything in this file takes the store's lock — see `lock`.
fn held_store() -> MutexGuard<'static, Store> {
    lock(store(), "window")
}

/// The store's current view, or `None` before the first sweep has landed.
pub fn snapshot() -> Option<Vec<WindowInfo>> {
    let held = held_store();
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
    // The channel is made here so the `Receiver` can be moved into the pump
    // rather than parked behind a lock the hook callback would have to respect.
    let (tx, rx) = std::sync::mpsc::sync_channel(EVENT_QUEUE);
    let _ = EVENT_TX.set(tx);
    spawn_hook_thread();
    spawn_pump_thread(app.clone(), rx);
}

fn spawn_pump_thread(app: AppHandle, rx: Receiver<EventPair>) {
    std::thread::spawn(move || {
        let mut coalescer = Coalescer::new(COALESCE_MS);
        let mut locations = LocationCoalescer::new();
        // Swept immediately: the store is what `list_windows` answers from, and
        // SI-6 wants the pool warm before the first hotkey rather than
        // enumerated on the first keystroke.
        let mut last_sweep = 0u64;
        // Contained like every tick below; a first sweep that fails is made up
        // by the one `last_sweep = 0` makes due straight away.
        if std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| sweep(&app))).is_err() {
            tracing::error!("flux: the window store's first sweep panicked");
        }
        let mut failures = 0u32;
        loop {
            // One tick, with a panic in it contained. This thread is the only
            // thing that keeps the window list current and nothing restarts
            // it, so a panic used to freeze the list for the rest of the
            // session; the reads below call into the shell and into icon
            // extraction, neither of which Flux controls. A tick that fails is
            // dropped and the next sweep puts the store right.
            let tick = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                pump_tick(&app, &rx, &mut coalescer, &mut locations, &mut last_sweep)
            }));
            match tick {
                Ok(true) => failures = 0,
                Ok(false) => return,
                Err(_) => {
                    failures += 1;
                    tracing::error!("flux: the window store skipped a tick after a panic");
                    // The panic hook writes a crash file each time, so one that
                    // repeats is slowed right down rather than left to fill the
                    // folder twenty times a second.
                    let pause = if failures < 5 { 1 } else { 60 };
                    std::thread::sleep(Duration::from_secs(pause));
                }
            }
        }
    });
}

/// One turn of the pump. `false` when the event channel has gone for good.
fn pump_tick(
    app: &AppHandle,
    rx: &Receiver<EventPair>,
    coalescer: &mut Coalescer,
    locations: &mut LocationCoalescer,
    last_sweep: &mut u64,
) -> bool {
    {
        {
            // The tick is a *ceiling*, not a heartbeat: an event that arrives
            // 1 ms after the last drain wakes the pump at once rather than
            // waiting out the rest of a flat 50 ms sleep, and an idle desktop
            // still comes round often enough for the sweep below.
            let first = match rx.recv_timeout(Duration::from_millis(COALESCE_MS / 2)) {
                Ok(event) => Some(event),
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => None,
                // The sender is a `&'static` that outlives the process, so this
                // is unreachable in practice; ending the thread is still the
                // only sane answer to a channel that can never speak again.
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return false,
            };
            let now = now_ms();
            // Asked once per tick and used twice. The sweep cadence below needs
            // the answer on every tick whether or not anything is emitted, so
            // there is no version of this loop that asks less often than that —
            // and asking a second time for the emission gate would walk every
            // Flux window twice on the ticks that do emit.
            let watching = anyone_watching(app);

            if drain_events(app, rx, first, locations, now) {
                coalescer.mark();
            }

            if sweep_due(*last_sweep, now, watching) {
                *last_sweep = now;
                // Hooks are lossy — a callback that is too slow is silently
                // dropped, and a process started before Flux under another
                // desktop is never seen at all — so the sweep is the
                // correctness backstop rather than an optimisation (WS-23).
                if sweep(app) {
                    coalescer.mark();
                }
            }

            // WS-22: nothing is emitted while nobody is listening. A window
            // that became visible part-way through this tick is not read here
            // — the answer is the one taken at the top — and it does not lose
            // the emission: `mark` outlives the tick that set it, so the next
            // one, at most `COALESCE_MS / 2` later, emits with the fresh answer.
            if watching && coalescer.take(now) {
                emit(app);
            }
        }
    }
    true
}

/// Applies every event waiting in the queue, one window each. Returns whether
/// anything actually changed — an event about a window that fails the filter,
/// or a rect change inside its window's 100 ms limit, changes nothing and must
/// not buy an emission.
fn drain_events(
    app: &AppHandle,
    rx: &Receiver<EventPair>,
    first: Option<EventPair>,
    locations: &mut LocationCoalescer,
    now: u64,
) -> bool {
    let mut pending: Vec<EventPair> = first.into_iter().collect();
    while let Ok(event) = rx.try_recv() {
        pending.push(event);
    }
    if pending.is_empty() {
        return false;
    }

    // COM for the AUMID and virtual-desktop queries each read makes, taken once
    // for the whole batch rather than per window.
    let _com = crate::actions::ComGuard::new();
    let screens = crate::windows_list::monitor_rects();
    let desktops = crate::windows_list::virtual_desktop_manager();
    // One reading of one window, and deliberately no icon: `icon_for` reaches
    // the disk, and this runs with the store's mutex held. `fill_new_icons`
    // below does that part with no lock at all.
    let read = |hwnd: isize, screens: &[[i32; 4]]| {
        crate::windows_list::window_for(hwnd, screens, desktops.as_ref())
    };

    let mut changed = false;
    {
        let mut held = held_store();
        for (event, hwnd) in pending {
            changed |= apply_event(&read, &mut held, event, hwnd, locations, now, &screens);
        }
    }
    // A first-extracted icon is something the frontend renders differently, so
    // it counts as a change in its own right (that is the whole of item 3).
    changed | fill_new_icons(app)
}

/// Extracts the icon of anything the batch introduced, with no lock held.
///
/// `icon_for` opens the executable and writes a PNG. Doing that under the
/// store's mutex put a disk round-trip on the path of every window event on the
/// desktop, so the store is asked what it is missing, the work happens here, and
/// the answers are filed in a second, short lock.
fn fill_new_icons(app: &AppHandle) -> bool {
    let wanted = held_store().iconless();
    if wanted.is_empty() {
        return false;
    }
    let extracted: Vec<(isize, String)> = wanted
        .into_iter()
        .filter_map(|(hwnd, exe)| Some((hwnd, crate::windows_list::icon_for(&exe, app)?)))
        .collect();
    if extracted.is_empty() {
        return false;
    }
    let mut held = held_store();
    extracted.into_iter().fold(false, |changed, (hwnd, icon)| {
        changed | held.set_icon(hwnd, icon)
    })
}

/// One event, applied to a store the caller has already locked.
///
/// `read` is the only thing this needs from Windows, and it is injected:
/// production hands it `windows_list::window_for`, and a test scripts a
/// map. Without that every branch below — a rect change for a window the store
/// does not hold, a foreground event for a window it has never seen, a window
/// that cloaks itself off the list — needed a real desktop and an `AppHandle`
/// to reach at all, and none of them were covered.
fn apply_event(
    read: &ReadWindow<'_>,
    held: &mut Store,
    event: u32,
    hwnd: isize,
    locations: &mut LocationCoalescer,
    now: u64,
    screens: &[[i32; 4]],
) -> bool {
    match event {
        // A rect change is held to one read per window per 100 ms, so dragging
        // costs ten single-window reads a second rather than one per event.
        EVENT_OBJECT_LOCATIONCHANGE => {
            if !held.contains(hwnd) || !locations.accept(hwnd, now, COALESCE_MS) {
                return false;
            }
            reread(read, held, hwnd, screens)
        }
        EVENT_OBJECT_DESTROY | EVENT_OBJECT_HIDE => held.remove(hwnd),
        EVENT_SYSTEM_FOREGROUND => {
            insert_mru(&mut lock(mru(), "MRU"), hwnd, now);
            // A window Flux has never seen focused is one the hooks may have
            // missed being created, so it is read in rather than ignored.
            if held.promote(hwnd, now) {
                true
            } else {
                reread(read, held, hwnd, screens)
            }
        }
        // Create, show, uncloak, cloak, name change, minimize start and end all
        // mean the same thing to a store that reads one window: look again. The
        // filter decides whether the answer is "keep it" or "drop it", which is
        // what makes WS-12's cloaked split and WS-16's denylist apply to the
        // event path and the sweep alike.
        _ => reread(read, held, hwnd, screens),
    }
}

/// Reads one window and files the answer. Dropping it is a change too: that is
/// how a window that cloaks itself onto this desktop leaves the list.
fn reread(read: &ReadWindow<'_>, held: &mut Store, hwnd: isize, screens: &[[i32; 4]]) -> bool {
    match read(hwnd, screens) {
        None => held.remove(hwnd),
        Some(mut window) => {
            held.carry_over(&mut window);
            // One borrow of one entry. This used to clone every `WindowInfo` the
            // store held — icons and all — and scan the clone, ten times a
            // second for the length of a drag, to answer a question about one
            // window.
            let changed = held
                .get(hwnd)
                .is_none_or(|existing| !same_row(existing, &window));
            held.upsert(window);
            changed
        }
    }
}

/// Whether a re-read says anything the frontend would render differently.
///
/// `z_order` and `last_focused_at` are the store's own and a re-read never
/// carries them, which is why they sit outside `Row`; everything inside it is
/// what a row draws. Comparing the whole of it makes this a derive rather than a
/// list somebody has to remember to extend — the list it replaces had left
/// `icon` out, so a window whose icon had just been extracted was never
/// announced and kept drawing its letter placeholder until something else about
/// it changed.
fn same_row(a: &WindowInfo, b: &WindowInfo) -> bool {
    a.row == b.row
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
    let mut held = held_store();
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
///
/// Asked twenty times a second by the pump, so it must not go through Tauri:
/// off the main thread, `is_visible` and `hwnd` each post a message to the main
/// thread and wait for the answer. With seven windows that was about 140
/// round-trips a second for the life of the process, every one of them a wake
/// of the event loop, and it was most of Flux's idle CPU. The handles are
/// fetched every few seconds instead, and visibility is read from Windows
/// directly, which takes no message and no lock.
fn anyone_watching(app: &AppHandle) -> bool {
    /// How stale the handle list may be. A window opened since the last fetch
    /// is not counted until the next one; the overlay's own handle is there
    /// from the first fetch, so a showing is seen on the very next tick.
    const HANDLES_FOR: Duration = Duration::from_secs(5);
    static HANDLES: Mutex<Option<(std::time::Instant, Vec<isize>)>> = Mutex::new(None);

    let handles = {
        let mut held = HANDLES.lock().unwrap_or_else(|e| e.into_inner());
        let stale = held
            .as_ref()
            .is_none_or(|(at, _)| at.elapsed() >= HANDLES_FOR);
        if stale {
            let fresh = app
                .webview_windows()
                .values()
                .filter_map(|w| w.hwnd().ok().map(|hwnd| hwnd.0 as isize))
                .collect();
            *held = Some((std::time::Instant::now(), fresh));
        }
        held.as_ref()
            .map(|(_, list)| list.clone())
            .unwrap_or_default()
    };
    handles.into_iter().any(is_window_visible)
}

/// `IsWindowVisible` for a raw handle. A handle that has since been destroyed
/// answers false.
#[cfg(windows)]
fn is_window_visible(hwnd: isize) -> bool {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::IsWindowVisible;
    // SAFETY: takes a handle by value and reads its state; a dead or foreign
    // handle is answered, not dereferenced.
    unsafe { IsWindowVisible(HWND(hwnd as _)) }.as_bool()
}

#[cfg(not(windows))]
fn is_window_visible(_hwnd: isize) -> bool {
    false
}

/// Hands the store's current view to whoever is watching. No enumeration: that
/// is the whole point of the store (WS-21) and of the measurement in `Store`'s
/// own doc comment.
fn emit(app: &AppHandle) {
    let windows = held_store().snapshot();
    if let Err(e) = app.emit(WINDOWS_CHANGED_EVENT, windows) {
        tracing::warn!("flux: could not emit {WINDOWS_CHANGED_EVENT}: {e}");
    }
}

// --- the hook thread --------------------------------------------------------

use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
use windows::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, GetMessageW, PostThreadMessageW, TranslateMessage, CHILDID_SELF,
    EVENT_OBJECT_CLOAKED, EVENT_OBJECT_CREATE, EVENT_OBJECT_DESTROY, EVENT_OBJECT_HIDE,
    EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_NAMECHANGE, EVENT_OBJECT_UNCLOAKED,
    EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_MINIMIZEEND, EVENT_SYSTEM_MINIMIZESTART, MSG,
    OBJID_WINDOW, WINEVENT_OUTOFCONTEXT, WINEVENT_SKIPOWNPROCESS, WM_QUIT,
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

/// The installed hooks, unhooked when the pump thread's loop ends.
///
/// `SetWinEventHook` leaves an entry in a system-wide table that outlives the
/// thread that installed it, so a hook set that is never removed is a set that
/// keeps being delivered to a message queue nobody is draining. It is not
/// merely tidiness: `UnhookWinEvent` is documented as the caller's
/// responsibility, and the guard is what makes it happen on the panic path as
/// well as the ordinary one.
struct HookSet(Vec<HWINEVENTHOOK>);

impl Drop for HookSet {
    fn drop(&mut self) {
        for hook in self.0.drain(..) {
            // SAFETY: each handle came from a `SetWinEventHook` on this thread
            // and is unhooked exactly once — `drain` is what guarantees the
            // "exactly once", which is the only precondition the call has.
            // Unhooking from the installing thread is what the docs require.
            if !unsafe { UnhookWinEvent(hook) }.as_bool() {
                tracing::warn!("flux: a WinEvent hook could not be removed");
            }
        }
    }
}

/// The hook thread's id, so `shutdown` can post `WM_QUIT` to its message queue.
/// `None` until the thread has installed its hooks and is about to pump.
static HOOK_THREAD: OnceLock<u32> = OnceLock::new();

/// Ends the hook thread and removes its hooks (the `clipboard::shutdown`
/// pattern, called from `lib.rs`'s `RunEvent::Exit`).
///
/// `PostThreadMessageW(WM_QUIT)` is the only way to end a `GetMessageW` loop
/// from another thread; the `HookSet` guard on the pump's stack then unhooks on
/// the way out. Best-effort by construction — the thread may already be gone,
/// which is not a failure — but leaving the hooks installed while the process
/// tears down is how a shutdown ends in a callback into unloaded code.
pub fn shutdown() {
    let Some(&thread) = HOOK_THREAD.get() else {
        return;
    };
    // SAFETY: posting to a thread id that has already exited returns an error
    // rather than faulting, which is the ordinary race here and is ignored.
    let posted = unsafe { PostThreadMessageW(thread, WM_QUIT, WPARAM(0), LPARAM(0)) };
    if let Err(e) = posted {
        tracing::warn!("flux: could not stop the WinEvent hook thread: {e}");
    }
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
        // From here on the hooks come off however this thread ends.
        let _installed = HookSet(hooks);

        // SAFETY: reads this thread's own id; no preconditions.
        let _ = HOOK_THREAD.set(unsafe { GetCurrentThreadId() });

        // The pump. An out-of-context WinEventProc is delivered by the message
        // loop of the installing thread; without one the hooks never fire.
        let mut msg = MSG::default();
        // SAFETY: `GetMessageW` blocks this dedicated thread until a message
        // arrives and returns 0 on WM_QUIT, which `shutdown` posts on the way
        // out — that is what lets `_installed` above run its `Drop`.
        unsafe {
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
    });
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::windows_list::Row;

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
        renamed.row.title = "renamed".into();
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
        held.row.icon = Some("data:image/png;base64,x".into());
        store.replace_all(vec![held]);

        let mut fresh = window(0xa);
        fresh.row.title = "new title".into();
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

        // What this design pays, measured through the path a drag actually
        // takes rather than through `window_for` alone: `apply_event` is where
        // the store lookup, the `same_row` comparison and the upsert live, and
        // it is those, not the read, that the review's item 1 was about.
        let screens = crate::windows_list::monitor_rects();
        let desktops = crate::windows_list::virtual_desktop_manager();
        let read = |hwnd: isize, screens: &[[i32; 4]]| {
            crate::windows_list::window_for(hwnd, screens, desktops.as_ref())
        };
        let live = crate::windows_list::active_windows().unwrap();
        let hwnd = live[0].hwnd;
        let mut held = Store::new();
        held.replace_all(live);
        let mut single_total = std::time::Duration::ZERO;
        let mut worst = std::time::Duration::ZERO;
        for pass in 0..passes {
            // A fresh coalescer per pass: the rate limit is what production's
            // 100 ms boundary already enforces, and what is being timed here is
            // the work one accepted rect change costs.
            let mut locations = LocationCoalescer::new();
            let started = Instant::now();
            apply_event(
                &read,
                &mut held,
                EVENT_OBJECT_LOCATIONCHANGE,
                hwnd,
                &mut locations,
                pass as u64 * COALESCE_MS,
                &screens,
            );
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

    /// WS-58 and WS-23's desktop-facing rows, gated on `FLUX_INTEGRATION=1`.
    ///
    /// A module of their own so one CI job can select every row in the crate
    /// with `cargo test integration::` and an ordinary `cargo test` selects
    /// none of them by accident.
    pub(crate) mod integration {
        use super::*;

        /// WS-23's acceptance, verbatim: the hooks are removed at runtime, a window
        /// is opened, and it appears within 6 s because the sweep is the
        /// correctness backstop rather than an optimisation.
        ///
        /// In this file rather than in `tests/windows_integration.rs` because
        /// unhooking at runtime is something only the module that installed the
        /// hooks can do: `shutdown` posts `WM_QUIT` to a thread id no other crate
        /// can see, and `EVENT_TX` is what makes "the hooks are really gone"
        /// observable rather than assumed.
        ///
        /// Gated on `FLUX_INTEGRATION=1` like the rest of WS-58: it needs an
        /// interactive desktop and it takes over two process-wide `OnceLock`s, so
        /// it runs in its own CI job and never in an ordinary `cargo test`.
        #[test]
        fn hook_loss_is_recovered_by_the_sweep_within_six_seconds() {
            if !integration_gate() {
                return;
            }
            let (tx, rx) = std::sync::mpsc::sync_channel(EVENT_QUEUE);
            EVENT_TX
                .set(tx)
                .expect("nothing else in this process has started the store");
            spawn_hook_thread();
            let installed = Instant::now();
            while HOOK_THREAD.get().is_none() {
                assert!(
                    installed.elapsed() < Duration::from_secs(5),
                    "the hook thread never installed its hooks"
                );
                std::thread::sleep(Duration::from_millis(20));
            }

            let mut harness = Harness::start();
            let hooked = harness.spawn(&unique("hookloss-before"), "");
            assert!(
                saw(&rx, hooked, Duration::from_secs(5)),
                "with the hooks installed, a new window is announced by an event"
            );

            // The loss. `shutdown` ends the hook thread's pump, and the `HookSet`
            // guard on its stack is what removes the hooks on the way out.
            shutdown();
            std::thread::sleep(Duration::from_millis(500));
            while rx.try_recv().is_ok() {}

            let opened = Instant::now();
            // `spawn` rather than `create`: waiting for the window to be listed is
            // the very thing the sweep below has to do, and doing it here first
            // would make the assertion true before it was tested.
            let lost = harness.spawn(&unique("hookloss-after"), "");
            assert!(
                !saw(&rx, lost, Duration::from_millis(750)),
                "the hooks are gone; nothing may still be arriving through them"
            );

            // The backstop. A `Store` filled from a full `EnumWindows` pass on the
            // overlay-visible cadence is exactly what the pump does once
            // `sweep_due` says so, minus the icons and the emission.
            let mut held = Store::new();
            let mut last_sweep = 0u64;
            let mut recovered = false;
            while opened.elapsed() < Duration::from_secs(6) {
                let now = opened.elapsed().as_millis() as u64;
                if sweep_due(last_sweep, now, true) || last_sweep == 0 {
                    last_sweep = now.max(1);
                    if let Ok(windows) = crate::windows_list::active_windows() {
                        held.replace_all(windows);
                    }
                    if held.contains(lost) {
                        recovered = true;
                        break;
                    }
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            assert!(
                recovered,
                "WS-23: the sweep recovers a window the hooks missed within 6 s \
                 (took {:?})",
                opened.elapsed()
            );
        }

        /// Whether any event naming `hwnd` reaches the pump's queue inside
        /// `budget`. Returns as soon as one does, and otherwise waits the budget
        /// out — which is what makes the negative assertion above mean something.
        fn saw(rx: &Receiver<EventPair>, hwnd: isize, budget: Duration) -> bool {
            let deadline = Instant::now() + budget;
            while Instant::now() < deadline {
                if let Ok((_, seen)) = rx.recv_timeout(Duration::from_millis(50)) {
                    if seen == hwnd {
                        return true;
                    }
                }
            }
            false
        }
    }

    /// Undoing what a live row put on the screen.
    ///
    /// Shared with `settings_index` and `shellverbs`, whose desktop rows open
    /// real windows they do not own: a Control Panel applet, an Explorer
    /// window, a terminal. A test that leaves those behind has changed the
    /// machine it ran on, so each takes a `visible()` reading first and calls
    /// `close_new` when it is done.
    #[cfg(windows)]
    pub(crate) mod live_windows {
        use std::collections::HashSet;
        use std::ffi::c_void;
        use windows::core::BOOL;
        use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
        use windows::Win32::UI::WindowsAndMessaging::{
            EnumWindows, GetWindowTextLengthW, IsWindowVisible, SendMessageTimeoutW,
            SMTO_ABORTIFHUNG, WM_CLOSE,
        };

        unsafe extern "system" fn push(hwnd: HWND, lparam: LPARAM) -> BOOL {
            // SAFETY: `lparam` is the Vec this enumeration was started with.
            let out = unsafe { &mut *(lparam.0 as *mut Vec<isize>) };
            // SAFETY: `hwnd` came straight from EnumWindows.
            unsafe {
                if IsWindowVisible(hwnd).as_bool() && GetWindowTextLengthW(hwnd) > 0 {
                    out.push(hwnd.0 as isize);
                }
            }
            true.into()
        }

        /// The visible, titled top-level windows, as raw handles.
        pub(crate) fn visible() -> HashSet<isize> {
            let mut out: Vec<isize> = Vec::new();
            // SAFETY: the callback only writes through the pointer given here,
            // which outlives the call.
            let _ = unsafe { EnumWindows(Some(push), LPARAM((&raw mut out) as isize)) };
            out.into_iter().collect()
        }

        /// Asks every window that was not in `before` to close.
        ///
        /// `WM_CLOSE` rather than terminating the process: these windows belong
        /// to someone else, and one that declines to close is not a test's to
        /// force. `SMTO_ABORTIFHUNG` is what keeps a wedged applet from hanging
        /// the run.
        pub(crate) fn close_new(before: &HashSet<isize>) {
            for hwnd in visible() {
                if before.contains(&hwnd) {
                    continue;
                }
                // SAFETY: a handle `EnumWindows` produced a moment ago; a
                // window that has since gone makes this a no-op.
                unsafe {
                    SendMessageTimeoutW(
                        HWND(hwnd as *mut c_void),
                        WM_CLOSE,
                        WPARAM(0),
                        LPARAM(0),
                        SMTO_ABORTIFHUNG,
                        3_000,
                        None,
                    );
                }
            }
        }
    }

    /// WS-58's gate. Shared with the rows in `windows_list` and
    /// `window_focus`, so there is one spelling of "this needs a desktop".
    pub(crate) fn integration_gate() -> bool {
        if std::env::var("FLUX_INTEGRATION").as_deref() == Ok("1") {
            return true;
        }
        println!(
            "skipped: WS-23's acceptance needs an interactive desktop; set FLUX_INTEGRATION=1"
        );
        false
    }

    /// How long a harness window is given to reach `active_windows`. Generous
    /// against a loaded CI runner and still far under a test timeout.
    pub(crate) const APPEAR_MS: u64 = 5_000;

    /// The one waiting shape the integration rows use: try, sleep, try again,
    /// up to a deadline. Written once so no row invents its own timing.
    pub(crate) fn poll<T>(budget_ms: u64, mut attempt: impl FnMut() -> Option<T>) -> Option<T> {
        let deadline = Instant::now() + Duration::from_millis(budget_ms);
        loop {
            if let Some(found) = attempt() {
                return Some(found);
            }
            if Instant::now() >= deadline {
                return None;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    /// A title nothing else on the runner's desktop can be holding.
    pub(crate) fn unique(what: &str) -> String {
        format!("flux-{what}-{}", std::process::id())
    }

    /// One reading of the real desktop.
    pub(crate) fn listed() -> Vec<WindowInfo> {
        crate::windows_list::active_windows().expect("the desktop enumerates")
    }

    pub(crate) fn find(hwnd: isize) -> Option<WindowInfo> {
        listed().into_iter().find(|w| w.hwnd == hwnd)
    }

    /// The WS-57 harness, and the whole of the protocol its header documents.
    ///
    /// `CARGO_BIN_EXE_*` is only defined for tests under `tests/`, and the
    /// integration rows are in-module because the modules they exercise are not
    /// `pub` on the library. So the binary is found beside the test binary
    /// itself — `target/<profile>/deps/` is where a unit-test executable lives,
    /// and its parent is where `cargo build --bin flux-testwin` puts it.
    pub(crate) struct Harness {
        child: std::process::Child,
        stdin: std::process::ChildStdin,
        lines: std::sync::mpsc::Receiver<String>,
    }

    /// How long a harness command may take to answer before the row gives up.
    /// Far longer than any of them takes and far shorter than the CI job's own
    /// timeout: a harness whose message pump has stopped answers nothing ever,
    /// and a blocking read of its stdout would hang the job until the runner
    /// killed it with no output saying which command it died on.
    const COMMAND_MS: u64 = 10_000;

    impl Harness {
        pub(crate) fn start() -> Self {
            let exe = std::env::current_exe()
                .ok()
                .and_then(|p| Some(p.parent()?.parent()?.join("flux-testwin.exe")))
                .expect("a test binary has a path");
            // Built here, not merely checked for: `cargo test` never rebuilds
            // a plain binary, so an existence check lets a stale harness run
            // the rows and pass against yesterday's code.
            let built = std::process::Command::new(env!("CARGO"))
                .args(["build", "--bin", "flux-testwin", "--quiet"])
                .current_dir(env!("CARGO_MANIFEST_DIR"))
                .status()
                .expect("cargo runs");
            assert!(built.success(), "WS-57's harness failed to build");
            assert!(
                exe.exists(),
                "WS-57's harness did not land where the rows look ({})",
                exe.display()
            );
            let mut child = std::process::Command::new(exe)
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .spawn()
                .expect("the harness starts");
            let stdin = child.stdin.take().expect("a piped stdin");
            let stdout = child.stdout.take().expect("a piped stdout");
            // Read on a thread of its own so `command` below can wait with a
            // deadline. `read_line` has none, and the whole point of a harness
            // that opens real windows is that a real window can stop pumping.
            let (tx, lines) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                use std::io::BufRead;
                for line in std::io::BufReader::new(stdout).lines() {
                    let Ok(line) = line else { break };
                    if tx.send(line).is_err() {
                        break;
                    }
                }
            });
            Self {
                child,
                stdin,
                lines,
            }
        }

        /// Sends one command and returns the line it answers with. A `note` is
        /// the harness talking about itself and is not an answer.
        ///
        /// Panics rather than blocking when nothing comes back inside
        /// `COMMAND_MS`, naming the command that stalled: a wedged harness is a
        /// failure with a cause, not a job that runs until the runner's clock
        /// runs out.
        pub(crate) fn command(&mut self, line: &str) -> String {
            use std::io::Write;
            use std::sync::mpsc::RecvTimeoutError;
            writeln!(self.stdin, "{line}").expect("the harness is listening");
            self.stdin.flush().expect("the harness is listening");
            let answer = match self.lines.recv_timeout(Duration::from_millis(COMMAND_MS)) {
                Ok(answer) => answer,
                Err(RecvTimeoutError::Timeout) => {
                    panic!("the harness did not answer `{line}` within {COMMAND_MS} ms")
                }
                Err(RecvTimeoutError::Disconnected) => {
                    panic!("the harness died answering `{line}`")
                }
            };
            let answer = answer.trim().to_string();
            assert!(!answer.starts_with("error "), "`{line}` -> {answer}");
            answer
        }

        /// Creates a window and returns its hwnd, once it is one
        /// `active_windows` can see. Both halves matter: a handle that never
        /// reaches the list is a harness fault, not a store fault, and every
        /// row would otherwise misreport it as one.
        pub(crate) fn create(&mut self, title: &str, flags: &str) -> isize {
            let hwnd = self.spawn(title, flags);
            poll(APPEAR_MS, || find(hwnd)).unwrap_or_else(|| {
                panic!("the harness window `{title}` never reached active_windows")
            });
            hwnd
        }

        /// `create` without the wait, for a window the filter is expected to
        /// drop — a tool window never arrives, and waiting for it is waiting
        /// out the whole budget to learn what the assertion already says.
        pub(crate) fn spawn(&mut self, title: &str, flags: &str) -> isize {
            let answer = self.command(&format!("create {title} {flags}"));
            answer
                .strip_prefix("hwnd ")
                .and_then(|n| n.parse().ok())
                .unwrap_or_else(|| panic!("create {title} answered `{answer}`"))
        }
    }

    impl Drop for Harness {
        fn drop(&mut self) {
            use std::io::Write;
            let _ = writeln!(self.stdin, "exit");
            let _ = self.stdin.flush();
            std::thread::sleep(Duration::from_millis(200));
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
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

    // —- `apply_event`, over a scripted desktop ——————————————-
    //
    // `apply_event` used to take an `&AppHandle` and lock the store itself, so
    // every branch of it needed a running Tauri app and a real desktop, and none
    // of them were covered. The reader is injected now, which is all it took.

    /// A desktop the test writes: hwnd -> what a read of it answers.
    fn desk(entries: &[(isize, Option<WindowInfo>)]) -> HashMap<isize, Option<WindowInfo>> {
        entries.iter().cloned().collect()
    }

    fn reader(
        map: &HashMap<isize, Option<WindowInfo>>,
    ) -> impl Fn(isize, &[[i32; 4]]) -> Option<WindowInfo> + '_ {
        move |hwnd, _screens| map.get(&hwnd).cloned().flatten()
    }

    fn titled(hwnd: isize, title: &str) -> WindowInfo {
        let mut w = window(hwnd);
        w.row.title = title.to_string();
        w
    }

    /// A rect change for a window the store does not hold is not a change: the
    /// hooks fire for every window on the desktop, including the ones the
    /// WS-14—WS-20 filter dropped, and reading each of those on every drag
    /// frame is the cost the store exists to avoid.
    #[test]
    fn a_rect_change_for_an_unheld_window_reads_nothing_and_changes_nothing() {
        let map = desk(&[(0xa, Some(titled(0xa, "held")))]);
        let mut held = Store::new();
        let mut locations = LocationCoalescer::new();

        let changed = apply_event(
            &reader(&map),
            &mut held,
            EVENT_OBJECT_LOCATIONCHANGE,
            0xa,
            &mut locations,
            0,
            &[],
        );
        assert!(
            !changed,
            "the store does not hold it, so there is nothing to update"
        );
        assert!(
            held.is_empty(),
            "and a rect change is not how a window joins the list"
        );
    }

    /// The same event for a window the store *does* hold, three times: the
    /// middle one is inside the per-window rate limit (WS-22).
    #[test]
    fn a_rect_change_for_a_held_window_is_applied_once_per_interval() {
        let mut moved = titled(0xa, "held");
        moved.row.rect = [10, 10, 800, 600];
        let map = desk(&[(0xa, Some(moved))]);
        let mut held = Store::new();
        held.replace_all(vec![titled(0xa, "held")]);
        let mut locations = LocationCoalescer::new();
        let read = reader(&map);

        assert!(apply_event(
            &read,
            &mut held,
            EVENT_OBJECT_LOCATIONCHANGE,
            0xa,
            &mut locations,
            0,
            &[]
        ));
        assert_eq!(held.get(0xa).unwrap().rect, [10, 10, 800, 600]);
        assert!(
            !apply_event(
                &read,
                &mut held,
                EVENT_OBJECT_LOCATIONCHANGE,
                0xa,
                &mut locations,
                50,
                &[]
            ),
            "inside the same 100 ms window"
        );
        assert!(
            !apply_event(
                &read,
                &mut held,
                EVENT_OBJECT_LOCATIONCHANGE,
                0xa,
                &mut locations,
                100,
                &[]
            ),
            "accepted, but the window has not moved since, so nothing is announced"
        );
    }

    /// A foreground event for a window the store has never seen is read in
    /// rather than ignored: the hooks may simply have missed it being created.
    #[test]
    fn a_foreground_event_for_an_unknown_window_reads_it_in() {
        let map = desk(&[(0xb, Some(titled(0xb, "new")))]);
        let mut held = Store::new();
        held.replace_all(vec![titled(0xa, "old")]);
        let mut locations = LocationCoalescer::new();

        assert!(apply_event(
            &reader(&map),
            &mut held,
            EVENT_SYSTEM_FOREGROUND,
            0xb,
            &mut locations,
            4_200,
            &[],
        ));
        assert_eq!(held.get(0xb).unwrap().title, "new");
    }

    /// And a foreground event for a window it *does* hold promotes rather than
    /// re-reading — there is nothing to ask Windows for.
    #[test]
    fn a_foreground_event_for_a_held_window_promotes_it() {
        let map = desk(&[]); // nothing is readable, so a read would answer None
        let mut held = Store::new();
        held.replace_all(vec![titled(0xa, "a"), titled(0xb, "b")]);
        let mut locations = LocationCoalescer::new();

        assert!(apply_event(
            &reader(&map),
            &mut held,
            EVENT_SYSTEM_FOREGROUND,
            0xb,
            &mut locations,
            4_200,
            &[],
        ));
        let snapshot = held.snapshot();
        assert_eq!(
            snapshot[0].hwnd, 0xb,
            "promoted, not dropped by an empty read"
        );
        assert_eq!(snapshot[0].last_focused_at, 4_200);
    }

    /// WS-12: a window that cloaks itself onto this desktop stops surviving the
    /// filter, so the read answers `None` — and dropping it is a change.
    #[test]
    fn a_window_that_cloaks_itself_off_the_list_leaves_it() {
        let map = desk(&[(0xa, None)]);
        let mut held = Store::new();
        held.replace_all(vec![titled(0xa, "gone"), titled(0xb, "stays")]);
        let mut locations = LocationCoalescer::new();
        let read = reader(&map);

        assert!(apply_event(
            &read,
            &mut held,
            EVENT_OBJECT_CLOAKED,
            0xa,
            &mut locations,
            0,
            &[]
        ));
        assert!(!held.contains(0xa));
        assert!(held.contains(0xb));
        assert!(
            !apply_event(
                &read,
                &mut held,
                EVENT_OBJECT_CLOAKED,
                0xa,
                &mut locations,
                0,
                &[]
            ),
            "dropping a window that has already gone is not a change"
        );
    }

    /// A name change emits; the same name a second time does not. This is what
    /// stops a self-renaming tab buying an emission ten times a second.
    #[test]
    fn a_name_change_emits_and_an_identical_re_read_does_not() {
        let mut held = Store::new();
        held.replace_all(vec![titled(0xa, "before")]);
        let mut locations = LocationCoalescer::new();
        let renamed = desk(&[(0xa, Some(titled(0xa, "after")))]);
        let read = reader(&renamed);

        assert!(apply_event(
            &read,
            &mut held,
            EVENT_OBJECT_NAMECHANGE,
            0xa,
            &mut locations,
            0,
            &[]
        ));
        assert_eq!(held.get(0xa).unwrap().title, "after");
        assert!(
            !apply_event(
                &read,
                &mut held,
                EVENT_OBJECT_NAMECHANGE,
                0xa,
                &mut locations,
                0,
                &[]
            ),
            "the same reading twice is not a change"
        );
    }

    /// The bug `Row` fixes: `same_row`'s hand-written field list left `icon`
    /// out, so the first extraction of a window's icon was never announced and
    /// the row drew its letter placeholder until something else changed.
    #[test]
    fn a_first_extracted_icon_is_a_change() {
        let plain = titled(0xa, "same");
        let mut with_icon = titled(0xa, "same");
        with_icon.row.icon = Some("data:image/png;base64,x".into());

        assert!(same_row(&plain, &plain.clone()));
        assert!(
            !same_row(&plain, &with_icon),
            "an icon is one of the things a row draws"
        );

        // And the two fields outside `Row` are still excluded: the store owns
        // them and a re-read never carries them.
        let mut stamped = titled(0xa, "same");
        stamped.last_focused_at = 4_200;
        stamped.z_order = 7;
        assert!(same_row(&plain, &stamped));
    }

    /// `Store::get` borrows one entry rather than cloning the whole map, which
    /// is what `reread` needed and what `snapshot()` was standing in for.
    #[test]
    fn the_store_answers_for_one_window_without_cloning_the_rest() {
        let mut store = Store::new();
        store.replace_all(vec![titled(0xa, "a"), titled(0xb, "b")]);
        assert_eq!(store.get(0xb).unwrap().title, "b");
        assert!(store.get(0xdead).is_none());
    }

    /// The icon pass the pump runs with no lock held: the store says what it is
    /// missing, and files what comes back exactly once.
    #[test]
    fn the_store_names_what_has_no_icon_yet_and_files_it_once() {
        let mut store = Store::new();
        let mut wanting = titled(0xa, "a");
        wanting.row.exe = "C:\\a.exe".into();
        let mut already = titled(0xb, "b");
        already.row.exe = "C:\\b.exe".into();
        already.row.icon = Some("data:image/png;base64,b".into());
        // No exe at all: a restricted window (SI-34), which has no icon to get.
        store.replace_all(vec![wanting, already, titled(0xc, "c")]);

        assert_eq!(store.iconless(), vec![(0xa, "C:\\a.exe".to_string())]);
        assert!(store.set_icon(0xa, "data:image/png;base64,a".into()));
        assert!(
            !store.set_icon(0xa, "data:image/png;base64,other".into()),
            "a window that already has one is not a change"
        );
        assert!(
            !store.set_icon(0xdead, "x".into()),
            "and neither is one that has gone"
        );
        assert!(store.iconless().is_empty());
    }

    fn window(hwnd: isize) -> WindowInfo {
        WindowInfo {
            row: Row {
                hwnd,
                pid: 1,
                ..Row::default()
            },
            ..WindowInfo::default()
        }
    }
}
