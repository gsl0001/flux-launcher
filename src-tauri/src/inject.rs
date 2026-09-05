//! Putting text into somebody else's window: the plan, the exclusions, and the
//! one place that talks to `SendInput` (section 04, FR-2 to FR-5, SN-10 to
//! SN-12).
//!
//! # What is here and what is section 03's
//!
//! FR-2 says focus return is **section 03's verified switch chain (WS-5) and
//! not a second implementation**. [`return_to_prior`] is the only function in
//! Flux's snippet path that reaches the foreground, and it is a thin wrapper
//! over `window_focus::switch_to_window` — WS-5's chain, WS-6's verification
//! and its 450 ms ceiling — that maps the typed outcome onto FR-2 step 4's
//! wording. It re-implements none of it, and it passes `identity_key: None`
//! on purpose: WS-13 must not re-resolve a paste target, because a paste has
//! to land in the window the user was actually in and never in a look-alike.
//!
//! FR-1 (recording the pre-overlay foreground window) has no owner in section
//! 03's window store, which keeps a per-hwnd MRU ledger rather than a
//! per-showing record, so [`record_prior`] is it: one HWND, written by the
//! show path before the overlay takes the foreground and cleared when it is
//! used.
//!
//! # Why the planning is separated from the sending
//!
//! Every rule with a number — the 512-unit strategy boundary, the backspace
//! count in UTF-16 code units, the ≤ 20-event batches, the caret walk-back — is
//! a pure function over data here, and the Windows call is a thin sink at the
//! bottom. That is what makes SN-10's "assert the exact event sequence" and
//! SN-12's "assert the boundary at exactly 512" tests that run on any machine
//! rather than desktop tests nobody runs.

use std::sync::atomic::{AtomicIsize, AtomicU32, Ordering};
use std::sync::Mutex;

/// SN-12's boundary, in UTF-16 code units. At or below it Flux types; above it
/// Flux pastes.
pub const SENDINPUT_MAX_UNITS: usize = 512;

/// SN-10: one `SendInput` call per batch of at most this many events, in order,
/// with no sleeps between them.
pub const MAX_BATCH: usize = 20;

/// FR-3: how long the target is given to settle after the foreground came back,
/// before anything is typed into it.
pub const SETTLE_MS: u64 = 30;

/// SN-11: the ceiling on the UI Automation password probe. Exceeded means
/// "assume password field", never "assume it is fine".
pub const UIA_TIMEOUT_MS: u64 = 20;

/// SN-12: how long the clipboard-paste path waits for the paste to be observed
/// before restoring what was there.
pub const PASTE_OBSERVE_MS: u64 = 250;

// ---------------------------------------------------------------------------
// SN-11 — the probe that stopped answering
// ---------------------------------------------------------------------------

/// How many probes in a row must time out before Flux says so.
///
/// Three rather than one because one timeout is ordinary: a UIA server that was
/// busy in the 20 ms after a trigger completed is not a wedged one, and a notice
/// per busy moment would train the user to ignore the notice. Three consecutive
/// misses is the shape of a provider that has stopped answering at all.
pub const PROBER_STRIKES: u32 = 3;

/// What the user is told when it has.
///
/// Worth saying because every refusal on this path is otherwise silent by
/// design (SN-10 step 1): a wedged provider makes fail-closed look exactly like
/// expansion having been switched off, and the user has no way to tell the two
/// apart from the outside.
/// It does not say "paused", because nothing was switched off: the gate is
/// still asking on every trigger and still refusing every answer it does not
/// get.
pub const PROBER_WEDGED: &str =
    "Flux could not check the focused field, so snippet expansion is being refused";

static PROBER_TIMEOUTS: AtomicU32 = AtomicU32::new(0);

/// SN-11 step 1's answer.
///
/// Three states rather than a `bool` and a flag because the two failures are
/// not the same failure. Both fail closed — [`Probe::is_password`] is true for
/// either — but only [`Probe::Answered`] says the prober is there.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Probe {
    /// The prober answered: true for a password field.
    Answered(bool),
    /// It did not answer inside the ceiling. The provider is wedged, or busy.
    TimedOut,
    /// There is no prober to answer: its thread never started, or it panicked
    /// and took the channel with it.
    Dead,
}

impl Probe {
    /// Fail-closed: true for a password field, and for every failure to find out
    /// whether it is one.
    pub fn is_password(self) -> bool {
        !matches!(self, Probe::Answered(false))
    }
}

/// What [`note_probe`] found, in the terms the caller reports in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Report {
    /// Nothing to say: an ordinary answer, or a strike that is not the third.
    Nothing,
    /// The strike that reaches [`PROBER_STRIKES`], and the only one.
    Wedged,
    /// The first answer after a wedge was reported.
    Recovered,
}

/// Records one probe's outcome and answers whether there is anything to say.
///
/// [`Report::Wedged`] on the strike that reaches [`PROBER_STRIKES`] and on no
/// other, so a provider that stays wedged is one notice rather than one per
/// keystroke that completes a trigger. Any probe that answers clears the count,
/// which is what re-arms the notice for the next wedge; if a notice had gone out
/// that answer is also the [`Report::Recovered`] that takes it back down.
///
/// A dead prober counts as a strike. It fails closed exactly as a timeout does,
/// and it repeats exactly as a timeout does — a prober whose thread is gone is
/// gone for the life of the process — so leaving it out of the count made the
/// one failure the user can do nothing about the one they are never told about.
pub fn note_probe(probe: Probe) -> Report {
    if matches!(probe, Probe::Answered(_)) {
        let seen = PROBER_TIMEOUTS.swap(0, Ordering::Relaxed);
        return if seen >= PROBER_STRIKES {
            Report::Recovered
        } else {
            Report::Nothing
        };
    }
    // The count stops at the strike that reports: past it there is nothing left
    // for it to say, and a count that stops cannot wrap.
    let struck = PROBER_TIMEOUTS
        .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |seen| {
            (seen < PROBER_STRIKES).then_some(seen + 1)
        })
        .is_ok_and(|seen| seen + 1 == PROBER_STRIKES);
    if struck {
        Report::Wedged
    } else {
        Report::Nothing
    }
}

