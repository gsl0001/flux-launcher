//! Firing a snippet: the order of the checks, and the two ways in (section 04,
//! SN-9 to SN-12).
//!
//! `snippets.rs` decides *what* the text is, `inject.rs` decides *how* events
//! reach a window, and this file decides *whether* and *in what order* — which
//! is the part with the safety properties in it. Both entry points converge on
//! [`fire`]:
//!
//! - **the overlay path (SN-9)**, `snippets_expand`, where the user picked the
//!   snippet by name and Flux has to give the foreground back first (FR-2);
//! - **the trigger path (SN-10)**, `fire_from_hook`, where the user is already
//!   in the target window and there is a typed trigger to erase.
//!
//! The exclusion checks run in SN-11's order and they run on **both** paths.
//! A password box is a password box whether the snippet arrived by hook or by
//! Enter, and the overlay path is the one where the user is most likely to be
//! standing in front of a login screen wondering why their password manager did
//! not fill.

use serde::Serialize;
use tauri::AppHandle;

use crate::inject::{self, Sender, Strategy};
use crate::snippets::{self, ExpandCtx, Resolved, Snippet};

/// What the frontend gets back from `snippets_expand`.
///
/// `NeedsFill` is not an error: SN-3 says a named fill is prompted for, and
/// SN-9 says one at a time in order of first appearance. Modelling it as a
/// successful outcome rather than an `Err` is what lets the overlay ask, stay
/// open and call again, without the notify path treating an ordinary question
/// as a failure.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "outcome", rename_all = "camelCase")]
pub enum ExpandOutcome {
    /// It went in.
    Expanded { chars: usize },
    /// The body still has named placeholders. `names` is in order of first
    /// appearance; the overlay prompts for the first and calls again.
    NeedsFill { names: Vec<String> },
    /// SN-11 said no. Silent on the trigger path; the overlay says this much.
    Excluded { reason: String },
    /// SN-9's `Ctrl+Enter`: the body went to the clipboard instead.
    Copied,
}

/// SN-11's answer, with the reason kept for the overlay path.
enum Gate {
    Allowed,
    Blocked(String),
}

/// SN-11, in its stated order: password field, then the deny-list, then the
/// allow-list mode. Every arm that cannot answer confidently blocks.
fn gate(exe: &str, exclude: &[String], is_allowlist: bool) -> Gate {
    // 1. The password field, fail-closed on a timeout (SN-11 step 1).
    if inject::focused_is_password(inject::UIA_TIMEOUT_MS) {
        return Gate::Blocked("Flux does not expand snippets into password fields.".into());
    }
    // 2 and 3. The exe lists.
    if inject::app_excluded(exe, exclude, is_allowlist) {
        return Gate::Blocked(format!(
            "Snippet expansion is turned off for {}.",
            exe.rsplit(['\\', '/']).next().unwrap_or(exe)
        ));
    }
    Gate::Allowed
}

/// Resolves the body and reports what is still missing (SN-3, SN-9).
pub fn resolve(snippet: &Snippet, fills: std::collections::BTreeMap<String, String>) -> Resolved {
    let clipboard = current_clipboard_text();
    snippets::expand(&snippet.body, &ExpandCtx::live(clipboard, fills))
}

#[cfg(windows)]
fn current_clipboard_text() -> Option<String> {
    crate::clipboard::current_text()
}

#[cfg(not(windows))]
fn current_clipboard_text() -> Option<String> {
    None
}

