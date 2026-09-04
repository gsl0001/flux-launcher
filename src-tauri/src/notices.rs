//! Failures that happen after the overlay has gone down (FR-4).
//!
//! `notify.tsx` used to document post-`hide()` failures as deliberately
//! log-only, on the grounds that there was no surface left to report on. That
//! is not acceptable for a paste or an expansion the user explicitly asked for:
//! they pressed Enter, the overlay disappeared, and nothing arrived.
//!
//! So a failure raised from here reaches the user twice.
//!
//! 1. **Now**, as a tray tooltip. It is the durable half — hover the icon and it
//!    says what went wrong. A real balloon needs `tauri-plugin-notification`,
//!    which is not installed, or the tray icon's own `NOTIFYICONDATA`, which
//!    Tauri owns and does not expose; `audio_devices::announce` chose the same
//!    two surfaces for the same reason and this follows it rather than inventing
//!    a third.
//! 2. **Next time the overlay is shown**, as the red strip, with the delay
//!    spelled out: "2 minutes ago — could not paste into Notepad". The age is
//!    what stops a queued message reading as a current problem.
//!
//! The queue holds exactly one message and clears when it is displayed. A
//! backlog would mean dismissing a run of failures that all had the same cause,
//! and each of these is about one thing the user just did — the newest is the
//! one they are still wondering about.
//!
//! This module is the whole product's post-hide channel, not the clipboard's:
//! section 04's snippet expansion (SN-9) and selection actions raise through
//! `raise` too, and a second queue would mean two of them racing for the same
//! strip.

use std::sync::Mutex;

use tauri::{Emitter, Manager, Runtime};

/// The event the frontend renders through `NotifyStrip`. Half of a contract
/// with `NOTICE_EVENTS` in `src/lib/commands.ts`, pinned from both sides.
pub const NOTICE_EVENT: &str = "flux://notice";

/// One queued failure. Capacity one, latest wins.
#[derive(Clone, Debug, PartialEq)]
pub struct Queued {
    pub message: String,
    /// `window_store::now_ms()` — monotonic ms since Flux started, which is the
    /// clock every other elapsed measurement in the app is on.
    pub at_ms: u64,
}

static QUEUE: Mutex<Option<Queued>> = Mutex::new(None);

fn queue() -> std::sync::MutexGuard<'static, Option<Queued>> {
    // Poison is stepped over for the same reason `lock_hotkeys` steps over it:
    // there is one value here with no invariant a panic could half-write, and
    // refusing the data would mean the user silently stops being told about
    // failures for the rest of the session.
    QUEUE.lock().unwrap_or_else(|e| e.into_inner())
}

/// How long ago, in the words a strip uses.
///
/// Coarse on purpose. The number is there to say "this is not happening now",
/// and a strip that reads "137 seconds ago" is answering a question nobody
/// asked. Pure, so the wording is testable without a clock.
pub fn age(elapsed_ms: u64) -> String {
    let seconds = elapsed_ms / 1000;
    if seconds < 45 {
        return "just now".into();
    }
    let minutes = (seconds + 30) / 60;
    if minutes < 60 {
        let minutes = minutes.max(1);
        return format!(
            "{minutes} minute{} ago",
            if minutes == 1 { "" } else { "s" }
        );
    }
    let hours = (minutes + 30) / 60;
    format!("{hours} hour{} ago", if hours == 1 { "" } else { "s" })
}

/// The sentence the strip shows for a queued message, given the clock now.
pub fn aged(queued: &Queued, now_ms: u64) -> String {
    format!(
        "{} — {}",
        age(now_ms.saturating_sub(queued.at_ms)),
        queued.message
    )
}

/// Raise a failure that has no surface left to report on.
///
/// Both halves, in one call, because a caller that raised only one of them
/// would be the bug this module exists to prevent.
pub fn raise<R: Runtime>(app: &tauri::AppHandle<R>, message: impl Into<String>) {
    let message = message.into();
    set_tooltip(app, &message);
    enqueue(message);
}

/// The queued half of [`raise`] on its own.
///
/// For a caller that has no `AppHandle` to give the tooltip half — the clipboard
/// store's recovery notice is raised from `start`, which runs before the tray
/// exists on the very first launch — and for the tests, which have no Tauri
/// runtime to build one from. A notice that reaches only the strip is still a
/// telling; one that reaches neither surface is the bug this module exists to
/// prevent.
pub fn enqueue(message: impl Into<String>) {
    let message = message.into();
    tracing::warn!("flux: {message}");
    *queue() = Some(Queued {
        message,
        at_ms: crate::window_store::now_ms(),
    });
}

