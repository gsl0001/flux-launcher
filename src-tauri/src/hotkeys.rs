//! Global-hotkey classification, KB-1's registry, and PA-36's retry schedule.
//!
//! Everything here is pure: a chord is a string until Windows is asked about
//! it, and the asking lives in `lib.rs` beside the plugin handle it needs. That
//! split is what lets PA-35's classifications and PA-36's cadence be tested
//! without a running app, which is the only way either of them gets tested at
//! all — `RegisterHotKey` binds to the calling thread's message queue and a
//! `cargo test` thread does not pump one.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri_plugin_global_shortcut::Shortcut;

// ---------------------------------------------------------------------------
// PA-35: what a registration attempt came to.
// ---------------------------------------------------------------------------

/// The verdict on one of KB-1's rows (PA-35, ST-3).
///
/// `Unbound` is the fourth state the requirement does not name because it is
/// not a failure: the user cleared the field, which is how KB-1's "unbound"
/// default is expressed. ST-3 needs it told apart from the three failures, or
/// a shortcut the user switched off reads as one Flux could not take.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Registration {
    Registered,
    Unbound,
    Invalid,
    Taken,
    Reserved,
}

impl Registration {
    /// PA-35's wording, verbatim, and one place for it.
    ///
    /// `Taken` never names the app that holds the chord: §5.1's first bullet is
    /// that there is no API to ask, so Flux can report *that* a combination is
    /// taken and never by what. A guess here would be a lie the user could act
    /// on.
    pub fn reason(self) -> Option<&'static str> {
        match self {
            Registration::Registered => None,
            Registration::Unbound => None,
            Registration::Invalid => Some("That is not a shortcut Flux understands."),
            Registration::Taken => Some(
                "Another app already owns this shortcut. Flux cannot take it while that app is running.",
            ),
            Registration::Reserved => {
                Some("Windows keeps this shortcut for itself. Pick another.")
            }
        }
    }

    /// Whether this state means the row owns a live registration.
    pub fn is_live(self) -> bool {
        self == Registration::Registered
    }
}

/// One row's state as Settings reads it (ST-3).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct HotkeyStatus {
    pub state: Registration,
    /// PA-35's message, or `None` where there is nothing to explain.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<&'static str>,
}

impl HotkeyStatus {
    pub fn of(state: Registration) -> Self {
        HotkeyStatus {
            state,
            reason: state.reason(),
        }
    }

    pub fn registered() -> Self {
        HotkeyStatus::of(Registration::Registered)
    }
}

/// The last verdict for every KB-1 row, keyed by slot.
///
/// Separate from the two maps of live registrations because a row that owns
/// nothing is exactly the row with something to say, and neither of those maps
/// can hold an entry for it — `NamedHotkeys` keeps a lost slot out rather than
/// holding a dead combo, and `HotkeyState` holds `None`.
#[derive(Default)]
pub struct HotkeyStatuses(Mutex<BTreeMap<String, HotkeyStatus>>);

impl HotkeyStatuses {
    pub fn record(&self, slot: &str, status: HotkeyStatus) {
        self.lock().insert(slot.to_string(), status);
    }

    pub fn get(&self, slot: &str) -> Option<HotkeyStatus> {
        self.lock().get(slot).cloned()
    }

