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
///
/// `is_password` is passed in rather than called, because the real probe needs
/// a focused UI element, a COM apartment and a UI Automation provider, none of
/// which a test has. SN-11's acceptance is about what the gate *does* with the
/// answer, and in particular about the answer it gets when the probe times out
/// or the provider is not there: on the real path that is `true`, and on this
/// one it is a parameter.
fn gate_with(
    is_password: impl FnOnce() -> bool,
    exe: &str,
    exclude: &[String],
    is_allowlist: bool,
) -> Gate {
    // 1. The password field, fail-closed on a timeout (SN-11 step 1).
    if is_password() {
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

/// The shipped gate: the same rules, over the real probe.
fn gate(app: &AppHandle, exe: &str, exclude: &[String], is_allowlist: bool) -> Gate {
    gate_with(|| probe_password(app), exe, exclude, is_allowlist)
}

/// The real probe, and SN-11's notice when it has stopped answering.
///
/// The notice is the only way the user finds out. Every refusal this gate makes
/// is deliberately silent (SN-10 step 1), so a prober that has wedged or died is
/// indistinguishable from expansion having been turned off — one message on the
/// third consecutive failure costs nothing and names the actual cause.
///
/// Taken back down again on the first answer after that, because the tray
/// tooltip `raise` sets stays up until something replaces it: a probe that
/// recovered would otherwise leave a permanent complaint about a condition that
/// has passed.
fn probe_password(app: &AppHandle) -> bool {
    let probe = inject::probe_focused(inject::UIA_TIMEOUT_MS);
    match inject::note_probe(probe) {
        inject::Report::Wedged => crate::notices::raise(app, inject::PROBER_WEDGED),
        inject::Report::Recovered => crate::notices::clear_tooltip(app, inject::PROBER_WEDGED),
        inject::Report::Nothing => {}
    }
    probe.is_password()
}

/// SN-3's non-fatal notes, on their way to §3.4's queued strip.
///
/// An empty `{clipboard}` is the case that exists: the expansion happened, it
/// is just shorter than the user expected, and the difference between "Flux
/// ignored my snippet" and "your clipboard was empty" is the whole value of
/// saying so. The strip is the right surface rather than a toast because the
/// trigger path has no overlay on screen to toast into (SN-10 step 1), and the
/// strip is read on the next showing.
///
/// Joined into one line: two warnings from one expansion is one thing that
/// happened, and the strip shows one message.
fn queue_warnings(resolved: &Resolved) {
    if resolved.warnings.is_empty() {
        return;
    }
    snippets::queue_strip(resolved.warnings.join(" "));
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
            paste_with_restore(sender, &resolved.text, &erase)?;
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
fn paste_with_restore(
    sender: &mut impl Sender,
    text: &str,
    erase: &[inject::Ev],
) -> Result<(), String> {
    // A clipboard that holds text but could not be read (another process had
    // it open) would be overwritten and never put back, so refuse instead.
    let saved = crate::clipboard::save_for_restore();
    if saved.is_none() && crate::clipboard::current_text().is_some() {
        return Err("the clipboard was busy; try the snippet again".into());
    }
    // The write goes before the trigger is erased, so a failed write leaves
    // what the user typed in place rather than deleting it for nothing.
    crate::clipboard::write_text_as_self(text)?;
    if let Err(e) = inject::send_plan(sender, erase).and_then(|()| inject::send_paste_chord(sender))
    {
        // Input was refused (UIPI, another app holding it), so nothing was
        // pasted: the body on the clipboard is only in the user's way. Put
        // theirs back before reporting.
        if let Some(saved) = saved {
            if let Err(restore) = crate::clipboard::restore_as_self(saved) {
                tracing::warn!(
                    "flux: could not restore the clipboard after a failed expansion: {restore}"
                );
            }
        }
        return Err(e);
    }

    // Reading the clipboard does not move the sequence number, so this is a
    // fixed delay for the target to take the paste. If the number *does* move,
    // another process wrote the clipboard meanwhile, and restoring would
    // overwrite that newer content.
    let before = crate::clipboard::sequence();
    std::thread::sleep(std::time::Duration::from_millis(inject::PASTE_OBSERVE_MS));
    if crate::clipboard::sequence() != before {
        return Ok(());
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
fn paste_with_restore(
    _sender: &mut impl Sender,
    _text: &str,
    _erase: &[inject::Ev],
) -> Result<(), String> {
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
    let exe = inject::foreground_exe()
        .map(|(exe, _)| exe)
        .unwrap_or_default();
    if !matches!(gate(app, &exe, &exclude, is_allowlist), Gate::Allowed) {
        return;
    }

    let resolved = resolve(&snippet, Default::default());
    if !resolved.needs_fill.is_empty() {
        // SN-10 step 2: a named fill opens the overlay with *this* snippet
        // staged, rather than expanding blind or opening an overlay that has
        // forgotten what the user typed.
        crate::request_view_staged(
            app,
            crate::VIEW_OVERLAY,
            Some(crate::Stage {
                snippet: id.to_string(),
            }),
        );
        return;
    }

    #[cfg(windows)]
    {
        let mut sender = inject::WinSender;
        match deliver(
            &mut sender,
            &resolved,
            trigger_units,
            clipboard_is_saveable(),
        ) {
            Ok(()) => {
                snippets::record_use(app, id);
                queue_warnings(&resolved);
            }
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

/// Which named fills a snippet still wants, without injecting anything (SN-3).
///
/// Split out of `snippets_expand` so the fill loop can run *before* the
/// overlay hides. FR-2's order is read the target → hide → return focus →
/// inject, and a loop that prompted the user after the hide would be prompting
/// through a window that is no longer on screen. Pure: it resolves the body and
/// reports what is missing, and touches neither the clipboard nor the
/// foreground.
#[tauri::command(async)]
pub fn snippets_needs_fill(
    app: AppHandle,
    id: String,
    fills: Option<std::collections::BTreeMap<String, String>>,
) -> Result<Vec<String>, String> {
    let snippet = snippets::all(&app)?
        .into_iter()
        .find(|s| s.id == id)
        .ok_or("that snippet no longer exists")?;
    Ok(resolve(&snippet, fills.unwrap_or_default()).needs_fill)
}

/// SN-9's overlay path.
///
/// The overlay has already hidden and awaited `HIDE_SETTLED_EVENT` before
/// calling this — FR-2 step 1 is the frontend's, because the awaited event is —
/// so this begins at FR-2 step 2.
///
/// `hwnd` is FR-1's record, read by the caller *before* it hid: `hide()` clears
/// the record, so by the time this runs there is nothing left to look up. Every
/// injection path in the product passes it down the same way — see
/// `paste::paste_into_prior`.
#[tauri::command(async)]
pub fn snippets_expand(
    app: AppHandle,
    id: String,
    fills: Option<std::collections::BTreeMap<String, String>>,
    hwnd: isize,
) -> Result<ExpandOutcome, String> {
    // FR-4: this whole path runs after the overlay is down, so a rejection
    // reaches a webview nobody can see. The tray and the next showing's strip
    // are the surfaces that are left, and `notices` owns both.
    let outcome = expand_now(&app, id, fills, hwnd);
    if let Err(ref message) = outcome {
        crate::notices::raise(&app, message.clone());
    }
    outcome
}

fn expand_now(
    app: &AppHandle,
    id: String,
    fills: Option<std::collections::BTreeMap<String, String>>,
    hwnd: isize,
) -> Result<ExpandOutcome, String> {
    let app = app.clone();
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

    if hwnd == 0 {
        return Err("Flux does not know which window to paste into".into());
    }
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
    if let Gate::Blocked(reason) = gate(&app, &exe, &exclude, is_allowlist) {
        return Ok(ExpandOutcome::Excluded { reason });
    }

    #[cfg(windows)]
    {
        let mut sender = inject::WinSender;
        deliver(&mut sender, &resolved, 0, clipboard_is_saveable())?;
        snippets::record_use(&app, &id);
        queue_warnings(&resolved);
        // FR-1's clear is `hide()`'s, and `hide()` has already run: this path
        // begins after the overlay is down. Clearing again here would be a
        // second owner of one guarantee.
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
        queue_warnings(&resolved);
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
    let mut list = Vec::new();
    crate::config::update(&path, |cfg| {
        for exe in inject::terminal_preset() {
            if !cfg
                .snippets_exclude
                .iter()
                .any(|e| e.eq_ignore_ascii_case(&exe))
            {
                cfg.snippets_exclude.push(exe);
            }
        }
        list = cfg.snippets_exclude.clone();
        true
    })?;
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

    // --- SN-3: the warnings ------------------------------------------------

    /// SN-3's empty-`{clipboard}` note reaches §3.4's strip rather than dying
    /// in the `Resolved` nobody looked at.
    #[test]
    fn an_empty_clipboard_leaves_a_note_on_the_strip() {
        let _ = crate::snippets::take_strip();

        let resolved = crate::snippets::expand(
            "Dear {clipboard},",
            &crate::snippets::ExpandCtx::live(None, Default::default()),
        );
        assert_eq!(resolved.warnings.len(), 1);

        queue_warnings(&resolved);
        let said = crate::snippets::take_strip().expect("the warning must be queued");
        assert_eq!(said, resolved.warnings[0]);
        assert!(said.to_lowercase().contains("clipboard"), "{said}");
    }

    #[test]
    fn an_expansion_with_nothing_to_say_queues_nothing() {
        let _ = crate::snippets::take_strip();
        queue_warnings(&resolved("plain", None));
        assert_eq!(crate::snippets::take_strip(), None);
    }

    // --- SN-11: the gate --------------------------------------------------

    /// The acceptance SN-11 states in words: the probe timing out means "no
    /// expansion", never "carry on".
    ///
    /// The real `probe_focused` answers `is_password` on a timeout, on a COM
    /// failure, and on a provider that will not answer, so this covers all
    /// three: the gate is handed the answer those produce and must block on it
    /// even when the foreground exe is on nobody's list.
    #[test]
    fn a_uia_timeout_blocks_expansion() {
        let gate = gate_with(|| true, "notepad.exe", &[], false);
        match gate {
            Gate::Blocked(reason) => assert!(reason.contains("password")),
            Gate::Allowed => panic!("a timed-out password probe must not allow expansion"),
        }
    }

    #[test]
    fn the_password_probe_is_checked_before_the_exe_lists() {
        // An exe that is explicitly allowed still loses to a password field:
        // SN-11's order is the point, not the lists.
        assert!(matches!(
            gate_with(|| true, "notepad.exe", &["notepad.exe".into()], true),
            Gate::Blocked(_)
        ));
        assert!(matches!(
            gate_with(|| false, "notepad.exe", &["notepad.exe".into()], true),
            Gate::Allowed
        ));
    }

    /// The strike count is process-wide, so the tests that drive it take turns.
    static ONE_PROBER_TEST_AT_A_TIME: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn alone_with_the_prober() -> std::sync::MutexGuard<'static, ()> {
        let guard = ONE_PROBER_TEST_AT_A_TIME
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        inject::forget_probe_timeouts();
        guard
    }

    /// Stands in for `notices::clear_tooltip`, which needs an `AppHandle`.
    const CLEARED: &str = "<tooltip cleared>";

    /// One trip through the shipped gate's probe seam, with the two `notices`
    /// calls recorded rather than made — they need an `AppHandle` these tests do
    /// not have, and the decision behind them is the behaviour under test.
    fn probed(answer: inject::Probe, said: &mut Vec<&'static str>) -> Gate {
        gate_with(
            || {
                match inject::note_probe(answer) {
                    inject::Report::Wedged => said.push(inject::PROBER_WEDGED),
                    inject::Report::Recovered => said.push(CLEARED),
                    inject::Report::Nothing => {}
                }
                answer.is_password()
            },
            "notepad.exe",
            &[],
            false,
        )
    }

    /// SN-11's wedge notice: once per wedge, never per keystroke, re-armed by an
    /// answer, and the tooltip taken down on the answer that re-arms it.
    #[test]
    fn a_wedged_prober_is_announced_once_and_an_answer_re_arms_it() {
        let _turn = alone_with_the_prober();
        let mut said = Vec::new();
        for _ in 0..inject::PROBER_STRIKES {
            assert!(matches!(
                probed(inject::Probe::TimedOut, &mut said),
                Gate::Blocked(_)
            ));
        }
        assert_eq!(said, vec![inject::PROBER_WEDGED]);
        assert!(
            said[0].contains("could not check the focused field"),
            "{}",
            said[0]
        );

        // Still the same wedge, so still one notice.
        probed(inject::Probe::TimedOut, &mut said);
        probed(inject::Probe::TimedOut, &mut said);
        assert_eq!(said.len(), 1);

        // An answer takes the tooltip down and clears the count.
        assert!(matches!(
            probed(inject::Probe::Answered(false), &mut said),
            Gate::Allowed
        ));
        assert_eq!(said, vec![inject::PROBER_WEDGED, CLEARED]);

        // And it takes three fresh strikes to say it again, not one.
        probed(inject::Probe::TimedOut, &mut said);
        probed(inject::Probe::TimedOut, &mut said);
        assert_eq!(said.len(), 2, "announced again before the third strike");
        probed(inject::Probe::TimedOut, &mut said);
        assert_eq!(
            said,
            vec![inject::PROBER_WEDGED, CLEARED, inject::PROBER_WEDGED]
        );

        // A second answer with no notice standing has nothing to take down.
        probed(inject::Probe::Answered(false), &mut said);
        probed(inject::Probe::Answered(false), &mut said);
        assert_eq!(said.len(), 4);
    }

    /// The prober that is not slow but gone: a thread that never started, or one
    /// that panicked and took the channel with it.
    ///
    /// It fails closed and it repeats, exactly as a timeout does, so it counts
    /// toward the same strikes and reaches the same notice. Counting it as an
    /// answer instead made the one failure that never recovers on its own the
    /// one the user was never told about, and an intermittent one — a send that
    /// failed between two timeouts — reset the count that was about to report.
    #[test]
    fn a_dead_prober_strikes_and_reaches_the_notice() {
        let _turn = alone_with_the_prober();
        let mut said = Vec::new();
        for _ in 0..inject::PROBER_STRIKES {
            assert!(matches!(
                probed(inject::Probe::Dead, &mut said),
                Gate::Blocked(_)
            ));
        }
        assert_eq!(said, vec![inject::PROBER_WEDGED]);

        // The two failures are one count, not two: a dead probe among the
        // timeouts carries the strike rather than resetting it.
        inject::forget_probe_timeouts();
        let mut mixed = Vec::new();
        probed(inject::Probe::TimedOut, &mut mixed);
        probed(inject::Probe::Dead, &mut mixed);
        assert!(mixed.is_empty());
        probed(inject::Probe::TimedOut, &mut mixed);
        assert_eq!(mixed, vec![inject::PROBER_WEDGED]);
    }

    #[test]
    fn a_denied_exe_blocks_even_with_no_password_field() {
        assert!(matches!(
            gate_with(|| false, "C:/x/keepass.exe", &["keepass.exe".into()], false),
            Gate::Blocked(_)
        ));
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