/// Put the tray tooltip back to nothing.
///
/// The tooltip half of [`raise`] is durable by design — it stays until
/// something replaces it — which is right for a failure that happened once and
/// wrong for one that has since stopped happening: a wedged probe that started
/// answering again would otherwise go on telling the user it had not. Only the
/// tooltip: a queued message is about something the user did and is still owed
/// on the next showing, whether or not the condition has passed since.
///
/// Only the message that asked comes down: a later `raise` owns the tooltip
/// now, and taking that one down would erase a notice the user has not seen.
/// What goes back is the app's idle tooltip, not nothing.
pub fn clear_tooltip<R: Runtime>(app: &tauri::AppHandle<R>, message: &str) {
    let mut owner = tooltip_owner();
    if owner.as_deref() != Some(message) {
        return;
    }
    *owner = None;
    drop(owner);
    if let Some(tray) = app.tray_by_id(crate::TRAY_ID) {
        let _ = tray.set_tooltip(Some(crate::IDLE_TOOLTIP));
    }
}

/// The tooltip half of [`raise`] on its own, for a notice that is emitted
/// live rather than queued (AU-5's device switch) but must still be the
/// tooltip's owner of record, or a later `clear_tooltip` would take it down.
///
/// Ownership follows the write and not the intention. A raise from before the
/// tray exists finds no tray, writes nothing, and must not record itself as the
/// owner either: `set_idle_if_unowned` would then decline for the rest of the
/// session and the tray would sit on "Flux — starting…" with no notice on it.
///
/// The tray write and the record are one critical section. A `clear_tooltip`
/// landing between them would put "Flux" on the tray and then find this claim
/// on it: ownership of a tooltip that shows no notice, which
/// `set_idle_if_unowned` reads as a notice to step around for the rest of the
/// session. Nothing reached from under the guard takes it again — the only
/// other holders are `clear_tooltip`, `set_idle_if_unowned` and this, all in
/// this module, and `raise` locks `queue()` after `set_tooltip` has returned.
pub fn set_tooltip<R: Runtime>(app: &tauri::AppHandle<R>, message: &str) {
    let mut owner = tooltip_owner();
    let Some(tray) = app.tray_by_id(crate::TRAY_ID) else {
        record_owner(&mut owner, message, false);
        return;
    };
    let _ = tray.set_tooltip(Some(format!("Flux — {message}")));
    record_owner(&mut owner, message, true);
}

/// The ownership rule [`set_tooltip`] applies, as a function that needs no
/// tray: only a write that landed is recorded.
///
/// A tray this build has no handle for cannot be tested against a real
/// `AppHandle` — the mock runtime does not load in this test harness, which is
/// the same reason `clipboard`'s recovery test asserts through `enqueue` — so
/// the rule is the seam. Taking the ownership slot rather than the lock is what
/// keeps the record inside the caller's critical section.
fn record_owner(owner: &mut Option<String>, message: &str, wrote: bool) {
    if !wrote {
        return;
    }
    *owner = Some(message.to_string());
}

/// Stamp the idle tooltip, unless a notice owns it.
///
/// The startup path writes "Flux" over the tooltip once the hotkey has been
/// registered, to end the starting state. That write does not know about this
/// module, and a `raise` that happened while the index was still warming — a
/// clipboard store that would not decrypt, raised from `start` — was erased by
/// it a second or two later, before the user had any chance to hover.
///
/// So the idle stamp asks first. `false` means a notice is showing and was left
/// alone; its own `clear_tooltip` is what puts "Flux" back.
pub fn set_idle_if_unowned<R: Runtime>(app: &tauri::AppHandle<R>) -> bool {
    if !idle_stamp_allowed(tooltip_owner().as_deref()) {
        return false;
    }
    if let Some(tray) = app.tray_by_id(crate::TRAY_ID) {
        let _ = tray.set_tooltip(Some(crate::IDLE_TOOLTIP));
    }
    true
}

