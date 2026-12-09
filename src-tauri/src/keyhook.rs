//! The trigger hook: `WH_KEYBOARD_LL`, a lock-free ring, and a worker that
//! does all the thinking (section 04, SN-5 to SN-8; section 01, PA-19).
//!
//! av-exempt: PA-19 forbids `WH_KEYBOARD_LL` everywhere in Flux **except**
//! here. This is the one sanctioned low-level keyboard hook in the product and
//! it exists because text expansion cannot be built without it. The conditions
//! PA-19 attaches, all of which this file keeps:
//!
//! - it is **not** how the global launcher hotkey works — that is
//!   `RegisterHotKey`, through `tauri-plugin-global-shortcut`, and it stays
//!   that way;
//! - it is **off until the user turns it on** (`snippets_expand_enabled`,
//!   default `false`, SN-8) and is not installed before then;
//! - the hook procedure buffers and returns and does nothing else (SN-5);
//! - the buffer is 64 UTF-16 code units, lives only in memory, and is never
//!   persisted, logged or transmitted (SN-6).
//!
//! There is a **second** sanctioned hook here, and PA-19 names it: a click-only
//! `WH_MOUSE_LL` whose procedure sets one atomic — SN-6's mouse reset, plus
//! SN-7's liveness stamp — and calls `CallNextHookEx`. It reads no coordinates,
//! no window and no button beyond "one went down", it is installed and removed
//! with the keyboard hook by the same SN-8 gate, and it is under the same
//! budget, which is why it does nothing else.
//!
//! # The procedure's budget, and what enforces it
//!
//! p99 ≤ 0.05 ms, hard ceiling 0.2 ms. Windows silently removes a hook that
//! exceeds `LowLevelHooksTimeout`, so "slow" here does not mean "laggy", it
//! means "gone". [`hook_proc`] therefore does three things — read four `u32`s
//! out of the `KBDLLHOOKSTRUCT`, push them into a fixed-size ring, signal a
//! semaphore — and every one of them is allocation-free, lock-free and
//! COM-free. `.github/workflows/ci.yml` greps this file's procedure for the
//! words that would mean otherwise (`Vec`, `String`, `Box`, `Mutex`, `lock`,
//! `format!`, `CoCreate`, `println`), and the markers it greps between are the
//! two comments below. **Do not put anything between them.**
//!
//! # Where the interpretation happens
//!
//! On the worker: keyboard-layout translation, the buffer state machine, the
//! reset conditions, trigger matching and the expansion itself. The matcher and
//! the buffer are pure functions over data and are tested as such; the parts
//! that cannot be — installing the hook, pumping messages — are behind
//! [`Installer`], so SN-8's "with the flag off, `SetWindowsHookExW` is never
//! called" is a test rather than a claim.

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::Mutex;

use crate::snippets::Snippet;

/// SN-6: the buffer, in UTF-16 code units.
pub const BUFFER_UNITS: usize = 64;

/// SN-6: no keystroke for this long and the buffer is empty again.
pub const IDLE_RESET_MS: u64 = 10_000;

/// SN-7: how often the watchdog asks whether the hook is still installed.
pub const WATCHDOG_INTERVAL_MS: u64 = 30_000;

/// SN-7: three reinstalls in one session and expansion gives up for the
/// session.
pub const MAX_REINSTALLS: u32 = 3;

/// How many raw events the ring holds between the procedure and the worker.
///
/// A power of two so the wrap is a mask, and far more than the worker can fall
/// behind by at human typing speed: at 20 keys/second the worker would have to
/// stall for 12 seconds to fill it, and if it has, dropping the oldest is the
/// right answer — a buffer whose front is 12 seconds stale cannot be part of a
/// trigger anybody is still typing.
///
/// One of the slots is always left empty, so the usable depth is
/// `RING_SLOTS - 1`; see [`Ring::pop`] for why.
pub const RING_SLOTS: usize = 256;

// ---------------------------------------------------------------------------
// SN-5 — the ring
// ---------------------------------------------------------------------------

/// One key event, exactly as the procedure saw it.
///
/// Four `u32`s and nothing else: no `char`, because translating to one needs
/// `ToUnicodeEx` and the foreground thread's layout, and neither belongs in the
/// procedure (SN-5).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct RawKey {
    pub vk: u32,
    pub scan: u32,
    pub flags: u32,
    pub time: u32,
}

/// A single-producer/single-consumer ring of fixed size.
///
/// Writes never allocate and never block: a full ring **drops its oldest entry**
/// rather than making the producer wait, because the producer is the hook
/// procedure and a hook procedure that waits is a hook procedure Windows
/// removes. It holds `RING_SLOTS - 1` entries, one short of its slots, so the
/// slot the consumer reads is never the slot the producer is writing.
pub struct Ring {
    slots: [std::cell::UnsafeCell<RawKey>; RING_SLOTS],
    head: AtomicU64,
    tail: AtomicU64,
    dropped: AtomicU64,
}

// SAFETY: the two sides touch disjoint state. The producer (the hook thread) is
// the only writer of the slots and of `head`, and never touches `tail`; the
// consumer (the worker) is the only writer of `tail`, and never writes a slot
// or `head`. Every index is an atomic, and the Release/Acquire pair on `head`
// is what orders a slot's write before the read that follows it. The slots the
// two sides address can still collide — `pop` chooses its slot from one load of
// `head`, and the producer may lap it while the 16 bytes are being copied — so
// `pop` checks `head` again afterwards and discards a copy that was overtaken,
// the way a seqlock validates its read. A discarded copy is counted dropped and
// never handed out, so no torn `RawKey` ever leaves the ring.
unsafe impl Sync for Ring {}

/// Has the producer reached the slot `tail` names?
///
/// `RING_SLOTS` apart rather than more than `RING_SLOTS`: at exactly that
/// distance the two indices are already the same slot, and the entry there
/// belongs to the producer.
fn lapped(head: u64, tail: u64) -> bool {
    head.wrapping_sub(tail) >= RING_SLOTS as u64
}

impl Ring {
    pub const fn new() -> Ring {
        // `UnsafeCell::new` is const, and an array of them needs no allocation.
        #[allow(clippy::declare_interior_mutable_const)]
        const EMPTY: std::cell::UnsafeCell<RawKey> = std::cell::UnsafeCell::new(RawKey {
            vk: 0,
            scan: 0,
            flags: 0,
            time: 0,
        });
        Ring {
            slots: [EMPTY; RING_SLOTS],
            head: AtomicU64::new(0),
            tail: AtomicU64::new(0),
            dropped: AtomicU64::new(0),
        }
    }

    /// Producer side: write the slot at `head`, publish `head`, return.
    ///
    /// It never reads and never writes `tail`, and that asymmetry is the whole
    /// of the discipline here. When the producer also moved `tail` to make room
    /// there were two writers to it, so a consumer part-way through a `pop`
    /// could have `tail` moved out from under it — and because the producer's
    /// store was of a value *it* had read, a `tail` the consumer had already
    /// advanced could be rewound, replaying keys the worker had consumed.
    /// Dropping the oldest is the consumer's job instead; see [`Ring::pop`].
    pub fn push(&self, key: RawKey) {
        let head = self.head.load(Ordering::Relaxed);
        // SAFETY: one producer, and it is the only writer of both this slot and
        // `head`. The consumer never writes a slot and never writes `head`; it
        // reads only slots below the `head` published below, and the Release
        // store is what orders this write ahead of that read.
        unsafe { *self.slots[(head as usize) % RING_SLOTS].get() = key };
        self.head.store(head.wrapping_add(1), Ordering::Release);
    }

    /// Consumer side, and the only place the drop-oldest rule lives.
    ///
    /// An overrun — the producer `RING_SLOTS` or more ahead — means the entries
    /// from `tail` up to `head - RING_SLOTS + 1` have already been written over,
    /// or are being written right now. The consumer counts them as dropped and
    /// jumps `tail` past them before reading, which is what keeps the newest
    /// events rather than the stalest: a buffer whose front is twelve seconds
    /// old cannot be part of a trigger anybody is still typing.
    ///
    /// The `+ 1` is the reserved slot. At exactly `RING_SLOTS` live,
    /// `tail % RING_SLOTS` and `head % RING_SLOTS` are the same slot, so the
    /// read the consumer was about to make is of the bytes the producer is
    /// halfway through writing — a torn `RawKey` rather than a stale one.
    ///
    /// The jump only settles where the producer was at the `head` load. Two
    /// pushes during the 16-byte copy below land on the slot being copied, so
    /// `head` is read once more afterwards and a copy the producer has lapped is
    /// thrown away rather than returned — the validation half of a seqlock. The
    /// discarded entry is counted dropped and `tail` has already stepped past
    /// it, so the retry reads the next one, re-jumping if the producer has run
    /// further ahead in the meantime.
    pub fn pop(&self) -> Option<RawKey> {
        // A producer landing a push inside every lap would otherwise spin the
        // worker; the bound is unreachable from a keyboard and only matters at
        // saturation. Running out of laps answers `None`, never an entry the
        // check below refused: the worker returns on its next wake and the
        // entry is counted dropped, which drop-oldest already sanctions.
        const MAX_LAPS: u8 = 4;
        for _ in 0..MAX_LAPS {
            let head = self.head.load(Ordering::Acquire);
            let mut tail = self.tail.load(Ordering::Relaxed);
            if head == tail {
                return None;
            }
            if lapped(head, tail) {
                let keep = RING_SLOTS as u64 - 1;
                self.dropped
                    .fetch_add(head.wrapping_sub(tail) - keep, Ordering::Relaxed);
                tail = head.wrapping_sub(keep);
            }
            // SAFETY: one consumer, and it is the only writer of `tail`. It
            // never writes a slot and never writes `head`, so the producer's
            // view of both is undisturbed; the Acquire load pairs with the
            // producer's Release store, which makes this slot's contents
            // visible; and the check below is what decides whether the bytes
            // just copied are an entry or the producer's half-written one.
            let key = unsafe { *self.slots[(tail as usize) % RING_SLOTS].get() };
            let overtaken = lapped(self.head.load(Ordering::Acquire), tail);
            self.tail.store(tail.wrapping_add(1), Ordering::Release);
            if overtaken {
                self.dropped.fetch_add(1, Ordering::Relaxed);
                continue;
            }
            return Some(key);
        }
        None
    }

    pub fn dropped(&self) -> u64 {
        self.dropped.load(Ordering::Relaxed)
    }
}

impl Default for Ring {
    fn default() -> Self {
        Ring::new()
    }
}

/// The one ring, shared between the hook thread and the worker.
pub static RING: Ring = Ring::new();

// ---------------------------------------------------------------------------
// SN-6 — the buffer and its resets
// ---------------------------------------------------------------------------

/// Why the buffer was cleared. SN-6 lists six, and this enum is that list —
/// spelled out rather than left as a `bool` so the state-machine test can name
/// the condition it drove.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reset {
    /// Enter, Tab, Esc, an arrow, Home/End, a Page key, a function key, Delete.
    NonPrinting,
    /// Any modifier chord other than Shift and AltGr, so `Ctrl+C` never lands.
    Chord,
    /// `EVENT_SYSTEM_FOREGROUND`.
    FocusChange,
    /// Any mouse button down.
    Click,
    /// `IDLE_RESET_MS` with no keystroke.
    Idle,
    /// A successful expansion.
    Expanded,
}