/// The common tail of both paths, once the text is known and the target is in
/// front: erase, type or paste, walk the caret back.
///
/// `trigger_units` is `0` on the overlay path — nothing was typed to erase.
/// `clipboard_saveable` is SN-12's downgrade condition, passed in rather than
/// read here so that the strategy split is testable on a machine whose real
/// clipboard happens to hold text.
fn deliver(
    sender: &mut impl Sender,
    resolved: &Resolved,
    trigger_units: usize,
    clipboard_saveable: bool,
) -> Result<(), String> {
    let units = resolved.text.encode_utf16().count();
    let back = resolved.cursor_back();

    match inject::strategy(units, clipboard_saveable) {
        Strategy::Type => {
            let plan = inject::plan(trigger_units, &resolved.text, back);
            inject::send_plan(sender, &plan)
        }
        Strategy::Paste => {
            let (erase, walk_back) = inject::paste_plan(trigger_units, back);
            inject::send_plan(sender, &erase)?;
            paste_with_restore(sender, &resolved.text)?;
            inject::send_plan(sender, &walk_back)
        }
    }
}

/// SN-12's long-body path.
///
/// Both writes claim the self-write sequence number through `clipboard.rs`, so
/// CL-6 drops them and the expansion never appears in the history — the point
/// of coordinating with `clipboard_write` rather than setting the clipboard
/// directly.
#[cfg(windows)]
fn paste_with_restore(sender: &mut impl Sender, text: &str) -> Result<(), String> {
    let saved = crate::clipboard::save_for_restore();
    crate::clipboard::write_text_as_self(text)?;
    inject::send_paste_chord(sender)?;

    // Wait for the paste to be observed, or `PASTE_OBSERVE_MS`, whichever is
    // first: restoring before the target has read the clipboard would paste the
    // *old* contents, which is worse than pasting late.
    let before = crate::clipboard::sequence();
    let deadline =
        std::time::Instant::now() + std::time::Duration::from_millis(inject::PASTE_OBSERVE_MS);
    while std::time::Instant::now() < deadline && crate::clipboard::sequence() == before {
        std::thread::sleep(std::time::Duration::from_millis(10));
    }

    if let Some(saved) = saved {
        if let Err(e) = crate::clipboard::restore_as_self(saved) {
            // SN-12: a failed restore leaves the body on the clipboard, which
            // is recoverable and visible, and says so on the next showing.
            snippets::queue_strip(format!(
                "Flux could not put your clipboard back after expanding a snippet ({e})."
            ));
        }
    }
    Ok(())
}

#[cfg(not(windows))]
fn paste_with_restore(_sender: &mut impl Sender, _text: &str) -> Result<(), String> {
    Err("expansion is only available on Windows".into())
}

/// SN-12: whether the current clipboard could be saved at all. A clipboard that
/// cannot be saved downgrades the strategy to typing rather than being
/// destroyed.
#[cfg(windows)]
fn clipboard_is_saveable() -> bool {
    crate::clipboard::can_save_for_restore()
}

#[cfg(not(windows))]
fn clipboard_is_saveable() -> bool {
    false
}

/// SN-10's trigger path, called from the hook worker.
///
/// Silent on every refusal, which is SN-10 step 1's word: the user did not ask
/// for anything they can see, so a notification about a snippet they may not
/// have meant to type would be noise in front of whatever they are doing.
pub fn fire_from_hook(app: &AppHandle, id: &str, trigger_units: usize) {
    let Some(snippet) = crate::keyhook::snippets().into_iter().find(|s| s.id == id) else {
        return;
    };
    let (exclude, is_allowlist) = exclusion_config(app);
    let exe = inject::foreground_exe().map(|(exe, _)| exe).unwrap_or_default();
    if !matches!(gate(&exe, &exclude, is_allowlist), Gate::Allowed) {
        return;
    }

    let resolved = resolve(&snippet, Default::default());
    if !resolved.needs_fill.is_empty() {
        // SN-10 step 2: a named fill opens the overlay with the snippet staged
        // rather than expanding blind.
        crate::request_view(app, crate::VIEW_OVERLAY);
        return;
    }

    #[cfg(windows)]
    {
        let mut sender = inject::WinSender;
        match deliver(&mut sender, &resolved, trigger_units, clipboard_is_saveable()) {
            Ok(()) => snippets::record_use(app, id),
            Err(e) => snippets::queue_strip(format!("Flux could not expand that snippet: {e}")),
        }
    }
    #[cfg(not(windows))]
    let _ = (resolved, trigger_units);
}