/// The rule [`set_idle_if_unowned`] applies, as a pure function so it has a
/// test that needs no tray.
fn idle_stamp_allowed(owner: Option<&str>) -> bool {
    owner.is_none()
}

/// The message whose text the tray tooltip currently shows, if `raise` set it.
fn tooltip_owner() -> std::sync::MutexGuard<'static, Option<String>> {
    static OWNER: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
    OWNER.lock().unwrap_or_else(|e| e.into_inner())
}

/// The queue is one process-wide slot, so every test that writes to it takes
/// turns — the ones in this module and the ones in `clipboard` and `lib` that
/// raise through it.
#[cfg(test)]
pub(crate) static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

/// This test's turn at the queue, with the queue emptied.
#[cfg(test)]
pub(crate) fn test_turn() -> std::sync::MutexGuard<'static, ()> {
    let guard = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    *queue() = None;
    guard
}

/// Take the queued message, if there is one, and clear the queue.
pub fn take() -> Option<Queued> {
    queue().take()
}

/// Emit whatever is queued, aged, and clear it.
///
/// Called from the show path *after* the window is up, so the frontend's
/// listener is live and the strip has something to render into. A showing that
/// has nothing queued costs one uncontended lock.
pub fn flush<R: Runtime>(app: &tauri::AppHandle<R>) {
    // The window is resolved before the queue is emptied: taking a message this
    // call has no way to deliver would throw it away on a showing that never
    // rendered it.
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    flush_into(crate::window_store::now_ms(), |message| {
        window.emit_to("main", NOTICE_EVENT, message)
    });
}

