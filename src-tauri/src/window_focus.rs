//! The verified foreground chain (WS-4–WS-13).
//!
//! **This is the only way any part of Flux changes which window has the
//! foreground.** Section 04's paste and expansion paths return focus through
//! it rather than through a second `AttachThreadInput` implementation of their
//! own.
//!
//! The chain is written against a `Win32` facade rather than against user32
//! directly, so every step, every refusal and the 450 ms ceiling are unit-
//! testable with no desktop. `Live` is the one implementation that actually
//! calls Windows.

use serde::Serialize;
use std::ffi::c_void;

/// What a switch did (WS-8).
///
/// `Err(String)` is reserved for `WindowGone`, which is the only error the
/// frontend treats as "your list is stale" (WS-13).
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "outcome", rename_all = "camelCase")]
pub enum SwitchOutcome {
    /// Verified foreground. `steps` records how far the chain went, for
    /// telemetry and for the instrumented build WS-6's acceptance names.
    Focused { steps: u8 },
    /// The chain ran out. The window still exists and is probably flashing in
    /// the taskbar; the user needs to be told that, not left guessing (WS-52).
    Refused { reason: RefusedReason },
    /// The 450 ms ceiling was hit before any step verified (WS-6). Distinct
    /// from `Refused` because nothing was ruled out — the switch may yet
    /// happen, and the message says so rather than blaming the window.
    TimedOut { steps: u8 },
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum RefusedReason {
    /// An elevated or protected process, detected via `restricted` (WS-9).
    Elevated,
    /// A window that stopped pumping messages (`IsHungAppWindow`).
    NotResponding,
    /// Verified nothing, no specific cause identified.
    Unknown,
}

/// The single foreground-verification ceiling for the whole product (WS-6).
/// Every caller, including section 04's focus return before a paste, uses this
/// number; there is no second, shorter budget anywhere.
pub const SWITCH_BUDGET_MS: u64 = 450;

/// One verification: three polls, 30 ms apart (WS-6).
pub const VERIFY_POLLS: u8 = 3;
pub const VERIFY_INTERVAL_MS: u64 = 30;

/// Everything the chain does to the desktop, behind one trait so the ordering
/// and the refusals can be tested without windows.
pub trait Win32 {
    fn is_window(&self, hwnd: isize) -> bool;
    /// `GetAncestor(GA_ROOTOWNER)` then `GetLastActivePopup` (WS-4): a window
    /// with an open modal dialog activates the dialog, which is what Windows
    /// itself does and the only way the app does not appear frozen.
    fn activation_target(&self, hwnd: isize) -> isize;
    fn root_owner(&self, hwnd: isize) -> isize;
    fn is_iconic(&self, hwnd: isize) -> bool;
    fn is_hung(&self, hwnd: isize) -> bool;
    /// The owning process refuses `PROCESS_QUERY_LIMITED_INFORMATION` — in
    /// practice elevated or protected (WS-9).
    fn is_restricted(&self, hwnd: isize) -> bool;
    fn restore(&self, hwnd: isize);
    fn minimize(&self, hwnd: isize);
    fn allow_set_foreground(&self, hwnd: isize);
    fn set_foreground(&self, hwnd: isize);
    /// `AttachThreadInput` + `BringWindowToTop` + `SetForegroundWindow` +
    /// `SetFocus`, detaching on every path out.
    fn attach_and_focus(&self, hwnd: isize);
    fn switch_to_this_window(&self, hwnd: isize);
    fn foreground(&self) -> isize;
    /// Monotonic ms since the chain started.
    fn elapsed_ms(&self) -> u64;
    fn sleep_ms(&self, ms: u64);
}

/// True when the foreground is the target or the root it belongs to (WS-6).
fn verified(win: &impl Win32, target: isize) -> bool {
    for poll in 0..VERIFY_POLLS {
        let fg = win.foreground();
        if fg != 0 && (fg == target || win.root_owner(fg) == win.root_owner(target)) {
            return true;
        }
        // No sleep after the last look: the budget is spent on retries that can
        // still change the answer.
        if poll + 1 < VERIFY_POLLS {
            win.sleep_ms(VERIFY_INTERVAL_MS);
        }
    }
    false
}

/// The ordered chain, stopping at the first step that verifies (WS-5).
///
/// Steps are numbered as the spec numbers them, so `Focused { steps: 4 }` means
/// the plain `SetForegroundWindow` was enough — which is what the instrumented
/// build in WS-6's acceptance reads.
pub fn switch(win: &impl Win32, hwnd: isize) -> Result<SwitchOutcome, String> {
    // 1. Guard. The only `Err` the frontend treats as "your list is stale".
    if !win.is_window(hwnd) {
        return Err(format!("window {hwnd} no longer exists"));
    }
    let target = win.activation_target(hwnd);
    // A restricted window gets steps 1–4 only: 5–7 are guaranteed to fail
    // across integrity levels and 7 would flash for nothing (WS-9).
    let restricted = win.is_restricted(target);

    // 2. Un-minimize. Restore first, always: `SetForegroundWindow` on an iconic
    // window is documented to work but leaves several app frameworks drawing at
    // the parked -32000 position.
    let was_minimized = win.is_iconic(target);
    if was_minimized {
        win.restore(target);
        if verified(win, target) {
            return Ok(SwitchOutcome::Focused { steps: 2 });
        }
    }

    // 3. Grant, so an app that responds to activation by raising a different one
    // of its own windows (Explorer, Teams) is permitted to.
    win.allow_set_foreground(target);

    // 4. Direct.
    win.set_foreground(target);
    if verified(win, target) {
        return Ok(SwitchOutcome::Focused { steps: 4 });
    }
    if restricted {
        return Ok(SwitchOutcome::Refused {
            reason: RefusedReason::Elevated,
        });
    }
    if win.elapsed_ms() >= SWITCH_BUDGET_MS {
        return Ok(SwitchOutcome::TimedOut { steps: 4 });
    }

    // 5. Attach. Sharing the input queue makes the two threads look like one to
    // the foreground rules.
    win.attach_and_focus(target);
    if verified(win, target) {
        return Ok(SwitchOutcome::Focused { steps: 5 });
    }
    if win.elapsed_ms() >= SWITCH_BUDGET_MS {
        return Ok(SwitchOutcome::TimedOut { steps: 5 });
    }

    // 6. The call the Alt-Tab UI itself uses. Documented as "not intended for
    // general use", which is why it is step 6 and not step 4.
    win.switch_to_this_window(target);
    if verified(win, target) {
        return Ok(SwitchOutcome::Focused { steps: 6 });
    }
    if win.elapsed_ms() >= SWITCH_BUDGET_MS {
        return Ok(SwitchOutcome::TimedOut { steps: 6 });
    }

    // 7. Minimize-restore. Windows always grants the foreground to a window
    // being restored by the shell. This flashes visibly, so it is last, and it
    // is skipped entirely if the window was already minimized at step 2 — that
    // path has already been tried.
    if !was_minimized {
        win.minimize(target);
        win.restore(target);
        // Checked before the verification as well as after it: the poll costs
        // another 60 ms of the budget, and WS-6's ceiling is on the whole chain
        // rather than on the last step that happened to start inside it.
        if win.elapsed_ms() >= SWITCH_BUDGET_MS {
            return Ok(SwitchOutcome::TimedOut { steps: 7 });
        }
        if verified(win, target) {
            return Ok(SwitchOutcome::Focused { steps: 7 });
        }
        if win.elapsed_ms() >= SWITCH_BUDGET_MS {
            return Ok(SwitchOutcome::TimedOut { steps: 7 });
        }
    }

    // The ceiling, once more, before anything is blamed on the window.
    //
    // Without this an *already minimized* window could never report `TimedOut`:
    // step 7 is skipped for it, so the last ceiling check on the path is step
    // 6's, and everything spent verifying step 6 fell through to `Refused` —
    // which says the window was ruled out when in fact the budget ran out.
    // `steps` is the last step actually attempted, which is 6 on that path.
    if win.elapsed_ms() >= SWITCH_BUDGET_MS {
        return Ok(SwitchOutcome::TimedOut {
            steps: if was_minimized { 6 } else { 7 },
        });
    }

    Ok(SwitchOutcome::Refused {
        reason: if win.is_hung(target) {
            RefusedReason::NotResponding
        } else {
            RefusedReason::Unknown
        },
    })
}

// --- the live implementation ------------------------------------------------

use std::time::Instant;
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
use windows::Win32::UI::Input::KeyboardAndMouse::SetFocus;
use windows::Win32::UI::WindowsAndMessaging::{
    AllowSetForegroundWindow, BringWindowToTop, GetAncestor, GetForegroundWindow,
    GetLastActivePopup, GetWindowThreadProcessId, IsHungAppWindow, IsIconic, IsWindow,
    SetForegroundWindow, ShowWindow, SwitchToThisWindow, GA_ROOTOWNER, SW_MINIMIZE, SW_RESTORE,
};

pub struct Live {
    started: Instant,
}

impl Live {
    pub fn new() -> Self {
        Self {
            started: Instant::now(),
        }
    }
}

impl Default for Live {
    fn default() -> Self {
        Self::new()
    }
}

fn h(hwnd: isize) -> HWND {
    HWND(hwnd as *mut c_void)
}

impl Win32 for Live {
    fn is_window(&self, hwnd: isize) -> bool {
        // SAFETY: `IsWindow` is the documented liveness check and tolerates any
        // value, including a recycled or never-valid handle.
        unsafe { IsWindow(Some(h(hwnd))) }.as_bool()
    }