fn exclusion_config(app: &AppHandle) -> (Vec<String>, bool) {
    // A failure to read the config excludes everything: the list is what stands
    // between a snippet and a password manager, and "could not read it" is not
    // a reason to type into one.
    match crate::config::config_path(app).and_then(|p| crate::config::load(&p)) {
        Ok(cfg) => (cfg.snippets_exclude, cfg.snippets_exclude_is_allowlist),
        Err(_) => (Vec::new(), true),
    }
}

/// SN-9's overlay path.
///
/// The overlay has already hidden and awaited `HIDE_SETTLED_EVENT` before
/// calling this — FR-2 step 1 is the frontend's, because the awaited event is —
/// so this begins at FR-2 step 2.
#[tauri::command(async)]
pub fn snippets_expand(
    app: AppHandle,
    id: String,
    fills: Option<std::collections::BTreeMap<String, String>>,
) -> Result<ExpandOutcome, String> {
    let snippet = snippets::all(&app)?
        .into_iter()
        .find(|s| s.id == id)
        .ok_or("that snippet no longer exists")?;

    let resolved = resolve(&snippet, fills.unwrap_or_default());
    if !resolved.needs_fill.is_empty() {
        return Ok(ExpandOutcome::NeedsFill {
            names: resolved.needs_fill,
        });
    }

    let hwnd = inject::prior().ok_or("Flux does not know which window to paste into")?;
    inject::return_to_prior(hwnd)?;
    std::thread::sleep(std::time::Duration::from_millis(inject::SETTLE_MS));

    let (exe, pid) = inject::foreground_exe().unwrap_or_default();
    // FR-5 before anything is sent, so the user gets the real reason rather
    // than the generic SendInput failure. A token that will not read is taken
    // to be an ordinary medium-integrity process on both sides: refusing to
    // type on the strength of a failed read would break expansion wherever the
    // read is denied, and `SendInput`'s own failure is still the backstop.
    let own = inject::own_integrity().unwrap_or(inject::RID_MEDIUM);
    let target = inject::process_integrity(pid).unwrap_or(inject::RID_MEDIUM);
    if inject::injection_blocked(target, own) {
        let base = exe.rsplit(['\\', '/']).next().unwrap_or(&exe);
        // FR-5's wording is about *administrator*, so it is only used when the
        // target really is elevated. A target that merely outranks Flux for
        // some other reason gets the honest generic message instead.
        return Err(if target >= inject::RID_HIGH {
            inject::elevated_message(base)
        } else {
            inject::BLOCKED.to_string()
        });
    }

    let (exclude, is_allowlist) = exclusion_config(&app);
    if let Gate::Blocked(reason) = gate(&exe, &exclude, is_allowlist) {
        return Ok(ExpandOutcome::Excluded { reason });
    }

    #[cfg(windows)]
    {
        let mut sender = inject::WinSender;
        deliver(&mut sender, &resolved, 0, clipboard_is_saveable())?;
        snippets::record_use(&app, &id);
        // FR-1: the record belongs to one showing, and this showing is over.
        inject::clear_prior();
        Ok(ExpandOutcome::Expanded {
            chars: resolved.text.chars().count(),
        })
    }
    #[cfg(not(windows))]
    Err("expansion is only available on Windows".into())
}

