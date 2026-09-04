//! Diagnostics: the log file, its redaction, and the panic hook (PA-46, PA-47,
//! PA-48).
//!
//! Before this module, all 34 `eprintln!` calls in the crate wrote to a handle
//! that goes nowhere: `main.rs` sets `windows_subsystem = "windows"` in release,
//! so the process has no console and every carefully worded diagnostic existed
//! only for developers running `cargo run`. Everything here exists to turn those
//! lines into something a user can send us and something we can read.
//!
//! The subscriber is hand-written rather than `tracing_subscriber::fmt`'s JSON
//! layer plus `tracing-appender`, for two reasons that are requirements rather
//! than taste. PA-47 wants redaction *at the formatting layer*, so a forgotten
//! call site cannot leak a username — that has to be a layer we own. And PA-46
//! wants rotation by day **and** by size with a five-file cap, which
//! `tracing-appender` does not do: it rotates on time only and its
//! `max_log_files` prunes per day, not per file.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use tracing::field::{Field, Visit};
use tracing::{Event, Level, Subscriber};
use tracing_subscriber::layer::{Context, Layer};
use tracing_subscriber::prelude::*;
use tracing_subscriber::reload;

/// PA-46: 5 files retained, 5 MB each, oldest deleted.
const MAX_BYTES: u64 = 5 * 1024 * 1024;
const MAX_FILES: usize = 5;

/// PA-48: 10 crash files retained.
const MAX_CRASH_FILES: usize = 10;

/// How many log lines `copy_diagnostics` quotes back (PA-51).
pub const DIAGNOSTIC_LOG_LINES: usize = 200;

/// The handle that makes the Settings log-level toggle take effect without a
/// restart (PA-46). `None` until `init` has run, and `None` forever if the
/// subscriber could not be installed — a log level nobody can change is a far
/// smaller problem than a launcher that will not start.
static RELOAD: OnceLock<
    reload::Handle<tracing_subscriber::EnvFilter, tracing_subscriber::Registry>,
> = OnceLock::new();

/// Where the writer lives once `init` has opened it, so `log_path` and
/// `log_bytes` can answer Settings without re-deriving the location.
static SINK: OnceLock<Mutex<Rotating>> = OnceLock::new();

// ---------------------------------------------------------------------------
// Locations
// ---------------------------------------------------------------------------

/// `%LocalAppData%\Flux` — the local root from §6.2.
///
/// Not taken from Tauri's `path()` resolver, because the panic hook and the
/// subscriber both have to work before (and after) an `AppHandle` exists.
pub fn local_root() -> Option<PathBuf> {
    dirs::data_local_dir().map(|d| d.join("Flux"))
}

pub fn log_dir() -> Option<PathBuf> {
    local_root().map(|d| d.join("logs"))
}

pub fn crash_dir() -> Option<PathBuf> {
    local_root().map(|d| d.join("crashes"))
}

// ---------------------------------------------------------------------------
// Dates, without a calendar crate
// ---------------------------------------------------------------------------

/// Civil date from a Unix day number (Howard Hinnant's `civil_from_days`).
///
/// Twenty lines against a dependency: `chrono` and `time` both pull a tree we
/// would then have to justify to PA-61's new-dependency bar, for one date stamp
/// in a filename and one in each log line.
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

pub fn unix_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// `YYYY-MM-DD`, the day part of a log filename.
pub fn day_stamp(unix_secs: i64) -> String {
    let (y, m, d) = civil_from_days(unix_secs.div_euclid(86_400));
    format!("{y:04}-{m:02}-{d:02}")
}

/// `YYYY-MM-DDTHH:MM:SS.mmmZ`, the `ts` of a log line.
pub fn rfc3339(unix_millis: u64) -> String {
    let secs = (unix_millis / 1000) as i64;
    let ms = unix_millis % 1000;
    let (y, mo, d) = civil_from_days(secs.div_euclid(86_400));
    let tod = secs.rem_euclid(86_400);
    format!(
        "{y:04}-{mo:02}-{d:02}T{:02}:{:02}:{:02}.{ms:03}Z",
        tod / 3600,
        (tod % 3600) / 60,
        tod % 60
    )
}