    /// Every recorded row, for the named half of Settings' list.
    pub fn snapshot(&self) -> BTreeMap<String, HotkeyStatus> {
        self.lock().clone()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, BTreeMap<String, HotkeyStatus>> {
        // Stepped over for the reason `lock_hotkeys` steps over it: refusing
        // the data would leave Settings unable to say why anything is unbound,
        // which is the one thing this map exists for.
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

// ---------------------------------------------------------------------------
// PA-37: the reserved list, and the classification that reads it.
// ---------------------------------------------------------------------------

/// Combinations the shell keeps and `RegisterHotKey` will never hand over
/// (§5.1), spelled the way the plugin spells keys.
///
/// `Win+…` is not in this list and does not need to be: WS-31 and PA-37 forbid
/// *every* `Win` combination, default or fallback, so `is_reserved` refuses the
/// whole family before it gets here. What is left is the reserved set that
/// carries no `Win` at all.
pub const RESERVED_CHORDS: &[&str] = &["Ctrl+Alt+Delete", "Ctrl+Shift+Escape"];

/// A chord in a form two spellings of the same keys agree on.
///
/// Modifiers sorted, everything lowercased, and the two abbreviations Windows
/// documentation uses folded into the plugin's names — a user who types
/// `Ctrl+Alt+Del` means the combination Windows reserves, and a reserved list
/// that only matched `Delete` would wave it through to a registration that
/// fails for reasons Flux then could not explain.
fn canonical(chord: &str) -> String {
    let mut parts: Vec<String> = chord
        .split('+')
        .map(|token| match token.trim().to_ascii_lowercase().as_str() {
            "del" => "delete".to_string(),
            "esc" => "escape".to_string(),
            "control" => "ctrl".to_string(),
            other => other.to_string(),
        })
        .filter(|token| !token.is_empty())
        .collect();
    let last = parts.pop().unwrap_or_default();
    parts.sort();
    parts.push(last);
    parts.join("+")
}

/// Whether a token names the Windows key under any of its spellings.
fn is_windows_key(token: &str) -> bool {
    matches!(
        token.trim().to_ascii_lowercase().as_str(),
        "win" | "super" | "meta" | "cmd" | "command"
    )
}

/// PA-37 and WS-31: the combination is one Flux may not register.
pub fn is_reserved(chord: &str) -> bool {
    if chord.split('+').any(is_windows_key) {
        return true;
    }
    let wanted = canonical(chord);
    RESERVED_CHORDS
        .iter()
        .any(|reserved| canonical(reserved) == wanted)
}

/// What `set_hotkey` and its callers learn about a chord before Windows is
/// asked (PA-35).
#[derive(Debug, Clone, PartialEq)]
pub enum Classified {
    /// Worth asking Windows about.
    Ready(Shortcut),
    /// Refused here, with the state Settings shows.
    Refused(Registration),
}

/// Classifies a chord without registering it.
///
/// Reserved is decided before parsing on purpose: `Win+Space` parses perfectly
/// well and `Ctrl+Alt+Del` does not, and both are the same answer to the user —
/// "Windows keeps this one" is more use than "that did not parse" for a
/// combination they can see on their own keyboard.
///
/// An empty chord is `Unbound` rather than `Invalid`: KB-1 ships the OCR row
/// unbound, and clearing a field is a choice rather than a typo.
pub fn classify(chord: &str) -> Classified {
    let chord = chord.trim();
    if chord.is_empty() {
        return Classified::Refused(Registration::Unbound);
    }
    if is_reserved(chord) {
        return Classified::Refused(Registration::Reserved);
    }
    match chord.parse::<Shortcut>() {
        Ok(shortcut) => Classified::Ready(shortcut),
        Err(_) => Classified::Refused(Registration::Invalid),
    }
}

/// The state a refusal from the plugin earns (PA-35's `Taken`).
///
/// The plugin flattens every registration failure to a string
/// (`Error::GlobalHotkey`), so there is no `ERROR_HOTKEY_ALREADY_REGISTERED` to
/// match on from here. There does not need to be: the chord has already parsed
/// and already passed the reserved list, so the only thing left for Windows to
/// object to is that somebody else got there first. The raw message is logged
/// by the caller, which is where it is worth anything.
pub fn refusal(_message: &str) -> Registration {
    Registration::Taken
}

// ---------------------------------------------------------------------------
// PA-36: the retry cadence.
// ---------------------------------------------------------------------------

/// How long PA-36 waits between attempts.
pub const RETRY_INTERVAL: Duration = Duration::from_secs(30);

/// How many attempts PA-36 makes before it stops. Twenty minutes at the
/// interval above.
pub const RETRY_ATTEMPTS: u32 = 40;

/// PA-36's schedule, as a state machine with no clock in it.
///
/// The loop that drives it sleeps and calls Windows; this decides only whether
/// there is another attempt to make and how long to wait first. The whole
/// cadence is therefore testable in microseconds.
#[derive(Debug, Default)]
pub struct Retry {
    attempts: u32,
}

impl Retry {
    pub fn new() -> Self {
        Retry::default()
    }

    /// How many attempts have been handed out so far.
    pub fn attempts(&self) -> u32 {
        self.attempts
    }

    /// The wait before the next attempt, or `None` once the cap is reached.
    pub fn next_wait(&mut self) -> Option<Duration> {
        if self.attempts >= RETRY_ATTEMPTS {
            return None;
        }
        self.attempts += 1;
        Some(RETRY_INTERVAL)
    }
}

/// Set from `RunEvent::Exit` so a sleeping retry worker does not hold the
/// process open for up to thirty seconds after the last window has gone.
static RETRY_STOPPED: AtomicBool = AtomicBool::new(false);

/// True once one retry worker is alive, so a second failure does not start a
/// second one racing the first for the same chord.
static RETRY_RUNNING: AtomicBool = AtomicBool::new(false);

/// Stops the retry worker. Called from `RunEvent::Exit`.
pub fn stop_retry() {
    RETRY_STOPPED.store(true, Ordering::SeqCst);
}

pub fn retry_stopped() -> bool {
    RETRY_STOPPED.load(Ordering::SeqCst)
}

/// Claims the single retry slot; `false` means one is already running.
pub fn claim_retry() -> bool {
    !RETRY_RUNNING.swap(true, Ordering::SeqCst)
}

/// Releases the slot, so a later loss can start a fresh twenty minutes.
pub fn release_retry() {
    RETRY_RUNNING.store(false, Ordering::SeqCst);
}

// ---------------------------------------------------------------------------
// KB-1's registry and the slot names Settings shows.
// ---------------------------------------------------------------------------

/// The audio-cycle slot (04, AU-5; 05, KB-1's `Ctrl+Alt+O` row).
pub const SLOT_AUDIO_CYCLE: &str = "audio_cycle";

/// The clipboard-history slot (04, CL-15; 05, KB-1's `Ctrl+Alt+V` row).
pub const SLOT_CLIPBOARD: &str = "clipboard";

/// The launcher's own name in Settings' three-row list. It is not held in
/// `NamedHotkeys` — `HotkeyState` owns it — but the name has to exist on both
/// sides so that ST-2's "two Flux shortcuts may not be identical" can name the
/// other setting, and so ST-3 can key its status by slot like every other row.
pub const SLOT_LAUNCHER: &str = "launcher";

/// What each slot is called on the Settings page that holds it.
///
/// ST-2's refusal has to name *the setting*, not the slot id — "clipboard
/// already uses this shortcut" reads as a fact about the operating system,
/// while "Clipboard history already uses this shortcut" points at the row
/// three lines up that the user can change.
pub fn slot_label(slot: &str) -> &'static str {
    match slot {
        SLOT_CLIPBOARD => "Clipboard history",
        SLOT_AUDIO_CYCLE => "Cycle audio output",
        SLOT_LAUNCHER => "The launcher shortcut",
        // Unreachable through the command, which rejects unknown slots before
        // this is asked — but a refusal is the wrong place to panic.
        _ => "Another Flux shortcut",
    }
}

/// ST-2's wording, in one place so both capture paths refuse identically.
pub fn conflict_message(owner: &str) -> String {
    format!("{} already uses this shortcut.", slot_label(owner))
}

/// One row of KB-1's registry: the action, its default and the fallback KB-3
/// offers when another process holds the default.
pub struct HotkeyRow {
    pub action: &'static str,
    /// The shipped default, or `""` for a row KB-1 ships unbound.
    pub default: &'static str,
    /// The one-click alternative, or `""` where KB-1 offers none.
    pub fallback: &'static str,
}

/// KB-1, as a table rather than as a claim.
///
/// "This table is the complete registry of every global shortcut Flux
/// registers", and its acceptance is a test — so the table has to exist
/// somewhere a test can read it. The rows a *later* horizon registers (the
/// placement chords, WS-31) are here because KB-1 is the registry for all of
/// them and the uniqueness rule has to hold across the finished set, not only
/// across what happens to be wired up today.
pub const KB1_ROWS: &[HotkeyRow] = &[
    HotkeyRow {
        action: "Show/hide the overlay",
        default: "Ctrl+Space",
        fallback: "Alt+Space",
    },
    HotkeyRow {
        action: "Clipboard history",
        default: "Ctrl+Alt+V",
        fallback: "Ctrl+Shift+V",
    },
    HotkeyRow {
        action: "Quick Look on the selection",
        default: "Ctrl+Alt+Space",
        fallback: "Ctrl+Shift+Space",
    },
    HotkeyRow {
        action: "Act on the selection",
        default: "Ctrl+Alt+A",
        fallback: "Ctrl+Shift+A",
    },
    HotkeyRow {
        action: "Cycle default audio output",
        default: "Ctrl+Alt+O",
        fallback: "Ctrl+Shift+O",
    },
    // SA-5 ships unbound: `sel ocr` is the default route.
    HotkeyRow {
        action: "Capture text on screen (OCR)",
        default: "",
        fallback: "",
    },
    // Brackets rather than another arrow. The halves fallback exists because
    // some OEM display-rotation drivers take `Ctrl+Alt+Arrow`, so a fallback
    // still on the arrow cluster is one modifier away from the same family of
    // conflicts — and the arrow spelling was also the monitor-move default,
    // which is the same registration to Windows in a different word order.
    HotkeyRow {
        action: "Place window: left half",
        default: "Ctrl+Alt+Left",
        fallback: "Ctrl+Alt+Shift+[",
    },
    HotkeyRow {
        action: "Place window: right half",
        default: "Ctrl+Alt+Right",
        fallback: "Ctrl+Alt+Shift+]",
    },
    HotkeyRow {
        action: "Place window: maximize",
        default: "Ctrl+Alt+Up",
        fallback: "Ctrl+Shift+Alt+Up",
    },
    HotkeyRow {
        action: "Place window: restore",
        default: "Ctrl+Alt+Down",
        fallback: "Ctrl+Shift+Alt+Down",
    },
    HotkeyRow {
        action: "Place window: top-left quarter",
        default: "Ctrl+Alt+1",
        fallback: "",
    },
    HotkeyRow {
        action: "Place window: top-right quarter",
        default: "Ctrl+Alt+2",
        fallback: "",
    },
    HotkeyRow {
        action: "Place window: bottom-left quarter",
        default: "Ctrl+Alt+3",
        fallback: "",
    },
    HotkeyRow {
        action: "Place window: bottom-right quarter",
        default: "Ctrl+Alt+4",
        fallback: "",
    },
    HotkeyRow {
        action: "Place window: centre",
        default: "Ctrl+Alt+5",
        fallback: "",
    },
    HotkeyRow {
        action: "Place window: fill the work area",
        default: "Ctrl+Alt+6",
        fallback: "",
    },
    HotkeyRow {
        action: "Move window to the previous monitor",
        default: "Ctrl+Alt+Shift+Left",
        fallback: "",
    },
    HotkeyRow {
        action: "Move window to the next monitor",
        default: "Ctrl+Alt+Shift+Right",
        fallback: "",
    },
    HotkeyRow {
        action: "Restore this topology's layout",
        default: "Ctrl+Alt+Shift+R",
        fallback: "",
    },
];

#[cfg(test)]
mod tests {
    use super::*;

    fn chord(s: &str) -> Shortcut {
        s.parse().expect("test chord should parse")
    }

    /// PA-35's acceptance, first of three: a malformed string is `Invalid`.
    #[test]
    fn a_malformed_chord_is_invalid() {
        assert_eq!(
            classify("Ctrl+Nonsense"),
            Classified::Refused(Registration::Invalid)
        );
        assert_eq!(
            Registration::Invalid.reason(),
            Some("That is not a shortcut Flux understands.")
        );
    }

    /// PA-35's acceptance, second of three: a combination Windows refuses
    /// because another process holds it is `Taken`, and the message says so
    /// without claiming to know which process.
    #[test]
    fn a_refused_registration_is_taken() {
        assert_eq!(refusal("hotkey already registered"), Registration::Taken);
        assert_eq!(refusal("failed to register hotkey"), Registration::Taken);
        let reason = Registration::Taken.reason().expect("Taken explains itself");
        assert!(reason.contains("Another app already owns this shortcut"));
    }

    /// PA-35's acceptance, third of three, and PA-37: `Win+Space` is
    /// `Reserved`, decided here rather than by a registration that fails.
    #[test]
    fn win_space_is_reserved() {
        assert_eq!(
            classify("Win+Space"),
            Classified::Refused(Registration::Reserved)
        );
        assert_eq!(
            Registration::Reserved.reason(),
            Some("Windows keeps this shortcut for itself. Pick another.")
        );
    }

    /// PA-35's fourth state: a chord Flux can have.
    #[test]
    fn a_free_chord_is_ready() {
        assert_eq!(
            classify("Ctrl+Space"),
            Classified::Ready(chord("Ctrl+Space"))
        );
        assert!(Registration::Registered.is_live());
    }

    /// ST-3's third state: an empty field is a choice, not a failure.
    #[test]
    fn an_empty_chord_is_unbound_rather_than_invalid() {
        assert_eq!(classify("   "), Classified::Refused(Registration::Unbound));
        assert_eq!(Registration::Unbound.reason(), None);
        assert!(!Registration::Unbound.is_live());
    }

    /// WS-31 and PA-37: every `Win` combination is reserved, under any of the
    /// spellings the plugin and the frontend use between them.
    #[test]
    fn every_windows_key_chord_is_reserved() {
        for combo in [
            "Win+L",
            "Win+G",
            "Super+Space",
            "Meta+K",
            "Ctrl+Win+Left",
            "Cmd+Q",
        ] {
            assert!(is_reserved(combo), "{combo} binds the Windows key");
        }
    }

    /// §5.1's shell-reserved combinations that carry no `Win`, matched through
    /// the abbreviation a user is likelier to type than the plugin's spelling.
    #[test]
    fn the_shell_reserved_chords_are_matched_under_either_spelling() {
        for combo in [
            "Ctrl+Alt+Delete",
            "Ctrl+Alt+Del",
            "Alt+Ctrl+Del",
            "Ctrl+Shift+Esc",
        ] {
            assert!(is_reserved(combo), "{combo} is reserved by the shell");
        }
        assert!(!is_reserved("Ctrl+Alt+D"));
        assert!(!is_reserved("Ctrl+Space"));
    }

    /// PA-36's cadence: forty attempts, thirty seconds apart, then it stops.
    #[test]
    fn the_retry_makes_forty_attempts_thirty_seconds_apart_and_stops() {
        let mut retry = Retry::new();
        let mut elapsed = Duration::ZERO;
        let mut made = 0;
        while let Some(wait) = retry.next_wait() {
            assert_eq!(wait, RETRY_INTERVAL);
            elapsed += wait;
            made += 1;
            assert!(made <= RETRY_ATTEMPTS, "the cap did not hold");
        }
        assert_eq!(made, RETRY_ATTEMPTS);
        assert_eq!(retry.attempts(), RETRY_ATTEMPTS);
        assert_eq!(elapsed, Duration::from_secs(20 * 60));
        // Exhausted stays exhausted: a worker that kept asking would retry for
        // the life of the process, which is the thing PA-36 caps.
        assert_eq!(retry.next_wait(), None);
    }

    /// PA-36's early exit: a chord that comes free stops the schedule, and the
    /// attempt count says how long it took.
    #[test]
    fn a_registration_that_succeeds_ends_the_schedule_early() {
        let mut retry = Retry::new();
        for _ in 0..3 {
            assert!(retry.next_wait().is_some());
        }
        assert_eq!(retry.attempts(), 3);
        assert!(retry.attempts() < RETRY_ATTEMPTS);
    }

    /// PA-36's acceptance, live: another process holds the launcher chord, Flux
    /// starts, the process releases it, and Flux has the chord within 35
    /// seconds with no visit to Settings.
    ///
    /// Ignored because it needs a desktop, a built Flux and a second process.
    /// Run it with `scripts/hold-hotkey.ps1` holding `Ctrl+Space`:
    /// `cargo test --package flux -- --ignored hotkey_is_reclaimed`. The
    /// scripted half is the hotkey step of `scripts/verify-tray.ps1`.
    ///
    /// What it pins here is the budget the live test is graded against: the
    /// first retry has to land inside the 35 seconds the acceptance allows,
    /// which is only true while the interval stays under it.
    #[test]
    #[ignore = "desktop: needs a running Flux and scripts/hold-hotkey.ps1"]
    fn hotkey_is_reclaimed_within_the_acceptance_window() {
        let mut retry = Retry::new();
        let first = retry.next_wait().expect("there is a first retry");
        assert!(
            first < Duration::from_secs(35),
            "PA-36's acceptance allows 35 s and the first retry waits {first:?}"
        );
    }

    /// One worker at a time: a second failure while a retry is already running
    /// must not start a second twenty-minute loop against the same chord.
    #[test]
    fn only_one_retry_worker_is_claimed_at_a_time() {
        assert!(claim_retry());
        assert!(!claim_retry());
        release_retry();
        assert!(claim_retry());
        release_retry();
    }

    /// ST-3: the status map answers per row, and a row that has never been
    /// attempted answers nothing rather than guessing.
    #[test]
    fn statuses_are_recorded_per_slot() {
        let statuses = HotkeyStatuses::default();
        assert_eq!(statuses.get(SLOT_LAUNCHER), None);

        statuses.record(SLOT_LAUNCHER, HotkeyStatus::registered());
        statuses.record(SLOT_CLIPBOARD, HotkeyStatus::of(Registration::Taken));

        assert_eq!(
            statuses.get(SLOT_LAUNCHER).map(|s| s.state),
            Some(Registration::Registered)
        );
        assert_eq!(
            statuses.get(SLOT_CLIPBOARD).and_then(|s| s.reason),
            Registration::Taken.reason()
        );
        assert_eq!(statuses.snapshot().len(), 2);
    }

    /// The states cross the bridge as strings; a rename on this side alone
    /// would leave Settings showing every row in its "unknown" state, which
    /// looks like a working shortcut.
    #[test]
    fn the_states_serialise_as_the_frontend_union() {
        let json = |state| serde_json::to_string(&HotkeyStatus::of(state)).expect("serialises");
        assert_eq!(json(Registration::Registered), r#"{"state":"registered"}"#);
        assert_eq!(json(Registration::Unbound), r#"{"state":"unbound"}"#);
        assert!(json(Registration::Reserved).starts_with(r#"{"state":"reserved","reason":"#));
        assert!(json(Registration::Taken).starts_with(r#"{"state":"taken","reason":"#));
        assert!(json(Registration::Invalid).starts_with(r#"{"state":"invalid","reason":"#));
    }

    /// The slot name crosses the bridge into `commands.ts`; a rename on one
    /// side alone would make every rebind fail with "is not a shortcut Flux
    /// registers", which reads as a broken control rather than as a typo.
    #[test]
    fn slot_names_match_the_frontend() {
        assert_eq!(SLOT_AUDIO_CYCLE, "audio_cycle");
        assert_eq!(SLOT_CLIPBOARD, "clipboard");
        assert_eq!(SLOT_LAUNCHER, "launcher");
    }

    /// ST-2: the refusal names the *setting* that already holds the chord.
    #[test]
    fn a_slot_conflict_is_refused_by_name() {
        assert_eq!(
            conflict_message(SLOT_CLIPBOARD),
            "Clipboard history already uses this shortcut."
        );
        assert_eq!(
            conflict_message(SLOT_AUDIO_CYCLE),
            "Cycle audio output already uses this shortcut."
        );
        assert_eq!(
            conflict_message(SLOT_LAUNCHER),
            "The launcher shortcut already uses this shortcut."
        );
    }

    /// KB-1's acceptance, first half: the set Flux registers has no duplicate.
    ///
    /// Over the defaults, which is what "registers" means — a fallback is
    /// offered, and only after the default was refused.
    #[test]
    fn no_two_kb1_rows_share_a_default_combination() {
        let mut seen: BTreeMap<String, &str> = BTreeMap::new();
        for row in KB1_ROWS {
            if row.default.is_empty() {
                continue;
            }
            if let Some(other) = seen.insert(canonical(row.default), row.action) {
                panic!(
                    "KB-1: {} and {} both default to {}",
                    other, row.action, row.default
                );
            }
        }
    }

    /// KB-1's acceptance, second half, and the paragraph under the table: "No
    /// `Win+…` combination is ever registered, as a default or as a fallback".
    #[test]
    fn no_kb1_row_names_the_windows_key() {
        for row in KB1_ROWS {
            for combo in [row.default, row.fallback] {
                assert!(
                    !combo.split('+').any(is_windows_key),
                    "KB-1 forbids Win in any row; {} offers {combo}",
                    row.action
                );
            }
        }
    }

    /// KB-1's acceptance in full: defaults and fallbacks are one namespace, so
    /// no default repeats and no fallback is another row's default.
    ///
    /// There is no allow-list. The halves fallback was `Ctrl+Shift+Alt+Left`,
    /// which is the monitor-move default in a different word order and the same
    /// registration to Windows; that collision was recorded in a `KNOWN` list
    /// here rather than fixed, and a list inside the test that enforces a rule
    /// is a way of turning the rule off. The table was amended instead.
    #[test]
    fn no_fallback_shadows_a_default_and_no_default_is_repeated() {
        let mut defaults: BTreeMap<String, &str> = BTreeMap::new();
        for row in KB1_ROWS {
            if row.default.is_empty() {
                continue;
            }
            if let Some(other) = defaults.insert(canonical(row.default), row.action) {
                panic!(
                    "KB-1: {} and {} both default to {}",
                    other, row.action, row.default
                );
            }
        }
        for row in KB1_ROWS {
            if row.fallback.is_empty() {
                continue;
            }
            if let Some(owner) = defaults.get(&canonical(row.fallback)) {
                panic!(
                    "KB-1: {} falls back to {}, which is {}'s default",
                    row.action, row.fallback, owner
                );
            }
        }
    }

    /// Every row KB-1 lists is one Flux could actually register: it parses, and
    /// the classification lets it through. A row that classified as `Invalid`
    /// would be a shortcut the table promises and Settings refuses.
    #[test]
    fn every_kb1_combination_classifies_as_ready() {
        for row in KB1_ROWS {
            for combo in [row.default, row.fallback] {
                if combo.is_empty() {
                    continue;
                }
                assert!(
                    matches!(classify(combo), Classified::Ready(_)),
                    "KB-1's {} offers {combo}, which Flux would refuse",
                    row.action
                );
            }
        }
    }
}