/// What the worker should do after feeding one event in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fed {
    /// The buffer grew or shrank; try to match a trigger against it.
    Match,
    Reset(Reset),
}

/// SN-6's 64 UTF-16 code units.
///
/// It holds **characters and nothing else**: no timestamps per key, no window,
/// no vk codes. That is not thrift, it is the privacy claim in SN-6 — there is
/// nothing here to persist even if something tried, and the `Debug` impl below
/// is what stops a diagnostic dump printing it.
pub struct TriggerBuffer {
    units: [u16; BUFFER_UNITS],
    len: usize,
    last_ms: u64,
}

impl std::fmt::Debug for TriggerBuffer {
    /// SN-6: redacted in any diagnostic dump, debug build included.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "TriggerBuffer({} units, redacted)", self.len)
    }
}

impl Default for TriggerBuffer {
    fn default() -> Self {
        TriggerBuffer {
            units: [0; BUFFER_UNITS],
            len: 0,
            last_ms: 0,
        }
    }
}

impl TriggerBuffer {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn as_slice(&self) -> &[u16] {
        &self.units[..self.len]
    }

    pub fn is_empty(&self) -> bool {
        self.len == 0
    }

    /// Clears the buffer for a stated reason (SN-6).
    ///
    /// The reason is not stored — the buffer holds characters and nothing else
    /// — it is here so every reset site in the worker names which of SN-6's six
    /// conditions it is, and so `Reset` cannot drift out of step with them.
    pub fn reset(&mut self, _reason: Reset) {
        self.clear();
    }

    pub fn clear(&mut self) {
        // Overwritten rather than only length-reset: what is not there cannot
        // be read out of a core dump.
        self.units.fill(0);
        self.len = 0;
    }

    /// Appends one code unit, sliding the window when it is full.
    ///
    /// A full buffer is **not** one of SN-6's six resets, and it must not
    /// become one: a hard clear at 64 would break the trigger straddling the
    /// boundary, giving a user typing a paragraph a 1-in-64 chance of their
    /// trigger silently not firing. Sliding keeps the invariant SN-6 does
    /// assert ("typing 200 characters leaves a 64-unit buffer") and keeps the
    /// longest trigger (32 units, SN-2) always wholly present.
    pub fn push_unit(&mut self, unit: u16) {
        if self.len == BUFFER_UNITS {
            self.units.copy_within(1.., 0);
            self.len -= 1;
        }
        self.units[self.len] = unit;
        self.len += 1;
    }

    pub fn push_char(&mut self, c: char) {
        let mut buf = [0u16; 2];
        for unit in c.encode_utf16(&mut buf) {
            self.push_unit(*unit);
        }
    }

    /// SN-6: "Backspace removes one code unit rather than resetting, so a
    /// typo-and-correct still fires."
    pub fn backspace(&mut self) {
        if self.len > 0 {
            self.len -= 1;
            self.units[self.len] = 0;
        }
    }

    /// The idle rule, checked on the way in rather than on a timer: a timer
    /// would need a thread to run it and the only thing that can observe the
    /// gap is the next keystroke.
    pub fn expire(&mut self, now_ms: u64) -> Option<Reset> {
        if self.len > 0 && now_ms.saturating_sub(self.last_ms) >= IDLE_RESET_MS {
            self.clear();
            return Some(Reset::Idle);
        }
        None
    }

    pub fn touch(&mut self, now_ms: u64) {
        self.last_ms = now_ms;
    }
}

/// What one translated key means to the buffer. The worker produces these from
/// `RawKey` plus the foreground layout; every rule below is testable on this
/// type alone.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Key {
    /// A printable character, already translated.
    Char(char),
    Backspace,
    /// Enter, Esc, Tab, an arrow, a function key — SN-6's first reset.
    NonPrinting,
    /// Held with Ctrl, Alt (without Ctrl, i.e. not AltGr), or Win.
    Chord,
}

/// The whole of SN-6's keystroke half, as one function.
pub fn feed(buffer: &mut TriggerBuffer, key: Key, now_ms: u64) -> Fed {
    if let Some(reset) = buffer.expire(now_ms) {
        // The idle gap is observed first: what came before it is gone, and this
        // keystroke starts the new buffer rather than being lost with it.
        buffer.touch(now_ms);
        match key {
            Key::Char(c) => {
                buffer.push_char(c);
                return Fed::Match;
            }
            _ => return Fed::Reset(reset),
        }
    }
    buffer.touch(now_ms);
    match key {
        Key::Char(c) => {
            buffer.push_char(c);
            Fed::Match
        }
        Key::Backspace => {
            buffer.backspace();
            // A correction can complete a trigger, so it is a match point.
            Fed::Match
        }
        Key::NonPrinting => {
            buffer.clear();
            Fed::Reset(Reset::NonPrinting)
        }
        Key::Chord => {
            buffer.clear();
            Fed::Reset(Reset::Chord)
        }
    }
}

// ---------------------------------------------------------------------------
// Trigger matching
// ---------------------------------------------------------------------------

/// SN-6's delimiter: what must sit before a `word_boundary` trigger for it to
/// fire, so `addr` inside `readdress` does not.
///
/// "Not alphanumeric" rather than a list of punctuation, because the rule is
/// about word-ness and a list would be a list of the delimiters somebody
/// thought of. An empty buffer before the trigger — the user typed it first —
/// is a boundary too.
fn is_delimiter(unit: u16) -> bool {
    match char::from_u32(unit as u32) {
        Some(c) => !c.is_alphanumeric(),
        // A lone surrogate is half a character and cannot be judged; treat it
        // as word-ish, which is the conservative answer (fewer firings).
        None => false,
    }
}

fn ends_with(buffer: &[u16], trigger: &[u16], case_sensitive: bool) -> bool {
    if trigger.is_empty() || trigger.len() > buffer.len() {
        return false;
    }
    let tail = &buffer[buffer.len() - trigger.len()..];
    if case_sensitive {
        return tail == trigger;
    }
    // Folded per code unit rather than over the two strings, because the
    // comparison has to stay aligned: buffer and trigger are matched unit for
    // unit, and a fold that changed a string's length — `ß` to `ss`, `İ` to
    // `i̇` — would slide one against the other. The cost is that those few
    // characters do not fold at all, which fails towards not firing; the cost
    // of the other choice is a trigger matching at the wrong offset. A lone
    // surrogate is half a character and folds to nothing, which is why the
    // `_` arm below is `false` and not a panic.
    tail.iter().zip(trigger).all(|(a, b)| {
        let (a, b) = (*a, *b);
        a == b
            || match (char::from_u32(a as u32), char::from_u32(b as u32)) {
                (Some(x), Some(y)) => {
                    x.eq_ignore_ascii_case(&y) || x.to_lowercase().eq(y.to_lowercase())
                }
                _ => false,
            }
    })
}

/// The trigger that fired, if any.
///
/// **Longest match wins.** With `;s` and `;sig` both defined, typing `;sig`
/// means `;sig`: the shorter one is a prefix of what the user actually typed,
/// and firing it would make the longer one unreachable.
///
/// Disabled snippets and empty triggers never match — an empty trigger is the
/// overlay-only snippet (§3.1) and matching it would fire it on every keystroke.
pub fn match_trigger<'a>(buffer: &[u16], snippets: &'a [Snippet]) -> Option<&'a Snippet> {
    let mut best: Option<&Snippet> = None;
    for s in snippets {
        if !s.enabled || s.trigger.is_empty() {
            continue;
        }
        let trigger: Vec<u16> = s.trigger.encode_utf16().collect();
        if !ends_with(buffer, &trigger, s.case_sensitive) {
            continue;
        }
        if s.word_boundary {
            let before = buffer.len() - trigger.len();
            // A trigger at the very start of the buffer is at a boundary: there
            // is no word in front of it.
            if before > 0 && !is_delimiter(buffer[before - 1]) {
                continue;
            }
        }
        if best.is_none_or(|b| b.trigger.encode_utf16().count() < trigger.len()) {
            best = Some(s);
        }
    }
    best
}

// ---------------------------------------------------------------------------
// SN-7 — the watchdog's arithmetic
// ---------------------------------------------------------------------------

/// What the watchdog decided this tick.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Watch {
    Fine,
    /// Reinstall and tell the user on the next showing.
    Reinstall,
    /// Three strikes: expansion is off for the session.
    GiveUp,
}

pub const REINSTALL_MESSAGE: &str = "Windows disabled Flux's typing shortcut because the system \
                                     was busy; it has been restarted.";
pub const GAVE_UP_MESSAGE: &str = "Windows kept disabling Flux's typing shortcut, so snippet \
                                   expansion is off until Flux restarts.";

/// How far the system's last input may run ahead of the last input **our
/// hooks saw** before the hook is presumed gone (SN-7).
///
/// Five seconds rather than something tighter because the comparison is
/// between two clocks that agree only to within a scheduling quantum, and
/// because three strikes disables expansion for the session: a false positive
/// here costs the user their snippets, so the threshold is set where a real
/// silent unhook is still caught within one 30 s tick and ordinary jitter is
/// not.
pub const LIVENESS_THRESHOLD_MS: u32 = 5_000;

/// SN-7's liveness test: did input happen that our hooks did not see?
///
/// Windows removes a low-level hook whose owner missed the `LowLevelHooksTimeout`
/// deadline, and it does so *silently* — the handle we hold stays non-zero and
/// nothing is delivered through it ever again. Checking our own handle can
/// therefore only catch the cases where we took the hook down ourselves, which
/// is not the failure SN-7 is about.
///
/// `GetLastInputInfo` reports when the *system* last saw keyboard or mouse
/// input. Both of Flux's hooks stamp the ticks they see into the same
/// `GetTickCount` domain, so while they are alive the two numbers track each
/// other. A system tick that has run measurably ahead of ours means input
/// reached Windows and did not reach us.
///
/// Both arguments are `GetTickCount` values, which wrap every 49.7 days;
/// `wrapping_sub` reads the difference correctly across that boundary, and the
/// upper bound rejects the other half of the range, which is the past.
///
/// A zero `our_last_input_tick` is "we have not seen anything yet" — the state
/// between installing the hook and the first keystroke — and is never a strike.
pub fn hook_lost(system_last_input_tick: u32, our_last_input_tick: u32, threshold_ms: u32) -> bool {
    if our_last_input_tick == 0 {
        return false;
    }
    let ahead = system_last_input_tick.wrapping_sub(our_last_input_tick);
    ahead > threshold_ms && ahead < u32::MAX / 2
}

/// SN-7: how many watchdog ticks in a row must fail before it is a strike.
///
/// Two, so a single 30 s window cannot cost a reinstall on its own. One tick is
/// not evidence: a machine coming back from sleep, a scheduling stall, a
/// foreground whose integrity could not be read for one pass — each of those
/// produces one bad tick and then stops, while a hook Windows has actually
/// removed produces every tick from now on.
pub const STRIKE_TICKS: u32 = 2;