/// Puts the strike count back to zero, for tests that drive [`note_probe`].
#[cfg(test)]
pub fn forget_probe_timeouts() {
    PROBER_TIMEOUTS.store(0, Ordering::Relaxed);
}

// ---------------------------------------------------------------------------
// FR-1 — the prior window
// ---------------------------------------------------------------------------

/// The foreground window at the moment the overlay was summoned.
///
/// `0` is "nothing recorded". A raw atomic rather than a struct behind a mutex
/// because the show path writes it on the main thread and the expansion worker
/// reads it, and an HWND is a word.
static PRIOR: AtomicIsize = AtomicIsize::new(0);

/// The title of the window `PRIOR` names, kept beside its own HWND (FR-2).
///
/// Not cleared by [`clear_prior`], and that is deliberate rather than an
/// oversight: the *handle* is the capability, so clearing it is what stops a
/// later showing pasting into a window whose showing has ended, while the title
/// is only ever used to word an error about a handle the caller already holds.
/// FR-2 step 4 needs that wording *after* step 1 has hidden the overlay — which
/// is the moment `lib/hide.ts` clears the record — so a title cleared with the
/// handle would never be readable when it is wanted. Storing the handle
/// alongside it is what keeps a stale title from being attached to a window it
/// does not belong to: [`prior_title`] answers only for a matching handle.
static PRIOR_TITLE: Mutex<(isize, String)> = Mutex::new((0, String::new()));

/// FR-1, called from the show path **before** the overlay takes the foreground.
///
/// ponytail: an HWND and a title, not the PID and exe path FR-1 also asks for.
/// The exe is wanted for SN-11's deny-list, which re-derives it from the HWND
/// at the moment it needs it — which is also the moment it is true. The title
/// cannot be re-derived that late: FR-2 step 4 names the window in an error
/// raised after the overlay hid and the window may already be gone, so it is
/// read here, while the window is definitely the one the user was in. Section
/// 03's window store keeps the full record; when it lands this becomes a read
/// of that (its `WindowInfo` carries the same title).
pub fn record_prior(hwnd: isize, title: String) {
    PRIOR.store(hwnd, Ordering::SeqCst);
    *title_record() = (hwnd, title);
}

pub fn clear_prior() {
    PRIOR.store(0, Ordering::SeqCst);
}

fn title_record() -> std::sync::MutexGuard<'static, (isize, String)> {
    // Poison is stepped over as `notices::queue` steps over it: one value with
    // no invariant a panic could half-write, and refusing it would mean an
    // error that names no window rather than an error that names the wrong one.
    PRIOR_TITLE.lock().unwrap_or_else(|e| e.into_inner())
}

/// How FR-2 step 4 names the window it could not switch back to.
///
/// The recorded title when it belongs to this handle, and the generic phrase
/// otherwise — a blank title (a window that has none) is the generic phrase
/// too, because "could not switch back to " is not a sentence.
pub fn prior_title(hwnd: isize) -> String {
    let record = title_record();
    if record.0 == hwnd && !record.1.is_empty() {
        return record.1.clone();
    }
    "the window you were in".to_string()
}

/// FR-1: the record belongs to one showing, so the showing ending ends it.
///
/// Called from `lib/hide.ts`, which is the one place a dismissal is announced
/// — Escape, a click outside, a launched row, a failed one. Without it the
/// record outlives its showing, and a later path that reads `prior()` without
/// a showing of its own would type into whatever window the user happened to
/// be in the *last* time the overlay came up.
///
/// It is safe against the expansion path because the ordering there is fixed
/// and the other way round: `SearchBar`'s `pick` awaits `run()` — which is
/// `snippets_expand`, and which takes the record and clears it itself — before
/// it calls `hide()`.
#[tauri::command(async)]
pub fn clear_prior_window() {
    clear_prior();
}

/// What FR-1 recorded, for a developer build only.
///
/// `#[cfg(debug_assertions)]` rather than a setting: the paste target is the
/// one thing in the snippet path with no visible state, so debugging "it typed
/// into the wrong window" otherwise means adding a print and rebuilding. It is
/// compiled out of a release build entirely, which is why it may return a raw
/// handle without PA-30 having anything to say about it.
#[cfg(debug_assertions)]
#[tauri::command(async)]
pub fn debug_prior_window() -> Option<isize> {
    prior()
}

pub fn prior() -> Option<isize> {
    match PRIOR.load(Ordering::SeqCst) {
        0 => None,
        h => Some(h),
    }
}

// ---------------------------------------------------------------------------
// FR-2 — the return to the prior window
// ---------------------------------------------------------------------------

