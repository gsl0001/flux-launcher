//! CL-18's back half: return focus to the prior window and send Ctrl+V.
//!
//! Almost nothing happens here, and that is the point. `inject.rs` owns the
//! shared mechanism — FR-1's record, FR-2's wrapper over section 03's verified
//! chain, FR-3's `SendInput` seam, FR-5's integrity comparison — and this is the
//! clipboard's caller of it, next to `expand.rs`, which is the snippet path's.
//! Neither re-implements any of it.
//!
//! # Why this is not one call with the clipboard write
//!
//! CL-18 orders the steps write → hide → focus → paste, and the split is what
//! makes its failure rule implementable:
//!
//! - **The write** happens on the frontend while the overlay is still up. If it
//!   fails, the overlay stays and the red strip explains — the user has lost
//!   nothing, and there is still a surface to say so on.
//! - **The hide** is `hideAndSettle` in `src/lib/hide.ts`, awaited to
//!   `HIDE_SETTLED_EVENT`. It is FR-2's step 1 and WS-7's one documented
//!   exception: Flux is relinquishing the foreground rather than taking it, and
//!   the overlay must be gone before the paste target comes forward. Rust has
//!   no business half-implementing that event.
//! - **Everything from there** is this command, and it has no surface left, so
//!   its failures go through `notices` (FR-4): the tray now, and the same
//!   sentence aged into the red strip on the next showing.
//!
//! # Why the handle is a parameter
//!
//! Because hiding is step 1 and `hide()` clears FR-1's record. By the time this
//! command runs there is nothing left to look up, so the caller reads the
//! target with `prior_window` in the same tick that it starts the hide and
//! passes the handle down. Every injection path in the product does it in that
//! order, `expand.rs`'s included.

use tauri::AppHandle;

use crate::inject;

/// FR-1's acceptance, and the one thing the frontend can ask before it hides.
///
/// `None` means Flux was already the foreground when it was summoned — the
/// second press of the hotkey — so there is nowhere to paste into.
#[tauri::command(async)]
pub fn prior_window() -> Option<isize> {
    inject::prior()
}

/// CL-18 steps 3–5 (FR-2, FR-3, FR-5), for an overlay that is already down.
#[tauri::command(async)]
pub fn paste_into_prior(app: AppHandle, hwnd: isize) -> Result<(), String> {
    let result = paste(hwnd);
    if let Err(ref message) = result {
        // FR-4. The overlay is down, so this is the only way it reaches anyone.
        crate::notices::raise(&app, message.clone());
    }
    result
}

#[cfg(windows)]
fn paste(hwnd: isize) -> Result<(), String> {
    use std::time::Duration;

    if hwnd == 0 {
        return Err("Flux does not know which window to paste into".into());
    }
    // FR-2 steps 2–4, which is section 03's chain in full and WS-13's
    // re-resolution deliberately not applied: a paste must land in the window
    // the user was actually in, never in a look-alike.
    inject::return_to_prior(hwnd).map_err(|reason| copied_but_not_switched(&reason))?;
    // FR-3: after a *verified* foreground change, so this is not a guess at
    // whether the switch worked — WS-6 answered that — but at when the target's
    // own message loop has finished reacting to it.
    std::thread::sleep(Duration::from_millis(inject::SETTLE_MS));

    let (exe, pid) = inject::foreground_exe().unwrap_or_default();
    if let Some(message) = refusal(&exe, pid) {
        return Err(message);
    }

    let mut sender = inject::WinSender;
    inject::send_paste_chord(&mut sender)
}

#[cfg(not(windows))]
fn paste(_hwnd: isize) -> Result<(), String> {
    Err("pasting is only implemented on Windows".into())
}

/// CL-18's sentence for a failure at step 3, when step 1 has already put the
/// item on the clipboard.
///
/// Only this step gets the wrapper. Everything before it left the clipboard
/// untouched, and everything after it happened *in* the target window, where
/// "press Ctrl+V yourself" is advice the user can act on — which is the whole
/// content of the sentence.
fn copied_but_not_switched(reason: &str) -> String {
    format!("Flux copied it, but {reason} — press Ctrl+V yourself")
}

/// FR-5, before anything is sent, so the user gets the real reason rather than
/// the generic `SendInput` failure.
///
/// The same shape `expand.rs` uses, and for the same reasons: a token that will
/// not read is taken to be an ordinary medium-integrity process on both sides,
/// because refusing to type on the strength of a failed read would break
/// pasting wherever the read is denied, and `SendInput`'s own failure is still
/// the backstop. FR-5's wording is about *administrator*, so it is used only
/// when the target really is elevated; a target that outranks Flux for some
/// other reason gets the honest generic message.
#[cfg(windows)]
fn refusal(exe: &str, pid: u32) -> Option<String> {
    let own = inject::own_integrity().unwrap_or(inject::RID_MEDIUM);
    let target = inject::process_integrity(pid).unwrap_or(inject::RID_MEDIUM);
    refusal_for(exe, target, own)
}