/// `flush`, with the emit as an argument so the failure has a test.
fn flush_into<E: std::fmt::Display>(now_ms: u64, emit: impl FnOnce(String) -> Result<(), E>) {
    let Some(queued) = take() else {
        return;
    };
    if let Err(e) = emit(aged(&queued, now_ms)) {
        tracing::warn!("flux: could not deliver the queued notice: {e}");
        // Put it back. A message that did not reach the strip has not been
        // shown, and the next showing is the next chance to show it — unless
        // something newer arrived in the meantime, which wins as it always
        // does.
        let mut queue = queue();
        if queue.is_none() {
            *queue = Some(queued);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The queue is process-wide; the tests that write to it take turns, as
    /// `paste`'s do with the prior-window record.
    fn alone() -> std::sync::MutexGuard<'static, ()> {
        test_turn()
    }

    /// The channel name is half of a contract with `src/lib/commands.ts`'s
    /// `NOTICE_EVENTS`; a rename on one side alone loses every notice silently.
    #[test]
    fn the_channel_matches_the_frontend() {
        assert_eq!(NOTICE_EVENT, "flux://notice");
    }

    #[test]
    fn the_age_is_coarse_and_reads_as_english() {
        assert_eq!(age(0), "just now");
        assert_eq!(age(44_000), "just now");
        // Rounded up rather than truncated: 50 seconds ago is much closer to a
        // minute than to now, and "just now" would be the wrong claim.
        assert_eq!(age(50_000), "1 minute ago");
        assert_eq!(age(120_000), "2 minutes ago");
        assert_eq!(age(59 * 60_000), "59 minutes ago");
        assert_eq!(age(60 * 60_000), "1 hour ago");
        assert_eq!(age(3 * 60 * 60_000), "3 hours ago");
    }

    #[test]
    fn a_queued_message_carries_its_delay() {
        let queued = Queued {
            message: "could not paste into Notepad".into(),
            at_ms: 1_000,
        };
        assert_eq!(
            aged(&queued, 121_000),
            "2 minutes ago — could not paste into Notepad"
        );
    }

    /// FR-4's point is that the user is told. An emit that fails is not a
    /// telling, so the message waits for the next showing rather than being
    /// spent on this one.
    #[test]
    fn a_failed_delivery_puts_the_message_back() {
        let _turn = alone();
        *queue() = Some(Queued {
            message: "could not paste into Notepad".into(),
            at_ms: 0,
        });
        flush_into(1_000, |_| Err("the window went away"));
        assert_eq!(
            take().map(|q| q.message),
            Some("could not paste into Notepad".into())
        );

        // A newer failure is the one the user is asking about, so it is not
        // overwritten by the message that could not be delivered.
        *queue() = Some(Queued {
            message: "old".into(),
            at_ms: 0,
        });
        flush_into(1_000, |_| {
            *queue() = Some(Queued {
                message: "new".into(),
                at_ms: 0,
            });
            Err("the window went away")
        });
        assert_eq!(take().map(|q| q.message), Some("new".into()));

        let mut delivered = None;
        *queue() = Some(Queued {
            message: "landed".into(),
            at_ms: 0,
        });
        flush_into(61_000, |m| {
            delivered = Some(m);
            Ok::<(), &str>(())
        });
        assert_eq!(delivered.as_deref(), Some("1 minute ago — landed"));
        assert_eq!(take(), None, "and a delivered message is spent");
    }

    /// The startup path stamps "Flux" over the tooltip once the hotkey is
    /// registered. A notice raised before that — the clipboard store's
    /// recovery, from `clipboard::start` — must survive it.
    #[test]
    fn the_idle_stamp_steps_around_an_owned_tooltip() {
        assert!(idle_stamp_allowed(None));
        assert!(!idle_stamp_allowed(Some(recovery())));
    }

    /// A caller with no `AppHandle` still reaches the strip.
    #[test]
    fn a_queued_only_notice_is_taken_like_any_other() {
        let _turn = alone();
        enqueue(recovery());
        assert_eq!(take().map(|q| q.message), Some(recovery().into()));
    }

    /// The sentence the clipboard store's recovery raises, from the one place
    /// that owns its wording.
    fn recovery() -> &'static str {
        crate::clipboard::recovery_message(crate::clipboard_store::Recovery::Undecryptable)
    }

    /// `clipboard::start` raises before the tray is built. A claim recorded for
    /// a tooltip that was never written is what left the tray stuck on
    /// "starting…": the idle stamp saw an owner and stepped around a notice
    /// that was not on screen.
    #[test]
    fn a_tooltip_that_could_not_be_written_is_not_owned() {
        let _turn = alone();
        *tooltip_owner() = None;

        record_owner(&mut tooltip_owner(), recovery(), false);
        assert!(
            tooltip_owner().is_none(),
            "no tray, no write, so nothing to own"
        );
        assert!(
            idle_stamp_allowed(tooltip_owner().as_deref()),
            "the startup stamp still gets to end the starting state"
        );

        // And a write that did land owns the tooltip, which is what stops the
        // idle stamp erasing a notice the user has not seen.
        record_owner(&mut tooltip_owner(), recovery(), true);
        assert_eq!(tooltip_owner().as_deref(), Some(recovery()));
        assert!(!idle_stamp_allowed(tooltip_owner().as_deref()));
        *tooltip_owner() = None;
    }

    /// A clear that interleaves between `set_tooltip`'s tray write and its
    /// ownership record would leave the claim standing on a tooltip reading
    /// "Flux". `record_owner` takes the slot rather than the lock, so the pair
    /// runs under one guard and a clear can only precede or follow it whole.
    #[test]
    fn a_clear_cannot_interleave_with_the_ownership_record() {
        let _turn = alone();
        *tooltip_owner() = Some("an earlier notice".into());

        let mut owner = tooltip_owner();
        // Stands in for `clear_tooltip`, which needs an `AppHandle`: what it
        // does to the ownership slot, under the same lock.
        let clearer = std::thread::spawn(|| {
            *tooltip_owner() = None;
        });

        // The tray write goes here, between these two lines, with the guard
        // still held. The clearer is blocked on it.
        record_owner(&mut owner, recovery(), true);
        assert_eq!(
            owner.as_deref(),
            Some(recovery()),
            "the record lands on the state the write saw"
        );
        drop(owner);

        clearer
            .join()
            .expect("the clear was only waiting on the lock");
        assert!(
            tooltip_owner().is_none(),
            "the clear took the whole pair down, not the tooltip without the claim"
        );
        *tooltip_owner() = None;
    }

    /// The queue holds one message and clears on display: a third summon after
    /// one failure shows nothing, which is FR-4's acceptance.
    #[test]
    fn the_queue_holds_one_and_clears_when_taken() {
        let _turn = alone();
        *queue() = Some(Queued {
            message: "first".into(),
            at_ms: 0,
        });
        *queue() = Some(Queued {
            message: "second".into(),
            at_ms: 0,
        });
        assert_eq!(take().map(|q| q.message), Some("second".into()));
        assert_eq!(take(), None);
    }
}