/// Brings the window the user was in back to the foreground (FR-2).
///
/// FR-2 step 3, through T3's `window_focus::switch_to_window`: WS-5's chain
/// with its `IsWindow` guard and its
/// `AttachThreadInput`/`BringWindowToTop`/`SetForegroundWindow` sequence,
/// WS-6's poll-and-verify and its 450 ms ceiling. The `SwitchOutcome` it
/// returns is mapped onto FR-2 step 4's wording below.
///
/// Note what is deliberately *not* here: FR-2's step 1 (hiding the overlay
/// first) belongs to the caller on the frontend, because the awaited
/// `HIDE_SETTLED_EVENT` is `src/lib/hide.ts`'s and Rust has no business
/// half-implementing it; and WS-13's re-resolution by `identity_key` must
/// never apply to a paste, because a paste has to land in the window the user
/// was actually in and never in a look-alike.
pub fn return_to_prior(hwnd: isize) -> Result<(), String> {
    // FR-2 step 3: WS-5's chain in full, with WS-6's verification and its
    // 450 ms ceiling. `identity_key` is `None` deliberately — WS-13's
    // re-resolution by identity must **not** apply to a paste, because a paste
    // has to land in the window the user was actually in and never in a
    // look-alike that happens to share its key.
    //
    // This is the only call in the snippet path that reaches the foreground.
    match crate::window_focus::switch_to_window(hwnd, None)? {
        // FR-2 step 4.
        crate::window_focus::SwitchOutcome::Focused { .. } => Ok(()),
        crate::window_focus::SwitchOutcome::Refused { reason } => Err(match reason {
            // FR-5's case, reached through the switch chain rather than the
            // integrity comparison: same fact, and WS-9 saw it first.
            crate::window_focus::RefusedReason::Elevated => {
                "Windows blocks Flux from switching back to that window because it runs as administrator"
                    .to_string()
            }
            crate::window_focus::RefusedReason::NotResponding => {
                "the window you were in has stopped responding".to_string()
            }
            crate::window_focus::RefusedReason::Unknown => {
                format!("could not switch back to {}", prior_title(hwnd))
            }
        }),
        crate::window_focus::SwitchOutcome::TimedOut { .. } => {
            Err(format!("could not switch back to {}", prior_title(hwnd)))
        }
    }
}

// ---------------------------------------------------------------------------
// FR-5 — integrity levels
// ---------------------------------------------------------------------------

/// The mandatory-label RIDs that matter. Named rather than inlined because the
/// comparison below is the whole of FR-5 and a bare `0x3000` explains nothing.
pub const RID_MEDIUM: u32 = 0x2000;
pub const RID_HIGH: u32 = 0x3000;

/// FR-5: whether Windows will refuse Flux's synthetic input at this target.
///
/// UIPI blocks input sent *up* the integrity ladder and allows it sideways and
/// down, so the test is strictly greater — a medium-integrity Flux may type
/// into another medium-integrity app, and may not type into an elevated one.
pub fn injection_blocked(target_rid: u32, own_rid: u32) -> bool {
    target_rid > own_rid
}

/// FR-5's specific message, which exists so the user is told the actual reason
/// rather than the generic SendInput failure.
pub fn elevated_message(exe: &str) -> String {
    format!("Windows blocks Flux from typing into {exe} because it runs as administrator")
}

// ---------------------------------------------------------------------------
// SN-11 — exclusions
// ---------------------------------------------------------------------------

/// SN-11's shipped deny-list: CL-8's password managers, plus the remote and
/// virtual sessions where synthetic input arrives out of order or not at all.
pub fn default_exclude() -> Vec<String> {
    let mut list = crate::config::default_clipboard_exclude();
    for exe in [
        "mstsc.exe",
        "vmconnect.exe",
        "VirtualBoxVM.exe",
        "vmware.exe",
    ] {
        list.push(exe.to_string());
    }
    list
}