/// FR-5's decision once both integrity levels are known.
///
/// Split from the process queries so the whole rule — whether to refuse at all,
/// which of the two sentences, and that the sentence names the executable's
/// base rather than a full path the user did not type — is a pure function with
/// a test, which is what FR-5's acceptance asks for.
#[cfg(windows)]
fn refusal_for(exe: &str, target: u32, own: u32) -> Option<String> {
    if !inject::injection_blocked(target, own) {
        return None;
    }
    let base = exe.rsplit_once(['\\', '/']).map_or(exe, |(_, base)| base);
    Some(if target >= inject::RID_HIGH {
        inject::elevated_message(base)
    } else {
        inject::BLOCKED.to_string()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    /// `inject`'s prior-window record is process-wide; the tests that touch it
    /// take turns.
    static PRIOR_LOCK: Mutex<()> = Mutex::new(());

    /// FR-1: a showing that recorded nothing has nowhere to paste, and says so
    /// rather than pasting into whatever happens to be in front.
    #[test]
    fn a_showing_with_no_prior_window_refuses() {
        let _guard = PRIOR_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        inject::clear_prior();
        assert_eq!(prior_window(), None);
        assert_eq!(
            paste(0),
            Err("Flux does not know which window to paste into".into())
        );
    }

    #[test]
    fn the_prior_window_is_reported_to_the_frontend() {
        let _guard = PRIOR_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        inject::record_prior(0x1234, "Untitled - Notepad".into());
        assert_eq!(prior_window(), Some(0x1234));
        inject::clear_prior();
    }

    /// CL-18's acceptance: `return_focus` failed, the clipboard was still set,
    /// and the message says so and names the window FR-2 step 4 named.
    #[test]
    fn a_failed_switch_tells_the_user_to_paste_it_themselves() {
        let _guard = PRIOR_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        inject::record_prior(0x1234, "Notepad".into());
        let reason = format!("could not switch back to {}", inject::prior_title(0x1234));
        assert_eq!(
            copied_but_not_switched(&reason),
            "Flux copied it, but could not switch back to Notepad — press Ctrl+V yourself"
        );
        // FR-4 ages it onto the next showing's strip without rewording it.
        let queued = crate::notices::Queued {
            message: copied_but_not_switched(&reason),
            at_ms: 1_000,
        };
        assert_eq!(
            crate::notices::aged(&queued, 121_000),
            "2 minutes ago — Flux copied it, but could not switch back to Notepad — press Ctrl+V yourself"
        );
        inject::clear_prior();
    }

    /// FR-5's two branches. Both messages are `inject`'s, so a rename there
    /// cannot leave this path spelling one of them its own way.
    #[cfg(windows)]
    #[test]
    fn only_a_genuinely_elevated_target_gets_the_administrator_wording() {
        // The comparison itself is `inject::injection_blocked`'s test; what
        // this pins is which of the two sentences each side of it produces.
        assert_eq!(
            inject::elevated_message("notepad.exe"),
            "Windows blocks Flux from typing into notepad.exe because it runs as administrator"
        );
        assert!(inject::injection_blocked(
            inject::RID_HIGH,
            inject::RID_MEDIUM
        ));
        assert!(!inject::injection_blocked(
            inject::RID_MEDIUM,
            inject::RID_HIGH
        ));
    }

    /// A low-integrity process — a sandboxed browser tab host. Not a constant
    /// in `inject` because nothing shipping compares against it; the rule there
    /// is "strictly greater", not a ladder of named rungs.
    #[cfg(windows)]
    const RID_LOW: u32 = 0x1000;

    /// FR-5's acceptance, over the function that actually decides: the whole
    /// rule, with the process queries lifted out.
    #[cfg(windows)]
    #[test]
    fn the_refusal_picks_its_sentence_and_names_the_exe_by_its_base() {
        // Sideways and downwards are allowed, so there is nothing to refuse.
        assert_eq!(
            refusal_for(
                "C:\\Windows\\notepad.exe",
                inject::RID_MEDIUM,
                inject::RID_MEDIUM
            ),
            None
        );
        assert_eq!(
            refusal_for("C:\\Windows\\notepad.exe", RID_LOW, inject::RID_MEDIUM),
            None
        );

        // Upwards into an elevated process is FR-5's own sentence, and it names
        // `taskmgr.exe` rather than the path the user never typed.
        assert_eq!(
            refusal_for(
                "C:\\Windows\\System32\\taskmgr.exe",
                inject::RID_HIGH,
                inject::RID_MEDIUM
            ),
            Some(
                "Windows blocks Flux from typing into taskmgr.exe because it runs as administrator"
                    .into()
            )
        );

        // Blocked, but not by elevation: the honest generic message rather than
        // a claim about administrator rights that is not true.
        assert_eq!(
            refusal_for("thing.exe", inject::RID_MEDIUM, RID_LOW),
            Some(inject::BLOCKED.to_string())
        );
    }

    /// FR-5's manual half, which needs a real elevated window and so cannot be
    /// a `cargo test` one. Recorded in `docs/KNOWN-ISSUES.md` as a residual.
    ///
    /// By hand: run Task Manager as administrator and focus it, summon Flux,
    /// type `//`, and press Enter on any clip. The strip must read "Windows
    /// blocks Flux from typing into taskmgr.exe because it runs as
    /// administrator" — not a `SendInput` error, and not silence.
    #[test]
    #[ignore = "manual: needs an elevated Task Manager in the foreground"]
    fn an_elevated_target_is_refused_by_name() {
        panic!("run by hand: focus an elevated Task Manager, then paste from clipboard mode");
    }

    /// The desktop test FR-3 asks for: with Notepad focused, summon Flux, type
    /// `//`, and press Enter. Not automated further — the assertion is what the
    /// tester sees in Notepad, and a harness that read it back would be reading
    /// its own clipboard write.
    #[test]
    #[ignore = "needs a desktop with Notepad focused"]
    fn pastes_into_notepad() {}
}