// ---------------------------------------------------------------------------
// Redaction (PA-47)
// ---------------------------------------------------------------------------

/// The user's profile directory, lowercased, or `None` when it cannot be found.
///
/// Cached: this runs on every field of every log line, and `dirs::home_dir`
/// is a shell API call.
fn profile_dir() -> Option<&'static str> {
    static PROFILE: OnceLock<Option<String>> = OnceLock::new();
    PROFILE
        .get_or_init(|| {
            dirs::home_dir().map(|d| d.to_string_lossy().trim_end_matches('\\').to_lowercase())
        })
        .as_deref()
}

/// True for a character that can be inside an unquoted Windows path.
fn path_char(c: char) -> bool {
    !matches!(c, '"' | '\'' | '<' | '>' | '|' | '\n' | '\r' | '\t')
}

/// Applies PA-47 to one string, at one level.
///
/// Two rules, in order.
///
/// 1. **The profile directory becomes `%USERPROFILE%`, at every level.** This is
///    the rule that makes a forgotten call site safe: the username is gone
///    before anybody decides whether the path was interesting.
/// 2. **At `INFO` and above, a path is reduced to its extension.** PA-47 words
///    this as "its basename plus an extension", and its own acceptance test
///    asserts that `C:\Users\alice\Documents\tax.pdf` logged at INFO contains
///    neither `alice` *nor `tax`* — so the stem cannot survive either, and what
///    is left of "basename plus extension" is the extension. The acceptance test
///    is the enforceable half of that requirement, so it is the half implemented;
///    see the concern noted in the commit.
pub fn redact(input: &str, level: Level) -> String {
    let scrubbed = scrub_profile(input);
    // `tracing` orders its levels by verbosity, not by severity: `TRACE` is the
    // greatest and `ERROR` the least, so "DEBUG and below" reads as `>=` here.
    if level >= Level::DEBUG {
        return scrubbed;
    }
    shorten_paths(&scrubbed)
}

/// Rule 1. Case-insensitive, because a path can reach a log line having been
/// round-tripped through APIs that disagree about drive-letter case.
fn scrub_profile(input: &str) -> String {
    let Some(profile) = profile_dir() else {
        return input.to_string();
    };
    if profile.is_empty() {
        return input.to_string();
    }
    let haystack = input.to_lowercase();
    let mut out = String::with_capacity(input.len());
    let mut at = 0;
    while let Some(hit) = haystack[at..].find(profile) {
        let start = at + hit;
        out.push_str(&input[at..start]);
        out.push_str("%USERPROFILE%");
        at = start + profile.len();
    }
    out.push_str(&input[at..]);
    out
}

/// Rule 2. Finds every run that looks like a path — a drive letter, a UNC
/// prefix, or the `%USERPROFILE%` rule 1 just wrote — and replaces it.
fn shorten_paths(input: &str) -> String {
    let bytes: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < bytes.len() {
        let Some(len) = path_start_len(&bytes[i..]) else {
            out.push(bytes[i]);
            i += 1;
            continue;
        };
        // Greedy first, because a Windows path can contain spaces and
        // `C:\Program Files\…` is the commonest path there is.
        let mut end = i + len;
        while end < bytes.len() && path_char(bytes[end]) {
            end += 1;
        }
        // Then give back the prose the greed swallowed. A path's *last* segment
        // is the only one that can be followed by a sentence, so the cut is at
        // the first whitespace after the last separator — which leaves
        // `C:\Program Files\a.exe` whole and hands ` retrying` back to the
        // sentence in `read D:\logs\a.txt. retrying`.
        let last_sep = bytes[i..end]
            .iter()
            .rposition(|c| *c == '\\' || *c == '/')
            .map(|p| i + p + 1)
            .unwrap_or(i + len);
        if let Some(space) = bytes[last_sep..end].iter().position(|c| c.is_whitespace()) {
            end = last_sep + space;
        }
        // Trailing punctuation is sentence, not path.
        let mut keep = end;
        while keep > last_sep && matches!(bytes[keep - 1], '.' | ',' | ';' | ':' | ')') {
            keep -= 1;
        }
        let run: String = bytes[i..keep].iter().collect();
        out.push_str(&extension_only(&run));
        i = keep;
    }
    out
}

