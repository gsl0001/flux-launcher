//! PA-33's hard cancellation, on the Rust side of the bridge.
//!
//! The frontend already aborts a superseded epoch: every keystroke starts a new
//! `AbortController`, sources are handed its signal, and `buildResults` throws
//! `QueryAborted` rather than resolving. That is half of PA-33 and it is the
//! half the *user* feels.
//!
//! This is the other half, and it is the half the *machine* feels. An
//! `AbortSignal` stops the frontend waiting for an answer; it does not reach
//! across the IPC boundary and stop the Rust work that is producing one. So the
//! epoch number crosses too, and a command that has been superseded abandons
//! immediately rather than finishing and having its result thrown away —
//! "abandons stale work immediately rather than finishing it and discarding the
//! result", in the requirement's words.
//!
//! Two pieces:
//!
//! - a monotone `generation` the frontend publishes on every keystroke, which
//!   any command can test at a yield point;
//! - an in-flight counter, exported in debug builds, which is what PA-33's
//!   acceptance reads to assert "at most one search task running at any
//!   instant".

use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};

/// The newest epoch the frontend has announced.
///
/// Starts at zero, which no epoch ever is: the frontend's counter begins at one,
/// so a command carrying `Some(0)` — or arriving before any keystroke — is never
/// mistaken for the current one.
static CURRENT: AtomicU64 = AtomicU64::new(0);

/// How many searches are running right now. PA-33's acceptance counter.
static IN_FLIGHT: AtomicUsize = AtomicUsize::new(0);

/// Announced by the frontend at the start of every epoch, before any source is
/// asked (PA-33: "every keystroke increments a `generation: u64` in the UI").
///
/// Monotone by construction: an out-of-order announcement — two keystrokes
/// racing through the IPC queue — must not move the generation *backwards* and
/// resurrect work that was already superseded.
#[tauri::command]
pub fn set_search_generation(generation: u64) {
    CURRENT.fetch_max(generation, Ordering::SeqCst);
}

/// The generation any new work should be checking itself against.
pub fn current() -> u64 {
    CURRENT.load(Ordering::SeqCst)
}

/// Whether `generation` has been overtaken.
///
/// `None` means the caller is not part of a search — a widget refreshing its
/// tile, the settings page listing everything — and is never stale, because
/// there is no keystroke it could be behind.
pub fn is_stale(generation: Option<u64>) -> bool {
    generation.is_some_and(|g| g < current())
}

/// PA-33's counter, and the only reason `IN_FLIGHT` exists.
///
/// Debug builds only, as the requirement words it: this is a test instrument,
/// and a release build should not carry a command whose whole purpose is to let
/// a harness look inside. A release build answers `None`, so a harness pointed
/// at the wrong binary fails loudly rather than reading a plausible zero.
#[tauri::command]
pub fn search_in_flight() -> Option<usize> {
    #[cfg(debug_assertions)]
    {
        Some(IN_FLIGHT.load(Ordering::SeqCst))
    }
    #[cfg(not(debug_assertions))]
    {
        None
    }
}

/// A running search, counted for as long as it lives.
///
/// RAII rather than a pair of calls, because the count has to survive every way
/// a command can leave — an early `return` from a stale check, a `?` on an I/O
/// error, a panic in a worker. A decrement written at the end of the happy path
/// is a leak waiting for the first error case, and a leaked count reads as a
/// stuck search forever after.
pub struct Search {
    generation: Option<u64>,
}

impl Search {
    /// Begins a search at `generation`, or an uncounted one at `None`.
    pub fn begin(generation: Option<u64>) -> Self {
        if generation.is_some() {
            IN_FLIGHT.fetch_add(1, Ordering::SeqCst);
        }
        Self { generation }
    }

    /// True once a newer keystroke has landed. Checked at yield points — per
    /// directory batch, per scored block, per IPC batch — so the abandonment is
    /// prompt rather than at the end.
    pub fn stale(&self) -> bool {
        is_stale(self.generation)
    }

    /// `Err` when superseded, so a command body can be one `?` per yield point.
    pub fn bail_if_stale(&self) -> Result<(), String> {
        if self.stale() {
            return Err(STALE.to_string());
        }
        Ok(())
    }
}

impl Drop for Search {
    fn drop(&mut self) {
        if self.generation.is_some() {
            IN_FLIGHT.fetch_sub(1, Ordering::SeqCst);
        }
    }
}