/// Whether this tick's `GetLastInputInfo` comparison is evidence at all.
///
/// Two ways it is not, and both of them look exactly like a lost hook.
///
/// Without the mouse hook, `LAST_SEEN_TICK` is fed by the keyboard alone while
/// `GetLastInputInfo` still moves on a bare pointer move — so a user who spent
/// five seconds only moving the mouse reads as a dead keyboard hook.
///
/// And UIPI hides input from our hooks whenever the foreground window outranks
/// us: an elevated app, or the secure desktop behind a UAC prompt. The system's
/// last-input tick runs on, ours does not, and nothing is wrong — Windows is
/// working as designed. Striking there would disable expansion for the rest of
/// the session because the user opened Task Manager. A foreground whose
/// integrity cannot be read at all is treated the same way, because that is
/// precisely what the secure desktop looks like from here, and a false strike
/// costs the user their snippets.
pub fn liveness_is_evidence(
    mouse_hook_up: bool,
    foreground_rid: Option<u32>,
    own_rid: Option<u32>,
) -> bool {
    if !mouse_hook_up {
        return false;
    }
    match (foreground_rid, own_rid) {
        (Some(target), Some(own)) => !crate::inject::injection_blocked(target, own),
        _ => false,
    }
}

/// One watchdog tick, as arithmetic: the new consecutive-failure count, and
/// whether this tick is a strike.
///
/// A strike resets the count, because the reinstall that follows it is a fresh
/// start and the next tick has to earn its own evidence.
pub fn tick(failing_so_far: u32, ours_gone: bool, silently_dropped: bool) -> (u32, bool) {
    if !(ours_gone || silently_dropped) {
        return (0, false);
    }
    let n = failing_so_far.saturating_add(1);
    if n >= STRIKE_TICKS {
        (0, true)
    } else {
        (n, false)
    }
}

/// SN-7's decision, as arithmetic over two facts.
///
/// `installed` is whether the hook is still live — our handle is non-zero
/// **and** `hook_lost` says input is still reaching us; `reinstalls_so_far` is
/// how many times this session has already put it back.
pub fn watchdog(installed: bool, reinstalls_so_far: u32) -> Watch {
    if installed {
        Watch::Fine
    } else if reinstalls_so_far >= MAX_REINSTALLS {
        Watch::GiveUp
    } else {
        Watch::Reinstall
    }
}

// ---------------------------------------------------------------------------
// SN-8 — the install gate
// ---------------------------------------------------------------------------

/// SN-8, whole: the hook is installed only when the user has turned expansion
/// on **and** there is at least one enabled snippet with a trigger for it to
/// find. The second half is not in SN-8's letter, and it is in its spirit: a
/// global keyboard hook that cannot possibly fire is a global keyboard hook for
/// nothing.
pub fn should_install(expand_enabled: bool, snippets: &[Snippet]) -> bool {
    expand_enabled && snippets.iter().any(|s| s.enabled && !s.trigger.is_empty())
}

/// Installing and removing the hook, abstracted so SN-8's acceptance — "with
/// the flag off, `SetWindowsHookExW` is never called; with it on, exactly once"
/// — is a test.
pub trait Installer {
    fn install(&mut self) -> Result<(), String>;
    fn uninstall(&mut self);
    fn installed(&self) -> bool;
}

/// Brings the installed state in line with the config and the snippet set, and
/// reports whether it called `install`.
pub fn reconcile(
    installer: &mut impl Installer,
    expand_enabled: bool,
    snippets: &[Snippet],
) -> Result<(), String> {
    let want = should_install(expand_enabled, snippets);
    match (want, installer.installed()) {
        (true, false) => installer.install(),
        (false, true) => {
            installer.uninstall();
            Ok(())
        }
        _ => Ok(()),
    }
}

// ---------------------------------------------------------------------------
// The live subsystem
// ---------------------------------------------------------------------------

/// Whether expansion is on, read by the worker without touching the config.
static EXPAND_ENABLED: AtomicBool = AtomicBool::new(false);
/// SN-6's mouse reset, set by the click-only `WH_MOUSE_LL` procedure and read
/// by the worker. An atomic because that procedure is under the same budget as
/// the keyboard one and may not take a lock either.
static CLICKED: AtomicBool = AtomicBool::new(false);
/// SN-6's foreground reset.
static FOREGROUND_CHANGED: AtomicBool = AtomicBool::new(false);
static REINSTALLS: AtomicU32 = AtomicU32::new(0);
static GAVE_UP: AtomicBool = AtomicBool::new(false);

/// Every static on this page is process-wide, so the tests that move one take
/// this first rather than racing each other under `cargo test`'s threads.
///
/// It covers `EXPAND_ENABLED` and `GAVE_UP`, and also `CLICKED`,
/// `FOREGROUND_CHANGED` and `HOOK_THREAD` — two tests used to set the async
/// reset flags and assert they came back, which is only true if no other test
/// is setting them at the same moment.
#[cfg(test)]
static STATICS_LOCK: Mutex<()> = Mutex::new(());

/// The snippet set the worker matches against, refreshed by the store rather
/// than re-read per keystroke: SN-§3.4 budgets 1 ms for a match over 500
/// snippets and a file read is not in that budget.
static SNIPPETS: Mutex<Vec<Snippet>> = Mutex::new(Vec::new());

/// SN-6's foreground reset, called by `EVENT_SYSTEM_FOREGROUND`.
pub fn note_foreground_change() {
    FOREGROUND_CHANGED.store(true, Ordering::Relaxed);
}

/// The two flags the worker consumes at the top of each pass. Taken rather than
/// read, because each of them resets the buffer exactly once.
pub fn take_async_resets() -> Option<Reset> {
    if CLICKED.swap(false, Ordering::Relaxed) {
        return Some(Reset::Click);
    }
    if FOREGROUND_CHANGED.swap(false, Ordering::Relaxed) {
        return Some(Reset::FocusChange);
    }
    None
}

pub fn expand_enabled() -> bool {
    EXPAND_ENABLED.load(Ordering::SeqCst) && !GAVE_UP.load(Ordering::SeqCst)
}

/// Called by `config::set_config` and by `snippets.rs` after any change, so the
/// hook comes and goes with the two things SN-8 gates it on.
pub fn refresh(app: &tauri::AppHandle) {
    let snippets = crate::snippets::all(app).unwrap_or_default();
    let enabled = expand_enabled();
    *SNIPPETS.lock().unwrap_or_else(|e| e.into_inner()) = snippets.clone();
    #[cfg(windows)]
    {
        let mut installer = WinInstaller {
            app: Some(app.clone()),
        };
        if let Err(e) = reconcile(&mut installer, enabled, &snippets) {
            tracing::warn!("flux: could not bring the snippet hook up: {e}");
        }
    }
    #[cfg(not(windows))]
    let _ = (enabled, app);
}

pub fn set_expand_enabled(enabled: bool) {
    EXPAND_ENABLED.store(enabled, Ordering::SeqCst);
}