/// How long a path-looking prefix is at `s`, or `None`.
fn path_start_len(s: &[char]) -> Option<usize> {
    if s.len() >= 13 && s[..13].iter().collect::<String>() == "%USERPROFILE%" {
        return Some(13);
    }
    if s.len() >= 3 && s[0].is_ascii_alphabetic() && s[1] == ':' && (s[2] == '\\' || s[2] == '/') {
        return Some(3);
    }
    if s.len() >= 2 && s[0] == '\\' && s[1] == '\\' {
        return Some(2);
    }
    None
}

/// What survives of a path at INFO: the extension, or `<path>` when there is
/// none. Never the stem, never a directory name.
fn extension_only(path: &str) -> String {
    let last = path.rsplit(['\\', '/']).next().unwrap_or(path);
    match last.rsplit_once('.') {
        // A leading dot is the whole name, not an extension (`.gitignore`).
        Some((stem, ext)) if !stem.is_empty() && !ext.is_empty() && ext.len() <= 16 => {
            format!("<path>.{}", ext.to_lowercase())
        }
        _ => "<path>".to_string(),
    }
}

// ---------------------------------------------------------------------------
// The rotating writer (PA-46)
// ---------------------------------------------------------------------------

/// A day-and-size rolling file set under one directory.
///
/// Named `flux-YYYY-MM-DD.jsonl`, and `flux-YYYY-MM-DD.<n>.jsonl` when a day
/// needs more than one file. Rotation is checked before each write rather than
/// after, so a line is never split across two files.
pub struct Rotating {
    dir: PathBuf,
    prefix: String,
    max_bytes: u64,
    max_files: usize,
    day: String,
    part: u32,
    written: u64,
    file: Option<fs::File>,
}

impl Rotating {
    pub fn new(dir: PathBuf, prefix: &str, max_bytes: u64, max_files: usize) -> Self {
        Self {
            dir,
            prefix: prefix.to_string(),
            max_bytes,
            max_files,
            day: String::new(),
            part: 0,
            written: 0,
            file: None,
        }
    }

    fn name(&self, day: &str, part: u32) -> String {
        if part == 0 {
            format!("{}-{day}.jsonl", self.prefix)
        } else {
            format!("{}-{day}.{part}.jsonl", self.prefix)
        }
    }

    pub fn current_path(&self) -> PathBuf {
        self.dir.join(self.name(&self.day, self.part))
    }

    /// Opens the file for `day`, picking up where an earlier run of the same day
    /// left off rather than truncating it.
    fn open(&mut self, day: &str) -> std::io::Result<()> {
        fs::create_dir_all(&self.dir)?;
        if self.day != day {
            self.day = day.to_string();
            self.part = 0;
        }
        // Skip past parts already at the ceiling, so a restart mid-day does not
        // reopen a full file and immediately roll.
        loop {
            let path = self.dir.join(self.name(day, self.part));
            let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
            if size < self.max_bytes || self.part == u32::MAX {
                let file = fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(&path)?;
                self.written = size;
                self.file = Some(file);
                break;
            }
            self.part += 1;
        }
        self.prune();
        Ok(())
    }