    fn activation_target(&self, hwnd: isize) -> isize {
        // SAFETY: both calls tolerate a dead handle, returning null.
        unsafe {
            let root = GetAncestor(h(hwnd), GA_ROOTOWNER);
            let popup = GetLastActivePopup(root);
            let chosen = if popup.0.is_null() { root } else { popup };
            if chosen.0.is_null() {
                hwnd
            } else {
                chosen.0 as isize
            }
        }
    }

    fn root_owner(&self, hwnd: isize) -> isize {
        // SAFETY: tolerates a dead handle, returning null.
        let root = unsafe { GetAncestor(h(hwnd), GA_ROOTOWNER) };
        if root.0.is_null() {
            hwnd
        } else {
            root.0 as isize
        }
    }

    fn is_iconic(&self, hwnd: isize) -> bool {
        // SAFETY: tolerates a dead handle, reporting false.
        unsafe { IsIconic(h(hwnd)) }.as_bool()
    }

    fn is_hung(&self, hwnd: isize) -> bool {
        // SAFETY: the documented liveness probe; it does not send a message it
        // waits on, so it cannot block on the hung window it is asking about.
        unsafe { IsHungAppWindow(h(hwnd)) }.as_bool()
    }

    fn is_restricted(&self, hwnd: isize) -> bool {
        let mut pid = 0u32;
        // SAFETY: writes only to our local; a dead handle leaves it zero.
        unsafe { GetWindowThreadProcessId(h(hwnd), Some(&mut pid)) };
        pid != 0 && crate::windows_list::exe_path(pid).is_none()
    }

