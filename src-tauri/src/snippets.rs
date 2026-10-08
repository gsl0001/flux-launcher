//! Snippets: the record, the store, and the placeholder engine (section 04
//! §3.1, SN-1 to SN-4; section 02 SI-17).
//!
//! # Why this file is not encrypted and `clipboard_store.rs` is
//!
//! The clipboard store holds whatever the user happened to copy — passwords,
//! tokens, a bank statement — captured without them asking, so PA-43 seals it.
//! Snippets are the opposite: user-authored boilerplate, typed deliberately,
//! which §3.1 requires to stay **hand-editable and diffable** and which the
//! export story (SN-4) would break if it were sealed. So this file reuses
//! `clipboard_store`'s *conventions* — one atomic write through
//! `config::write_atomic`, a `.bak` beside a file that will not parse — and
//! deliberately not its `seal`/`unseal`. Settings says so in as many words:
//! "Snippets are stored as readable text. Do not put passwords in them."
//!
//! # What lives here and what does not
//!
//! Everything in this file is pure or filesystem-only, and every rule with an
//! SN number is a free function with a test. The keyboard hook is
//! `keyhook.rs`; putting text into another window is `inject.rs`. That split is
//! what lets the placeholder engine, the validators and the Espanso importer be
//! tested on any machine with no window, no hook and no clipboard.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

/// SN-2's bounds, in UTF-16 code units — the same unit the buffer counts in
/// (SN-6) and the same unit the backspace count is derived from (SN-10).
pub const MIN_TRIGGER_LEN: usize = 2;
pub const MAX_TRIGGER_LEN: usize = 32;

/// PA-40's ceiling on the snippet store, in bytes of serialised JSON.
///
/// A byte cap rather than a count: PA-40 bounds the *file*, and section 04
/// §3.4's 2,000 is where the editor starts paginating, which is a rendering
/// decision and not a limit on what the user may keep. Two thousand one-line
/// snippets are a few hundred kilobytes and nowhere near this; a hundred
/// snippets each holding a pasted document are over it, and those are the ones
/// worth refusing.
pub const MAX_STORE_BYTES: usize = 5 * 1024 * 1024;

const SNIPPETS_FILE: &str = "snippets.json";

/// The export envelope of SN-4, and the on-disk shape. One number, so a future
/// migration has something to branch on.
pub const SCHEMA_VERSION: u32 = 1;

// ---------------------------------------------------------------------------
// The record
// ---------------------------------------------------------------------------

fn yes() -> bool {
    true
}

/// One snippet, exactly as §3.1 spells it.
///
/// `id` is a string rather than a typed ULID for the reason `CustomCommand.id`
/// is: it crosses the bridge, it is the tail of a `snip:` usage key (SI-17),
/// and a newtype on this side would buy nothing on the other.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Snippet {
    pub id: String,
    /// What you type to fire it. Empty = overlay-only, no hook involvement.
    #[serde(default)]
    pub trigger: String,
    /// Human name, shown in the overlay list; defaults to the trigger.
    pub name: String,
    pub body: String,
    #[serde(default)]
    pub case_sensitive: bool,
    /// Fire only after a delimiter, so `addr` inside `readdress` does not fire.
    #[serde(default = "yes")]
    pub word_boundary: bool,
    #[serde(default = "yes")]
    pub enabled: bool,
    #[serde(default)]
    pub created_ms: u64,
    #[serde(default)]
    pub last_used_ms: u64,
    #[serde(default)]
    pub use_count: u32,
}

impl Snippet {
    /// The name a snippet is listed under: its own, or its trigger when it has
    /// no name (§3.1, "defaults to the trigger").
    pub fn display_name(&self) -> &str {
        if self.name.trim().is_empty() {
            &self.trigger
        } else {
            &self.name
        }
    }
}

/// The file, and the export envelope. Same bytes either way (SN-4).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SnippetFile {
    pub version: u32,
    pub snippets: Vec<Snippet>,
}

impl Default for SnippetFile {
    fn default() -> Self {
        SnippetFile {
            version: SCHEMA_VERSION,
            snippets: Vec::new(),
        }
    }
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

// ---------------------------------------------------------------------------
// SN-1 and SN-2 — validation
// ---------------------------------------------------------------------------

/// SN-2, with the three distinct messages the acceptance criterion asks for.
///
/// An empty trigger is *valid* and means "overlay only": §3.1 says so, and it
/// is the shape every snippet has before the user decides it deserves a hook.
pub fn validate_trigger(trigger: &str) -> Result<(), String> {
    if trigger.is_empty() {
        return Ok(());
    }
    if trigger.chars().any(char::is_whitespace) {
        return Err("A trigger cannot contain spaces — Flux matches it against \
                    what you type between delimiters."
            .into());
    }
    let len = trigger.encode_utf16().count();
    if len < MIN_TRIGGER_LEN {
        return Err(format!(
            "A trigger needs at least {MIN_TRIGGER_LEN} characters — a \
             one-character trigger would fire constantly."
        ));
    }
    if len > MAX_TRIGGER_LEN {
        return Err(format!(
            "A trigger can be at most {MAX_TRIGGER_LEN} characters; that one is {len}."
        ));
    }
    Ok(())
}

/// SN-1: the trigger collision rule.
///
/// Case-insensitive by default, because two triggers differing only in case
/// are two triggers the *matcher* cannot tell apart when either of them is
/// case-insensitive. The exception is the pair where **both** sides opted into
/// case sensitivity — then the matcher can tell them apart, so the editor has
/// no business refusing them.
pub fn collision<'a>(existing: &'a [Snippet], candidate: &Snippet) -> Option<&'a Snippet> {
    if candidate.trigger.is_empty() {
        return None;
    }
    existing.iter().find(|other| {
        if other.id == candidate.id || other.trigger.is_empty() {
            return false;
        }
        if other.case_sensitive && candidate.case_sensitive {
            other.trigger == candidate.trigger
        } else {
            other.trigger.to_lowercase() == candidate.trigger.to_lowercase()
        }
    })
}

// ---------------------------------------------------------------------------
// SN-3 — the placeholder engine
// ---------------------------------------------------------------------------

/// A wall clock broken into the fields a `strftime` subset needs.
///
/// Plain numbers rather than a datetime type because Flux does not otherwise
/// need one: adding `chrono` (or `time`, plus its tz feature) for
/// `{date:%Y-%m-%d}` would be a dependency and an installer's worth of code for
/// six format specifiers. `GetLocalTime` already hands Windows' answer over in
/// exactly this shape, and the pure constructor below is what makes the
/// formatter testable at a fixed instant.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Wall {
    pub year: i32,
    /// 1–12.
    pub month: u32,
    /// 1–31.
    pub day: u32,
    pub hour: u32,
    pub minute: u32,
    pub second: u32,
    /// 0 = Sunday, matching `SYSTEMTIME::wDayOfWeek`.
    pub weekday: u32,
}

const MONTHS: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];
const DAYS: [&str; 7] = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
];

/// Civil `(year, month, day)` from a Unix day number, by Howard Hinnant's
/// `civil_from_days`.
///
/// The one copy in the crate: `diag.rs` needs the same arithmetic for its log
/// filenames and line timestamps, and two hand-transcribed copies of the same
/// era table is two chances to transcribe it differently.
///
/// Twenty lines against a dependency: `chrono` and `time` both pull a tree we
/// would then have to justify to PA-61's new-dependency bar, for one date stamp
/// in a filename and one in each log line.
pub fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (y + i64::from(m <= 2), m as u32, d as u32)
}