    /// Keeps the newest `max_files`, by name — which sorts chronologically for
    /// the same day and lexicographically across days, both of which are the
    /// order we want.
    fn prune(&self) {
        let Ok(entries) = fs::read_dir(&self.dir) else {
            return;
        };
        let mut ours: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.starts_with(&self.prefix) && n.ends_with(".jsonl"))
            })
            .collect();
        if ours.len() <= self.max_files {
            return;
        }
        ours.sort();
        let doomed = ours.len() - self.max_files;
        for path in ours.into_iter().take(doomed) {
            let _ = fs::remove_file(path);
        }
    }

    /// Appends one already-formatted line. Failures are swallowed: PA-46 says a
    /// log that cannot be written must not take the app with it.
    pub fn write_line(&mut self, line: &str, now_secs: i64) {
        let day = day_stamp(now_secs);
        if self.file.is_none() || self.day != day {
            if self.open(&day).is_err() {
                return;
            }
        } else if self.written + line.len() as u64 + 1 > self.max_bytes {
            self.part = self.part.saturating_add(1);
            self.file = None;
            let path = self.dir.join(self.name(&day, self.part));
            let Ok(file) = fs::OpenOptions::new().create(true).append(true).open(&path) else {
                return;
            };
            self.written = 0;
            self.file = Some(file);
            self.prune();
        }
        let Some(file) = self.file.as_mut() else {
            return;
        };
        if writeln!(file, "{line}").is_ok() {
            self.written += line.len() as u64 + 1;
        }
    }
}

// ---------------------------------------------------------------------------
// The layer
// ---------------------------------------------------------------------------

/// Collects a `tracing` event's fields into a JSON object, redacting each string
/// as it lands (PA-47).
struct JsonVisitor {
    level: Level,
    map: serde_json::Map<String, serde_json::Value>,
}

impl Visit for JsonVisitor {
    fn record_str(&mut self, field: &Field, value: &str) {
        self.map
            .insert(field.name().to_string(), redact(value, self.level).into());
    }

    fn record_i64(&mut self, field: &Field, value: i64) {
        self.map.insert(field.name().to_string(), value.into());
    }

    fn record_u64(&mut self, field: &Field, value: u64) {
        self.map.insert(field.name().to_string(), value.into());
    }

    fn record_bool(&mut self, field: &Field, value: bool) {
        self.map.insert(field.name().to_string(), value.into());
    }

    fn record_debug(&mut self, field: &Field, value: &dyn std::fmt::Debug) {
        // Everything that is not one of the primitives above — including the
        // `message` field of every `info!("…")` — arrives here.
        let rendered = format!("{value:?}");
        self.map.insert(
            field.name().to_string(),
            redact(&rendered, self.level).into(),
        );
    }
}

struct FileLayer;