    fn restore(&self, hwnd: isize) {
        // SAFETY: `ShowWindow` on a dead handle is a no-op returning false.
        let _ = unsafe { ShowWindow(h(hwnd), SW_RESTORE) };
    }

    fn minimize(&self, hwnd: isize) {
        // SAFETY: as above.
        let _ = unsafe { ShowWindow(h(hwnd), SW_MINIMIZE) };
    }

    fn allow_set_foreground(&self, hwnd: isize) {
        let mut pid = 0u32;
        // SAFETY: writes only to our local.
        unsafe { GetWindowThreadProcessId(h(hwnd), Some(&mut pid)) };
        if pid != 0 {
            // SAFETY: the documented grant; failure is ordinary and ignored.
            let _ = unsafe { AllowSetForegroundWindow(pid) };
        }
    }

    fn set_foreground(&self, hwnd: isize) {
        // SAFETY: the return value says whether the foreground lock refused,
        // which is what `verified` re-checks rather than trusting.
        let _ = unsafe { SetForegroundWindow(h(hwnd)) };
    }

    fn attach_and_focus(&self, hwnd: isize) {
        // SAFETY: the attach is undone on every path out of this block,
        // including the one where the intermediate calls fail. Detaching is
        // what keeps our input queue independent afterwards; leaking an
        // attachment would tie the overlay's input to a foreign process.
        unsafe {
            let ours = GetCurrentThreadId();
            let theirs = GetWindowThreadProcessId(h(hwnd), None);
            if theirs == 0 || theirs == ours {
                let _ = SetForegroundWindow(h(hwnd));
                return;
            }
            let attached = AttachThreadInput(ours, theirs, true).as_bool();
            let _ = BringWindowToTop(h(hwnd));
            let _ = SetForegroundWindow(h(hwnd));
            let _ = SetFocus(Some(h(hwnd)));
            if attached {
                let _ = AttachThreadInput(ours, theirs, false);
            }
        }
    }

    fn switch_to_this_window(&self, hwnd: isize) {
        // SAFETY: undocumented-for-general-use but exported from user32 on every
        // supported build; it tolerates a dead handle.
        unsafe { SwitchToThisWindow(h(hwnd), true) };
    }

    fn foreground(&self) -> isize {
        // SAFETY: returns null when no window holds the foreground.
        unsafe { GetForegroundWindow() }.0 as isize
    }

    fn elapsed_ms(&self) -> u64 {
        self.started.elapsed().as_millis() as u64
    }