impl Wall {
    /// Civil time from a Unix timestamp, by Howard Hinnant's `civil_from_days`.
    ///
    /// Used for the non-Windows build and for every test; the shipped Windows
    /// path takes `GetLocalTime` instead, so the user's time zone and DST are
    /// Windows' answer rather than a second implementation of one.
    // On Windows this is the test oracle for `strftime` and nothing else;
    // `now_local` there is `GetLocalTime`, so the user's time zone and DST are
    // Windows' answer rather than a second implementation of one.
    #[cfg_attr(windows, allow(dead_code))]
    pub fn from_unix_secs(secs: i64) -> Wall {
        let days = secs.div_euclid(86_400);
        let rem = secs.rem_euclid(86_400);
        // 1970-01-01 was a Thursday (4).
        let weekday = (days + 4).rem_euclid(7) as u32;
        let (year, month, day) = civil_from_days(days);

        Wall {
            year: year as i32,
            month,
            day,
            hour: (rem / 3_600) as u32,
            minute: (rem % 3_600 / 60) as u32,
            second: (rem % 60) as u32,
            weekday,
        }
    }

    #[cfg(windows)]
    pub fn now_local() -> Wall {
        use windows::Win32::System::SystemInformation::GetLocalTime;
        // SAFETY: `GetLocalTime` only writes the struct it is handed.
        let st = unsafe { GetLocalTime() };
        Wall {
            year: st.wYear as i32,
            month: st.wMonth as u32,
            day: st.wDay as u32,
            hour: st.wHour as u32,
            minute: st.wMinute as u32,
            second: st.wSecond as u32,
            weekday: st.wDayOfWeek as u32,
        }
    }

    #[cfg(not(windows))]
    pub fn now_local() -> Wall {
        Wall::from_unix_secs(
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0),
        )
    }
}

/// The `strftime` subset SN-3's `{date:FMT}` accepts.
///
/// **An unrecognised specifier is copied out verbatim, never an error** — SN-3
/// says a bad format is a typo the user can see in the output, and a `%Q` that
/// arrives as `%Q` is exactly that.
pub fn strftime(fmt: &str, w: &Wall) -> String {
    let mut out = String::with_capacity(fmt.len() + 8);
    let mut chars = fmt.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '%' {
            out.push(c);
            continue;
        }
        match chars.next() {
            None => out.push('%'), // trailing `%` is literal
            Some('Y') => out.push_str(&format!("{:04}", w.year)),
            Some('y') => out.push_str(&format!("{:02}", w.year.rem_euclid(100))),
            Some('m') => out.push_str(&format!("{:02}", w.month)),
            Some('d') => out.push_str(&format!("{:02}", w.day)),
            Some('H') => out.push_str(&format!("{:02}", w.hour)),
            Some('M') => out.push_str(&format!("{:02}", w.minute)),
            Some('S') => out.push_str(&format!("{:02}", w.second)),
            Some('I') => {
                let h12 = match w.hour % 12 {
                    0 => 12,
                    h => h,
                };
                out.push_str(&format!("{h12:02}"));
            }
            Some('p') => out.push_str(if w.hour < 12 { "AM" } else { "PM" }),
            Some('B') => out.push_str(MONTHS[(w.month.clamp(1, 12) - 1) as usize]),
            Some('b') => out.push_str(&MONTHS[(w.month.clamp(1, 12) - 1) as usize][..3]),
            Some('A') => out.push_str(DAYS[(w.weekday % 7) as usize]),
            Some('a') => out.push_str(&DAYS[(w.weekday % 7) as usize][..3]),
            Some('F') => out.push_str(&format!("{:04}-{:02}-{:02}", w.year, w.month, w.day)),
            Some('T') => out.push_str(&format!("{:02}:{:02}:{:02}", w.hour, w.minute, w.second)),
            Some('%') => out.push('%'),
            // The typo case. `%Q` comes out as `%Q`.
            Some(other) => {
                out.push('%');
                out.push(other);
            }
        }
    }
    out
}

pub const DEFAULT_DATE_FMT: &str = "%Y-%m-%d";
pub const DEFAULT_TIME_FMT: &str = "%H:%M";

/// Everything the engine needs from outside itself, injected so the whole of
/// SN-3 is testable without a clipboard or a clock.
pub struct ExpandCtx {
    /// `CF_UNICODETEXT` right now, or `None` when there is nothing there.
    pub clipboard: Option<String>,
    pub now: Wall,
    /// Named fills the caller has already collected (SN-9).
    pub fills: BTreeMap<String, String>,
    /// Injected so `{uuid}` is a fixed string under test. Called once per
    /// occurrence — two `{uuid}`s in one body are two different UUIDs, which is
    /// what anyone writing them twice means.
    pub uuid: Box<dyn Fn() -> String + Send>,
}

impl ExpandCtx {
    /// The shipped context: the real clock and a real v4 UUID.
    pub fn live(clipboard: Option<String>, fills: BTreeMap<String, String>) -> ExpandCtx {
        ExpandCtx {
            clipboard,
            now: Wall::now_local(),
            fills,
            uuid: Box::new(uuid_v4),
        }
    }
}

/// What the engine produced.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Resolved {
    pub text: String,
    /// Where the caret goes, as a UTF-16 offset into `text` (SN-3's `{cursor}`).
    /// `None` = end of the body, which needs no `VK_LEFT` at all.
    pub cursor: Option<usize>,
    /// Named placeholders with no value yet, in **order of first appearance** —
    /// SN-9 prompts for them in that order.
    pub needs_fill: Vec<String>,
    /// Non-fatal notes for the red strip: an empty `{clipboard}`, so far.
    pub warnings: Vec<String>,
}

impl Resolved {
    /// SN-10 step 5: how many `VK_LEFT` presses put the caret where `{cursor}`
    /// asked for, in UTF-16 code units after the marker.
    pub fn cursor_back(&self) -> usize {
        match self.cursor {
            None => 0,
            Some(at) => self.text.encode_utf16().count().saturating_sub(at),
        }
    }
}