impl<S: Subscriber> Layer<S> for FileLayer {
    fn on_event(&self, event: &Event<'_>, _ctx: Context<'_, S>) {
        let meta = event.metadata();
        let level = *meta.level();
        let mut visitor = JsonVisitor {
            level,
            map: serde_json::Map::new(),
        };
        event.record(&mut visitor);

        let millis = unix_millis();
        let mut line = serde_json::Map::new();
        line.insert("ts".into(), rfc3339(millis).into());
        line.insert("level".into(), level.as_str().into());
        line.insert("target".into(), meta.target().into());
        for (k, v) in visitor.map {
            line.insert(k, v);
        }
        let rendered = serde_json::Value::Object(line).to_string();

        if let Some(sink) = SINK.get() {
            let mut sink = sink.lock().unwrap_or_else(|e| e.into_inner());
            sink.write_line(&rendered, (millis / 1000) as i64);
        }
    }
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

/// Installs the subscriber and the panic hook. Called as the first statement of
/// `run()`.
///
/// Every failure path here ends with the app running: PA-46's "a failure to open
/// the log file is not fatal" is the rule, and it is the rule because the thing
/// being logged might be the reason the disk is unwritable.
pub fn init() {
    if let Some(dir) = log_dir() {
        let _ = SINK.set(Mutex::new(Rotating::new(dir, "flux", MAX_BYTES, MAX_FILES)));
    }

    // PA-46: default INFO, overridable by `FLUX_LOG` and, at runtime, by the
    // Settings toggle through `RELOAD`.
    let filter = tracing_subscriber::EnvFilter::try_from_env("FLUX_LOG")
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info"));
    let (filter, handle) = reload::Layer::new(filter);
    if tracing_subscriber::registry()
        .with(filter)
        .with(FileLayer)
        .try_init()
        .is_ok()
    {
        let _ = RELOAD.set(handle);
    }

    install_panic_hook();
}

/// PA-46's live level change. `"debug"`, `"trace"`, `"info"`, or any
/// `EnvFilter` directive.
pub fn set_level(directive: &str) -> Result<(), String> {
    let filter = tracing_subscriber::EnvFilter::try_new(directive)
        .map_err(|e| format!("{directive} is not a log filter: {e}"))?;
    RELOAD
        .get()
        .ok_or_else(|| "logging is not running".to_string())?
        .reload(filter)
        .map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// The panic hook (PA-48)
// ---------------------------------------------------------------------------

/// Writes the panic to the log at ERROR and to a crash file, then runs the
/// default hook.
///
/// The hook allocates — a backtrace cannot be captured without allocating — but
/// it does no IPC and touches no Tauri state, so a panic on the main thread
/// cannot deadlock against a window it is in the middle of destroying.
fn install_panic_hook() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let message = panic_message(info);
        let location = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "unknown".into());
        let thread = std::thread::current()
            .name()
            .unwrap_or("unnamed")
            .to_string();
        let backtrace = std::backtrace::Backtrace::force_capture().to_string();

        tracing::error!(
            panic = %message,
            location = %location,
            thread = %thread,
            "flux panicked"
        );
        write_crash_file(&message, &location, &thread, &backtrace);
        previous(info);
    }));
}

fn panic_message(info: &std::panic::PanicHookInfo<'_>) -> String {
    if let Some(s) = info.payload().downcast_ref::<&str>() {
        (*s).to_string()
    } else if let Some(s) = info.payload().downcast_ref::<String>() {
        s.clone()
    } else {
        "non-string panic payload".to_string()
    }
}

fn write_crash_file(message: &str, location: &str, thread: &str, backtrace: &str) {
    let Some(dir) = crash_dir() else { return };
    if fs::create_dir_all(&dir).is_err() {
        return;
    }
    let body = serde_json::json!({
        "ts": rfc3339(unix_millis()),
        "version": env!("CARGO_PKG_VERSION"),
        "message": redact(message, Level::ERROR),
        "location": location,
        "thread": thread,
        "backtrace": scrub_profile(backtrace),
    });
    let path = dir.join(format!("crash-{}.json", unix_millis()));
    let _ = fs::write(path, body.to_string());
    prune_crashes(&dir);
}

fn prune_crashes(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with("crash-") && n.ends_with(".json"))
        })
        .collect();
    if files.len() <= MAX_CRASH_FILES {
        return;
    }
    // `crash-<unix-ms>.json` is fixed-width for the next 250 years, so a
    // lexicographic sort is a chronological one.
    files.sort();
    let doomed = files.len() - MAX_CRASH_FILES;
    for path in files.into_iter().take(doomed) {
        let _ = fs::remove_file(path);
    }
}

// ---------------------------------------------------------------------------
// Readers, for Settings and the diagnostics bundle
// ---------------------------------------------------------------------------

/// The log file currently being appended to, if logging came up.
pub fn current_log_path() -> Option<PathBuf> {
    let sink = SINK.get()?;
    let sink = sink.lock().unwrap_or_else(|e| e.into_inner());
    // Before the first line there is no open file and no day; report where the
    // first line would go rather than a path with an empty date in it.
    if sink.file.is_none() {
        let day = day_stamp((unix_millis() / 1000) as i64);
        return Some(sink.dir.join(sink.name(&day, 0)));
    }
    Some(sink.current_path())
}