    fn sleep_ms(&self, ms: u64) {
        std::thread::sleep(std::time::Duration::from_millis(ms));
    }
}

/// The one sentence a user reads when the window they asked for is not there.
///
/// Shared with `inject.rs`, which reaches the same state by a different route
/// (FR-2 step 2) — two spellings of this would be two different bugs reported.
/// `switch`'s own `Err` keeps the handle in it, because that one is both a
/// diagnostic and WS-13's re-resolution trigger; what a *user* is told is a
/// sentence about their window, not about a number they have never seen.
pub const WINDOW_GONE: &str = "the window you were in has closed";

/// What a `switch_resolving` did, and *which window* it did it to.
///
/// The hwnd is the point: after a WS-13 re-resolution the window that came
/// forward is the replacement, not the stale handle the caller asked about, and
/// anything stamping an MRU ledger has to know which.
#[derive(Clone, Debug, PartialEq)]
pub struct Switched {
    pub outcome: SwitchOutcome,
    /// The handle actually switched to — the caller's, or WS-13's replacement.
    pub hwnd: isize,
}

/// Switch, and re-resolve a stale handle once by identity (WS-13).
///
/// A window that was closed and reopened, or an Explorer window whose handle
/// changed, is the same window as far as the user is concerned, so it is focused
/// silently. No match is the one case that reaches the red strip.
///
/// Written against two injected functions rather than against `Live` and
/// `active_windows` directly, so both halves of WS-13 are unit-testable with no
/// desktop. `make` is called a second time for the replacement because WS-6's
/// budget is per switch: a re-resolution is a new switch, not the remainder of
/// a spent one.
pub fn switch_resolving<W: Win32>(
    make: impl Fn() -> W,
    hwnd: isize,
    identity_key: Option<&str>,
    resolve: impl Fn(&str) -> Option<isize>,
) -> Result<Switched, String> {
    let gone = match switch(&make(), hwnd) {
        Ok(outcome) => return Ok(Switched { outcome, hwnd }),
        Err(gone) => gone,
    };
    let replacement = identity_key.filter(|key| !key.is_empty()).and_then(resolve);
    match replacement {
        None => {
            tracing::warn!("flux: {gone}");
            Err(WINDOW_GONE.into())
        }
        Some(hwnd) => switch(&make(), hwnd).map(|outcome| Switched { outcome, hwnd }),
    }
}

#[tauri::command(async)]
pub fn switch_to_window(
    hwnd: isize,
    identity_key: Option<String>,
) -> Result<SwitchOutcome, String> {
    let switched = switch_resolving(Live::new, hwnd, identity_key.as_deref(), |key| {
        crate::windows_list::active_windows()
            .ok()
            .and_then(|windows| windows.into_iter().find(|w| w.identity_key == key))
            .map(|w| w.hwnd)
    })?;
    // A switch Flux performed is MRU immediately rather than a hook round-trip
    // later, which is what makes the window the user just left rank first on the
    // next showing (SI-10). Stamped against the handle that actually came
    // forward: after a WS-13 re-resolution the caller's hwnd names a window that
    // no longer exists, and stamping it put the MRU on a dead handle while the
    // window the user is now looking at stayed at zero.
    if matches!(switched.outcome, SwitchOutcome::Focused { .. }) {
        crate::window_store::record_foreground(switched.hwnd);
    }
    Ok(switched.outcome)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    /// A scripted desktop: what each call does, and what the foreground becomes.
    struct Fake {
        target: isize,
        /// The step number at which the foreground finally becomes the target.
        /// `None` means it never does.
        wins_at: Option<u8>,
        iconic: bool,
        hung: bool,
        restricted: bool,
        alive: bool,
        /// Milliseconds the clock reports, advanced by every sleep.
        clock: RefCell<u64>,
        /// ms added per acting step, so a test can drive the 450 ms ceiling.
        step_cost: u64,
        log: RefCell<Vec<&'static str>>,
        fg: RefCell<isize>,
    }

    impl Fake {
        fn new(wins_at: Option<u8>) -> Self {
            Self {
                target: 0x100,
                wins_at,
                iconic: false,
                hung: false,
                restricted: false,
                alive: true,
                clock: RefCell::new(0),
                step_cost: 0,
                log: RefCell::new(Vec::new()),
                fg: RefCell::new(0),
            }
        }

        fn act(&self, name: &'static str, step: u8) {
            self.log.borrow_mut().push(name);
            *self.clock.borrow_mut() += self.step_cost;
            if self.wins_at == Some(step) {
                *self.fg.borrow_mut() = self.target;
            }
        }
    }

    impl Win32 for Fake {
        fn is_window(&self, _hwnd: isize) -> bool {
            self.alive
        }
        fn activation_target(&self, _hwnd: isize) -> isize {
            self.target
        }
        fn root_owner(&self, hwnd: isize) -> isize {
            hwnd
        }
        fn is_iconic(&self, _hwnd: isize) -> bool {
            self.iconic
        }
        fn is_hung(&self, _hwnd: isize) -> bool {
            self.hung
        }
        fn is_restricted(&self, _hwnd: isize) -> bool {
            self.restricted
        }
        fn restore(&self, _hwnd: isize) {
            // Step 2 when it follows an iconic check, step 7 when it follows a
            // minimize; the log is what tells the two apart.
            let step = if self.log.borrow().contains(&"minimize") {
                7
            } else {
                2
            };
            self.act("restore", step);
        }
        fn minimize(&self, _hwnd: isize) {
            self.log.borrow_mut().push("minimize");
        }
        fn allow_set_foreground(&self, _hwnd: isize) {
            self.log.borrow_mut().push("allow");
        }
        fn set_foreground(&self, _hwnd: isize) {
            self.act("set_foreground", 4);
        }
        fn attach_and_focus(&self, _hwnd: isize) {
            self.act("attach", 5);
        }
        fn switch_to_this_window(&self, _hwnd: isize) {
            self.act("switch_to_this", 6);
        }
        fn foreground(&self) -> isize {
            *self.fg.borrow()
        }
        fn elapsed_ms(&self) -> u64 {
            *self.clock.borrow()
        }
        fn sleep_ms(&self, ms: u64) {
            *self.clock.borrow_mut() += ms;
        }
    }

    #[test]
    fn a_dead_handle_is_the_one_error_the_frontend_treats_as_stale() {
        let fake = Fake {
            alive: false,
            ..Fake::new(Some(4))
        };
        assert!(switch(&fake, 0x100).is_err());
        assert!(
            fake.log.borrow().is_empty(),
            "nothing is touched after the guard"
        );
    }

    #[test]
    fn the_direct_call_is_step_four_and_stops_the_chain() {
        let fake = Fake::new(Some(4));
        assert_eq!(
            switch(&fake, 0x100).unwrap(),
            SwitchOutcome::Focused { steps: 4 }
        );
        assert_eq!(*fake.log.borrow(), vec!["allow", "set_foreground"]);
    }

    /// WS-5 step 2: restore before anything else, and a window that comes
    /// forward on the restore alone never reaches `SetForegroundWindow`.
    #[test]
    fn a_minimized_window_is_restored_first() {
        let fake = Fake {
            iconic: true,
            ..Fake::new(Some(2))
        };
        assert_eq!(
            switch(&fake, 0x100).unwrap(),
            SwitchOutcome::Focused { steps: 2 }
        );
        assert_eq!(*fake.log.borrow(), vec!["restore"]);
    }

    #[test]
    fn the_chain_walks_attach_then_switch_then_minimize_restore() {
        for (wins_at, steps) in [(5u8, 5u8), (6, 6), (7, 7)] {
            let fake = Fake::new(Some(wins_at));
            assert_eq!(
                switch(&fake, 0x100).unwrap(),
                SwitchOutcome::Focused { steps },
                "a window that only comes forward at step {wins_at}"
            );
        }
    }

    /// WS-7's other half: step 7 is skipped when the window was already
    /// minimized, because that path was tried at step 2 and flashing for
    /// nothing is worse than saying so.
    #[test]
    fn minimize_restore_is_skipped_for_a_window_that_started_minimized() {
        let fake = Fake {
            iconic: true,
            ..Fake::new(None)
        };
        assert_eq!(
            switch(&fake, 0x100).unwrap(),
            SwitchOutcome::Refused {
                reason: RefusedReason::Unknown
            }
        );
        assert!(!fake.log.borrow().contains(&"minimize"));
    }

    /// WS-9: an elevated window is attempted through step 4 and then refused.
    /// Steps 5–7 are guaranteed to fail across integrity levels.
    #[test]
    fn an_elevated_window_is_refused_after_step_four() {
        let fake = Fake {
            restricted: true,
            ..Fake::new(None)
        };
        assert_eq!(
            switch(&fake, 0x100).unwrap(),
            SwitchOutcome::Refused {
                reason: RefusedReason::Elevated
            }
        );
        assert_eq!(*fake.log.borrow(), vec!["allow", "set_foreground"]);
    }

    /// An elevated window that *does* come forward — the `uiAccess` build, or
    /// an elevated window that already held the foreground — is never refused.
    #[test]
    fn an_elevated_window_that_verifies_is_focused_not_refused() {
        let fake = Fake {
            restricted: true,
            ..Fake::new(Some(4))
        };
        assert_eq!(
            switch(&fake, 0x100).unwrap(),
            SwitchOutcome::Focused { steps: 4 }
        );
    }

    #[test]
    fn a_window_that_stopped_pumping_is_named_rather_than_left_unknown() {
        let fake = Fake {
            hung: true,
            ..Fake::new(None)
        };
        assert_eq!(
            switch(&fake, 0x100).unwrap(),
            SwitchOutcome::Refused {
                reason: RefusedReason::NotResponding
            }
        );
    }

    /// WS-6: the chain aborts at the ceiling regardless of which step it is on.
    #[test]
    fn the_chain_aborts_at_the_450ms_ceiling() {
        let fake = Fake {
            step_cost: 500,
            ..Fake::new(None)
        };
        let outcome = switch(&fake, 0x100).unwrap();
        assert_eq!(outcome, SwitchOutcome::TimedOut { steps: 4 });
        assert!(
            !fake.log.borrow().contains(&"attach"),
            "no step past the ceiling"
        );
    }

    /// WS-6, at the far end of the chain: a switch that reaches step 7 with the
    /// budget already gone reports the ceiling rather than blaming the window.
    /// The verification is skipped too — it would spend another 60 ms of a
    /// budget that is already spent.
    #[test]
    fn the_ceiling_is_checked_before_step_sevens_verification() {
        // 70 ms an acting step plus 60 ms of verification each: steps 4, 5 and
        // 6 leave the clock at 390, inside the ceiling, and the minimize-restore
        // itself is what crosses it. The poll that would follow costs another
        // 60 ms of a budget that is already gone, so it is skipped.
        let fake = Fake {
            step_cost: 70,
            ..Fake::new(None)
        };
        let outcome = switch(&fake, 0x100).unwrap();
        assert_eq!(outcome, SwitchOutcome::TimedOut { steps: 7 });
        assert!(
            fake.log.borrow().contains(&"minimize"),
            "step 7 was attempted; it is its verification that is skipped"
        );
        assert_eq!(*fake.clock.borrow(), 460, "no poll was paid for");
    }

    /// The other half of the same rule: a step 7 that starts inside the budget
    /// and whose verification spends the rest of it reports the ceiling rather
    /// than `Refused`, because nothing was actually ruled out.
    #[test]
    fn a_step_seven_whose_verification_runs_out_reports_the_ceiling() {
        let fake = Fake {
            step_cost: 60,
            ..Fake::new(None)
        };
        assert_eq!(
            switch(&fake, 0x100).unwrap(),
            SwitchOutcome::TimedOut { steps: 7 }
        );
    }

    /// WS-13: a handle that went stale is re-resolved once by identity, and the
    /// replacement is focused silently.
    #[test]
    fn a_stale_handle_is_re_resolved_once_by_identity() {
        let asked = RefCell::new(Vec::new());
        let outcome = switch_resolving(
            || {
                let alive = !asked.borrow().is_empty();
                Fake {
                    alive,
                    ..Fake::new(Some(4))
                }
            },
            0x100,
            Some("c:\\notepad.exe|Notepad"),
            |key| {
                asked.borrow_mut().push(key.to_string());
                Some(0x200)
            },
        );
        let switched = outcome.unwrap();
        assert_eq!(switched.outcome, SwitchOutcome::Focused { steps: 4 });
        assert_eq!(*asked.borrow(), vec!["c:\\notepad.exe|Notepad"]);
        // WS-2/SI-10: the MRU stamp goes on the window that came forward, which
        // after a re-resolution is the replacement and not the stale handle.
        assert_eq!(
            switched.hwnd, 0x200,
            "the replacement, not the handle asked for"
        );
    }

    /// The other side of the same rule: a switch that never had to re-resolve
    /// reports the handle it was given.
    #[test]
    fn a_switch_that_worked_first_time_reports_its_own_handle() {
        let switched = switch_resolving(
            || Fake::new(Some(4)),
            0x100,
            Some("c:\\notepad.exe|Notepad"),
            |_| Some(0x200),
        )
        .unwrap();
        assert_eq!(switched.outcome, SwitchOutcome::Focused { steps: 4 });
        assert_eq!(switched.hwnd, 0x100);
    }

    /// The other half: no window of that identity is the one case that reaches
    /// the red strip, and it reaches it as `Err`, not as a `Refused`.
    #[test]
    fn no_window_of_that_identity_is_the_error_the_red_strip_reports() {
        let outcome = switch_resolving(
            || Fake {
                alive: false,
                ..Fake::new(Some(4))
            },
            0x100,
            Some("c:\\notepad.exe|Notepad"),
            |_| None,
        );
        assert!(outcome.is_err());
    }

    /// A row with no identity to re-resolve by — a window the store never saw
    /// carry one — must not send the resolver a blank key and focus whatever
    /// comes back.
    #[test]
    fn an_empty_identity_key_is_never_resolved() {
        let asked = RefCell::new(0u8);
        for key in [None, Some("")] {
            let outcome = switch_resolving(
                || Fake {
                    alive: false,
                    ..Fake::new(Some(4))
                },
                0x100,
                key,
                |_| {
                    *asked.borrow_mut() += 1;
                    Some(0x200)
                },
            );
            assert!(outcome.is_err());
        }
        assert_eq!(*asked.borrow(), 0);
    }

    /// WS-6, for the one path that could never reach the ceiling: a window that
    /// was *already* minimized skips step 7, so before this the last check on
    /// its path was step 6's and a budget spent verifying step 6 fell through to
    /// `Refused` — blaming the window for what the clock did.
    #[test]
    fn an_already_minimized_window_can_report_the_ceiling() {
        // 160 ms an acting step plus 60 ms of verification each. Step 2's
        // restore and step 4 leave the clock inside the ceiling; by the end of
        // step 6 it is past. Step 7 is skipped because the window started
        // minimized, and what is left is the ceiling rather than a refusal.
        let fake = Fake {
            iconic: true,
            step_cost: 160,
            ..Fake::new(None)
        };
        let outcome = switch(&fake, 0x100).unwrap();
        assert!(
            matches!(outcome, SwitchOutcome::TimedOut { .. }),
            "the budget ran out; nothing about the window was ruled out: {outcome:?}"
        );
        assert!(
            !fake.log.borrow().contains(&"minimize"),
            "step 7 stays skipped for a window that started minimized"
        );
    }

    /// And a refusal is still a refusal when the budget is genuinely intact:
    /// nothing above may turn a ruled-out window into a timeout.
    #[test]
    fn a_minimized_window_inside_the_budget_is_still_refused() {
        let fake = Fake {
            iconic: true,
            ..Fake::new(None)
        };
        assert_eq!(
            switch(&fake, 0x100).unwrap(),
            SwitchOutcome::Refused {
                reason: RefusedReason::Unknown
            }
        );
    }

    /// WS-6: three polls, 30 ms apart, before a step is declared failed — so a
    /// window that comes forward on the second look still counts.
    #[test]
    fn verification_polls_rather_than_looking_once() {
        struct Late {
            looks: RefCell<u8>,
        }
        impl Win32 for Late {
            fn is_window(&self, _: isize) -> bool {
                true
            }
            fn activation_target(&self, h: isize) -> isize {
                h
            }
            fn root_owner(&self, h: isize) -> isize {
                h
            }
            fn is_iconic(&self, _: isize) -> bool {
                false
            }
            fn is_hung(&self, _: isize) -> bool {
                false
            }
            fn is_restricted(&self, _: isize) -> bool {
                false
            }
            fn restore(&self, _: isize) {}
            fn minimize(&self, _: isize) {}
            fn allow_set_foreground(&self, _: isize) {}
            fn set_foreground(&self, _: isize) {}
            fn attach_and_focus(&self, _: isize) {}
            fn switch_to_this_window(&self, _: isize) {}
            fn foreground(&self) -> isize {
                let mut looks = self.looks.borrow_mut();
                *looks += 1;
                if *looks >= 2 {
                    0x100
                } else {
                    0
                }
            }
            fn elapsed_ms(&self) -> u64 {
                0
            }
            fn sleep_ms(&self, _: u64) {}
        }
        let late = Late {
            looks: RefCell::new(0),
        };
        assert_eq!(
            switch(&late, 0x100).unwrap(),
            SwitchOutcome::Focused { steps: 4 }
        );
    }

    /// The chain's own budget arithmetic, pinned so a change to either constant
    /// is a deliberate one: three polls 30 ms apart is 60 ms of waiting per
    /// step, and four verifying steps fit inside the ceiling.
    #[test]
    fn the_verification_budget_fits_inside_the_ceiling() {
        let per_step = (VERIFY_POLLS as u64 - 1) * VERIFY_INTERVAL_MS;
        assert!(per_step * 4 < SWITCH_BUDGET_MS);
    }

    /// Spawns a real window and switches to it. Needs an interactive desktop,
    /// like `lists_the_real_desktop`: `cargo test -- --ignored`.
    ///
    /// The window is **not** matched on the spawned child's pid. Windows 11's
    /// `System32\notepad.exe` is a stub that hands off to the packaged Notepad
    /// and exits, so the window belongs to a different process: matching on
    /// `child.id()` finds nothing and the row failed for that reason rather
    /// than for anything about switching (measured 2026-09-05: stub pid 19668,
    /// window pid 32128). It is matched on the executable instead, and only
    /// among windows that were not already open, so a Notepad the tester had
    /// on screen is neither switched to nor closed.
    #[test]
    #[ignore]
    fn switches_to_a_real_notepad_window() {
        let before: std::collections::HashSet<isize> = crate::windows_list::active_windows()
            .unwrap_or_default()
            .into_iter()
            .map(|w| w.hwnd)
            .collect();

        let mut child = std::process::Command::new("notepad.exe")
            .spawn()
            .expect("notepad should start");

        // Notepad takes a moment to put its window up; the sweep below is the
        // same shape the reconciliation sweep uses.
        let mut found = None;
        for _ in 0..40 {
            std::thread::sleep(std::time::Duration::from_millis(100));
            if let Some(w) = crate::windows_list::active_windows()
                .unwrap_or_default()
                .into_iter()
                .find(|w| !before.contains(&w.hwnd) && is_notepad(&w.exe))
            {
                found = Some(w);
                break;
            }
        }
        // The stub has usually exited on its own by now; reaping it is still
        // correct if it has not.
        let _ = child.kill();
        let _ = child.wait();

        let switched = found.as_ref().map(|w| {
            let started = std::time::Instant::now();
            let outcome = switch(&Live::new(), w.hwnd);
            (outcome, started.elapsed().as_millis() as u64)
        });

        // Close what this test opened *before* asserting anything, so a failure
        // does not leave a Notepad sitting on the tester's desktop.
        close_new_notepads(&before);

        let (outcome, elapsed) = switched.expect("notepad's window should be enumerated");
        let outcome = outcome.expect("the window is live");
        assert!(
            matches!(outcome, SwitchOutcome::Focused { .. }),
            "an ordinary unelevated window switches: {outcome:?}"
        );
        assert!(
            elapsed <= SWITCH_BUDGET_MS,
            "{elapsed}ms exceeds the WS-6 ceiling"
        );
    }

    /// Whether an executable path is Notepad's, packaged or not. The packaged
    /// build is `…\WindowsApps\…\Notepad\Notepad.exe`; the classic one is
    /// `C:\Windows\System32\notepad.exe`.
    #[cfg(test)]
    fn is_notepad(exe: &str) -> bool {
        crate::windows_list::exe_base_name(exe).eq_ignore_ascii_case("notepad")
    }

    /// Ends every Notepad whose window was not open before the test started.
    fn close_new_notepads(before: &std::collections::HashSet<isize>) {
        for w in crate::windows_list::active_windows().unwrap_or_default() {
            if before.contains(&w.hwnd) || !is_notepad(&w.exe) {
                continue;
            }
            let _ = std::process::Command::new("taskkill")
                .args(["/PID", &w.pid.to_string(), "/F"])
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();
        }
    }

    /// WS-58's switching rows, driven by WS-57's harness.
    ///
    /// Gated on `FLUX_INTEGRATION=1`; see `window_store::tests::integration`
    /// for why the gate is an environment variable rather than `#[ignore]`.
    /// Run single-threaded: every row here takes the foreground, and two of
    /// those at once is a test measuring the other test's window.
    mod integration {
        use super::*;
        use crate::window_store::tests::{
            find, integration_gate, listed, poll, unique, Harness, APPEAR_MS,
        };
        use std::time::Instant;

        /// How many real switches the row below times.
        ///
        /// WS-59's 450 ms is asserted here, against wall-clock time on a real
        /// desktop, because this is the only place a real switch happens: the
        /// `perf` job's `switch_chain_modelled_ms` is a model of the chain's
        /// waiting against a fake clock, not a measurement of a switch, and a
        /// budget with no measurement behind it is not a gated budget.
        ///
        /// The **median of five** is what absorbs a shared, oversubscribed
        /// hosted runner. A switch that is slow because something else on the
        /// box is compiling is not a slow switch, and one attempt would make
        /// this row a coin toss.
        ///
        /// It was the best of three, and a minimum is the wrong statistic to
        /// gate on: it passes whenever *any* attempt gets a clean run, so a
        /// chain that had become slow for most users would still be green off
        /// its one lucky attempt. A median has to have three of five attempts
        /// inside the budget to pass, which is a claim about the typical switch
        /// rather than about the best one this machine can produce, and it
        /// still tolerates two attempts landing under a busy runner. All five
        /// are printed, so a run that only just passed says so.
        const ATTEMPTS: usize = 5;

        /// The keystroke that precedes every real switch. Flux only switches
        /// after the user pressed its hotkey, and Windows lets the process that
        /// produced the last input event take the foreground. A test process
        /// nobody typed into has no such right, so on a hosted runner, where
        /// nothing ever types, every step of the chain was refused and the row
        /// timed out on every run. F24 is bound to nothing.
        fn press_hotkey() {
            use windows::Win32::UI::Input::KeyboardAndMouse::{
                SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VK_F24,
            };
            let key = |flags| INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: VK_F24,
                        dwFlags: flags,
                        ..Default::default()
                    },
                },
            };
            let inputs = [key(Default::default()), key(KEYEVENTF_KEYUP)];
            unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
        }

        fn resolve(key: &str) -> Option<isize> {
            listed()
                .into_iter()
                .find(|w| w.identity_key == key)
                .map(|w| w.hwnd)
        }

        /// "Focus verified within 450 ms; `last_focused_at` advanced." Both
        /// halves are asserted here, and WS-59's 450 ms is gated on the median
        /// of `ATTEMPTS` real switches.
        #[test]
        fn switch_focuses_a_harness_window_inside_the_budget() {
            if !integration_gate() {
                return;
            }
            let mut harness = Harness::start();
            let hwnd = harness.create(&unique("switch"), "");
            // A second window to switch away to between attempts. Switching to
            // the window that is already foreground is not a switch, and timing
            // it would report the chain's first verify poll as the whole cost.
            let away = harness.create(&unique("switch-away"), "");

            // `now_ms` is monotonic from the first call in the process, which in
            // a test binary is this line — so the reading is taken before the
            // switch and the assertion is "after that", not "non-zero". In the
            // app the epoch is minutes old by the time anything is switched to.
            // The sleep is so the clock has ticked even if the switch does not
            // take a millisecond.
            let before = crate::window_store::now_ms();
            std::thread::sleep(std::time::Duration::from_millis(5));

            let mut timings = Vec::with_capacity(ATTEMPTS);
            for _ in 0..ATTEMPTS {
                press_hotkey();
                switch_to_window(away, None).expect("the away window is live");
                press_hotkey();

                // Through the command the overlay calls, not through `switch`
                // beneath it. WS-2 and SI-10 put the MRU stamp on the switch
                // Flux performed rather than on a hook round-trip later, and
                // `switch_to_window` is where that stamping lives — replaying
                // `record_foreground` here by hand would assert the store works
                // and leave the row that actually ships untested.
                let started = Instant::now();
                let outcome = switch_to_window(hwnd, None).expect("the window is live");
                timings.push(started.elapsed().as_millis() as u64);
                assert!(
                    matches!(outcome, SwitchOutcome::Focused { .. }),
                    "an ordinary unelevated window switches: {outcome:?}"
                );
            }

            let mut sorted = timings.clone();
            sorted.sort_unstable();
            // `ATTEMPTS` is odd, so this is the middle one and not a mean of
            // two: a duration nothing measured is not a switch that happened.
            let median = sorted[ATTEMPTS / 2];
            println!(
                "WS-59 switch: {timings:?} ms over {ATTEMPTS} attempts; \
                 median {median} ms against the {SWITCH_BUDGET_MS} ms budget"
            );
            assert!(
                median <= SWITCH_BUDGET_MS,
                "WS-59: the median of {ATTEMPTS} real switches was {median} ms, \
                 over the {SWITCH_BUDGET_MS} ms budget (all of them: {timings:?})"
            );

            let mut windows = listed();
            crate::window_store::stamp_from_store(&mut windows);
            let row = windows
                .into_iter()
                .find(|w| w.hwnd == hwnd)
                .expect("the window is still listed");
            assert!(
                row.last_focused_at > before,
                "the switch advanced last_focused_at: {} is not after {before}",
                row.last_focused_at
            );
        }

        /// "Restored and foreground."
        #[test]
        fn switching_a_minimized_window_restores_it() {
            if !integration_gate() {
                return;
            }
            let mut harness = Harness::start();
            let hwnd = harness.create(&unique("restore"), "--minimized");
            assert!(
                find(hwnd).expect("listed").minimized,
                "the harness put it up minimized"
            );

            let outcome = switch(&Live::new(), hwnd).expect("the window is live");
            assert!(
                matches!(outcome, SwitchOutcome::Focused { .. }),
                "a minimized window is restored and focused: {outcome:?}"
            );
            assert!(
                poll(APPEAR_MS, || find(hwnd).filter(|w| !w.minimized)).is_some(),
                "the window is no longer minimized after the switch"
            );
        }

        /// "Harness window killed between list and focus → one red strip, list
        /// refreshed." The red strip is `WINDOW_GONE`, which is the only error
        /// the frontend treats as "your list is stale" (WS-13).
        #[test]
        fn a_handle_killed_between_list_and_focus_reports_the_window_as_gone() {
            if !integration_gate() {
                return;
            }
            let mut harness = Harness::start();
            let title = unique("stale");
            let hwnd = harness.create(&title, "--class FluxStale");
            let key = find(hwnd)
                .expect("listed before the close")
                .identity_key
                .clone();

            harness.command(&format!("close {title}"));
            assert!(
                poll(APPEAR_MS, || find(hwnd).is_none().then_some(())).is_some(),
                "the closed window leaves the list"
            );

            // Nothing else on the desktop carries this key, so WS-13's second
            // chance finds nothing and the user is told rather than left
            // guessing.
            let result = switch_resolving(Live::new, hwnd, Some(&key), resolve);
            assert_eq!(
                result.err().as_deref(),
                Some(WINDOW_GONE),
                "a handle with no replacement is the one case that reaches the strip"
            );
        }

        /// "Killed and recreated with the same class/exe → focused silently."
        #[test]
        fn a_window_recreated_with_the_same_identity_is_re_resolved_silently() {
            if !integration_gate() {
                return;
            }
            let mut harness = Harness::start();
            let first = unique("reres-a");
            let second = unique("reres-b");
            let old = harness.create(&first, "--class FluxReresolve");
            let key = find(old).expect("listed").identity_key.clone();

            harness.command(&format!("close {first}"));
            assert!(
                poll(APPEAR_MS, || find(old).is_none().then_some(())).is_some(),
                "the closed window leaves the list"
            );
            let new = harness.create(&second, "--class FluxReresolve");
            assert_ne!(new, old, "the replacement is a different handle");
            assert_eq!(
                find(new).expect("listed").identity_key,
                key,
                "WS-41: the identity survives the recreation"
            );

            let switched = switch_resolving(Live::new, old, Some(&key), resolve)
                .expect("the replacement is focused rather than reported gone");
            assert_eq!(switched.hwnd, new, "the replacement came forward");
            assert!(
                matches!(switched.outcome, SwitchOutcome::Focused { .. }),
                "silently: {:?}",
                switched.outcome
            );
        }
    }
}