/// True for the shape SN-3 calls "any other identifier": a named fill.
fn is_identifier(s: &str) -> bool {
    !s.is_empty()
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// SN-3, whole.
///
/// The scanner is a single left-to-right pass with no backtracking, which is
/// what makes the two escape rules (`{{`, `}}`) and the "a malformed
/// placeholder is literal text" rule fall out rather than needing cases: text
/// that does not parse as a placeholder is copied, because it was never
/// anything else.
pub fn expand(body: &str, ctx: &ExpandCtx) -> Resolved {
    let mut out = Resolved::default();
    let bytes: Vec<char> = body.chars().collect();
    let mut i = 0usize;
    // At most one `{cursor}` is honoured; SN-3 says a second is literal.
    let mut cursor_taken = false;

    while i < bytes.len() {
        let c = bytes[i];
        if c == '{' && bytes.get(i + 1) == Some(&'{') {
            out.text.push('{');
            i += 2;
            continue;
        }
        if c == '}' && bytes.get(i + 1) == Some(&'}') {
            out.text.push('}');
            i += 2;
            continue;
        }
        if c != '{' {
            out.text.push(c);
            i += 1;
            continue;
        }

        // A `{` with no `}` after it is not a placeholder, it is a brace.
        let Some(close) = bytes[i + 1..].iter().position(|&c| c == '}') else {
            out.text.push('{');
            i += 1;
            continue;
        };
        let inner: String = bytes[i + 1..i + 1 + close].iter().collect();
        let (head, arg) = match inner.split_once(':') {
            Some((h, a)) => (h, Some(a)),
            None => (inner.as_str(), None),
        };
        let literal: String = bytes[i..i + close + 2].iter().collect();

        match head {
            "clipboard" if arg.is_none() => match &ctx.clipboard {
                Some(t) if !t.is_empty() => out.text.push_str(t),
                _ => out
                    .warnings
                    .push("There was no text on the clipboard for {clipboard}.".into()),
            },
            "date" => out
                .text
                .push_str(&strftime(arg.unwrap_or(DEFAULT_DATE_FMT), &ctx.now)),
            "time" => out
                .text
                .push_str(&strftime(arg.unwrap_or(DEFAULT_TIME_FMT), &ctx.now)),
            "uuid" if arg.is_none() => out.text.push_str(&(ctx.uuid)()),
            "cursor" if arg.is_none() => {
                if cursor_taken {
                    // SN-3: "At most one; a second is literal."
                    out.text.push_str(&literal);
                } else {
                    cursor_taken = true;
                    out.cursor = Some(out.text.encode_utf16().count());
                }
            }
            name if arg.is_none() && is_identifier(name) => match ctx.fills.get(name) {
                Some(v) => out.text.push_str(v),
                None => {
                    // Left verbatim so the overlay can show the user what it is
                    // still asking about, and so a body that is pasted without
                    // a fill is visibly incomplete rather than silently short.
                    out.text.push_str(&literal);
                    if !out.needs_fill.iter().any(|n| n == name) {
                        out.needs_fill.push(name.to_string());
                    }
                }
            },
            // `{clipboard:x}`, `{ }`, `{a b}` — not a placeholder, so text.
            _ => out.text.push_str(&literal),
        }
        i += close + 2;
    }
    out
}

/// A v4 UUID, lowercase and hyphenated (SN-3).
///
/// Hashed from the clock, the pid and a per-process counter rather than taken
/// from the `uuid` crate: `sha2` is already a dependency (the clipboard dedupe
/// key), the output only has to be unique inside one user's snippet bodies, and
/// a crate for sixteen bytes is a crate.
pub fn uuid_v4() -> String {
    use sha2::{Digest, Sha256};
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut hasher = Sha256::new();
    hasher.update(nanos.to_le_bytes());
    hasher.update(std::process::id().to_le_bytes());
    hasher.update(SEQ.fetch_add(1, Ordering::Relaxed).to_le_bytes());
    let digest = hasher.finalize();

    let mut b = [0u8; 16];
    b.copy_from_slice(&digest[..16]);
    b[6] = (b[6] & 0x0f) | 0x40; // version 4
    b[8] = (b[8] & 0x3f) | 0x80; // RFC 4122 variant
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13],
        b[14], b[15]
    )
}

// ---------------------------------------------------------------------------
// SN-4 — Espanso import, JSON export
// ---------------------------------------------------------------------------

/// What the importer changed about one snippet, for the post-import report
/// SN-4 asks for.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ImportNote {
    pub trigger: String,
    pub note: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct ImportReport {
    pub imported: usize,
    pub skipped: usize,
    pub notes: Vec<ImportNote>,
}

/// The slice of Espanso's schema that is a trigger/body pair. Everything else
/// in a `.yml` — `vars`, `form`, `image_path`, `word` — is either an action
/// model Flux does not have or a modifier of one, and is ignored rather than
/// half-imported.
#[derive(Deserialize)]
struct EspansoFile {
    #[serde(default)]
    matches: Vec<EspansoMatch>,
}

#[derive(Deserialize)]
struct EspansoMatch {
    #[serde(default)]
    trigger: Option<String>,
    #[serde(default)]
    triggers: Vec<String>,
    #[serde(default)]
    replace: Option<String>,
    #[serde(default)]
    label: Option<String>,
    #[serde(default)]
    propagate_case: Option<bool>,
    #[serde(default)]
    word: Option<bool>,
}

/// Espanso's `{{var}}` spellings that mean the same thing one of SN-3's does.
/// Anything not in this table is imported literally and reported.
fn espanso_variable(name: &str) -> Option<&'static str> {
    match name {
        "date" | "today" => Some("{date}"),
        "time" | "now" => Some("{time}"),
        "clipboard" => Some("{clipboard}"),
        "uuid" | "random_uuid" => Some("{uuid}"),
        _ => None,
    }
}