/// Total bytes across every retained log file. PA-31 shows this in Settings.
pub fn log_bytes() -> u64 {
    let Some(dir) = log_dir() else { return 0 };
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    entries
        .flatten()
        .filter(|e| {
            e.file_name()
                .to_str()
                .is_some_and(|n| n.starts_with("flux-") && n.ends_with(".jsonl"))
        })
        .filter_map(|e| e.metadata().ok())
        .map(|m| m.len())
        .sum()
}

/// The last `n` lines of the current log, for PA-51's copy block.
///
/// Already redacted: these were redacted on the way *in*, which is the whole
/// point of doing it at the layer. Nothing here re-redacts, because a second
/// pass would be a second implementation to keep in step.
pub fn tail(n: usize) -> Vec<String> {
    let Some(path) = current_log_path() else {
        return Vec::new();
    };
    let Ok(text) = fs::read_to_string(&path) else {
        return Vec::new();
    };
    let lines: Vec<&str> = text.lines().collect();
    lines
        .iter()
        .skip(lines.len().saturating_sub(n))
        .map(|s| s.to_string())
        .collect()
}

/// Crash files written in the last `days`, newest first — PA-50's "tell the user
/// once" needs the newest, PA-51's bundle needs the set.
pub fn recent_crashes(days: u64) -> Vec<PathBuf> {
    let Some(dir) = crash_dir() else {
        return Vec::new();
    };
    let Ok(entries) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    let cutoff = unix_millis().saturating_sub(days * 86_400_000);
    let mut files: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| crash_millis(p).is_some_and(|ms| ms >= cutoff))
        .collect();
    files.sort_by_key(|p| std::cmp::Reverse(crash_millis(p).unwrap_or(0)));
    files
}