/// SN-11's "Disable in terminals" preset — the one-click exclusion that is the
/// mitigation for terminals being allowed by default.
pub fn terminal_preset() -> Vec<String> {
    [
        "WindowsTerminal.exe",
        "powershell.exe",
        "cmd.exe",
        "conhost.exe",
        "wt.exe",
        "alacritty.exe",
        "wezterm-gui.exe",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect()
}

/// Base-name comparison, case-insensitive, over a full path or a bare name.
///
/// A path is reduced to its last component rather than matched whole, because
/// the list is documented as exe base names and a user who typed a path into it
/// should still get the behaviour they meant.
fn base_name(path: &str) -> String {
    path.rsplit(['\\', '/'])
        .next()
        .unwrap_or(path)
        .to_ascii_lowercase()
}

/// SN-11 steps 2 and 3: the deny-list, or the allow-list when the user has
/// switched to it.
///
/// An **empty allow-list excludes everything**, which is the only reading that
/// is not a trap: a user who turns on "only in these apps" and has not yet
/// named one has said where expansion may happen, and the answer is nowhere.
pub fn app_excluded(exe: &str, list: &[String], is_allowlist: bool) -> bool {
    let name = base_name(exe);
    let listed = list.iter().any(|entry| base_name(entry) == name);
    if is_allowlist {
        !listed
    } else {
        listed
    }
}

// ---------------------------------------------------------------------------
// SN-10 and SN-12 — the plan
// ---------------------------------------------------------------------------

/// One synthetic input event, in Flux's own vocabulary.
///
/// `Unit` is a single UTF-16 code unit sent with `KEYEVENTF_UNICODE`, so an
/// astral character is two of these — which is also why the backspace count is
/// in code units (SN-10's surrogate-pair clause).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ev {
    Backspace,
    Left,
    Unit(u16),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Strategy {
    /// SN-12: `KEYEVENTF_UNICODE`, no clipboard mutation.
    Type,
    /// SN-12: set the clipboard, `Ctrl+V`, put the clipboard back.
    Paste,
}

/// SN-12's choice, with its one override.
///
/// The boundary is `<=`: a body of exactly 512 units is typed. And a clipboard
/// that **could not be saved** downgrades to typing whatever the length,
/// because SN-12 would rather send eight thousand events than destroy a
/// clipboard it cannot put back.
pub fn strategy(body_units: usize, clipboard_saved: bool) -> Strategy {
    if body_units <= SENDINPUT_MAX_UNITS || !clipboard_saved {
        Strategy::Type
    } else {
        Strategy::Paste
    }
}

/// SN-10 steps 3 to 5, as data.
///
/// `trigger_units` is the trigger's length in UTF-16 code units and is `0` on
/// the overlay path, where nothing was typed to erase. `cursor_back` is
/// `Resolved::cursor_back()`. The delimiter a `word_boundary` match consumed is
/// deliberately **not** counted: SN-10 says the delimiter is left alone.
pub fn plan(trigger_units: usize, text: &str, cursor_back: usize) -> Vec<Ev> {
    let mut out = Vec::with_capacity(trigger_units + text.len() + cursor_back);
    out.extend(std::iter::repeat_n(Ev::Backspace, trigger_units));
    out.extend(text.encode_utf16().map(Ev::Unit));
    out.extend(std::iter::repeat_n(Ev::Left, cursor_back));
    out
}

/// A `KEYEVENTF_UNICODE` event carrying the **first** half of a surrogate pair.
///
/// `0xD800..0xDC00` is the high half; the low half that completes it is
/// `0xDC00..0xE000` and is never the thing that must not end a batch.
fn is_high_surrogate(ev: Ev) -> bool {
    matches!(ev, Ev::Unit(u) if (0xD800..0xDC00).contains(&u))
}

/// The same plan, cut into the ≤ 20-event calls SN-10 asks for, and **never**
/// cut between the two halves of a surrogate pair.
///
/// An astral character — an emoji, a musical symbol, most of CJK Extension B —
/// is one character sent as two `KEYEVENTF_UNICODE` events, and the receiving
/// application only recombines them if they arrive together. Split across two
/// `SendInput` calls, another process's input can land in the gap, and what the
/// user gets is two replacement glyphs where their snippet said `𝄞`. The fix
/// costs one event: a batch that would have ended on a high surrogate ends one
/// short, and the pair leads the next call instead.
pub fn batches(plan: &[Ev]) -> Vec<&[Ev]> {
    let mut out = Vec::new();
    let mut rest = plan;
    while !rest.is_empty() {
        let mut take = MAX_BATCH.min(rest.len());
        // Only when there is a next batch for the pair to move into: a high
        // surrogate at the very end of the plan is a lone half already, and
        // holding it back would send nothing at all.
        if take < rest.len() && is_high_surrogate(rest[take - 1]) {
            take = take.saturating_sub(1).max(1);
        }
        let (batch, next) = rest.split_at(take);
        out.push(batch);
        rest = next;
    }
    out
}

/// The plan for the paste path: erase the trigger, then let `Ctrl+V` do the
/// body. The caret walk-back still applies, because `{cursor}` is a property of
/// the resolved text and not of how it arrived.
pub fn paste_plan(trigger_units: usize, cursor_back: usize) -> (Vec<Ev>, Vec<Ev>) {
    (
        std::iter::repeat_n(Ev::Backspace, trigger_units).collect(),
        std::iter::repeat_n(Ev::Left, cursor_back).collect(),
    )
}

// ---------------------------------------------------------------------------
// The sink
// ---------------------------------------------------------------------------

/// `SendInput`, abstracted so the partial-send branch is testable.
///
/// The contract copies the real call's: the return is how many events were
/// accepted, and a short return means the stream was blocked part-way — by UIPI
/// or by another process holding the input desktop.
pub trait Sender {
    fn send(&mut self, batch: &[Ev]) -> usize;
    /// FR-3's `Ctrl` down, `V` down, `V` up, `Ctrl` up as one batch of four.
    fn send_paste_chord(&mut self) -> usize;
    /// Best-effort release of both keys after a short chord send, copying
    /// `actions.rs::win_chord`.
    fn release_chord(&mut self);
}

pub const BLOCKED: &str = "SendInput was blocked (UIPI or another app is holding input)";

/// Sends a whole plan, stopping at the first short batch.
pub fn send_plan(sender: &mut impl Sender, plan: &[Ev]) -> Result<(), String> {
    for batch in batches(plan) {
        if sender.send(batch) != batch.len() {
            return Err(BLOCKED.into());
        }
    }
    Ok(())
}

/// FR-3's synthetic Ctrl+V, with the partial-send handling spelled out.
pub fn send_paste_chord(sender: &mut impl Sender) -> Result<(), String> {
    if sender.send_paste_chord() != 4 {
        sender.release_chord();
        return Err(BLOCKED.into());
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Windows
// ---------------------------------------------------------------------------

#[cfg(windows)]
pub use win::{foreground_exe, own_integrity, probe_focused, process_integrity, WinSender};

#[cfg(windows)]
mod win {
    use super::*;
    use std::ffi::c_void;
    use std::sync::mpsc;
    use std::sync::OnceLock;
    use std::time::Duration;

    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::Security::{GetTokenInformation, TokenIntegrityLevel, TOKEN_QUERY};
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
    use windows::Win32::System::Threading::{
        GetCurrentProcess, OpenProcess, OpenProcessToken, QueryFullProcessImageNameW,
        PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::Accessibility::{
        CUIAutomation, IUIAutomation, IUIAutomationLegacyIAccessiblePattern, UIA_EditControlTypeId,
        UIA_LegacyIAccessiblePatternId,
    };
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP,
        KEYEVENTF_UNICODE, VIRTUAL_KEY, VK_BACK, VK_CONTROL, VK_LEFT, VK_V,
    };
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

    fn key(vk: VIRTUAL_KEY, scan: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: vk,
                    wScan: scan,
                    dwFlags: flags,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        }
    }

    /// One `Ev` as the one or two `INPUT`s it really is.
    fn inputs_for(ev: Ev) -> [INPUT; 2] {
        match ev {
            Ev::Backspace => [
                key(VK_BACK, 0, KEYBD_EVENT_FLAGS(0)),
                key(VK_BACK, 0, KEYEVENTF_KEYUP),
            ],
            Ev::Left => [
                key(VK_LEFT, 0, KEYBD_EVENT_FLAGS(0)),
                key(VK_LEFT, 0, KEYEVENTF_KEYUP),
            ],
            Ev::Unit(u) => [
                key(VIRTUAL_KEY(0), u, KEYEVENTF_UNICODE),
                key(VIRTUAL_KEY(0), u, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP),
            ],
        }
    }

    pub struct WinSender;

    impl Sender for WinSender {
        fn send(&mut self, batch: &[Ev]) -> usize {
            let mut inputs: Vec<INPUT> = Vec::with_capacity(batch.len() * 2);
            for ev in batch {
                inputs.extend_from_slice(&inputs_for(*ev));
            }
            // SAFETY: `inputs` is a live, correctly sized slice of `INPUT`, and
            // the size argument is the type's own.
            let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) } as usize;
            // Two `INPUT`s per `Ev`; a short send is reported in `Ev`s so the
            // caller's arithmetic matches the plan it handed over.
            sent / 2
        }

        fn send_paste_chord(&mut self) -> usize {
            let batch = [
                key(VK_CONTROL, 0, KEYBD_EVENT_FLAGS(0)),
                key(VK_V, 0, KEYBD_EVENT_FLAGS(0)),
                key(VK_V, 0, KEYEVENTF_KEYUP),
                key(VK_CONTROL, 0, KEYEVENTF_KEYUP),
            ];
            // SAFETY: as above.
            unsafe { SendInput(&batch, std::mem::size_of::<INPUT>() as i32) as usize }
        }

        fn release_chord(&mut self) {
            let batch = [
                key(VK_V, 0, KEYEVENTF_KEYUP),
                key(VK_CONTROL, 0, KEYEVENTF_KEYUP),
            ];
            // SAFETY: as above. Best effort by design — the return is ignored
            // because there is nothing useful to do about a failed release.
            unsafe {
                SendInput(&batch, std::mem::size_of::<INPUT>() as i32);
            }
        }
    }

    /// The integrity RID of a process token, or `None` when it cannot be read.
    ///
    /// `None` is not "assume medium": every caller treats an unknown target as
    /// unblocked, because refusing to type on the strength of a failed token
    /// read would break expansion on every machine where the read is denied.
    /// The `SendInput` failure is still there as the backstop.
    fn token_integrity(handle: HANDLE) -> Option<u32> {
        // SAFETY: `handle` is a live process handle; the token is closed below,
        // and `GetTokenInformation` is called first for the size and then for
        // the bytes, which is its documented two-call protocol.
        unsafe {
            let mut token = HANDLE::default();
            OpenProcessToken(handle, TOKEN_QUERY, &mut token).ok()?;
            let mut needed = 0u32;
            let _ = GetTokenInformation(token, TokenIntegrityLevel, None, 0, &mut needed);
            if needed == 0 {
                let _ = CloseHandle(token);
                return None;
            }
            let mut buf = vec![0u8; needed as usize];
            let ok = GetTokenInformation(
                token,
                TokenIntegrityLevel,
                Some(buf.as_mut_ptr() as *mut c_void),
                needed,
                &mut needed,
            )
            .is_ok();
            let _ = CloseHandle(token);
            if !ok {
                return None;
            }
            // TOKEN_MANDATORY_LABEL is a SID_AND_ATTRIBUTES whose SID's last
            // sub-authority is the integrity RID.
            let label = &*(buf.as_ptr() as *const windows::Win32::Security::TOKEN_MANDATORY_LABEL);
            let sid = label.Label.Sid;
            let count = *windows::Win32::Security::GetSidSubAuthorityCount(sid);
            if count == 0 {
                return None;
            }
            Some(*windows::Win32::Security::GetSidSubAuthority(
                sid,
                (count - 1) as u32,
            ))
        }
    }

    pub fn own_integrity() -> Option<u32> {
        // SAFETY: the pseudo-handle from `GetCurrentProcess` needs no close.
        token_integrity(unsafe { GetCurrentProcess() })
    }

    pub fn process_integrity(pid: u32) -> Option<u32> {
        // SAFETY: the handle is closed on every path out.
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let rid = token_integrity(handle);
            let _ = CloseHandle(handle);
            rid
        }
    }

    /// The foreground window's exe path and pid — FR-4's wording and SN-11's
    /// deny-list both need it, and both want it at the moment they ask.
    pub fn foreground_exe() -> Option<(String, u32)> {
        // SAFETY: a null foreground window fails the pid check below; the
        // process handle is closed on every path.
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd.0.is_null() {
                return None;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if pid == 0 {
                return None;
            }
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut buf = vec![0u16; 1024];
            let mut len = buf.len() as u32;
            let queried = QueryFullProcessImageNameW(
                handle,
                PROCESS_NAME_WIN32,
                windows::core::PWSTR(buf.as_mut_ptr()),
                &mut len,
            );
            let _ = CloseHandle(handle);
            queried.ok()?;
            Some((String::from_utf16_lossy(&buf[..len as usize]), pid))
        }
    }

    /// The prober's request channel: one long-lived thread, holding one COM
    /// apartment, answering one question at a time.
    ///
    /// A thread per match was a thread per keystroke that completed a trigger,
    /// and each one paid `CoInitializeEx` before it could ask anything — which
    /// is most of what SN-11's 20 ms ceiling was being spent on. Worse, a probe
    /// that timed out left its thread inside an uncancellable COM call with
    /// nobody waiting for the answer, so a UIA server that had wedged
    /// accumulated one stuck thread per expansion attempt. One thread wedges
    /// once: every later request queues behind it, times out, and fails closed,
    /// which is what SN-11 asks for anyway.
    fn prober() -> &'static mpsc::Sender<mpsc::Sender<bool>> {
        static PROBER: OnceLock<mpsc::Sender<mpsc::Sender<bool>>> = OnceLock::new();
        PROBER.get_or_init(|| {
            let (tx, rx) = mpsc::channel::<mpsc::Sender<bool>>();
            let spawned = std::thread::Builder::new()
                .name("flux-uia-prober".into())
                .spawn(move || {
                    // One apartment for the life of the process, rather than
                    // one per question.
                    let _guard = crate::actions::ComGuard::new();
                    while let Ok(reply) = rx.recv() {
                        // A closed receiver means the caller already gave up and
                        // failed closed; there is nothing to report to.
                        let _ = reply.send(probe());
                    }
                });
            if let Err(e) = spawned {
                // The channel's receiver went with the closure, so every send
                // below fails and every caller fails closed.
                tracing::warn!(
                    "flux: could not start the UIA prober ({e}); expansion will fail closed"
                );
            }
            tx
        })
    }

    /// SN-11 step 1, fail-closed.
    ///
    /// The 20 ms ceiling is enforced by asking the prober thread and waiting on
    /// a channel, because a COM call cannot be cancelled: what can be bounded is
    /// how long *this* thread waits for it. A timeout, an error, a panic, a
    /// prober that never started and a `true` all mean the same thing to the
    /// gate — do not expand — which is why [`Probe::is_password`] is true for
    /// every arm but the explicit `Ok(false)`.
    ///
    /// The failures are told apart from each other because they repeat
    /// differently and are worth different words, not because any of them lets
    /// an expansion through. See [`note_probe`].
    pub fn probe_focused(timeout_ms: u64) -> Probe {
        let (tx, rx) = mpsc::channel::<bool>();
        if prober().send(tx).is_err() {
            // The prober thread never started, or has ended: the receiver went
            // with it and no send will ever succeed again.
            return Probe::Dead;
        }
        match rx.recv_timeout(Duration::from_millis(timeout_ms)) {
            Ok(is_password) => Probe::Answered(is_password),
            Err(mpsc::RecvTimeoutError::Timeout) => Probe::TimedOut,
            // The prober dropped the reply channel: it panicked mid-question, or
            // is on its way down.
            Err(mpsc::RecvTimeoutError::Disconnected) => Probe::Dead,
        }
    }

    /// MSAA's `STATE_SYSTEM_PROTECTED` — the bit a legacy edit control sets to
    /// say it is a password box, for the controls that never learned to publish
    /// UIA's own property.
    const STATE_SYSTEM_PROTECTED: u32 = 0x0020_0000;

    /// Both of SN-11's checks, in one round trip.
    ///
    /// 1. `IsPasswordAttribute` — `CurrentIsPassword`, the modern property.
    /// 2. An `Edit` whose **legacy accessible state** carries
    ///    `STATE_SYSTEM_PROTECTED`. A control type of `Edit` alone proves
    ///    nothing — that is every text box there is — so it is only consulted
    ///    together with the protected bit, which is what Win32 password edits
    ///    (`ES_PASSWORD`) actually expose to a client that asks.
    ///
    /// Either one true is a password field, and so is any failure at all.
    ///
    /// Called only from the prober thread, which owns the COM apartment these
    /// interfaces are created in.
    fn probe() -> bool {
        let result = (|| -> windows::core::Result<bool> {
            // SAFETY: the interface pointers below are `?`-checked before use
            // and dropped at the end of this closure, inside the COM apartment
            // the guard opened.
            unsafe {
                let automation: IUIAutomation =
                    CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)?;
                let element = automation.GetFocusedElement()?;
                if element.CurrentIsPassword()?.as_bool() {
                    return Ok(true);
                }
                if element.CurrentControlType()? != UIA_EditControlTypeId {
                    return Ok(false);
                }
                let legacy: IUIAutomationLegacyIAccessiblePattern =
                    element.GetCurrentPatternAs(UIA_LegacyIAccessiblePatternId)?;
                Ok(legacy.CurrentState()? & STATE_SYSTEM_PROTECTED != 0)
            }
        })();
        // A UIA failure is a UIA failure, and SN-11 says fail closed.
        result.unwrap_or(true)
    }
}