/// Rewrites one Espanso body into Flux's placeholder language.
///
/// Returns the body and the list of things the user should be told about.
pub fn map_espanso_body(body: &str) -> (String, Vec<String>) {
    let mut notes = Vec::new();
    let mut out = String::with_capacity(body.len());
    let chars: Vec<char> = body.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        // Espanso's caret hint. Flux spells it `{cursor}`.
        if chars[i] == '$' && chars.get(i + 1) == Some(&'|') && chars.get(i + 2) == Some(&'$') {
            out.push_str("{cursor}");
            notes.push("$|$ became {cursor}".to_string());
            i += 3;
            continue;
        }
        if chars[i] == '{' && chars.get(i + 1) == Some(&'{') {
            if let Some(end) = chars[i..]
                .windows(2)
                .position(|w| w == ['}', '}'])
                .map(|p| i + p)
            {
                let name: String = chars[i + 2..end].iter().collect();
                let name = name.trim().to_string();
                match espanso_variable(&name) {
                    Some(mapped) => out.push_str(mapped),
                    None => {
                        // Imported literally, per SN-4, and reported. The
                        // doubled braces survive as Flux's own escape for a
                        // literal brace, so the user sees the Espanso variable
                        // in the output rather than an expansion of it.
                        out.push_str(&chars[i..end + 2].iter().collect::<String>());
                        notes.push(format!(
                            "{{{{{name}}}}} has no Flux equivalent and was imported as text"
                        ));
                    }
                }
                i = end + 2;
                continue;
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    (out, notes)
}

/// SN-4's Espanso importer.
///
/// One snippet per trigger: an Espanso match with three `triggers` is three
/// things you can type, and Flux's model has one trigger per snippet.
pub fn import_espanso(yaml: &str, now: u64) -> Result<(Vec<Snippet>, ImportReport), String> {
    let file: EspansoFile = serde_norway::from_str(yaml)
        .map_err(|e| format!("that is not an Espanso file Flux can read: {e}"))?;
    let mut out = Vec::new();
    let mut report = ImportReport::default();

    for m in &file.matches {
        let Some(replace) = m.replace.as_ref() else {
            report.skipped += 1;
            continue;
        };
        let triggers: Vec<String> = m
            .trigger
            .iter()
            .cloned()
            .chain(m.triggers.iter().cloned())
            .collect();
        if triggers.is_empty() {
            report.skipped += 1;
            continue;
        }
        let (body, body_notes) = map_espanso_body(replace);
        for trigger in triggers {
            if validate_trigger(&trigger).is_err() {
                report.skipped += 1;
                report.notes.push(ImportNote {
                    trigger: trigger.clone(),
                    note: "skipped: the trigger is not 2–32 characters without spaces".into(),
                });
                continue;
            }
            let name = m
                .label
                .clone()
                .unwrap_or_else(|| trigger.trim_start_matches([':', ';']).to_string());
            for note in &body_notes {
                report.notes.push(ImportNote {
                    trigger: trigger.clone(),
                    note: note.clone(),
                });
            }
            if m.propagate_case == Some(true) {
                report.notes.push(ImportNote {
                    trigger: trigger.clone(),
                    note: "propagate_case is not supported and was dropped".into(),
                });
            }
            out.push(Snippet {
                id: uuid_v4(),
                trigger: trigger.clone(),
                name,
                body: body.clone(),
                case_sensitive: false,
                // Espanso's `word: true` is exactly SN-6's word boundary, and
                // its default is off where Flux's is on. Flux's default wins
                // when the file says nothing, because an imported snippet that
                // fires inside a word is the surprising outcome.
                word_boundary: m.word.unwrap_or(true),
                enabled: true,
                created_ms: now,
                last_used_ms: 0,
                use_count: 0,
            });
            report.imported += 1;
        }
    }
    Ok((out, report))
}

/// Accepts either of SN-4's two formats and says which it read.
pub fn import_any(text: &str, now: u64) -> Result<(Vec<Snippet>, ImportReport), String> {
    let trimmed = text.trim_start().trim_start_matches('\u{feff}');
    if trimmed.starts_with('{') {
        let file: SnippetFile = serde_json::from_str(trimmed)
            .map_err(|e| format!("that is not a Flux snippet export: {e}"))?;
        // An export is a file the user hands us, not a file we wrote: it can
        // have been edited, concatenated or produced by an older build. Two
        // things in it would corrupt the store and neither is recoverable
        // afterwards, so both are fixed on the way in.
        //
        // First, ids. A snippet whose id repeats one already in the file
        // *shadows* it — `iter().find(|s| s.id == ..)` reaches the first, and
        // the second becomes a row the editor shows and can never edit or
        // delete. A fresh id makes it an ordinary second snippet instead. An
        // empty id is filled here too rather than left for `sanitize` to drop.
        let mut file = file;
        let mut seen = std::collections::HashSet::new();
        for s in &mut file.snippets {
            if s.id.is_empty() || !seen.insert(s.id.clone()) {
                s.id = uuid_v4();
                seen.insert(s.id.clone());
            }
        }
        // Second, triggers, on the same terms the loader applies to the file on
        // disk: one that no longer validates is cleared rather than stored,
        // because a trigger Flux will not honour is worse than none — the user
        // types it, nothing happens, and nothing on screen says why.
        let (file, cleared) = sanitize(file);
        let imported = file.snippets.len();
        let mut notes = Vec::new();
        if cleared > 0 {
            notes.push(ImportNote {
                trigger: String::new(),
                note: cleared_trigger_message(cleared),
            });
        }
        return Ok((
            file.snippets,
            ImportReport {
                imported,
                notes,
                ..Default::default()
            },
        ));
    }
    import_espanso(trimmed, now)
}

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

/// `%LocalAppData%` + `Flux/store/snippets.json` — PA-40 and section 01 §6.2,
/// the same directory `clipboard.rs` writes its store into.
///
/// Local rather than roaming: a snippet store follows the machine, and a
/// roaming profile would drag it onto every domain-joined desktop the user
/// signs in to, which is not where they put it.
pub fn snippets_path(app: &AppHandle) -> Result<PathBuf, String> {
    let local = app
        .path()
        .local_data_dir()
        .map_err(|e| format!("no local app data dir: {e}"))?;
    Ok(local.join("Flux").join("store").join(SNIPPETS_FILE))
}

/// Where builds before PA-40 landed wrote it.
fn legacy_snippets_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("no app data dir: {e}"))?;
    Ok(dir.join(SNIPPETS_FILE))
}

/// The one-shot move from the roaming path to PA-40's.
///
/// Read the old, write the new, then rename the old aside, in that order, so a
/// crash at any point leaves a readable file at one of the two paths and never
/// at neither. The rename rather than a delete is what makes the step
/// one-shot: what is left behind is no longer a `snippets.json`, so the next
/// start finds nothing to move, and the user's snippets are still on disk if
/// the write turns out to have been wrong.
///
/// Every failure is silent and non-fatal. A machine where this cannot run is a
/// machine that starts with an empty snippet set, which is recoverable; one
/// that refuses to start is not.
pub fn migrate_from_roaming(from: &Path, to: &Path) -> bool {
    if to.exists() || !from.exists() {
        return false;
    }
    let Ok(bytes) = std::fs::read(from) else {
        return false;
    };
    if let Some(parent) = to.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if crate::config::write_atomic(to, &bytes).is_err() {
        return false;
    }
    let _ = std::fs::rename(from, from.with_extension("json.migrated"));
    true
}

/// Reads the file. A missing one is an empty set.
///
/// §3.4: a corrupt `snippets.json` keeps a `.bak` copy, loads the empty set and
/// raises a strip — the same policy `notes.rs` follows, and the reason the
/// backup happens on *read* rather than on the next write is that the next
/// write is what would destroy it.
pub fn load(path: &Path) -> (SnippetFile, Option<String>) {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return (SnippetFile::default(), None)
        }
        Err(e) => {
            return (
                SnippetFile::default(),
                Some(format!("Flux could not read your snippets ({e}).")),
            )
        }
    };
    let text = String::from_utf8_lossy(&bytes);
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    match serde_json::from_str::<SnippetFile>(text) {
        Ok(file) => match sanitize(file) {
            (file, 0) => (file, None),
            (file, cleared) => (file, Some(cleared_trigger_message(cleared))),
        },
        Err(e) => {
            let backup = path.with_extension("json.bak");
            let _ = std::fs::write(&backup, &bytes);
            tracing::warn!("flux: snippets.json will not parse ({e}); kept {backup:?}");
            (
                SnippetFile::default(),
                Some(format!(
                    "Your snippets file could not be read; a copy was kept at {}.",
                    backup.display()
                )),
            )
        }
    }
}

/// Drops what cannot be honoured rather than failing the load, the rule the
/// config file already follows: a file from a newer build loses a snippet
/// instead of losing all of them.
fn sanitize(mut file: SnippetFile) -> (SnippetFile, usize) {
    file.version = SCHEMA_VERSION;
    file.snippets.retain(|s| !s.id.is_empty());
    let mut cleared = 0;
    for s in &mut file.snippets {
        // An empty trigger is the ordinary overlay-only snippet (SN-2), not
        // something that was cleared, so it is not counted as one.
        if !s.trigger.is_empty() && validate_trigger(&s.trigger).is_err() {
            s.trigger.clear();
            cleared += 1;
        }
    }
    (file, cleared)
}

/// What §3.4 owes the user when `sanitize` silently disarms a snippet.
///
/// A trigger that no longer validates is dropped rather than kept, because a
/// stored trigger Flux will not honour is worse than none: the user types it,
/// nothing happens, and there is nothing on screen that says why. Clearing it
/// makes the snippet overlay-only, which is a state the editor shows, but only
/// once they go and look. So the strip says it happened.
fn cleared_trigger_message(cleared: usize) -> String {
    if cleared == 1 {
        "One snippet's shortcut was not valid, so it was cleared; the snippet is still in the list."
            .into()
    } else {
        format!("{cleared} snippets had shortcuts that were not valid, so they were cleared; the snippets are still in the list.")
    }
}