/// SN-9's `Ctrl+Enter`: the resolved body on the clipboard, nothing typed.
#[tauri::command(async)]
pub fn snippets_copy(
    app: AppHandle,
    id: String,
    fills: Option<std::collections::BTreeMap<String, String>>,
) -> Result<ExpandOutcome, String> {
    let snippet = snippets::all(&app)?
        .into_iter()
        .find(|s| s.id == id)
        .ok_or("that snippet no longer exists")?;
    let resolved = resolve(&snippet, fills.unwrap_or_default());
    if !resolved.needs_fill.is_empty() {
        return Ok(ExpandOutcome::NeedsFill {
            names: resolved.needs_fill,
        });
    }
    #[cfg(windows)]
    {
        crate::clipboard::write_text_as_self(&resolved.text)?;
        Ok(ExpandOutcome::Copied)
    }
    #[cfg(not(windows))]
    Err("the clipboard is only available on Windows".into())
}

/// SN-11's one-click "Disable in terminals" preset, as a command so Settings is
/// one call rather than seven strings it has to keep in step with this file.
#[tauri::command(async)]
pub fn snippets_terminal_preset(app: AppHandle) -> Result<Vec<String>, String> {
    let path = crate::config::config_path(&app)?;
    let mut cfg = crate::config::load(&path)?;
    for exe in inject::terminal_preset() {
        if !cfg
            .snippets_exclude
            .iter()
            .any(|e| e.eq_ignore_ascii_case(&exe))
        {
            cfg.snippets_exclude.push(exe);
        }
    }
    let list = cfg.snippets_exclude.clone();
    crate::config::save(&path, &cfg)?;
    Ok(list)
}

/// The message §3.4 queues for the next showing, taken once.
#[tauri::command(async)]
pub fn snippets_take_notice() -> Option<String> {
    snippets::take_strip()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::inject::Ev;

    /// The whole delivery decision, without a window: which plan comes out for
    /// which body length. The two `Sender`s below are the same fake as
    /// `inject`'s, kept local so this file's test says what *it* is asserting.
    #[derive(Default)]
    struct Fake {
        seen: Vec<Ev>,
        chords: usize,
    }

    impl Sender for Fake {
        fn send(&mut self, batch: &[Ev]) -> usize {
            self.seen.extend_from_slice(batch);
            batch.len()
        }
        fn send_paste_chord(&mut self) -> usize {
            self.chords += 1;
            4
        }
        fn release_chord(&mut self) {}
    }

    fn resolved(text: &str, cursor: Option<usize>) -> Resolved {
        Resolved {
            text: text.into(),
            cursor,
            needs_fill: Vec::new(),
            warnings: Vec::new(),
        }
    }

    #[test]
    fn a_short_body_is_typed_and_the_trigger_is_erased_first() {
        let mut sender = Fake::default();
        deliver(&mut sender, &resolved("hi", None), 4, true).unwrap();
        assert_eq!(
            sender.seen,
            vec![
                Ev::Backspace,
                Ev::Backspace,
                Ev::Backspace,
                Ev::Backspace,
                Ev::Unit(b'h' as u16),
                Ev::Unit(b'i' as u16),
            ]
        );
        assert_eq!(sender.chords, 0);
    }

    #[test]
    fn a_cursor_marker_walks_the_caret_back_after_the_body() {
        let mut sender = Fake::default();
        deliver(&mut sender, &resolved("abcd", Some(2)), 0, true).unwrap();
        assert_eq!(
            sender.seen.iter().filter(|e| **e == Ev::Left).count(),
            2,
            "two units sit after the marker"
        );
        assert_eq!(sender.seen.last(), Some(&Ev::Left));
    }

    /// SN-12's downgrade: a clipboard that cannot be saved is typed rather
    /// than destroyed, however long the body. The boundary itself is
    /// `inject::strategy`'s test; this asserts that `deliver` honours it, which
    /// is the part that would otherwise reach the real clipboard.
    #[test]
    fn a_long_body_with_no_saveable_clipboard_is_still_typed() {
        let body = "x".repeat(600);
        let mut sender = Fake::default();
        deliver(&mut sender, &resolved(&body, None), 0, false).unwrap();
        assert_eq!(sender.chords, 0);
        assert_eq!(sender.seen.len(), 600);
    }
}