/// The error a superseded command returns.
///
/// A distinct string rather than a generic failure, because the frontend must be
/// able to tell "you asked too late" from "this genuinely broke" — the first is
/// silent and expected on every keystroke, and logging it would print one error
/// per source per character typed.
pub const STALE: &str = "flux:stale-generation";

#[cfg(test)]
mod tests {
    use super::*;

    /// The tests share process-wide atomics, so each one starts from a known
    /// generation of its own rather than from zero. Cargo runs tests in threads
    /// of one process, and a `CURRENT` somebody else moved would otherwise make
    /// these flaky in exactly the way that wastes an afternoon.
    fn fresh_generation(base: u64) -> u64 {
        let at = current() + base;
        set_search_generation(at);
        at
    }

    #[test]
    fn a_command_at_the_current_generation_is_not_stale() {
        let at = fresh_generation(100);
        assert!(!is_stale(Some(at)));
    }

    #[test]
    fn a_command_from_a_previous_generation_is_stale() {
        let at = fresh_generation(200);
        set_search_generation(at + 1);
        assert!(is_stale(Some(at)));
    }

    /// Work that is not part of a search has no keystroke to be behind.
    #[test]
    fn an_unstamped_command_is_never_stale() {
        fresh_generation(300);
        assert!(!is_stale(None));
    }

    /// Two keystrokes racing through the IPC queue can arrive out of order. The
    /// older one must not move the generation back and un-supersede work the
    /// newer one already cancelled.
    #[test]
    fn the_generation_only_ever_moves_forward() {
        let at = fresh_generation(400);
        set_search_generation(at - 10);
        assert_eq!(current(), at);
        set_search_generation(at + 5);
        assert_eq!(current(), at + 5);
    }

    /// PA-33's acceptance instrument: the counter tracks live searches and
    /// returns to where it started.
    #[test]
    fn the_in_flight_counter_follows_the_guards() {
        let before = IN_FLIGHT.load(Ordering::SeqCst);
        let at = fresh_generation(500);
        {
            let _one = Search::begin(Some(at));
            assert_eq!(IN_FLIGHT.load(Ordering::SeqCst), before + 1);
            {
                let _two = Search::begin(Some(at));
                assert_eq!(IN_FLIGHT.load(Ordering::SeqCst), before + 2);
            }
            assert_eq!(IN_FLIGHT.load(Ordering::SeqCst), before + 1);
        }
        assert_eq!(IN_FLIGHT.load(Ordering::SeqCst), before);
    }

    /// An uncounted call is not a search and must not show up in the number the
    /// acceptance asserts against.
    #[test]
    fn an_unstamped_call_is_not_counted() {
        let before = IN_FLIGHT.load(Ordering::SeqCst);
        let _guard = Search::begin(None);
        assert_eq!(IN_FLIGHT.load(Ordering::SeqCst), before);
    }

    /// The count survives an early return, which is the whole reason the guard
    /// is RAII: a stale check bails before any of the work happens.
    #[test]
    fn bailing_early_still_releases_the_count() {
        let before = IN_FLIGHT.load(Ordering::SeqCst);
        let at = fresh_generation(600);

        fn superseded(generation: Option<u64>) -> Result<u32, String> {
            let search = Search::begin(generation);
            search.bail_if_stale()?;
            Ok(1)
        }

        set_search_generation(at + 1);
        assert_eq!(superseded(Some(at)), Err(STALE.to_string()));
        assert_eq!(IN_FLIGHT.load(Ordering::SeqCst), before);
    }

    /// And a panic on a worker releases it too — `capture_window`'s panicked
    /// worker is a real case in this codebase, and a leaked count would read as
    /// a search stuck forever.
    #[test]
    fn a_panicking_search_still_releases_the_count() {
        let before = IN_FLIGHT.load(Ordering::SeqCst);
        let at = fresh_generation(700);
        let caught = std::panic::catch_unwind(|| {
            let _search = Search::begin(Some(at));
            panic!("a source blew up");
        });
        assert!(caught.is_err());
        assert_eq!(IN_FLIGHT.load(Ordering::SeqCst), before);
    }

    /// Debug builds export the number; release builds decline to, so a harness
    /// pointed at the wrong binary fails rather than reading a plausible zero.
    #[test]
    fn the_counter_is_exported_in_debug_builds() {
        assert_eq!(search_in_flight().is_some(), cfg!(debug_assertions));
    }
}