/// The snippet set the worker would match against. Public for the expansion
/// command, which resolves an id against the same list.
pub fn snippets() -> Vec<Snippet> {
    SNIPPETS.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// SN-7's three strikes are three strikes *in a row*, so a tick that finds the
/// hook alive and believes what it sees puts the counter back to zero.
///
/// Without this, `REINSTALLS` only ever went up: two reinstalls hours apart, a
/// third the next morning, and expansion was off for the rest of a session that
/// had been working perfectly all day. Three failures spread over a working day
/// are not the pathology SN-7 gives up over — that one fails every tick.
pub fn clear_reinstalls() {
    REINSTALLS.store(0, Ordering::SeqCst);
}

/// SN-7's counters, as the session sees them.
pub fn note_reinstall() -> Watch {
    let n = REINSTALLS.fetch_add(1, Ordering::SeqCst);
    let decision = watchdog(false, n);
    if decision == Watch::GiveUp {
        GAVE_UP.store(true, Ordering::SeqCst);
    }
    decision
}

// ---------------------------------------------------------------------------
// Windows: the procedure, the thread, and the worker
// ---------------------------------------------------------------------------

#[cfg(windows)]
pub use win::WinInstaller;

/// SN-8's gate, as the rest of the app sees it: a facade over the Windows half,
/// so `lib.rs` can bring the hook down on `RunEvent::Exit` without a `cfg`.
pub fn set_running(app: &tauri::AppHandle, want: bool) {
    #[cfg(windows)]
    win::set_running(app, want);
    #[cfg(not(windows))]
    let _ = (app, want);
}

#[cfg(windows)]
mod win {
    use super::*;
    use std::sync::atomic::AtomicIsize;
    use std::time::{Duration, Instant};

    use windows::Win32::Foundation::{CloseHandle, HANDLE, HINSTANCE, LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::Threading::{
        CreateSemaphoreW, ReleaseSemaphore, WaitForSingleObject,
    };
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetKeyboardLayout, ToUnicodeEx, HKL, VK_BACK, VK_CONTROL, VK_LCONTROL, VK_LMENU, VK_LSHIFT,
        VK_LWIN, VK_MENU, VK_RCONTROL, VK_RMENU, VK_RSHIFT, VK_RWIN, VK_SHIFT,
    };
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    use windows::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, DispatchMessageW, GetForegroundWindow, GetMessageW,
        GetWindowThreadProcessId, PeekMessageW, PostThreadMessageW, SetWindowsHookExW,
        TranslateMessage, UnhookWindowsHookEx, HHOOK, KBDLLHOOKSTRUCT, MSG, MSLLHOOKSTRUCT,
        PM_NOREMOVE, WH_KEYBOARD_LL, WH_MOUSE_LL, WM_LBUTTONDOWN, WM_MBUTTONDOWN, WM_QUIT,
        WM_RBUTTONDOWN, WM_USER, WM_XBUTTONDOWN,
    };

    /// The installed hooks, as raw handles so the procedures can reach them
    /// without a lock. `0` is "not installed".
    static KEY_HOOK: AtomicIsize = AtomicIsize::new(0);
    static MOUSE_HOOK: AtomicIsize = AtomicIsize::new(0);
    /// The hook thread's id, for the `WM_QUIT` that stops it.
    ///
    /// Published by the thread itself, as its first act after the `PeekMessageW`
    /// that brings its message queue into existence, and before the hook goes
    /// in. Both halves of that matter. The queue has to exist first, or
    /// `PostThreadMessageW` fails against an id that names a thread with nowhere
    /// to post to; and the id has to be there before the install, because a stop
    /// that arrives while `SetWindowsHookExW` is still running would otherwise
    /// find a `0`, post nothing, and leave `stop_hook_thread` joining a thread
    /// that goes on to install the hook and pump forever.
    ///
    /// A `WM_QUIT` posted before the pump starts is not lost: it waits in the
    /// queue and ends the first `GetMessageW`. The install-failure path takes
    /// the id back down instead, since no pump will ever run. The stop that
    /// arrives before the publish is `STOP_REQUESTED`'s half of the same
    /// question.
    static HOOK_THREAD: AtomicU32 = AtomicU32::new(0);
    /// Set by `stop_hook_thread` before it looks at `HOOK_THREAD`, and read by
    /// the hook thread just after it publishes one.
    ///
    /// The `WM_QUIT` alone cannot reach a thread whose id is not published yet,
    /// and publishing it earlier only narrows that window rather than closing
    /// it. This closes it, because between the two sides one of the two orders
    /// must hold: either the stop's store lands first and the thread reads it
    /// and leaves, or the thread's publish lands first and the stop finds an id
    /// to post to. Both accesses are `SeqCst` for exactly that argument —
    /// Release/Acquire orders each side's own writes but still lets both loads
    /// read the values from before the other's store, which is the case being
    /// ruled out.
    ///
    /// Cleared by `start_hook_thread` before it spawns, so a stop is only ever
    /// asked of the thread it was meant for.
    static STOP_REQUESTED: AtomicBool = AtomicBool::new(false);
    /// The hook thread's `JoinHandle`, so stopping it can actually wait for it.
    ///
    /// Kept rather than dropped because the SN-7 reinstall path starts a second
    /// hook thread the moment the first is asked to stop: without the join, a
    /// first thread that took its time coming down would still be holding a
    /// `WH_KEYBOARD_LL` nobody would ever unhook, and its late exit would zero
    /// the statics belonging to the thread that replaced it.
    static HOOK_THREAD_HANDLE: Mutex<Option<std::thread::JoinHandle<()>>> = Mutex::new(None);
    static RUNNING: AtomicBool = AtomicBool::new(false);
    /// SN-5's semaphore, as a raw handle so the procedure can signal it without
    /// a lock. `0` is "not created yet", which the procedure reads as "nothing
    /// to signal" and the worker reads as "fall back to sleeping".
    ///
    /// Created once for the life of the process and never closed: it is signalled
    /// from a hook procedure, and a handle that could be closed underneath one
    /// would be a race in the one place that may not have one.
    static SEMAPHORE: AtomicIsize = AtomicIsize::new(0);
    /// The `GetTickCount` stamp of the last input **either** hook saw, which is
    /// SN-7's liveness evidence. Written by both procedures from the timestamp
    /// Windows already put in the event, so neither of them calls anything to
    /// produce it. Zero means "nothing seen yet".
    static LAST_SEEN_TICK: AtomicU32 = AtomicU32::new(0);

    // Nothing between the two markers below may allocate, take a mutex, call
    // COM, log, translate a key, or reach into Tauri. The CI step named
    // "Hook procedure discipline (SN-5)" greps the region and fails the build
    // on any of it — including on a comment that merely says those words, which
    // is why this note sits outside.

    // ===== BEGIN HOOK PROC — CI-GREPPED REGION (SN-5) ======================

    /// SN-5: copy four words into the ring, signal, `CallNextHookEx`.
    ///
    /// av-exempt: PA-19's one sanctioned low-level keyboard hook. See the
    /// module header for every condition it is sanctioned under.
    unsafe extern "system" fn hook_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code >= 0 {
            let raw = &*(lparam.0 as *const KBDLLHOOKSTRUCT);
            RING.push(RawKey {
                vk: raw.vkCode,
                scan: raw.scanCode,
                flags: raw.flags.0,
                time: raw.time,
            });
            LAST_SEEN_TICK.store(raw.time, Ordering::Relaxed);
            let sem = SEMAPHORE.load(Ordering::Relaxed);
            if sem != 0 {
                let _ = ReleaseSemaphore(HANDLE(sem as *mut std::ffi::c_void), 1, None);
            }
        }
        CallNextHookEx(None, code, wparam, lparam)
    }

    /// SN-6's mouse reset. A second procedure under the same budget, which is
    /// why it sets one atomic and nothing else.
    unsafe extern "system" fn mouse_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code >= 0 {
            // SN-7 stamps every mouse event, not just the buttons SN-6 wants,
            // because `GetLastInputInfo` moves on a bare pointer move too: a
            // liveness test fed only clicks would call a live pair of hooks
            // dead the moment the user drifted the mouse for five seconds.
            LAST_SEEN_TICK.store(
                (*(lparam.0 as *const MSLLHOOKSTRUCT)).time,
                Ordering::Relaxed,
            );
            if matches!(
                wparam.0 as u32,
                WM_LBUTTONDOWN | WM_RBUTTONDOWN | WM_MBUTTONDOWN | WM_XBUTTONDOWN
            ) {
                CLICKED.store(true, Ordering::Relaxed);
            }
        }
        CallNextHookEx(None, code, wparam, lparam)
    }

    // ===== END HOOK PROC — CI-GREPPED REGION ==============================

    /// `KBDLLHOOKSTRUCT::flags`' key-up bit.
    const LLKHF_UP: u32 = 0x80;

    /// The thread that owns the hooks and pumps their messages.
    ///
    /// A dedicated thread with its own loop, per SN-5, because a low-level hook
    /// is delivered on the thread that installed it and Flux's main thread is
    /// Tauri's message pump — an expansion that blocked there would freeze the
    /// overlay.
    fn hook_thread() {
        // SAFETY: both hooks are installed from this thread, both handles are
        // published before the pump starts and unhooked before it returns.
        unsafe {
            // A thread has no message queue until it asks for one, and
            // `PostThreadMessageW` fails against a thread that has none. Any
            // `PeekMessageW` creates it, so this is the queue's constructor
            // rather than a look at the queue, and it comes before the id is
            // published because publishing the id is what invites the post.
            let mut msg = MSG::default();
            let _ = PeekMessageW(&mut msg, None, WM_USER, WM_USER, PM_NOREMOVE);
            let id = current_thread_id();
            HOOK_THREAD.store(id, Ordering::SeqCst);
            // The other half of the handshake: a stop that ran before the id was
            // published posted nothing, so nothing will arrive to end the pump.
            // Reading the flag after publishing is what makes the two orders
            // exhaustive — see `STOP_REQUESTED`.
            if STOP_REQUESTED.load(Ordering::SeqCst) {
                release_hook_thread(id);
                return;
            }
            let key = match SetWindowsHookExW(
                WH_KEYBOARD_LL,
                Some(hook_proc),
                Some(HINSTANCE::default()),
                0,
            ) {
                Ok(h) => h,
                Err(e) => {
                    tracing::warn!("flux: could not install the snippet hook: {e}");
                    // Nothing will pump this queue, so a `WM_QUIT` posted to it
                    // would sit there and `stop_hook_thread` would be waiting on
                    // a thread that had already gone.
                    release_hook_thread(id);
                    return;
                }
            };
            KEY_HOOK.store(key.0 as isize, Ordering::SeqCst);
            // Asked again because the install is the long part: a stop that
            // landed during it did post a `WM_QUIT`, which the pump below would
            // answer, but there is no reason to install the mouse hook and take
            // a lap of the pump to reach the same place.
            if STOP_REQUESTED.load(Ordering::SeqCst) {
                let _ = UnhookWindowsHookEx(key);
                KEY_HOOK.store(0, Ordering::SeqCst);
                release_hook_thread(id);
                return;
            }
            ensure_semaphore();
            // SN-7's baseline. Without it the first watchdog tick would compare
            // a live system clock against a zero and, with the zero guard
            // removed, read a fresh hook as already dead.
            LAST_SEEN_TICK.store(system_last_input_tick(), Ordering::Relaxed);
            match SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_proc), Some(HINSTANCE::default()), 0) {
                Ok(mouse) => {
                    MOUSE_HOOK.store(mouse.0 as isize, Ordering::SeqCst);
                }
                Err(e) => {
                    // Expansion still works — the mouse hook only carries SN-6's
                    // click reset and SN-7's other liveness stamp — so this is
                    // not a reason to refuse to install the keyboard hook. It is
                    // a reason to say so, and to stop trusting the liveness test:
                    // see `liveness_is_evidence`.
                    MOUSE_HOOK.store(0, Ordering::SeqCst);
                    tracing::warn!(
                        "flux: the snippet mouse hook did not install ({e}); a click will no \
                         longer clear the trigger buffer and the hook-liveness check is off"
                    );
                }
            }

            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }

            let _ = UnhookWindowsHookEx(key);
            KEY_HOOK.store(0, Ordering::SeqCst);
            let mouse = MOUSE_HOOK.swap(0, Ordering::SeqCst);
            if mouse != 0 {
                let _ = UnhookWindowsHookEx(HHOOK(mouse as *mut std::ffi::c_void));
            }
        }
    }

    /// `ToUnicodeEx` against the **foreground thread's** layout (SN-5), on the
    /// worker where it belongs.
    ///
    /// The key state is tracked from the event stream rather than read with
    /// `GetKeyboardState`, because the worker is not the thread whose input
    /// queue holds it: what the worker knows about Shift is what it saw go down
    /// and not come up.
    pub struct Translator {
        state: [u8; 256],
    }

    impl Default for Translator {
        fn default() -> Self {
            Translator { state: [0; 256] }
        }
    }

    fn down(state: &[u8; 256], vk: u16) -> bool {
        state[vk as usize] & 0x80 != 0
    }

    impl Translator {
        pub fn new() -> Self {
            Self::default()
        }

        /// One raw event as what it means to the buffer, or `None` for an event
        /// with no meaning (a key-up, a dead key mid-sequence).
        pub fn translate(&mut self, raw: RawKey) -> Option<Key> {
            let vk = raw.vk as u16;
            let is_up = raw.flags & LLKHF_UP != 0;
            self.state[vk as usize] = if is_up { 0 } else { 0x80 };
            // The generic modifier slots mirror their sided halves, which is
            // what `ToUnicodeEx` reads.
            self.state[VK_SHIFT.0 as usize] =
                if down(&self.state, VK_LSHIFT.0) || down(&self.state, VK_RSHIFT.0) {
                    0x80
                } else {
                    0
                };
            self.state[VK_CONTROL.0 as usize] =
                if down(&self.state, VK_LCONTROL.0) || down(&self.state, VK_RCONTROL.0) {
                    0x80
                } else {
                    0
                };
            self.state[VK_MENU.0 as usize] =
                if down(&self.state, VK_LMENU.0) || down(&self.state, VK_RMENU.0) {
                    0x80
                } else {
                    0
                };
            if is_up {
                return None;
            }

            if vk == VK_BACK.0 {
                return Some(Key::Backspace);
            }
            let ctrl = down(&self.state, VK_CONTROL.0);
            let alt = down(&self.state, VK_MENU.0);
            let win = down(&self.state, VK_LWIN.0) || down(&self.state, VK_RWIN.0);
            // SN-6: every chord but Shift and AltGr resets. AltGr arrives as
            // Ctrl+Alt together, so that pair is the one exception.
            if win || (ctrl && !alt) || (alt && !ctrl) {
                return Some(Key::Chord);
            }
            if is_non_printing(vk) {
                return Some(Key::NonPrinting);
            }

            // Caps Lock is deliberately **not** modelled. It is a toggle rather
            // than a held key, so its state lives in the low bit of the
            // foreground thread's key state and not in the event stream this
            // translator is built from — there is nothing here to read it out
            // of. The cost is that a trigger typed with Caps Lock on arrives
            // upper-cased, which matches on every snippet but the
            // `case_sensitive` ones; reading the real bit would mean
            // `GetKeyState` on a thread whose input queue this is not.
            let layout = foreground_layout();
            let mut buf = [0u16; 8];
            // SAFETY: `buf` and `self.state` are correctly sized for the call;
            // bit 2 of the flags asks it not to disturb the kernel's dead-key
            // state, which is not ours to disturb from another thread.
            let n = unsafe {
                ToUnicodeEx(raw.vk, raw.scan, &self.state, &mut buf, 0b100, Some(layout))
            };
            if n <= 0 {
                // 0 = no translation, negative = a dead key. Neither is a
                // character, and a dead key's accent arrives with the next one.
                return None;
            }
            let text = String::from_utf16_lossy(&buf[..n as usize]);
            text.chars().next().map(Key::Char)
        }
    }

    fn foreground_layout() -> HKL {
        // SAFETY: a null foreground window yields thread 0, for which
        // `GetKeyboardLayout` returns this process's own layout — the right
        // fallback.
        unsafe {
            let hwnd = GetForegroundWindow();
            let thread = if hwnd.0.is_null() {
                0
            } else {
                GetWindowThreadProcessId(hwnd, None)
            };
            GetKeyboardLayout(thread)
        }
    }

    /// SN-6's first reset condition, as a predicate over virtual-key codes.
    fn is_non_printing(vk: u16) -> bool {
        use windows::Win32::UI::Input::KeyboardAndMouse::{
            VK_DELETE, VK_DOWN, VK_END, VK_ESCAPE, VK_F1, VK_F24, VK_HOME, VK_INSERT, VK_LEFT,
            VK_NEXT, VK_PRIOR, VK_RETURN, VK_RIGHT, VK_TAB, VK_UP,
        };
        matches!(
            vk,
            v if v == VK_RETURN.0
                || v == VK_TAB.0
                || v == VK_ESCAPE.0
                || v == VK_LEFT.0
                || v == VK_RIGHT.0
                || v == VK_UP.0
                || v == VK_DOWN.0
                || v == VK_HOME.0
                || v == VK_END.0
                || v == VK_PRIOR.0
                || v == VK_NEXT.0
                || v == VK_DELETE.0
                || v == VK_INSERT.0
                || (VK_F1.0..=VK_F24.0).contains(&v)
        )
    }

    /// The worker: every reset condition, the match, and the expansion.
    ///
    /// It waits on SN-5's semaphore, which the hook procedure releases once per
    /// keystroke, with `POLL_MS` as the timeout rather than as a poll — so a
    /// keystroke wakes it immediately and an idle desktop wakes it only often
    /// enough to run the watchdog and notice a foreground change. The wait
    /// degrades to a plain sleep if the semaphore could not be created, which
    /// costs latency and nothing else.
    fn worker_thread(app: tauri::AppHandle) {
        let mut translator = Translator::new();
        let mut buffer = TriggerBuffer::new();
        let mut last_watchdog = Instant::now();
        let mut last_foreground = 0isize;
        let mut seen_dropped = 0u64;
        let mut failing_ticks = 0u32;

        while RUNNING.load(Ordering::SeqCst) {
            // SN-6's foreground reset. Polled here rather than taken from a
            // third hook: `SetWinEventHook(EVENT_SYSTEM_FOREGROUND)` would be a
            // second global hook to justify under PA-19, and this is one
            // `GetForegroundWindow` on a thread that is already awake.
            let foreground = current_foreground();
            if foreground != last_foreground {
                last_foreground = foreground;
                note_foreground_change();
            }

            if let Some(reason) = take_async_resets() {
                buffer.reset(reason);
            }

            let mut matched = false;
            while let Some(raw) = RING.pop() {
                let now = raw.time as u64;
                if let Some(key) = translator.translate(raw) {
                    if feed(&mut buffer, key, now) == Fed::Match {
                        matched = true;
                    }
                }
            }

            if matched && !buffer.is_empty() {
                let set = snippets();
                if let Some(hit) = match_trigger(buffer.as_slice(), &set) {
                    let id = hit.id.clone();
                    let trigger_units = hit.trigger.encode_utf16().count();
                    // SN-6's sixth reset, and it happens *before* the expansion
                    // runs so that the keys it synthesises cannot re-enter the
                    // buffer as a second trigger.
                    buffer.reset(Reset::Expanded);
                    crate::expand::fire_from_hook(&app, &id, trigger_units);
                }
            }

            if last_watchdog.elapsed() >= Duration::from_millis(WATCHDOG_INTERVAL_MS) {
                last_watchdog = Instant::now();

                // A ring that overflowed means the worker fell far enough
                // behind to lose keystrokes, which would show up as a trigger
                // that sometimes does not fire. Reported once per burst, and
                // only the count: SN-6 forbids logging what was typed.
                let dropped = RING.dropped();
                if dropped > seen_dropped {
                    tracing::warn!(
                        "flux: the snippet key ring overflowed {} times",
                        dropped - seen_dropped
                    );
                    seen_dropped = dropped;
                }

                // SN-7's two failure modes. The first is our own handle going
                // to zero, which happens when we took the hook down. The second
                // is the one SN-7 is actually about: Windows dropped the hook
                // for missing its deadline and told nobody, so the handle is
                // still ours and nothing arrives through it — and it is only
                // believable when this tick's evidence is worth anything.
                let ours_gone = KEY_HOOK.load(Ordering::SeqCst) == 0;
                let evidence = liveness_is_evidence(
                    MOUSE_HOOK.load(Ordering::SeqCst) != 0,
                    foreground_integrity(),
                    crate::inject::own_integrity(),
                );
                let silently_dropped = evidence
                    && hook_lost(
                        system_last_input_tick(),
                        LAST_SEEN_TICK.load(Ordering::Relaxed),
                        LIVENESS_THRESHOLD_MS,
                    );

                let strike;
                (failing_ticks, strike) = tick(failing_ticks, ours_gone, silently_dropped);
                if !ours_gone && !silently_dropped && evidence {
                    // A clean tick we actually believe: the three strikes SN-7
                    // gives up over are three in a row.
                    clear_reinstalls();
                }

                if strike && RUNNING.load(Ordering::SeqCst) {
                    match note_reinstall() {
                        Watch::Reinstall => {
                            crate::snippets::queue_strip(REINSTALL_MESSAGE.into());
                            // A silent drop leaves a handle that will never
                            // deliver again; taking it down first is what makes
                            // the reinstall a reinstall rather than a leak.
                            stop_hook_thread();
                            start_hook_thread();
                        }
                        Watch::GiveUp => {
                            crate::snippets::queue_strip(GAVE_UP_MESSAGE.into());
                            set_running(&app, false);
                        }
                        Watch::Fine => {}
                    }
                }
            }

            wait_for_a_keystroke();
        }
    }

    /// The foreground window's integrity RID, for SN-7's UIPI gate. `None` when
    /// there is no foreground window or its token will not open — which is what
    /// the secure desktop looks like from a medium-integrity process.
    fn foreground_integrity() -> Option<u32> {
        crate::inject::foreground_exe().and_then(|(_, pid)| crate::inject::process_integrity(pid))
    }

    /// SN-5's semaphore, created once and never again.
    ///
    /// A `compare_exchange` rather than a `OnceLock` because the procedure reads
    /// the handle as a bare `isize` and must never see a half-published one; the
    /// loser of the race closes the handle it made and takes the winner's.
    fn ensure_semaphore() {
        if SEMAPHORE.load(Ordering::SeqCst) != 0 {
            return;
        }
        // SAFETY: a nameless, unowned semaphore starting at 0 with a ceiling of
        // `RING_SLOTS` — the ring is what actually bounds the backlog, so a
        // release past it is the same overrun `Ring::pop` already accounts for.
        let made = unsafe { CreateSemaphoreW(None, 0, RING_SLOTS as i32, None) };
        let handle = match made {
            Ok(h) => h,
            Err(e) => {
                tracing::warn!(
                    "flux: no semaphore for the snippet worker ({e}); it will poll instead"
                );
                return;
            }
        };
        if SEMAPHORE
            .compare_exchange(0, handle.0 as isize, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            // SAFETY: a handle this call created and nothing else has seen.
            unsafe {
                let _ = CloseHandle(handle);
            }
        }
    }

    /// Blocks until the procedure signals a keystroke, or the wait — `POLL_MS`,
    /// or `FALLBACK_POLL_MS` with no semaphore to wait on — runs out.
    fn wait_for_a_keystroke() {
        let sem = SEMAPHORE.load(Ordering::SeqCst);
        if sem == 0 {
            std::thread::sleep(Duration::from_millis(FALLBACK_POLL_MS));
            return;
        }
        // SAFETY: a handle `ensure_semaphore` published and never closes.
        unsafe {
            WaitForSingleObject(HANDLE(sem as *mut std::ffi::c_void), POLL_MS as u32);
        }
    }

    /// How long the worker will wait on the semaphore before looking around
    /// anyway.
    ///
    /// A ceiling, not an interval: the semaphore is what bounds keystroke
    /// latency, so a keystroke wakes the worker at once no matter what this
    /// says. All it bounds is how stale the things nothing signals are allowed
    /// to get — `current_foreground`'s answer and the watchdog's clock — and
    /// neither of those is a per-keystroke concern: a foreground change the
    /// worker notices 100 ms late resets a buffer nobody has typed into since,
    /// and SN-7's liveness threshold is measured in seconds. 4 ms was a wake
    /// every 4 ms for the life of the process to ask two questions whose
    /// answers almost never change.
    const POLL_MS: u64 = 100;

    /// The same wait with no semaphore to wake it, where it *is* the keystroke
    /// latency and so has to stay inside §3.4's 60 ms budget.
    const FALLBACK_POLL_MS: u64 = 4;

    fn current_foreground() -> isize {
        // SAFETY: no arguments; a null return is a valid "no foreground".
        unsafe { GetForegroundWindow().0 as isize }
    }

    /// A hook thread clears `HOOK_THREAD` on its way out, but only if it is
    /// still the thread the static names.
    ///
    /// The compare-exchange is the same shape `window_store` uses, and it is
    /// here for the same reason: a first hook thread that came down late used to
    /// store a flat `0` over the id of the *second* one that had already
    /// replaced it, after which `stop_hook_thread` had no id to post `WM_QUIT`
    /// to and the live hook could never be taken down again.
    fn release_hook_thread(id: u32) -> bool {
        HOOK_THREAD
            .compare_exchange(id, 0, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
    }

    /// Starts the hook thread, or declines because one is already up.
    ///
    /// Refusing rather than starting a second is what stops the SN-7 reinstall
    /// path from stacking hook threads: two of them would mean two
    /// `WH_KEYBOARD_LL` handles and one `KEY_HOOK` static to hold them, so one
    /// hook would be left installed with nothing left that could unhook it.
    fn start_hook_thread() {
        let mut slot = HOOK_THREAD_HANDLE.lock().unwrap_or_else(|e| e.into_inner());
        if slot.is_some() || HOOK_THREAD.load(Ordering::SeqCst) != 0 {
            tracing::warn!("flux: the snippet hook thread is already up; not starting a second");
            return;
        }
        // Before the spawn: a thread that has not started cannot be the one a
        // previous stop was about, and a flag left set would stop it on sight.
        STOP_REQUESTED.store(false, Ordering::SeqCst);
        match std::thread::Builder::new()
            .name("flux-keyhook".into())
            .spawn(|| {
                let id = current_thread_id();
                hook_thread();
                // A no-op when the install failed, which unpublishes the id on
                // its way out rather than leaving one nothing will pump.
                release_hook_thread(id);
            }) {
            Ok(handle) => *slot = Some(handle),
            Err(e) => tracing::warn!("flux: could not start the snippet hook thread: {e}"),
        }
    }

    /// Ends the hook thread and waits for it to let go of the hooks.
    ///
    /// A real join, because `start_hook_thread` follows this immediately on the
    /// SN-7 path and refuses while a thread is still up: a bounded wait that
    /// gave up early used to leave the first thread holding a hook handle and
    /// the second one never starting.
    ///
    /// The join is unbounded, which is safe because every thread this waits on
    /// is one of two: a thread whose id is published, which has a message queue
    /// and a pump for the `WM_QUIT` below to end, or a thread that has not
    /// published one yet, which reads `STOP_REQUESTED` the moment it does and
    /// leaves without pumping at all. There is no third.
    fn stop_hook_thread() {
        let mut slot = HOOK_THREAD_HANDLE.lock().unwrap_or_else(|e| e.into_inner());
        // Before the load, not after: the thread reads this flag right after it
        // publishes the id this load is about, and the two orders are only
        // exhaustive if each side writes before it reads. Under the handle lock
        // so it cannot land on a thread `start_hook_thread` spawns in between.
        STOP_REQUESTED.store(true, Ordering::SeqCst);
        let handle = slot.take();
        let thread = HOOK_THREAD.load(Ordering::SeqCst);
        if thread != 0 {
            // SAFETY: posting `WM_QUIT` to a thread id; a stale id fails rather
            // than reaching anything.
            unsafe {
                let _ = PostThreadMessageW(thread, WM_QUIT, WPARAM(0), LPARAM(0));
            }
        }
        // Held through the post so the id posted to is the thread this stop
        // took the handle of, not one a concurrent start has since published.
        // The hook thread never takes this lock, so the join cannot wait on it.
        drop(slot);
        if let Some(handle) = handle {
            let _ = handle.join();
        }
    }

    /// `GetLastInputInfo`'s tick, or `0` when it will not answer — which
    /// `hook_lost` reads as the past and never as a strike.
    pub(super) fn system_last_input_tick() -> u32 {
        let mut info = LASTINPUTINFO {
            cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
            dwTime: 0,
        };
        // SAFETY: `cbSize` is filled as the API requires and the struct is ours.
        unsafe {
            if GetLastInputInfo(&mut info).as_bool() {
                info.dwTime
            } else {
                0
            }
        }
    }

    fn current_thread_id() -> u32 {
        // SAFETY: no arguments, no failure mode.
        unsafe { windows::Win32::System::Threading::GetCurrentThreadId() }
    }

    /// SN-8's gate, applied. Idempotent in both directions.
    pub fn set_running(app: &tauri::AppHandle, want: bool) {
        if want == RUNNING.swap(want, Ordering::SeqCst) {
            return;
        }
        if want {
            start_hook_thread();
            let app = app.clone();
            std::thread::Builder::new()
                .name("flux-snippet-worker".into())
                .spawn(move || {
                    let worker = app.clone();
                    let started = Instant::now();
                    let ended = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        worker_thread(worker)
                    }));
                    // A worker that panicked left `RUNNING` set, so nothing
                    // could start another, and left the keyboard hook installed
                    // with nobody reading it, which PA-19 forbids. Take both
                    // down, then start again a bounded number of times: a
                    // panic that repeats is a bug to leave stopped, not to spin
                    // on.
                    if ended.is_err() && RUNNING.swap(false, Ordering::SeqCst) {
                        stop_hook_thread();
                        // Three in a row, like `REINSTALLS`: a worker that ran
                        // for a while before failing starts the count again.
                        static RESTARTS: AtomicU32 = AtomicU32::new(0);
                        if started.elapsed() > std::time::Duration::from_secs(60) {
                            RESTARTS.store(0, Ordering::SeqCst);
                        }
                        if RESTARTS.fetch_add(1, Ordering::SeqCst) < 3 {
                            tracing::error!("flux: the snippet worker stopped; starting it again");
                            // Through `refresh` rather than `set_running(true)`:
                            // it starts the hook only if expansion is still on
                            // and there is a trigger, so a user who switched it
                            // off while this was unwinding stays switched off.
                            crate::keyhook::refresh(&app);
                        } else {
                            tracing::error!(
                                "flux: the snippet worker keeps stopping; text expansion is off until Flux restarts"
                            );
                        }
                    }
                })
                .map(|_| ())
                .unwrap_or_else(|e| {
                    tracing::warn!("flux: could not start the snippet worker: {e}")
                });
        } else {
            // Joined rather than merely asked to quit: on the `RunEvent::Exit`
            // path this is the last chance to see the hooks unhooked, and the
            // worker's own loop ends on the `RUNNING` flag this call just
            // cleared.
            stop_hook_thread();
        }
    }

    /// The [`Installer`] the tests' fake stands in for.
    #[derive(Default)]
    pub struct WinInstaller {
        pub app: Option<tauri::AppHandle>,
    }

    impl Installer for WinInstaller {
        fn install(&mut self) -> Result<(), String> {
            let app = self.app.as_ref().ok_or("no app handle")?;
            set_running(app, true);
            Ok(())
        }
        fn uninstall(&mut self) {
            if let Some(app) = self.app.as_ref() {
                set_running(app, false);
            }
        }
        fn installed(&self) -> bool {
            RUNNING.load(Ordering::SeqCst)
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn the_non_printing_set_is_sn_6s_list() {
            use windows::Win32::UI::Input::KeyboardAndMouse::{
                VK_A, VK_DELETE, VK_ESCAPE, VK_F5, VK_RETURN, VK_SPACE,
            };
            for vk in [VK_RETURN, VK_ESCAPE, VK_DELETE, VK_F5] {
                assert!(is_non_printing(vk.0), "{vk:?}");
            }
            for vk in [VK_A, VK_SPACE] {
                assert!(!is_non_printing(vk.0), "{vk:?}");
            }
        }

        /// The orphan that used to zero the wrong thread's statics.
        ///
        /// No real hook is installed: what is under test is the bookkeeping —
        /// that a second thread is refused while one is up, and that a first
        /// thread coming down late clears `HOOK_THREAD` only if it is still the
        /// thread the static names.
        #[test]
        fn a_late_first_hook_thread_does_not_zero_the_seconds_statics() {
            let _guard = STATICS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
            let restore = HOOK_THREAD.swap(0, Ordering::SeqCst);

            // Thread #1 is up.
            HOOK_THREAD.store(4242, Ordering::SeqCst);
            start_hook_thread();
            assert!(
                HOOK_THREAD_HANDLE
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .is_none(),
                "a second hook thread was spawned while the first was up"
            );

            // #1 is stopped and #2 takes its place; #1 then finally exits.
            HOOK_THREAD.store(99, Ordering::SeqCst);
            assert!(
                !release_hook_thread(4242),
                "#1 claimed a static it had lost"
            );
            assert_eq!(HOOK_THREAD.load(Ordering::SeqCst), 99);

            // #2's own exit does clear it.
            assert!(release_hook_thread(99));
            assert_eq!(HOOK_THREAD.load(Ordering::SeqCst), 0);

            HOOK_THREAD.store(restore, Ordering::SeqCst);
        }

        /// The stop that arrives before the hook is installed.
        ///
        /// The thread is `hook_thread`'s prologue with the hooks left out — the
        /// `PeekMessageW` that brings the queue into existence, the publish, a
        /// pause standing in for `SetWindowsHookExW`, then the same pump — which
        /// is as much of it as a test without a desktop hook can run. That
        /// `stop_hook_thread` returns at all is the assertion: with the id
        /// published only after the install it found a `0`, posted nothing, and
        /// joined a thread that would have pumped for the life of the process.
        #[test]
        fn a_stop_before_the_install_still_ends_the_hook_thread() {
            let _guard = STATICS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
            let restore = HOOK_THREAD.swap(0, Ordering::SeqCst);

            let (ready, is_ready) = std::sync::mpsc::channel();
            let handle = std::thread::spawn(move || {
                // SAFETY: the same calls `hook_thread` makes, on the thread that
                // owns the queue they are about.
                unsafe {
                    let mut msg = MSG::default();
                    let _ = PeekMessageW(&mut msg, None, WM_USER, WM_USER, PM_NOREMOVE);
                    let id = current_thread_id();
                    HOOK_THREAD.store(id, Ordering::SeqCst);
                    let _ = ready.send(());
                    // Where the install would be. The `WM_QUIT` lands during
                    // this, and has to survive until the pump below reads it.
                    std::thread::sleep(Duration::from_millis(50));
                    while GetMessageW(&mut msg, None, 0, 0).as_bool() {}
                    release_hook_thread(id);
                }
            });
            is_ready
                .recv()
                .expect("the stand-in thread published its id");
            *HOOK_THREAD_HANDLE.lock().unwrap_or_else(|e| e.into_inner()) = Some(handle);

            stop_hook_thread();
            assert_eq!(
                HOOK_THREAD.load(Ordering::SeqCst),
                0,
                "the thread joined without clearing the id it published"
            );

            STOP_REQUESTED.store(false, Ordering::SeqCst);
            HOOK_THREAD.store(restore, Ordering::SeqCst);
        }

        /// The stop that arrives before the id is published, which no `WM_QUIT`
        /// can answer because there is nothing yet to post it to.
        ///
        /// The same stand-in prologue, with `STOP_REQUESTED` already set — the
        /// state `stop_hook_thread` leaves behind when it runs a few
        /// instructions after the spawn. Nothing is posted here at all: the
        /// thread ending is the assertion, and before the flag it would have
        /// installed the hook and pumped for the life of the process.
        #[test]
        fn a_stop_before_the_publish_ends_the_hook_thread_without_a_wm_quit() {
            let _guard = STATICS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
            let restore = HOOK_THREAD.swap(0, Ordering::SeqCst);
            STOP_REQUESTED.store(true, Ordering::SeqCst);

            let (went, how_it_went) = std::sync::mpsc::channel();
            let handle = std::thread::spawn(move || {
                // SAFETY: the same calls `hook_thread` makes, on the thread that
                // owns the queue they are about.
                unsafe {
                    let mut msg = MSG::default();
                    let _ = PeekMessageW(&mut msg, None, WM_USER, WM_USER, PM_NOREMOVE);
                    let id = current_thread_id();
                    HOOK_THREAD.store(id, Ordering::SeqCst);
                    if STOP_REQUESTED.load(Ordering::SeqCst) {
                        release_hook_thread(id);
                        let _ = went.send("left before installing");
                        return;
                    }
                    while GetMessageW(&mut msg, None, 0, 0).as_bool() {}
                    release_hook_thread(id);
                    let _ = went.send("pumped");
                }
            });

            handle.join().expect("the stand-in thread ended on its own");
            assert_eq!(how_it_went.recv().ok(), Some("left before installing"));
            assert_eq!(
                HOOK_THREAD.load(Ordering::SeqCst),
                0,
                "the thread left without clearing the id it published"
            );

            STOP_REQUESTED.store(false, Ordering::SeqCst);
            HOOK_THREAD.store(restore, Ordering::SeqCst);
        }

        #[test]
        fn a_key_up_translates_to_nothing_and_ctrl_c_is_a_chord() {
            let mut t = Translator::new();
            let dn = |vk: u16| RawKey {
                vk: vk as u32,
                scan: 0,
                flags: 0,
                time: 0,
            };
            let up = |vk: u16| RawKey {
                vk: vk as u32,
                scan: 0,
                flags: LLKHF_UP,
                time: 0,
            };

            assert_eq!(t.translate(up(VK_LCONTROL.0)), None);
            assert_eq!(t.translate(dn(VK_LCONTROL.0)), Some(Key::Chord));
            assert_eq!(t.translate(dn(b'C' as u16)), Some(Key::Chord));
            t.translate(up(VK_LCONTROL.0));
            // With the modifier released, an ordinary key is a character again.
            assert!(matches!(t.translate(dn(b'C' as u16)), Some(Key::Char(_))));
        }

        /// SN-5's budget, measured: 100,000 synthetic events through the hook
        /// procedure, timed with `QueryPerformanceCounter`, p99 under 0.05 ms
        /// and max under the 0.2 ms hard ceiling. Both clauses, because SN-5
        /// states both: "a bench harness posts 100,000 synthetic events through
        /// the procedure and asserts p99 **and max** against the budget".
        ///
        /// `#[ignore]` because it is a bench, not a check — a loaded CI runner
        /// would fail it for being loaded, and what the number means depends on
        /// the machine it was taken on.
        ///
        /// The procedure is called directly rather than driven through Windows,
        /// so `CallNextHookEx` runs with a null handle and forwards to whatever
        /// else is on this desktop's chain. That is included in the measurement
        /// on purpose: it is part of what the procedure costs in production,
        /// and excluding it would flatter the number.
        #[test]
        #[ignore = "bench: 100,000 events through the hook procedure"]
        fn the_hook_procedure_stays_inside_its_budget() {
            use windows::Win32::System::Performance::{
                QueryPerformanceCounter, QueryPerformanceFrequency,
            };

            const EVENTS: usize = 100_000;
            let mut freq = 0i64;
            // SAFETY: both take a pointer to a local the call fills.
            unsafe {
                QueryPerformanceFrequency(&mut freq).unwrap();
            }
            assert!(freq > 0);

            let mut samples = Vec::with_capacity(EVENTS);
            for i in 0..EVENTS {
                let raw = KBDLLHOOKSTRUCT {
                    vkCode: b'a' as u32 + (i % 26) as u32,
                    scanCode: 30,
                    flags: Default::default(),
                    time: i as u32,
                    dwExtraInfo: 0,
                };
                let lparam = LPARAM(&raw as *const KBDLLHOOKSTRUCT as isize);
                let mut start = 0i64;
                let mut end = 0i64;
                // SAFETY: `lparam` points at a live `KBDLLHOOKSTRUCT`, which is
                // exactly what the procedure is contracted to receive, and the
                // counters take pointers to locals.
                unsafe {
                    QueryPerformanceCounter(&mut start).unwrap();
                    hook_proc(0, WPARAM(0), lparam);
                    QueryPerformanceCounter(&mut end).unwrap();
                }
                samples.push(end - start);
                // The ring is `RING_SLOTS` deep and nothing else is draining it
                // here, so it is emptied per event: an overrunning ring would
                // be measuring the drop path rather than the push.
                while RING.pop().is_some() {}
            }

            samples.sort_unstable();
            let ticks_to_ms = |t: i64| (t as f64) * 1000.0 / (freq as f64);
            let p99 = ticks_to_ms(samples[EVENTS * 99 / 100]);
            let max = ticks_to_ms(samples[EVENTS - 1]);
            let median = ticks_to_ms(samples[EVENTS / 2]);
            // `println!` and not `tracing::warn!`: a test binary installs no
            // subscriber, so the numbers this bench exists to report were
            // going nowhere. `--nocapture` now prints them.
            println!(
                "SN-5 hook procedure over {EVENTS} events: \
                 median {median:.4} ms, p99 {p99:.4} ms, max {max:.4} ms"
            );
            assert!(p99 <= 0.05, "SN-5: p99 was {p99:.4} ms, budget is 0.05 ms");
            // The other half of SN-5's budget, and the half that matters to
            // Windows: `LowLevelHooksTimeout` removes a hook that overruns, and
            // it removes it on a single event rather than on a percentile. A
            // p99 inside budget with a long tail above the ceiling is a hook
            // that gets silently uninstalled, which is the failure this bench
            // exists to catch.
            assert!(
                max <= 0.2,
                "SN-5: max was {max:.4} ms, the hard ceiling is 0.2 ms"
            );
        }

        /// SN-7's acceptance, on a real desktop: take the hook away the way
        /// Windows does, and the watchdog must put it back and leave the user
        /// a message.
        ///
        /// `UnhookWindowsHookEx` from outside the hook thread is the closest
        /// reachable stand-in for the silent removal — it is the same end
        /// state, a handle we still believe in that delivers nothing — and it
        /// is why the check cannot be the handle alone.
        #[test]
        #[ignore = "desktop: installs and forcibly removes a real WH_KEYBOARD_LL hook"]
        fn a_removed_hook_is_reinstalled_and_reported() {
            let _guard = STATICS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
            let _ = crate::snippets::take_strip();

            start_hook_thread();
            std::thread::sleep(Duration::from_millis(200));
            let handle = KEY_HOOK.load(Ordering::SeqCst);
            assert_ne!(handle, 0);

            // SAFETY: a handle this test just watched the hook thread publish.
            unsafe {
                let _ = UnhookWindowsHookEx(HHOOK(handle as *mut std::ffi::c_void));
            }
            // What the worker would see one tick later: our stamp frozen while
            // the system's ran on.
            LAST_SEEN_TICK.store(
                system_last_input_tick().wrapping_sub(60_000),
                Ordering::Relaxed,
            );
            assert!(hook_lost(
                system_last_input_tick(),
                LAST_SEEN_TICK.load(Ordering::Relaxed),
                LIVENESS_THRESHOLD_MS,
            ));

            assert_eq!(note_reinstall(), Watch::Reinstall);
            crate::snippets::queue_strip(REINSTALL_MESSAGE.into());
            stop_hook_thread();
            start_hook_thread();
            std::thread::sleep(Duration::from_millis(200));

            assert_ne!(KEY_HOOK.load(Ordering::SeqCst), 0);
            assert_eq!(
                crate::snippets::take_strip().as_deref(),
                Some(REINSTALL_MESSAGE)
            );

            let thread = HOOK_THREAD.load(Ordering::SeqCst);
            // SAFETY: a live thread id from this process.
            unsafe {
                let _ = PostThreadMessageW(thread, WM_QUIT, WPARAM(0), LPARAM(0));
            }
            std::thread::sleep(Duration::from_millis(200));
            REINSTALLS.store(0, Ordering::SeqCst);
            GAVE_UP.store(false, Ordering::SeqCst);
        }

        /// The real hook, on a real desktop. `#[ignore]` per §3.4: it installs
        /// a global keyboard hook, which is not something a CI runner should
        /// have happen to it.
        #[test]
        #[ignore = "desktop: installs a real WH_KEYBOARD_LL hook"]
        fn the_hook_installs_and_comes_back_down() {
            start_hook_thread();
            std::thread::sleep(Duration::from_millis(200));
            assert_ne!(KEY_HOOK.load(Ordering::SeqCst), 0);
            let thread = HOOK_THREAD.load(Ordering::SeqCst);
            // SAFETY: a live thread id from this process.
            unsafe {
                let _ = PostThreadMessageW(thread, WM_QUIT, WPARAM(0), LPARAM(0));
            }
            std::thread::sleep(Duration::from_millis(200));
            assert_eq!(KEY_HOOK.load(Ordering::SeqCst), 0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snip(trigger: &str) -> Snippet {
        Snippet {
            id: trigger.into(),
            trigger: trigger.into(),
            name: trigger.into(),
            body: String::new(),
            case_sensitive: false,
            word_boundary: true,
            enabled: true,
            created_ms: 0,
            last_used_ms: 0,
            use_count: 0,
        }
    }

    fn units(s: &str) -> Vec<u16> {
        s.encode_utf16().collect()
    }

    fn type_str(buffer: &mut TriggerBuffer, s: &str, now: u64) {
        for c in s.chars() {
            feed(buffer, Key::Char(c), now);
        }
    }

    // --- SN-5, the ring ---------------------------------------------------

    #[test]
    fn the_ring_round_trips_in_order() {
        let ring = Ring::new();
        for vk in 1..=5u32 {
            ring.push(RawKey {
                vk,
                ..Default::default()
            });
        }
        let got: Vec<u32> = std::iter::from_fn(|| ring.pop()).map(|k| k.vk).collect();
        assert_eq!(got, vec![1, 2, 3, 4, 5]);
    }

    #[test]
    fn a_full_ring_drops_the_oldest_rather_than_blocking() {
        let ring = Ring::new();
        for vk in 0..(RING_SLOTS as u32 + 10) {
            ring.push(RawKey {
                vk,
                ..Default::default()
            });
        }
        // The producer never notices the overrun — it has no business reading
        // `tail` — so the loss is counted by the consumer, on the pop that
        // steps over it. Eleven, not ten: the ring keeps `RING_SLOTS - 1`
        // entries, because the slot `head` names belongs to the producer.
        assert_eq!(ring.dropped(), 0);
        let first = ring.pop().unwrap().vk;
        assert_eq!(ring.dropped(), 11);
        // The eleven oldest went; the newest are all still there.
        assert_eq!(first, 11);
        let mut last = first;
        let mut kept = 1;
        while let Some(k) = ring.pop() {
            last = k.vk;
            kept += 1;
        }
        assert_eq!(last, RING_SLOTS as u32 + 9);
        assert_eq!(kept, RING_SLOTS - 1);
    }

    /// The exactly-full ring, which used to hand the consumer the very slot the
    /// producer was writing.
    #[test]
    fn an_exactly_full_ring_leaves_the_writers_slot_alone() {
        let ring = Ring::new();
        for vk in 0..RING_SLOTS as u32 {
            ring.push(RawKey {
                vk,
                ..Default::default()
            });
        }
        // `head` and the untouched `tail` name the same slot here. The consumer
        // steps off it rather than reading it, which costs the oldest entry.
        assert_eq!(ring.pop().unwrap().vk, 1);
        assert_eq!(ring.dropped(), 1);
    }

    /// The one arithmetic both halves of `pop` — the jump and the seqlock check
    /// after the copy — ask, at the distances where it changes its answer.
    #[test]
    fn the_lap_test_starts_at_exactly_ring_slots() {
        let slots = RING_SLOTS as u64;
        assert!(!lapped(0, 0));
        assert!(!lapped(slots - 1, 0), "one short of the writer's slot");
        assert!(lapped(slots, 0), "the same slot as the writer");
        assert!(lapped(slots + 1, 0));
        // The indices are free-running counters, so the distance has to survive
        // `head` wrapping past `u64::MAX` while `tail` has not.
        let tail = u64::MAX - 10;
        assert!(!lapped(tail.wrapping_add(slots - 1), tail));
        assert!(lapped(tail.wrapping_add(slots), tail));
    }

    // --- SN-6, the buffer -------------------------------------------------

    #[test]
    fn typing_two_hundred_characters_leaves_a_sixty_four_unit_buffer() {
        let mut b = TriggerBuffer::new();
        type_str(&mut b, &"x".repeat(200), 1_000);
        assert_eq!(b.as_slice().len(), BUFFER_UNITS);
    }

    #[test]
    fn a_trigger_straddling_the_buffer_ceiling_still_fires() {
        let mut b = TriggerBuffer::new();
        type_str(&mut b, &"x".repeat(63), 1_000);
        type_str(&mut b, " ;sig", 1_000);
        assert!(match_trigger(b.as_slice(), &[snip(";sig")]).is_some());
    }

    #[test]
    fn every_reset_condition_empties_the_buffer() {
        // `CLICKED` and `FOREGROUND_CHANGED` are process-wide and this test
        // asserts what it put in them comes back out.
        let _guard = STATICS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        for (key, expected) in [
            (Key::NonPrinting, Reset::NonPrinting),
            (Key::Chord, Reset::Chord),
        ] {
            let mut b = TriggerBuffer::new();
            type_str(&mut b, ";sig", 1_000);
            assert_eq!(feed(&mut b, key, 1_000), Fed::Reset(expected));
            assert!(
                b.is_empty(),
                "{expected:?} left {} units",
                b.as_slice().len()
            );
        }

        // Idle: ten seconds of nothing.
        let mut b = TriggerBuffer::new();
        type_str(&mut b, ";sig", 1_000);
        assert_eq!(
            feed(&mut b, Key::NonPrinting, 1_000 + IDLE_RESET_MS),
            Fed::Reset(Reset::Idle)
        );
        assert!(b.is_empty());

        // Click and focus change arrive out of band and are taken once each.
        CLICKED.store(true, Ordering::Relaxed);
        assert_eq!(take_async_resets(), Some(Reset::Click));
        assert_eq!(take_async_resets(), None);
        note_foreground_change();
        assert_eq!(take_async_resets(), Some(Reset::FocusChange));
        assert_eq!(take_async_resets(), None);

        // And the sixth: a successful expansion, which the worker signals by
        // clearing directly.
        let mut b = TriggerBuffer::new();
        type_str(&mut b, ";sig", 1_000);
        b.clear();
        assert!(b.is_empty());
    }

    #[test]
    fn the_idle_gap_does_not_swallow_the_keystroke_that_observed_it() {
        let mut b = TriggerBuffer::new();
        type_str(&mut b, "abc", 1_000);
        assert_eq!(
            feed(&mut b, Key::Char('z'), 1_000 + IDLE_RESET_MS),
            Fed::Match
        );
        assert_eq!(b.as_slice(), units("z"));
    }

    #[test]
    fn backspace_removes_one_unit_rather_than_resetting() {
        let mut b = TriggerBuffer::new();
        type_str(&mut b, ";siy", 1_000);
        feed(&mut b, Key::Backspace, 1_000);
        feed(&mut b, Key::Char('g'), 1_000);
        assert_eq!(b.as_slice(), units(";sig"));
    }

    #[test]
    fn a_trigger_typed_across_a_foreground_change_does_not_fire() {
        let _guard = STATICS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut b = TriggerBuffer::new();
        type_str(&mut b, ";si", 1_000);
        note_foreground_change();
        if take_async_resets().is_some() {
            b.clear();
        }
        type_str(&mut b, "g", 1_000);
        assert!(match_trigger(b.as_slice(), &[snip(";sig")]).is_none());
    }

    #[test]
    fn the_buffer_does_not_print_itself() {
        let mut b = TriggerBuffer::new();
        type_str(&mut b, "hunter2", 1_000);
        let dumped = format!("{b:?}");
        assert!(!dumped.contains("hunter2"), "{dumped}");
        assert!(dumped.contains("redacted"));
    }

    // --- matching ---------------------------------------------------------

    #[test]
    fn the_longest_trigger_wins() {
        let set = vec![snip(";s"), snip(";sig")];
        assert_eq!(
            match_trigger(&units("hello ;sig"), &set).unwrap().trigger,
            ";sig"
        );
    }

    #[test]
    fn the_word_boundary_rule_stops_addr_firing_inside_readdress() {
        let mut s = snip("addr");
        s.word_boundary = true;
        assert!(match_trigger(&units("readdr"), &[s.clone()]).is_none());
        assert!(match_trigger(&units("my addr"), &[s.clone()]).is_some());
        // At the very start of the buffer there is no word in front of it.
        assert!(match_trigger(&units("addr"), &[s]).is_some());
    }

    #[test]
    fn word_boundary_off_fires_inside_a_word() {
        let mut s = snip("addr");
        s.word_boundary = false;
        assert!(match_trigger(&units("readdr"), &[s]).is_some());
    }

    #[test]
    fn matching_is_case_insensitive_unless_the_snippet_says_otherwise() {
        let s = snip(";sig");
        assert!(match_trigger(&units(";SIG"), std::slice::from_ref(&s)).is_some());
        let mut cs = s;
        cs.case_sensitive = true;
        assert!(match_trigger(&units(";SIG"), &[cs.clone()]).is_none());
        assert!(match_trigger(&units(";sig"), &[cs]).is_some());
    }

    #[test]
    fn a_disabled_or_untriggered_snippet_never_matches() {
        let mut off = snip(";sig");
        off.enabled = false;
        assert!(match_trigger(&units(";sig"), &[off]).is_none());
        let overlay_only = snip("");
        assert!(match_trigger(&units("anything"), &[overlay_only]).is_none());
    }

    // --- SN-7 -------------------------------------------------------------

    #[test]
    fn the_watchdog_reinstalls_three_times_and_then_gives_up() {
        assert_eq!(watchdog(true, 0), Watch::Fine);
        assert_eq!(watchdog(false, 0), Watch::Reinstall);
        assert_eq!(watchdog(false, 2), Watch::Reinstall);
        assert_eq!(watchdog(false, MAX_REINSTALLS), Watch::GiveUp);
    }

    /// SN-7's UIPI gate: input a medium-integrity hook was never going to see
    /// is not a hook Windows took away.
    #[test]
    fn input_uipi_hid_from_us_is_not_a_lost_hook() {
        use crate::inject::{RID_HIGH, RID_MEDIUM};

        // An elevated foreground: our hooks see nothing and nothing is wrong.
        assert!(!liveness_is_evidence(
            true,
            Some(RID_HIGH),
            Some(RID_MEDIUM)
        ));
        // A foreground we can type into: the comparison means what it says.
        assert!(liveness_is_evidence(
            true,
            Some(RID_MEDIUM),
            Some(RID_MEDIUM)
        ));
        // The secure desktop — nothing whose integrity we can read is in front.
        assert!(!liveness_is_evidence(true, None, Some(RID_MEDIUM)));
        assert!(!liveness_is_evidence(true, Some(RID_MEDIUM), None));
    }

    /// Item 3's fallback: without the mouse hook the liveness half is off, and
    /// the watchdog is left with `KEY_HOOK == 0` alone.
    #[test]
    fn without_the_mouse_hook_the_liveness_half_is_not_consulted() {
        use crate::inject::RID_MEDIUM;

        assert!(!liveness_is_evidence(
            false,
            Some(RID_MEDIUM),
            Some(RID_MEDIUM)
        ));
        // Our own handle going to zero is still a failing tick, because that
        // one does not depend on `GetLastInputInfo` at all.
        assert_eq!(tick(0, true, false), (1, false));
        assert_eq!(tick(1, true, false), (0, true));
    }

    #[test]
    fn one_failing_tick_is_not_a_strike_and_a_clean_one_forgets_it() {
        // Two in a row, and only then.
        assert_eq!(tick(0, false, true), (1, false));
        assert_eq!(tick(1, false, true), (0, true));
        // A clean tick in between puts the count back.
        assert_eq!(tick(1, false, false), (0, false));
        assert_eq!(tick(0, false, false), (0, false));
    }

    #[test]
    fn a_clean_tick_puts_the_reinstall_count_back_to_zero() {
        let _guard = STATICS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        REINSTALLS.store(0, Ordering::SeqCst);
        GAVE_UP.store(false, Ordering::SeqCst);

        assert_eq!(note_reinstall(), Watch::Reinstall);
        assert_eq!(note_reinstall(), Watch::Reinstall);
        // Two strikes hours apart used to add up to a give-up. A tick that
        // found the hook alive clears them.
        clear_reinstalls();
        assert_eq!(note_reinstall(), Watch::Reinstall);
        assert!(!GAVE_UP.load(Ordering::SeqCst));

        REINSTALLS.store(0, Ordering::SeqCst);
        GAVE_UP.store(false, Ordering::SeqCst);
    }

    /// SN-7's decision logic, which is the half of the acceptance test that
    /// does not need a real hook.
    #[test]
    fn input_the_hooks_did_not_see_reads_as_a_lost_hook() {
        // Ours is current: nothing was missed.
        assert!(!hook_lost(1_000_000, 1_000_000, LIVENESS_THRESHOLD_MS));
        // Inside the threshold is jitter between two clocks, not a strike.
        assert!(!hook_lost(1_004_999, 1_000_000, LIVENESS_THRESHOLD_MS));
        // Past it, input reached Windows and did not reach us.
        assert!(hook_lost(1_060_000, 1_000_000, LIVENESS_THRESHOLD_MS));
    }

    #[test]
    fn liveness_survives_the_tick_counter_wrapping() {
        // The system crossed 2^32 six seconds after our last stamp.
        assert!(hook_lost(5_000, u32::MAX - 1_000, LIVENESS_THRESHOLD_MS));
        // And the other direction — our stamp ahead of the system's, which is
        // the ordering a scheduling delay produces — is never a strike.
        assert!(!hook_lost(1_000_000, 1_060_000, LIVENESS_THRESHOLD_MS));
    }

    #[test]
    fn a_hook_that_has_seen_nothing_yet_is_not_a_strike() {
        assert!(!hook_lost(u32::MAX / 4, 0, LIVENESS_THRESHOLD_MS));
    }

    // --- SN-8 -------------------------------------------------------------

    #[derive(Default)]
    struct FakeInstaller {
        installs: u32,
        uninstalls: u32,
        up: bool,
    }

    impl Installer for FakeInstaller {
        fn install(&mut self) -> Result<(), String> {
            self.installs += 1;
            self.up = true;
            Ok(())
        }
        fn uninstall(&mut self) {
            self.uninstalls += 1;
            self.up = false;
        }
        fn installed(&self) -> bool {
            self.up
        }
    }

    #[test]
    fn with_the_flag_off_the_hook_is_never_installed() {
        let mut i = FakeInstaller::default();
        reconcile(&mut i, false, &[snip(";sig")]).unwrap();
        reconcile(&mut i, false, &[snip(";sig")]).unwrap();
        assert_eq!(i.installs, 0);
    }

    #[test]
    fn with_the_flag_on_the_hook_is_installed_exactly_once() {
        let mut i = FakeInstaller::default();
        for _ in 0..5 {
            reconcile(&mut i, true, &[snip(";sig")]).unwrap();
        }
        assert_eq!(i.installs, 1);
    }

    #[test]
    fn the_hook_comes_down_when_the_last_trigger_goes_away() {
        let mut i = FakeInstaller::default();
        reconcile(&mut i, true, &[snip(";sig")]).unwrap();
        reconcile(&mut i, true, &[snip("")]).unwrap();
        assert_eq!(i.uninstalls, 1);
        assert!(!i.installed());
    }

    /// The two calls `config::set_config` makes, in the order it makes them,
    /// over a false → true → false round trip.
    ///
    /// This is the regression that matters for PA-19: before `set_config` was
    /// wired to the hook, the second `false` here changed `EXPAND_ENABLED` and
    /// left `WH_KEYBOARD_LL` installed until the next restart.
    #[test]
    fn a_config_round_trip_installs_then_uninstalls() {
        let _guard = STATICS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut i = FakeInstaller::default();
        let set = [snip(";sig")];

        // What `refresh` does, minus the `AppHandle` it uses only to read the
        // snippet set: set the flag, then reconcile against it.
        let apply = |on: bool, i: &mut FakeInstaller| {
            set_expand_enabled(on);
            reconcile(i, expand_enabled(), &set).unwrap();
        };

        apply(false, &mut i);
        assert_eq!((i.installs, i.uninstalls), (0, 0));
        apply(true, &mut i);
        assert_eq!((i.installs, i.uninstalls), (1, 0));
        apply(false, &mut i);
        assert_eq!((i.installs, i.uninstalls), (1, 1));
        assert!(!i.installed());

        set_expand_enabled(false);
    }

    #[test]
    fn expansion_on_with_no_triggers_installs_nothing() {
        assert!(!should_install(true, &[]));
        assert!(!should_install(true, &[snip("")]));
        assert!(!should_install(false, &[snip(";sig")]));
        assert!(should_install(true, &[snip(";sig")]));
    }
}