/// Why a save did not happen. Typed rather than a string because PA-40's
/// ceiling is a decision a caller may want to act on — the editor can offer to
/// delete something — and a formatted sentence is not something to match on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SaveError {
    /// PA-40: the serialised store would be over `MAX_STORE_BYTES`.
    TooLarge { bytes: usize, cap: usize },
    /// Serialising or writing failed.
    Io(String),
}

impl std::fmt::Display for SaveError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SaveError::TooLarge { bytes, cap } => write!(
                f,
                "Your snippets come to {:.1} MB, over Flux's {} MB limit; nothing was saved. Delete or shorten a snippet and try again.",
                *bytes as f64 / (1024.0 * 1024.0),
                cap / (1024 * 1024)
            ),
            SaveError::Io(e) => write!(f, "{e}"),
        }
    }
}

impl From<SaveError> for String {
    fn from(e: SaveError) -> String {
        e.to_string()
    }
}

/// PA-40's ceiling, enforced where it can still be refused: the size is
/// measured on the bytes that would be written, before anything is written, so
/// a store that is already over the limit is left exactly as it was rather
/// than truncated to fit.
pub fn save(path: &Path, file: &SnippetFile) -> Result<(), SaveError> {
    let bytes = serde_json::to_vec_pretty(file)
        .map_err(|e| SaveError::Io(format!("could not serialise the snippets: {e}")))?;
    if bytes.len() > MAX_STORE_BYTES {
        return Err(SaveError::TooLarge {
            bytes: bytes.len(),
            cap: MAX_STORE_BYTES,
        });
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| SaveError::Io(format!("could not create {parent:?}: {e}")))?;
    }
    crate::config::write_atomic(path, &bytes).map_err(SaveError::Io)
}

/// The in-memory copy every reader uses. Loaded once at startup; the file is
/// the record and this is the cache, exactly as `config.rs` treats its own.
static STORE: Mutex<Option<SnippetFile>> = Mutex::new(None);
/// The one-line message the next showing should put in the red strip, if any.
static PENDING_STRIP: Mutex<Option<String>> = Mutex::new(None);