fn crash_millis(path: &Path) -> Option<u64> {
    path.file_name()
        .and_then(|n| n.to_str())?
        .strip_prefix("crash-")?
        .strip_suffix(".json")?
        .parse()
        .ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("flux-diag-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("temp dir");
        dir
    }

    // -- dates -------------------------------------------------------------

    #[test]
    fn day_stamp_matches_known_dates() {
        assert_eq!(day_stamp(0), "1970-01-01");
        // 2026-09-04T00:00:00Z
        assert_eq!(day_stamp(1_788_480_000), "2026-09-04");
    }

    #[test]
    fn rfc3339_carries_milliseconds() {
        assert_eq!(rfc3339(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(rfc3339(1_788_480_000_123), "2026-09-04T00:00:00.123Z");
    }

    // -- redaction (PA-47) -------------------------------------------------

    /// The extension survives, the stem does not, and neither does anything
    /// above it. This is PA-47's own acceptance, spelled as a test.
    #[test]
    fn info_level_paths_keep_only_the_extension() {
        let line = redact(r"opening C:\Users\alice\Documents\tax.pdf now", Level::INFO);
        assert!(!line.contains("alice"), "{line}");
        assert!(!line.contains("tax"), "{line}");
        assert!(!line.contains("Documents"), "{line}");
        assert!(line.contains("<path>.pdf"), "{line}");
        assert!(line.starts_with("opening "), "{line}");
        assert!(line.ends_with(" now"), "{line}");
    }

    #[test]
    fn debug_level_keeps_the_path_but_never_the_username() {
        // `scrub_profile` keys on the *running* user's home directory, so the
        // literal from the spec is exercised by driving the same rule over a
        // path built from this machine's profile.
        let home = dirs::home_dir().expect("a home directory");
        let path = home.join("Documents").join("tax.pdf");
        let line = redact(&format!("opening {}", path.display()), Level::DEBUG);
        assert!(line.contains("%USERPROFILE%"), "{line}");
        assert!(line.contains("tax.pdf"), "{line}");
        let user = home
            .file_name()
            .and_then(|n| n.to_str())
            .expect("a profile name");
        assert!(!line.contains(user), "{line}");
    }

    #[test]
    fn the_profile_directory_is_scrubbed_at_every_level() {
        let home = dirs::home_dir().expect("a home directory");
        let user = home
            .file_name()
            .and_then(|n| n.to_str())
            .expect("a profile name")
            .to_string();
        for level in [
            Level::ERROR,
            Level::WARN,
            Level::INFO,
            Level::DEBUG,
            Level::TRACE,
        ] {
            let line = redact(&format!("{}\\x.txt", home.display()), level);
            assert!(!line.contains(&user), "{level}: {line}");
        }
    }

    /// A drive letter in the middle of a sentence must not swallow the rest of
    /// the sentence, and a full stop is punctuation rather than an extension.
    #[test]
    fn redaction_leaves_prose_alone() {
        assert_eq!(
            redact("no paths here at all", Level::INFO),
            "no paths here at all"
        );
        let line = redact(r"failed to read D:\logs\a.txt. retrying", Level::INFO);
        assert_eq!(line, "failed to read <path>.txt. retrying");
    }

    /// A path with a space in it is one path, not a path and a word — which is
    /// the whole reason the run is taken greedily and then given back.
    #[test]
    fn a_path_with_spaces_is_swallowed_whole() {
        assert_eq!(
            redact(r"launching C:\Program Files\Flux\flux.exe now", Level::INFO),
            "launching <path>.exe now"
        );
    }

    #[test]
    fn an_extensionless_path_becomes_a_bare_marker() {
        assert_eq!(redact(r"in C:\Windows\System32", Level::INFO), "in <path>");
    }

    // -- rotation (PA-46) --------------------------------------------------

    #[test]
    fn writing_past_the_ceiling_rolls_the_file() {
        let dir = temp_dir("roll");
        // 200-byte files so the test writes bytes rather than megabytes; the
        // rule under test is the comparison, not the constant.
        let mut sink = Rotating::new(dir.clone(), "flux", 200, MAX_FILES);
        let line = "x".repeat(99);
        for _ in 0..6 {
            sink.write_line(&line, 0);
        }
        let files: Vec<_> = fs::read_dir(&dir).unwrap().flatten().collect();
        assert_eq!(files.len(), 3, "100 bytes a line into a 200-byte ceiling");
        assert!(dir.join("flux-1970-01-01.jsonl").exists());
        assert!(dir.join("flux-1970-01-01.1.jsonl").exists());
        assert!(dir.join("flux-1970-01-01.2.jsonl").exists());
    }

    #[test]
    fn no_more_than_five_files_survive() {
        let dir = temp_dir("prune");
        let mut sink = Rotating::new(dir.clone(), "flux", 100, MAX_FILES);
        for _ in 0..40 {
            sink.write_line(&"y".repeat(99), 0);
        }
        let files: Vec<_> = fs::read_dir(&dir).unwrap().flatten().collect();
        assert_eq!(files.len(), MAX_FILES);
    }

    /// A new day opens a new file rather than appending to yesterday's, and the
    /// part counter restarts.
    #[test]
    fn a_new_day_opens_a_new_file() {
        let dir = temp_dir("day");
        let mut sink = Rotating::new(dir.clone(), "flux", MAX_BYTES, MAX_FILES);
        sink.write_line("one", 0);
        sink.write_line("two", 86_400);
        assert!(dir.join("flux-1970-01-01.jsonl").exists());
        assert!(dir.join("flux-1970-01-02.jsonl").exists());
    }

    /// Reopening the same day appends rather than truncating: a restart must not
    /// cost the user the lines that explain why it restarted.
    #[test]
    fn reopening_a_day_appends() {
        let dir = temp_dir("append");
        let mut first = Rotating::new(dir.clone(), "flux", MAX_BYTES, MAX_FILES);
        first.write_line("one", 0);
        drop(first);
        let mut second = Rotating::new(dir.clone(), "flux", MAX_BYTES, MAX_FILES);
        second.write_line("two", 0);
        let text = fs::read_to_string(dir.join("flux-1970-01-01.jsonl")).unwrap();
        assert_eq!(text, "one\ntwo\n");
    }
}
