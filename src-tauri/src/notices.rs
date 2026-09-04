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
    tracing::warn!("flux: {message}");
    if let Some(tray) = app.tray_by_id(crate::TRAY_ID) {
        let _ = tray.set_tooltip(Some(format!("Flux — {message}")));
    }
    *queue() = Some(Queued {
        message,
        at_ms: crate::window_store::now_ms(),
    });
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
    let Some(queued) = take() else {
        return;
    };
    let message = aged(&queued, crate::window_store::now_ms());
    if let Some(window) = app.get_webview_window("main") {
        if let Err(e) = window.emit_to("main", NOTICE_EVENT, message) {
            tracing::warn!("flux: could not deliver the queued notice: {e}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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

    /// The queue holds one message and clears on display: a third summon after
    /// one failure shows nothing, which is FR-4's acceptance.
    #[test]
    fn the_queue_holds_one_and_clears_when_taken() {
        *queue() = None;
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