/// Drops the cache so the next read reloads from disk. The data wipe calls this
/// after deleting the file; otherwise the next edit would write every deleted
/// snippet straight back.
pub fn forget() {
    *STORE.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

fn with_store<T>(app: &AppHandle, f: impl FnOnce(&mut SnippetFile) -> T) -> Result<T, String> {
    let mut guard = STORE.lock().unwrap_or_else(|e| e.into_inner());
    if guard.is_none() {
        let path = snippets_path(app)?;
        // PA-40's one-shot move, attempted before the first read and never
        // again: `migrate_from_roaming` returns immediately once the new path
        // exists, which it does from the first save onwards.
        if let Ok(legacy) = legacy_snippets_path(app) {
            if migrate_from_roaming(&legacy, &path) {
                tracing::info!("flux: moved snippets.json to {path:?} (PA-40)");
            }
        }
        // A file that exists but cannot be read right now (antivirus, a backup
        // tool holding it) must not be cached as an empty set: the next save
        // would write that over every snippet. Refuse, and try again next call.
        if let Err(e) = std::fs::metadata(&path).and_then(|_| std::fs::File::open(&path)) {
            if e.kind() != std::io::ErrorKind::NotFound {
                return Err(format!("Flux could not read your snippets ({e})."));
            }
        }
        let (file, warning) = load(&path);
        if let Some(w) = warning {
            *PENDING_STRIP.lock().unwrap_or_else(|e| e.into_inner()) = Some(w);
        }
        *guard = Some(file);
    }
    Ok(f(guard.as_mut().expect("just filled")))
}

/// A change to the store that only counts if it reached the disk.
///
/// PA-40's cap is refused at `save`, and before this the refusal only reached
/// the caller: the oversize snippet was already in `STORE` and stayed there, so
/// every later `persist` re-serialised it and failed too. One snippet too big
/// and the store was read-only for the rest of the session — a rename, a
/// delete, even deleting the offending snippet itself, all refused with the
/// same message, and nothing the user could do from the editor got them out of
/// it. So: snapshot, mutate, write, and put the snapshot back if the write says
/// no.
///
/// Pure over the store and the sink so the rollback is a test rather than a
/// claim.
pub fn commit<T>(
    store: &mut SnippetFile,
    mutate: impl FnOnce(&mut SnippetFile) -> Result<T, String>,
    write: impl FnOnce(&SnippetFile) -> Result<(), SaveError>,
) -> Result<T, String> {
    let snapshot = store.clone();
    let out = match mutate(store) {
        Ok(out) => out,
        Err(e) => {
            // A refusal mid-mutation may still have left half a change behind.
            *store = snapshot;
            return Err(e);
        }
    };
    if let Err(e) = write(store) {
        *store = snapshot;
        return Err(e.into());
    }
    Ok(out)
}

/// [`commit`] against the live store and the real file.
fn commit_store<T>(
    app: &AppHandle,
    mutate: impl FnOnce(&mut SnippetFile) -> Result<T, String>,
) -> Result<T, String> {
    let path = snippets_path(app)?;
    with_store(app, |f| commit(f, mutate, |file| save(&path, file)))?
}

/// Every snippet, for the hook worker and for the pool source (SI-17).
pub fn all(app: &AppHandle) -> Result<Vec<Snippet>, String> {
    with_store(app, |f| f.snippets.clone())
}

/// The message §3.4 wants on the next showing, taken rather than read: it is
/// shown once.
pub fn take_strip() -> Option<String> {
    PENDING_STRIP
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take()
}

pub fn queue_strip(message: String) {
    *PENDING_STRIP.lock().unwrap_or_else(|e| e.into_inner()) = Some(message);
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

#[tauri::command(async)]
pub fn snippets_list(app: AppHandle) -> Result<Vec<Snippet>, String> {
    all(&app)
}

#[tauri::command(async)]
pub fn snippets_get(app: AppHandle, id: String) -> Result<Option<Snippet>, String> {
    with_store(&app, |f| f.snippets.iter().find(|s| s.id == id).cloned())
}

/// Create or update. SN-1 and SN-2 are enforced **here** rather than only in
/// the editor, because the importer and a hand-edited file reach the store by
/// other doors.
#[tauri::command(async)]
pub fn snippets_upsert(app: AppHandle, snippet: Snippet) -> Result<Snippet, String> {
    let mut snippet = snippet;
    validate_trigger(&snippet.trigger)?;
    if snippet.id.is_empty() {
        snippet.id = uuid_v4();
    }
    if snippet.created_ms == 0 {
        snippet.created_ms = now_ms();
    }

    let saved = commit_store(&app, |f| {
        if let Some(other) = collision(&f.snippets, &snippet) {
            return Err(format!(
                "\"{}\" already uses the trigger {}.",
                other.display_name(),
                other.trigger
            ));
        }
        match f.snippets.iter_mut().find(|s| s.id == snippet.id) {
            Some(existing) => {
                // Usage counters belong to the store, not to whatever the
                // editor last saw: a save must not roll back a use.
                snippet.use_count = existing.use_count.max(snippet.use_count);
                snippet.last_used_ms = existing.last_used_ms.max(snippet.last_used_ms);
                *existing = snippet.clone();
            }
            // No count ceiling: PA-40 bounds the store in bytes, and `save` is
            // where that is refused. A cap here would have turned an oversized
            // store into a silently short one.
            None => f.snippets.push(snippet.clone()),
        }
        Ok(snippet)
    })?;

    crate::keyhook::refresh(&app);
    Ok(saved)
}

#[tauri::command(async)]
pub fn snippets_delete(app: AppHandle, id: String) -> Result<(), String> {
    commit_store(&app, |f| {
        f.snippets.retain(|s| s.id != id);
        Ok(())
    })?;
    crate::keyhook::refresh(&app);
    Ok(())
}

/// SN-4's export: the exact stored shape, as a string the frontend saves.
#[tauri::command(async)]
pub fn snippets_export(app: AppHandle) -> Result<String, String> {
    let snippets = all(&app)?;
    serde_json::to_string_pretty(&SnippetFile {
        version: SCHEMA_VERSION,
        snippets,
    })
    .map_err(|e| format!("could not write the export: {e}"))
}

/// SN-4's importer. Accepts a Flux export or an Espanso `.yml`, merges by
/// trigger, and hands back the report.
#[tauri::command(async)]
pub fn snippets_import(app: AppHandle, text: String) -> Result<ImportReport, String> {
    let (incoming, mut report) = import_any(&text, now_ms())?;
    // Rolled back as one, like an upsert: an import that takes the store over
    // PA-40's cap must leave the set the user had, not a half-merged one that
    // no later save can rescue.
    commit_store(&app, |f| {
        for mut s in incoming {
            // Re-importing an export brings ids the store already has, and
            // `collision` skips a same-id match, so the row would be pushed a
            // second time under the same id.
            if s.id.is_empty() || f.snippets.iter().any(|e| e.id == s.id) {
                s.id = uuid_v4();
            }
            match collision(&f.snippets, &s) {
                Some(other) => {
                    let id = other.id.clone();
                    let name = other.display_name().to_string();
                    report.notes.push(ImportNote {
                        trigger: s.trigger.clone(),
                        note: format!(
                            "replaced the body of \"{name}\", which had the same trigger"
                        ),
                    });
                    if let Some(existing) = f.snippets.iter_mut().find(|e| e.id == id) {
                        existing.body = s.body;
                        existing.name = s.name;
                    }
                }
                None => f.snippets.push(s),
            }
        }
        Ok(())
    })?;
    crate::keyhook::refresh(&app);
    Ok(report)
}

/// SN-10 step 6, and SI-17's "snippets carry launch history": a fired snippet
/// bumps its counters here **and** records a `snip:<id>` launch through
/// `usage.rs`, which is the history SI-16's ranking actually reads.
///
/// Two records rather than one because they answer different questions. The
/// counters on the snippet are what the editor shows — how often this snippet
/// is used, for the whole life of the store — and the `usage.rs` entry is
/// frecency, which decays and is pruned. Neither can be derived from the other.
///
/// The key is `snip:<id>` and SI-3 already reserves the prefix; it is the same
/// string `sources/snippets.ts` builds with `keyFor("snippet", id)`, so a
/// trigger expansion and an overlay launch land on the same row's history.
pub fn record_use(app: &AppHandle, id: &str) {
    let _ = commit_store(app, |f| {
        if let Some(s) = f.snippets.iter_mut().find(|s| s.id == id) {
            s.use_count = s.use_count.saturating_add(1);
            s.last_used_ms = now_ms();
        }
        Ok(())
    });
    // Best-effort, like every other launch record: a snippet that expanded is
    // not undone by a history file that would not open.
    if let Err(e) = crate::usage::record_for(app, &usage_key(id)) {
        tracing::warn!("flux: could not record a snippet launch: {e}");
    }
}

/// SI-3's `snip:` prefix. Kept here so both halves of the record agree, and so
/// the test below is what pins it to the frontend's `keyFor("snippet", id)`.
pub fn usage_key(id: &str) -> String {
    format!("snip:{id}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snip(id: &str, trigger: &str) -> Snippet {
        Snippet {
            id: id.into(),
            trigger: trigger.into(),
            name: id.into(),
            body: String::new(),
            case_sensitive: false,
            word_boundary: true,
            enabled: true,
            created_ms: 0,
            last_used_ms: 0,
            use_count: 0,
        }
    }

    /// 2026-09-04T13:05:09Z, a Friday.
    fn wall() -> Wall {
        Wall::from_unix_secs(1_788_527_109)
    }

    fn ctx() -> ExpandCtx {
        ExpandCtx {
            clipboard: Some("PASTED".into()),
            now: wall(),
            fills: BTreeMap::new(),
            uuid: Box::new(|| "00000000-0000-4000-8000-000000000000".into()),
        }
    }

    // --- SN-2 ------------------------------------------------------------

    #[test]
    fn a_one_character_trigger_is_refused() {
        let e = validate_trigger("a").unwrap_err();
        assert!(e.contains("at least 2"), "{e}");
    }

    #[test]
    fn a_trigger_with_a_space_is_refused() {
        let e = validate_trigger("a b").unwrap_err();
        assert!(e.contains("spaces"), "{e}");
    }

    #[test]
    fn a_thirty_three_character_trigger_is_refused() {
        let e = validate_trigger(&"x".repeat(33)).unwrap_err();
        assert!(e.contains("at most 32"), "{e}");
    }

    #[test]
    fn an_empty_trigger_is_the_overlay_only_snippet() {
        assert!(validate_trigger("").is_ok());
        assert!(validate_trigger(";sig").is_ok());
    }

    // --- SN-1 ------------------------------------------------------------

    #[test]
    fn triggers_collide_case_insensitively() {
        let existing = vec![snip("a", ";Sig")];
        assert!(collision(&existing, &snip("b", ";sig")).is_some());
    }

    #[test]
    fn two_case_sensitive_triggers_may_differ_only_in_case() {
        let mut a = snip("a", ";Sig");
        a.case_sensitive = true;
        let mut b = snip("b", ";sig");
        b.case_sensitive = true;
        assert!(collision(&[a], &b).is_none());
    }

    #[test]
    fn one_case_sensitive_side_is_not_enough() {
        let mut a = snip("a", ";Sig");
        a.case_sensitive = true;
        assert!(collision(&[a], &snip("b", ";sig")).is_some());
    }

    #[test]
    fn a_snippet_does_not_collide_with_itself_or_with_an_empty_trigger() {
        let existing = vec![snip("a", ";sig"), snip("c", "")];
        assert!(collision(&existing, &snip("a", ";sig")).is_none());
        assert!(collision(&existing, &snip("d", "")).is_none());
    }

    // --- SN-3 ------------------------------------------------------------

    #[test]
    fn every_placeholder_expands() {
        let r = expand(
            "{clipboard} {date} {time} {uuid} {date:%d/%m/%Y} {time:%I:%M %p}",
            &ctx(),
        );
        assert_eq!(
            r.text,
            "PASTED 2026-09-04 13:05 00000000-0000-4000-8000-000000000000 04/09/2026 01:05 PM"
        );
        assert!(r.warnings.is_empty());
    }

    #[test]
    fn braces_are_escaped_by_doubling() {
        let r = expand("{{date}} and {{{date}}}", &ctx());
        assert_eq!(r.text, "{date} and {2026-09-04}");
    }

    #[test]
    fn an_unknown_date_format_comes_out_literally() {
        let r = expand("{date:%Q-%Y}", &ctx());
        assert_eq!(r.text, "%Q-2026");
    }

    #[test]
    fn a_malformed_placeholder_is_left_verbatim() {
        let r = expand("{clipboard:x} {a b} { } {unclosed", &ctx());
        assert_eq!(r.text, "{clipboard:x} {a b} { } {unclosed");
        assert!(r.needs_fill.is_empty());
    }

    #[test]
    fn an_empty_clipboard_warns_and_expands_to_nothing() {
        let mut c = ctx();
        c.clipboard = None;
        let r = expand("[{clipboard}]", &c);
        assert_eq!(r.text, "[]");
        assert_eq!(r.warnings.len(), 1);
    }

    #[test]
    fn the_first_cursor_wins_and_a_second_is_literal() {
        let r = expand("ab{cursor}cd{cursor}ef", &ctx());
        assert_eq!(r.text, "abcd{cursor}ef");
        assert_eq!(r.cursor, Some(2));
        assert_eq!(r.cursor_back(), "cd{cursor}ef".encode_utf16().count());
    }

    #[test]
    fn cursor_back_counts_utf16_units_not_characters() {
        // An emoji after the marker is two code units, so two VK_LEFTs.
        let r = expand("a{cursor}\u{1F600}", &ctx());
        assert_eq!(r.cursor_back(), 2);
    }

    #[test]
    fn named_fills_are_reported_in_order_of_first_appearance_and_deduped() {
        let r = expand("Dear {first} {last}, — {first}", &ctx());
        assert_eq!(r.needs_fill, vec!["first", "last"]);
        assert_eq!(r.text, "Dear {first} {last}, — {first}");
    }

    #[test]
    fn a_supplied_fill_is_substituted_and_no_longer_needed() {
        let mut c = ctx();
        c.fills.insert("first".into(), "Ada".into());
        let r = expand("Dear {first} {last}", &c);
        assert_eq!(r.text, "Dear Ada {last}");
        assert_eq!(r.needs_fill, vec!["last"]);
    }

    #[test]
    fn strftime_covers_the_documented_subset() {
        let w = wall();
        assert_eq!(
            strftime("%A %a %B %b %j%%", &w),
            "Friday Fri September Sep %j%"
        );
        assert_eq!(strftime("%F %T %y", &w), "2026-09-04 13:05:09 26");
        assert_eq!(strftime("100%", &w), "100%");
    }

    #[test]
    fn a_uuid_is_v4_shaped() {
        let u = uuid_v4();
        assert_eq!(u.len(), 36);
        assert_eq!(&u[14..15], "4");
        assert!(matches!(&u[19..20], "8" | "9" | "a" | "b"), "{u}");
        assert_ne!(u, uuid_v4());
    }

    // --- SN-4 ------------------------------------------------------------

    const ESPANSO: &str = r#"
matches:
  - trigger: ":sig"
    replace: "Ada Lovelace\n{{date}}"
  - triggers: [":br", ":brb"]
    replace: "be right back"
    word: false
  - trigger: ":addr"
    label: "Home address"
    replace: |-
      12 Acacia Avenue
      {{form1.name}}
  - trigger: ":cur"
    replace: "before $|$ after"
  - trigger: "x"
    replace: "too short"
  - trigger: ":noop"
"#;

    #[test]
    fn the_espanso_fixture_imports_with_the_expected_mapping() {
        let (snips, report) = import_espanso(ESPANSO, 7).unwrap();
        let by = |t: &str| snips.iter().find(|s| s.trigger == t).cloned().unwrap();

        assert_eq!(report.imported, 5);
        // `x` is one character (SN-2) and `:noop` has no `replace`.
        assert_eq!(report.skipped, 2);

        assert_eq!(by(":sig").body, "Ada Lovelace\n{date}");
        assert_eq!(by(":sig").name, "sig");
        assert!(by(":sig").word_boundary);

        // Both spellings of one match become two snippets.
        assert_eq!(by(":br").body, "be right back");
        assert!(!by(":brb").word_boundary);

        assert_eq!(by(":addr").name, "Home address");
        assert!(by(":addr").body.contains("{{form1.name}}"));
        assert!(report
            .notes
            .iter()
            .any(|n| n.trigger == ":addr" && n.note.contains("no Flux equivalent")));

        assert_eq!(by(":cur").body, "before {cursor} after");
    }

    #[test]
    fn an_espanso_body_maps_the_variables_it_knows() {
        let (body, notes) = map_espanso_body("{{date}}/{{clipboard}}/{{uuid}}/{{weird}}");
        assert_eq!(body, "{date}/{clipboard}/{uuid}/{{weird}}");
        assert_eq!(notes.len(), 1);
    }

    #[test]
    fn export_round_trips_through_import() {
        let file = SnippetFile {
            version: SCHEMA_VERSION,
            snippets: vec![snip("a", ";sig"), snip("b", "")],
        };
        let json = serde_json::to_string_pretty(&file).unwrap();
        let (back, report) = import_any(&json, 0).unwrap();
        assert_eq!(back, file.snippets);
        assert_eq!(report.imported, 2);
    }

    #[test]
    fn a_file_that_is_not_yaml_or_json_is_an_error_not_a_panic() {
        assert!(import_any("\t\tnot: [a, file", 0).is_err());
    }

    // --- the store -------------------------------------------------------

    #[test]
    fn the_store_round_trips_through_an_atomic_write() {
        let dir = std::env::temp_dir().join(format!("flux-snip-{}", std::process::id()));
        let path = dir.join("snippets.json");
        let _ = std::fs::remove_dir_all(&dir);

        let file = SnippetFile {
            version: SCHEMA_VERSION,
            snippets: vec![snip("a", ";sig")],
        };
        save(&path, &file).unwrap();
        let (back, warning) = load(&path);
        assert_eq!(back, file);
        assert!(warning.is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_missing_file_is_an_empty_set_and_a_corrupt_one_keeps_a_bak() {
        let dir = std::env::temp_dir().join(format!("flux-snip-bad-{}", std::process::id()));
        let path = dir.join("snippets.json");
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(load(&path).0, SnippetFile::default());

        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(&path, b"{ not json").unwrap();
        let (file, warning) = load(&path);
        assert!(file.snippets.is_empty());
        assert!(warning.unwrap().contains("could not be read"));
        assert!(path.with_extension("json.bak").exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A fresh directory per test, so they can run in parallel without
    /// fighting over the same file — the shape `config.rs`'s tests use.
    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("flux-snip-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// SI-3's prefix, pinned from both sides: `usage.rs` will not accept a
    /// namespace that is not in its list, and the frontend builds the same
    /// string with `keyFor("snippet", id)`.
    #[test]
    fn a_snippet_launch_is_recorded_under_the_snip_namespace() {
        assert_eq!(usage_key("sn-1"), "snip:sn-1");
        let prefix = usage_key("x").split_once(':').unwrap().0.to_string() + ":";
        assert!(
            crate::usage::KNOWN_PREFIXES.contains(&prefix.as_str()),
            "usage.rs would rewrite {prefix} as an app key"
        );
    }

    // --- PA-40 -------------------------------------------------------------

    #[test]
    fn the_roaming_store_is_moved_once_and_left_behind() {
        let dir = temp_dir("migrate");
        let old = dir.join("roaming").join(SNIPPETS_FILE);
        let new = dir
            .join("local")
            .join("Flux")
            .join("store")
            .join(SNIPPETS_FILE);
        std::fs::create_dir_all(old.parent().unwrap()).unwrap();

        let mut file = SnippetFile::default();
        file.snippets.push(snip("a", ";sig"));
        std::fs::write(&old, serde_json::to_vec_pretty(&file).unwrap()).unwrap();

        assert!(migrate_from_roaming(&old, &new));
        // The snippets are at the new path, byte for byte.
        assert_eq!(load(&new).0.snippets.len(), 1);
        // The old file is still on disk, under a name nothing loads.
        assert!(!old.exists());
        assert!(old.with_extension("json.migrated").exists());

        // One-shot: a second run finds the new path present and does nothing,
        // even if something recreates the old one.
        std::fs::write(&old, b"{}").unwrap();
        assert!(!migrate_from_roaming(&old, &new));
        assert_eq!(load(&new).0.snippets.len(), 1);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn nothing_to_migrate_is_not_a_migration() {
        let dir = temp_dir("migrate-none");
        let old = dir.join("snippets.json");
        let new = dir.join("store").join("snippets.json");
        assert!(!migrate_from_roaming(&old, &new));
        assert!(!new.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// PA-40's ceiling, refused rather than trimmed: an over-size store leaves
    /// what was on disk exactly as it was.
    #[test]
    fn a_store_over_five_megabytes_is_refused_and_the_old_file_survives() {
        let dir = temp_dir("cap");
        let path = dir.join("store").join(SNIPPETS_FILE);

        let mut small = SnippetFile::default();
        small.snippets.push(snip("keep", ";keep"));
        save(&path, &small).unwrap();

        let mut huge = SnippetFile::default();
        let mut big = snip("big", ";big");
        big.body = "x".repeat(MAX_STORE_BYTES + 1);
        huge.snippets.push(big);

        match save(&path, &huge) {
            Err(SaveError::TooLarge { bytes, cap }) => {
                assert!(bytes > cap);
                assert_eq!(cap, MAX_STORE_BYTES);
                // The sentence the user sees names both numbers.
                let said = SaveError::TooLarge { bytes, cap }.to_string();
                assert!(said.contains("5 MB"), "{said}");
            }
            other => panic!("expected TooLarge, got {other:?}"),
        }

        // Untouched: the refusal happened before the write.
        assert_eq!(load(&path).0.snippets[0].id, "keep");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The refusal used to poison the session: the oversize snippet stayed in
    /// the in-memory store, so every later save re-serialised it and failed
    /// too, and nothing the user did from the editor could get them out.
    #[test]
    fn a_refused_save_leaves_the_store_and_the_file_as_they_were() {
        let dir = temp_dir("rollback");
        let path = dir.join("store").join(SNIPPETS_FILE);

        let mut store = SnippetFile::default();
        store.snippets.push(snip("keep", ";keep"));
        save(&path, &store).unwrap();

        // An upsert PA-40 will not have.
        let refused = commit(
            &mut store,
            |f| {
                let mut big = snip("big", ";big");
                big.body = "x".repeat(MAX_STORE_BYTES + 1);
                f.snippets.push(big);
                Ok(())
            },
            |f| save(&path, f),
        );
        assert!(refused.is_err(), "an over-cap save must be refused");

        // The store is what it was, in memory and on disk.
        assert_eq!(store.snippets.len(), 1);
        assert_eq!(store.snippets[0].id, "keep");
        assert_eq!(load(&path).0.snippets.len(), 1);
        assert_eq!(load(&path).0.snippets[0].id, "keep");

        // And the next ordinary save goes through, which is the part that was
        // broken: the store is not poisoned.
        commit(
            &mut store,
            |f| {
                f.snippets.push(snip("small", ";small"));
                Ok(())
            },
            |f| save(&path, f),
        )
        .unwrap();
        assert_eq!(store.snippets.len(), 2);
        let on_disk = load(&path).0;
        assert_eq!(on_disk.snippets.len(), 2);
        assert_eq!(on_disk.snippets[1].id, "small");

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A JSON export is not a trusted file: duplicate ids shadow each other in
    /// the store, and a trigger that no longer validates is cleared.
    #[test]
    fn a_hand_edited_export_imports_with_fresh_ids_and_valid_triggers() {
        let text = r#"{"version":1,"snippets":[
            {"id":"dup","trigger":";a","name":"first","body":"1","caseSensitive":false,
             "wordBoundary":true,"enabled":true,"createdMs":0,"lastUsedMs":0,"useCount":0},
            {"id":"dup","trigger":";b","name":"second","body":"2","caseSensitive":false,
             "wordBoundary":true,"enabled":true,"createdMs":0,"lastUsedMs":0,"useCount":0}
        ]}"#;
        let (snippets, report) = import_any(text, 0).unwrap();
        assert_eq!(snippets.len(), 2);
        assert_eq!(report.imported, 2);
        assert_ne!(
            snippets[0].id, snippets[1].id,
            "the second id must not shadow the first"
        );
        // Both are still reachable by their own trigger.
        assert_eq!(snippets[0].trigger, ";a");
        assert_eq!(snippets[1].trigger, ";b");
    }

    /// Two thousand snippets are not a limit. §3.4's number paginates the
    /// editor; the store takes them.
    #[test]
    fn more_than_two_thousand_snippets_save_fine() {
        let dir = temp_dir("many");
        let path = dir.join("store").join(SNIPPETS_FILE);
        let mut file = SnippetFile::default();
        for i in 0..2_500 {
            file.snippets.push(snip(&format!("s{i}"), ""));
        }
        save(&path, &file).unwrap();
        assert_eq!(load(&path).0.snippets.len(), 2_500);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// §3.4 and the deviation note on `sanitize`: a cleared trigger is a thing
    /// that happened to the user's data, so it reaches the strip.
    #[test]
    fn a_cleared_trigger_raises_a_strip_on_load() {
        let dir = temp_dir("cleared-strip");
        let path = dir.join("store").join(SNIPPETS_FILE);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(
            &path,
            br#"{"version":1,"snippets":[
                 {"id":"a","trigger":"x","name":"n","body":"b"},
                 {"id":"b","trigger":"","name":"m","body":"c"}]}"#,
        )
        .unwrap();

        let (file, warning) = load(&path);
        assert_eq!(file.snippets.len(), 2);
        let warning = warning.expect("a cleared trigger must be reported");
        assert!(warning.contains("One snippet"), "{warning}");
        // The empty trigger on the second snippet is the ordinary
        // overlay-only case and is not counted as a clearing.
        assert!(!warning.contains('2'), "{warning}");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_hand_edited_illegal_trigger_is_dropped_rather_than_failing_the_load() {
        let file: SnippetFile = serde_json::from_str(
            r#"{"version":1,"snippets":[{"id":"a","trigger":"x","name":"n","body":"b"}]}"#,
        )
        .unwrap();
        let (cleaned, dropped) = sanitize(file);
        assert_eq!(cleaned.snippets[0].trigger, "");
        // And it is *counted*, which is what the strip is raised from.
        assert_eq!(dropped, 1);
        // `#[serde(default)]` on the two flags is what the spec's model asks
        // for, and a file written before they existed must load with them on.
        assert!(cleaned.snippets[0].word_boundary);
        assert!(cleaned.snippets[0].enabled);
    }

    #[test]
    fn a_snippet_with_no_name_lists_under_its_trigger() {
        let mut s = snip("a", ";sig");
        s.name = "  ".into();
        assert_eq!(s.display_name(), ";sig");
    }
}