#[cfg(not(windows))]
pub fn probe_focused(_timeout_ms: u64) -> Probe {
    Probe::Dead
}

#[cfg(not(windows))]
pub fn foreground_exe() -> Option<(String, u32)> {
    None
}

#[cfg(not(windows))]
pub fn own_integrity() -> Option<u32> {
    None
}

#[cfg(not(windows))]
pub fn process_integrity(_pid: u32) -> Option<u32> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A `SendInput` that accepts everything, and records what it was given.
    #[derive(Default)]
    struct Fake {
        seen: Vec<Ev>,
        calls: Vec<usize>,
        chord: usize,
        released: usize,
        /// Accept at most this many events in total; the rest short-return.
        budget: Option<usize>,
        /// What the chord call returns.
        chord_accepts: usize,
    }

    impl Sender for Fake {
        fn send(&mut self, batch: &[Ev]) -> usize {
            let take = match self.budget {
                None => batch.len(),
                Some(left) => {
                    let take = batch.len().min(left);
                    self.budget = Some(left - take);
                    take
                }
            };
            self.seen.extend_from_slice(&batch[..take]);
            self.calls.push(batch.len());
            take
        }
        fn send_paste_chord(&mut self) -> usize {
            self.chord += 1;
            self.chord_accepts
        }
        fn release_chord(&mut self) {
            self.released += 1;
        }
    }

    fn fake() -> Fake {
        Fake {
            chord_accepts: 4,
            ..Default::default()
        }
    }

    // --- SN-10 -----------------------------------------------------------

    #[test]
    fn the_plan_is_erase_then_type_then_walk_back() {
        // `;addr` → "12 Acacia{cursor}" resolved as "12 Acacia" with the caret
        // after "12 " — three units back.
        let plan = plan(5, "abc", 2);
        assert_eq!(
            plan,
            vec![
                Ev::Backspace,
                Ev::Backspace,
                Ev::Backspace,
                Ev::Backspace,
                Ev::Backspace,
                Ev::Unit(b'a' as u16),
                Ev::Unit(b'b' as u16),
                Ev::Unit(b'c' as u16),
                Ev::Left,
                Ev::Left,
            ]
        );
    }

    #[test]
    fn a_surrogate_pair_in_the_trigger_is_two_backspaces() {
        // SN-10: the count is UTF-16 code units, so 🙂 costs two.
        let trigger = ";\u{1F642}";
        assert_eq!(trigger.encode_utf16().count(), 3);
        let plan = plan(trigger.encode_utf16().count(), "", 0);
        assert_eq!(plan.len(), 3);
        assert!(plan.iter().all(|e| *e == Ev::Backspace));
    }

    #[test]
    fn an_astral_body_character_is_two_unicode_events() {
        let plan = plan(0, "\u{1F642}", 0);
        assert_eq!(plan, vec![Ev::Unit(0xD83D), Ev::Unit(0xDE42)]);
    }

    #[test]
    fn the_overlay_path_erases_nothing() {
        assert!(!plan(0, "hi", 0).contains(&Ev::Backspace));
    }

    #[test]
    fn batches_are_at_most_twenty_events_and_keep_their_order() {
        let plan = plan(0, &"x".repeat(45), 0);
        let batches = batches(&plan);
        assert_eq!(
            batches.iter().map(|b| b.len()).collect::<Vec<_>>(),
            vec![20, 20, 5]
        );
        let mut sender = fake();
        send_plan(&mut sender, &plan).unwrap();
        assert_eq!(sender.seen, plan);
        assert_eq!(sender.calls, vec![20, 20, 5]);
    }

    /// SN-10's surrogate-pair clause, at the one index where the default
    /// chunking would have split it: `𝄞` starts at unit 19, so the pair
    /// straddles the 20-event boundary.
    #[test]
    fn a_surrogate_pair_is_never_split_across_two_send_input_calls() {
        let plan = plan(0, &format!("{}𝄞tail", "x".repeat(19)), 0);
        assert_eq!(plan.len(), 19 + 2 + 4);
        let batches = batches(&plan);
        // The first call stops one short rather than ending on the high half.
        assert_eq!(
            batches.iter().map(|b| b.len()).collect::<Vec<_>>(),
            vec![19, 6]
        );
        for batch in &batches {
            assert!(
                !is_high_surrogate(*batch.last().unwrap()),
                "a batch ended on a high surrogate"
            );
        }
        // Cutting differently is still the same stream in the same order.
        let mut sender = fake();
        send_plan(&mut sender, &plan).unwrap();
        assert_eq!(sender.seen, plan);
    }

    /// A lone high surrogate at the very end is sent rather than held back
    /// forever: there is no next batch for it to lead.
    #[test]
    fn a_trailing_high_surrogate_still_gets_sent() {
        let plan: Vec<Ev> = (0..20).map(|_| Ev::Unit(0xD83D)).collect();
        let batches = batches(&plan);
        assert_eq!(batches.len(), 1);
        assert_eq!(batches[0].len(), 20);
    }

    #[test]
    fn a_short_batch_stops_the_send_and_reports_it() {
        let plan = plan(0, &"x".repeat(45), 0);
        let mut sender = Fake {
            budget: Some(25),
            ..fake()
        };
        assert_eq!(send_plan(&mut sender, &plan).unwrap_err(), BLOCKED);
        // The first full batch went, the second was short, the third never ran.
        assert_eq!(sender.calls, vec![20, 20]);
    }

    #[test]
    fn the_paste_path_erases_the_trigger_and_still_walks_the_caret_back() {
        let (erase, back) = paste_plan(4, 3);
        assert_eq!(erase.len(), 4);
        assert_eq!(back, vec![Ev::Left, Ev::Left, Ev::Left]);
    }

    // --- FR-3 ------------------------------------------------------------

    #[test]
    fn a_partial_chord_releases_both_keys_and_errors() {
        let mut sender = Fake {
            chord_accepts: 2,
            ..Default::default()
        };
        assert_eq!(send_paste_chord(&mut sender).unwrap_err(), BLOCKED);
        assert_eq!(sender.released, 1);
    }

    #[test]
    fn a_whole_chord_releases_nothing_extra() {
        let mut sender = fake();
        send_paste_chord(&mut sender).unwrap();
        assert_eq!(sender.released, 0);
    }

    // --- SN-12 -----------------------------------------------------------

    #[test]
    fn the_strategy_boundary_is_exactly_512() {
        assert_eq!(strategy(511, true), Strategy::Type);
        assert_eq!(strategy(512, true), Strategy::Type);
        assert_eq!(strategy(513, true), Strategy::Paste);
    }

    #[test]
    fn an_unsaveable_clipboard_downgrades_to_typing_however_long_the_body() {
        assert_eq!(strategy(100_000, false), Strategy::Type);
    }

    // --- SN-11 -----------------------------------------------------------

    #[test]
    fn the_deny_list_matches_base_names_case_insensitively() {
        let list = vec!["mstsc.exe".to_string()];
        assert!(app_excluded(
            "C:\\Windows\\System32\\MSTSC.EXE",
            &list,
            false
        ));
        assert!(app_excluded("mstsc.exe", &list, false));
        assert!(!app_excluded("C:\\Windows\\notepad.exe", &list, false));
    }

    #[test]
    fn the_allow_list_inverts_the_answer_and_an_empty_one_excludes_everything() {
        let list = vec!["code.exe".to_string()];
        assert!(!app_excluded("C:\\x\\code.exe", &list, true));
        assert!(app_excluded("C:\\x\\notepad.exe", &list, true));
        assert!(app_excluded("C:\\x\\code.exe", &[], true));
    }

    #[test]
    fn the_defaults_carry_the_password_managers_and_the_remote_sessions() {
        let d = default_exclude();
        assert!(d.iter().any(|e| e == "1password.exe"));
        for exe in [
            "mstsc.exe",
            "vmconnect.exe",
            "VirtualBoxVM.exe",
            "vmware.exe",
        ] {
            assert!(d.iter().any(|e| e == exe), "missing {exe}");
        }
    }

    #[test]
    fn terminals_are_not_excluded_by_default_and_the_preset_is_exactly_seven() {
        let d = default_exclude();
        for exe in terminal_preset() {
            assert!(
                !d.iter().any(|e| e.eq_ignore_ascii_case(&exe)),
                "{exe} must be allowed by default (SN-11)"
            );
        }
        assert_eq!(
            terminal_preset(),
            vec![
                "WindowsTerminal.exe",
                "powershell.exe",
                "cmd.exe",
                "conhost.exe",
                "wt.exe",
                "alacritty.exe",
                "wezterm-gui.exe",
            ]
        );
    }

    // --- FR-5 ------------------------------------------------------------

    #[test]
    fn injection_is_blocked_only_upwards() {
        assert!(injection_blocked(RID_HIGH, RID_MEDIUM));
        assert!(!injection_blocked(RID_MEDIUM, RID_MEDIUM));
        assert!(!injection_blocked(RID_MEDIUM, RID_HIGH));
    }

    #[test]
    fn the_elevated_message_names_the_exe() {
        assert!(elevated_message("taskmgr.exe").contains("taskmgr.exe"));
        assert!(elevated_message("taskmgr.exe").contains("administrator"));
    }

    // --- FR-1 ------------------------------------------------------------

    #[test]
    fn the_prior_window_is_recorded_and_cleared() {
        record_prior(0x1234, "Untitled - Notepad".into());
        assert_eq!(prior(), Some(0x1234));
        clear_prior();
        assert_eq!(prior(), None);
    }

    /// FR-2 step 4 names the window, and it has to still name it once the hide
    /// has cleared the handle — which is exactly when the error is worded.
    #[test]
    fn the_recorded_title_names_the_window_in_the_error() {
        record_prior(0x4321, "Notepad".into());
        assert_eq!(prior_title(0x4321), "Notepad");
        clear_prior();
        assert_eq!(prior_title(0x4321), "Notepad");
        // Never another window's title, and never a half-sentence.
        assert_eq!(prior_title(0x9999), "the window you were in");
        record_prior(0x4321, String::new());
        assert_eq!(prior_title(0x4321), "the window you were in");
    }

    /// A real expansion into Notepad. Desktop-only, per §3.4's acceptance.
    ///
    /// It checks that Notepad really is in front first. `SendInput` types into
    /// whatever holds the foreground, so a run started with anything else
    /// focused used to type "flux snippet test" into the tester's own window,
    /// an editor or a terminal or a chat box, and still pass, because all the
    /// assertion ever saw was that Windows accepted the events. Refusing is the
    /// only safe reading of "needs a foreground Notepad".
    #[test]
    #[ignore = "desktop: needs a foreground Notepad"]
    fn expands_into_notepad() {
        #[cfg(windows)]
        {
            let (exe, _) = foreground_exe().expect("there is a foreground window");
            let base = crate::windows_list::exe_base_name(&exe);
            assert!(
                base.eq_ignore_ascii_case("notepad"),
                "focus Notepad before running this: the foreground window is {base} \
                 and SendInput would have typed into it"
            );

            let plan = plan(0, "flux snippet test", 0);
            let mut sender = WinSender;
            send_plan(&mut sender, &plan).expect("SendInput should reach Notepad");
        }
    }
}
