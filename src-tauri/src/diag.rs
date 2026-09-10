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
//!
//! **The durability trade.** The sink is a `BufWriter`, so an `INFO` or `DEBUG`
//! line is not on the disk the instant it is written. That is deliberate: the
//! alternative is one unbuffered `WriteFile` per line while holding the
//! process-global sink mutex, on whatever thread happened to log — which at
//! `DEBUG` or `TRACE` includes the message pump, where a syscall per line is a
//! stutter the user can see. What buffering can lose is the tail of the log at a
//! hard kill, and the two cases that matter are both covered: `WARN` and `ERROR`
//! flush immediately, and a panic is written to its own crash file by the hook
//! in this module before the process goes. So the lines that explain a failure
//! are on the disk; the lines that describe a working session are the ones that
//! can be a few hundred microseconds behind.

use std::borrow::Cow;
use std::fs;
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use crate::snippets::civil_from_days;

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
//
// The era arithmetic itself lives in `snippets::civil_from_days`, which needed
// the same table for `%Y`/`%m`/`%d` and is the one copy in the crate.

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

/// The user's profile directory as Windows spells it, or `None` when it cannot
/// be found.
///
/// Kept in its original case rather than lowercased: the search below folds
/// case as it compares, and a lowercased copy would be a different length from
/// the input it is meant to address (see `scrub_profile`).
///
/// Cached: this runs on every field of every log line, and `dirs::home_dir`
/// is a shell API call.
fn profile_dir() -> Option<&'static str> {
    static PROFILE: OnceLock<Option<String>> = OnceLock::new();
    PROFILE
        .get_or_init(|| {
            dirs::home_dir().map(|d| d.to_string_lossy().trim_end_matches('\\').to_string())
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
        return scrubbed.into_owned();
    }
    shorten_paths(&scrubbed)
}

/// Rule 1. ASCII case-insensitive, because a path can reach a log line having
/// been round-tripped through APIs that disagree about drive-letter case.
///
/// The comparison runs over the *original* bytes, folding case as it goes,
/// rather than over a lowercased copy. `str::to_lowercase` is not
/// length-preserving — U+1E9E (`ẞ`) shrinks by a byte, U+0130 (`İ`) grows by
/// one — so an offset found in a lowercased haystack does not address the same
/// character in the input. Slicing the input with those offsets panics on a
/// char boundary (which, inside the panic hook, means an abort with no crash
/// file) or, when the drift runs the other way, copies out the bytes of the
/// very username this function exists to remove. A Windows profile path only
/// ever needs ASCII folding, so ASCII folding is all this does.
///
/// `Cow` because the overwhelmingly common line contains no path at all, and
/// allocating a copy of every field of every log line to hand back the same
/// bytes is the kind of cost that argues for logging less.
fn scrub_profile(input: &str) -> Cow<'_, str> {
    let Some(profile) = profile_dir() else {
        return Cow::Borrowed(input);
    };
    if profile.is_empty() {
        return Cow::Borrowed(input);
    }
    let needle = profile.as_bytes();
    let hay = input.as_bytes();
    let Some(mut start) = find_ascii_ci(hay, needle, 0) else {
        return Cow::Borrowed(input);
    };
    let mut out = String::with_capacity(input.len());
    let mut at = 0;
    loop {
        out.push_str(&input[at..start]);
        out.push_str("%USERPROFILE%");
        at = start + needle.len();
        match find_ascii_ci(hay, needle, at) {
            Some(next) => start = next,
            None => break,
        }
    }
    out.push_str(&input[at..]);
    Cow::Owned(out)
}

/// The first byte offset at or after `from` where `needle` matches `hay`,
/// ignoring ASCII case.
///
/// The offsets it returns are always char boundaries of the original string:
/// `needle` comes from a `&str`, so its first byte is never a UTF-8
/// continuation byte, and ASCII folding cannot turn one into the other.
fn find_ascii_ci(hay: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if needle.is_empty() || hay.len() < needle.len() || from > hay.len() - needle.len() {
        return None;
    }
    (from..=hay.len() - needle.len())
        .find(|&i| hay[i..i + needle.len()].eq_ignore_ascii_case(needle))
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
    file: Option<BufWriter<fs::File>>,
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
                self.file = Some(BufWriter::new(file));
                break;
            }
            self.part += 1;
        }
        self.prune();
        Ok(())
    }

    /// The `(day, part)` a filename of ours encodes, or `None` for a file this
    /// set does not own.
    fn day_and_part<'a>(&self, name: &'a str) -> Option<(&'a str, u32)> {
        let rest = name
            .strip_prefix(&self.prefix)?
            .strip_prefix('-')?
            .strip_suffix(".jsonl")?;
        match rest.split_once('.') {
            Some((day, part)) => Some((day, part.parse().ok()?)),
            None => Some((rest, 0)),
        }
    }

    /// Keeps the newest `max_files`, ordered by the `(day, part)` the filename
    /// encodes rather than by the filename itself.
    ///
    /// A name sort is not a chronological one past nine parts in a day: `.10`
    /// sorts before `.2`, and part 0 — which has no `.<n>` at all — sorts after
    /// every numbered part, because `flux-2026-09-04.jsonl` compares against
    /// `flux-2026-09-04.2.jsonl` at the `j` of `jsonl` versus the `2`. So on a
    /// busy day the oldest-first head of the list held the file currently being
    /// written, and pruning deleted it.
    fn prune(&self) {
        let Ok(entries) = fs::read_dir(&self.dir) else {
            return;
        };
        let mut ours: Vec<(String, u32, PathBuf)> = entries
            .flatten()
            .map(|e| e.path())
            .filter_map(|p| {
                let name = p.file_name().and_then(|n| n.to_str())?;
                let (day, part) = self.day_and_part(name)?;
                Some((day.to_string(), part, p.clone()))
            })
            .collect();
        if ours.len() <= self.max_files {
            return;
        }
        ours.sort_by(|a, b| (&a.0, a.1).cmp(&(&b.0, b.1)));
        let doomed = ours.len() - self.max_files;
        for (_, _, path) in ours.into_iter().take(doomed) {
            let _ = fs::remove_file(path);
        }
    }

    /// Appends one already-formatted line. Failures are swallowed: PA-46 says a
    /// log that cannot be written must not take the app with it.
    ///
    /// `flush` is the caller's severity, reduced to the only question this
    /// writer has about it: a line that explains a failure has to survive the
    /// process, and everything else can sit in the buffer.
    pub fn write_line(&mut self, line: &str, now_secs: i64, flush: bool) {
        let day = day_stamp(now_secs);
        if self.file.is_none() || self.day != day {
            if self.open(&day).is_err() {
                return;
            }
        } else if self.written + line.len() as u64 + 1 > self.max_bytes {
            self.part = self.part.saturating_add(1);
            // Dropping the `BufWriter` flushes it; the roll would otherwise
            // discard whatever the previous part had not written out yet.
            self.file = None;
            let path = self.dir.join(self.name(&day, self.part));
            let Ok(file) = fs::OpenOptions::new().create(true).append(true).open(&path) else {
                return;
            };
            self.written = 0;
            self.file = Some(BufWriter::new(file));
            self.prune();
        }
        let Some(file) = self.file.as_mut() else {
            return;
        };
        if writeln!(file, "{line}").is_ok() {
            self.written += line.len() as u64 + 1;
        }
        if flush {
            let _ = file.flush();
        }
    }
}

/// The last buffered lines of a clean shutdown. `SINK` is a static, so its
/// `Drop` never runs; `RunEvent::Exit` calls this instead. The unclean exit
/// is covered by `write_line`'s flush at `WARN` and above, and by the panic
/// hook's crash file.
pub fn flush() {
    if let Some(sink) = SINK.get() {
        let mut sink = sink.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(file) = sink.file.as_mut() {
            let _ = file.flush();
        }
    }
}

impl Drop for Rotating {
    /// Only the test-local instances are ever dropped; the shipping sink is
    /// flushed by `flush` from `RunEvent::Exit`.
    fn drop(&mut self) {
        if let Some(file) = self.file.as_mut() {
            let _ = file.flush();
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
            // `tracing` orders levels by verbosity, so `<= WARN` is `WARN` and
            // `ERROR` — the two that have to reach the disk before the process
            // does anything else it might not come back from.
            sink.write_line(&rendered, (millis / 1000) as i64, level <= Level::WARN);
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
        record_panic(info, crash_dir().as_deref());
        previous(info);
    }));
}

/// Everything the hook does before handing on: the ERROR line and the crash
/// file. Takes the directory so PA-48's own test can drive it against a
/// temporary one rather than against the developer's crash history.
///
/// The crash-file half runs once at a time and not at all on a re-entry. It
/// allocates, serialises, and walks a directory, which is a great deal of work
/// to be doing on the way out of a panic, and a panic raised inside it would
/// arrive back here through the same hook: at best that is one crash file per
/// stack frame, at worst it is the stack. The ERROR line above is outside the
/// guard because it is the record of the original panic and is what a re-entry
/// most needs to have left behind.
fn record_panic(info: &std::panic::PanicHookInfo<'_>, dir: Option<&Path>) {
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

    let _leaving = Leaving;
    tracing::error!(
        panic = %message,
        location = %location,
        thread = %thread,
        "flux panicked"
    );
    static IN_HOOK: AtomicBool = AtomicBool::new(false);
    if IN_HOOK.swap(true, Ordering::SeqCst) {
        return;
    }
    // Cleared on the way out however that happens, so one panic inside the
    // writer does not turn crash files off for the rest of the process.
    struct Leaving;
    impl Drop for Leaving {
        fn drop(&mut self) {
            IN_HOOK.store(false, Ordering::SeqCst);
        }
    }

    if let Some(dir) = dir {
        write_crash_file_in(dir, &message, &location, &thread, &backtrace);
    }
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

/// One crash file, in the directory the caller names.
///
/// The directory is a parameter rather than `crash_dir()` so PA-48's own test
/// can assert what lands on disk, and what the prune leaves, without reading —
/// and trimming — the developer's real crash history.
fn write_crash_file_in(dir: &Path, message: &str, location: &str, thread: &str, backtrace: &str) {
    if fs::create_dir_all(dir).is_err() {
        return;
    }
    // One reading, used for both the stamp inside the file and the one in its
    // name: two calls can straddle a millisecond and produce a crash file whose
    // name disagrees with its contents.
    let millis = unix_millis();
    let body = serde_json::json!({
        "ts": rfc3339(millis),
        "version": env!("CARGO_PKG_VERSION"),
        "message": redact(message, Level::ERROR),
        "location": location,
        "thread": thread,
        "backtrace": scrub_profile(backtrace),
    });
    // Two threads can panic inside the same millisecond — a worker taking a
    // main-thread panic down with it is the ordinary case, not a contrived one —
    // and the second would otherwise overwrite the first's file. The counter
    // only ever grows, so the names stay unique for the life of the process.
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    let path = if seq == 0 {
        dir.join(format!("crash-{millis}.json"))
    } else {
        dir.join(format!("crash-{millis}-{seq}.json"))
    };
    let _ = fs::write(path, body.to_string());
    prune_crashes(dir);
}

/// PA-48's acceptance, as a command: panics a worker and leaves the app usable.
///
/// Debug-only, and registered under the same `cfg` in `generate_handler!`, the
/// way `inject::debug_prior_window` is — a shipping build has no way to reach
/// it and no reason to carry it. The worker is joined rather than detached so
/// the command can answer *after* the hook has written, which is what makes the
/// crash file readable by the time the caller looks for it.
///
/// The process survives because a panic on a spawned thread unwinds that thread
/// and returns an `Err` to whoever joins it: the pattern `capture_window`
/// already relies on, named in PA-48 as the model.
#[cfg(debug_assertions)]
#[tauri::command(async)]
pub fn debug_panic_worker() -> Result<String, String> {
    let worker = std::thread::Builder::new()
        .name("flux-debug-panic".into())
        .spawn(|| panic!("PA-48: a deliberate worker panic from debug_panic_worker"))
        .map_err(|e| format!("could not start the worker: {e}"))?;
    let panicked = worker.join().is_err();
    if !panicked {
        return Err("the worker did not panic".into());
    }
    let path = crash_dir()
        .map(|d| d.display().to_string())
        .unwrap_or_default();
    Ok(path)
}

fn prune_crashes(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<((u64, u64), PathBuf)> = entries
        .flatten()
        .map(|e| e.path())
        .filter_map(|p| Some((crash_key(&p)?, p)))
        .collect();
    if files.len() <= MAX_CRASH_FILES {
        return;
    }
    files.sort_by_key(|(key, _)| *key);
    let doomed = files.len() - MAX_CRASH_FILES;
    for (_, path) in files.into_iter().take(doomed) {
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
/// Read from the end rather than from the start: the ceiling on one of these
/// files is 5 MB, and pulling all of it into memory to keep the last 200 lines
/// is a copy the size of the file every time Settings shows the copy block.
/// 256 KiB is far more than 200 JSON lines and still a single read.
const TAIL_WINDOW: u64 = 256 * 1024;

pub fn tail(n: usize) -> Vec<String> {
    let Some(path) = current_log_path() else {
        return Vec::new();
    };
    // The sink's buffer holds lines that are not on the disk yet, and the copy
    // block is worth nothing if it stops short of what just happened.
    if let Some(sink) = SINK.get() {
        let mut sink = sink.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(file) = sink.file.as_mut() {
            let _ = file.flush();
        }
    }
    let Ok(mut file) = fs::File::open(&path) else {
        return Vec::new();
    };
    let Ok(len) = file.metadata().map(|m| m.len()) else {
        return Vec::new();
    };
    let from = len.saturating_sub(TAIL_WINDOW);
    if std::io::Seek::seek(&mut file, std::io::SeekFrom::Start(from)).is_err() {
        return Vec::new();
    }
    let mut buf = Vec::with_capacity((len - from) as usize);
    if std::io::Read::read_to_end(&mut file, &mut buf).is_err() {
        return Vec::new();
    }
    let text = String::from_utf8_lossy(&buf);
    let mut lines: Vec<&str> = text.lines().collect();
    // A window that did not start at byte zero almost certainly opened in the
    // middle of a line, and half a JSON object is not a diagnostic.
    if from > 0 && !lines.is_empty() {
        lines.remove(0);
    }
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
    // Parsed once and carried, rather than re-parsed inside the comparator on
    // every comparison the sort makes.
    let mut files: Vec<((u64, u64), PathBuf)> = entries
        .flatten()
        .map(|e| e.path())
        .filter_map(|p| {
            crash_key(&p)
                .filter(|(millis, _)| *millis >= cutoff)
                .map(|key| (key, p))
        })
        .collect();
    files.sort_by_key(|(key, _)| std::cmp::Reverse(*key));
    files.into_iter().map(|(_, path)| path).collect()
}

/// The `(millisecond, sequence)` a crash file's name carries: `crash-<ms>.json`
/// is sequence zero, and `crash-<ms>-<n>.json` is the nth panic to land inside
/// that same millisecond.
///
/// The sequence is part of the key rather than discarded, because it is the
/// only thing that orders those files. Sorting on the millisecond alone left
/// them in whatever order the directory listing happened to give, so the prune
/// could keep an older one and delete a newer — which is the opposite of what
/// it is for, and invisible unless two panics land together.
fn crash_key(path: &Path) -> Option<(u64, u64)> {
    let stem = path
        .file_name()
        .and_then(|n| n.to_str())?
        .strip_prefix("crash-")?
        .strip_suffix(".json")?;
    match stem.split_once('-') {
        None => Some((stem.parse().ok()?, 0)),
        Some((millis, seq)) => Some((millis.parse().ok()?, seq.parse().ok()?)),
    }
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

    /// `str::to_lowercase` is not length-preserving, and the redactor used to
    /// find its offsets in a lowercased copy and then slice the original with
    /// them. U+1E9E (`ẞ`) lowercases to a *shorter* `ß`, which drags every
    /// later offset one byte to the left — onto a UTF-8 continuation byte at
    /// the first multi-byte character after it, which panics. Inside the panic
    /// hook, where `redact` runs on a backtrace, a panic is an abort with no
    /// crash file: the one moment PA-48 exists for is the one it would lose.
    #[test]
    fn a_character_that_shrinks_when_lowercased_does_not_panic() {
        let home = dirs::home_dir().expect("a home directory");
        for level in [Level::ERROR, Level::INFO, Level::DEBUG] {
            let line = format!("ẞ ẞ ẞ {}\\ẞ\\x.txt", home.display());
            // The assertion is that this returns at all.
            let out = redact(&line, level);
            assert!(!out.is_empty(), "{level}");
        }
    }

    /// The drift in the other direction is not a crash, it is the leak. U+0130
    /// (`İ`) lowercases to two code points, so each one pushes the match one
    /// byte to the *right*; twelve of them put the match twelve bytes past the
    /// start of the profile path, and the copy of "everything before the match"
    /// then carried twelve bytes of `C:\Users\<name>` into the log.
    #[test]
    fn a_character_that_grows_when_lowercased_does_not_leak_the_username() {
        let home = dirs::home_dir().expect("a home directory");
        let user = home
            .file_name()
            .and_then(|n| n.to_str())
            .expect("a profile name")
            .to_string();
        let prefix = "İ".repeat(12);
        let input = format!("{prefix}{}\\x.txt", home.display());

        // At DEBUG the whole line survives except the profile, so the exact
        // output is assertable — and it is the assertion that names the bug:
        // the twelve bytes the buggy version emitted between the prefix and
        // `%USERPROFILE%` were the head of `C:\Users\<name>`.
        assert_eq!(
            redact(&input, Level::DEBUG),
            format!("{prefix}%USERPROFILE%\\x.txt")
        );

        for level in [
            Level::ERROR,
            Level::WARN,
            Level::INFO,
            Level::DEBUG,
            Level::TRACE,
        ] {
            let line = redact(&input, level);
            assert!(!line.contains(&user), "{level}: {line}");
        }
    }

    /// Case still folds, which is the reason the search is not a plain
    /// `find` — and it folds on the *original* bytes now.
    #[test]
    fn the_profile_match_still_ignores_ascii_case() {
        let home = dirs::home_dir().expect("a home directory");
        let shouted = home.display().to_string().to_uppercase();
        let line = redact(&format!("opening {shouted}\\x.txt"), Level::DEBUG);
        assert!(line.contains("%USERPROFILE%"), "{line}");
    }

    /// Every occurrence, not just the first — the loop that walks them is where
    /// the offset arithmetic lives.
    #[test]
    fn every_occurrence_of_the_profile_is_scrubbed() {
        let home = dirs::home_dir().expect("a home directory");
        let home = home.display().to_string();
        let line = redact(&format!("{home}\\a.txt -> {home}\\b.txt"), Level::DEBUG);
        assert_eq!(line.matches("%USERPROFILE%").count(), 2, "{line}");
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
            sink.write_line(&line, 0, false);
        }
        drop(sink);
        let files: Vec<_> = fs::read_dir(&dir).unwrap().flatten().collect();
        assert_eq!(files.len(), 3, "100 bytes a line into a 200-byte ceiling");
        assert!(dir.join("flux-1970-01-01.jsonl").exists());
        assert!(dir.join("flux-1970-01-01.1.jsonl").exists());
        assert!(dir.join("flux-1970-01-01.2.jsonl").exists());
    }

    /// Not just "five are left" — *which* five. Forty 100-byte lines into a
    /// 100-byte ceiling is one part each, parts 0 to 39, and the five that must
    /// survive are 35 to 39. A lexicographic sort kept `.10` to `.14` and
    /// deleted part 39: the file the sink had open and was writing into.
    #[test]
    fn no_more_than_five_files_survive() {
        let dir = temp_dir("prune");
        let mut sink = Rotating::new(dir.clone(), "flux", 100, MAX_FILES);
        for _ in 0..40 {
            sink.write_line(&"y".repeat(99), 0, false);
        }
        assert!(
            sink.current_path().exists(),
            "the sink pruned the file it is writing to"
        );
        drop(sink);

        let mut names: Vec<String> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        let mut expected: Vec<String> = (35..40)
            .map(|part| format!("flux-1970-01-01.{part}.jsonl"))
            .collect();
        expected.sort();
        assert_eq!(names, expected);
    }

    /// Across days as well as within one: the tuple sorts on the day first, so
    /// yesterday's part 12 still goes before today's part 0.
    #[test]
    fn pruning_orders_by_day_before_part() {
        let dir = temp_dir("prune-days");
        let sink = Rotating::new(dir.clone(), "flux", 100, 2);
        for name in [
            "flux-1970-01-01.jsonl",
            "flux-1970-01-01.12.jsonl",
            "flux-1970-01-02.jsonl",
            "flux-1970-01-02.2.jsonl",
        ] {
            fs::write(dir.join(name), "x").unwrap();
        }
        // Not ours, and so not ours to delete.
        fs::write(dir.join("notes.jsonl"), "x").unwrap();
        sink.prune();

        let mut names: Vec<String> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        assert_eq!(
            names,
            [
                "flux-1970-01-02.2.jsonl",
                "flux-1970-01-02.jsonl",
                "notes.jsonl"
            ]
        );
    }

    /// PA-46's durability trade, as a test: a `WARN` is on the disk before the
    /// call returns, an `INFO` need not be.
    #[test]
    fn a_flushed_line_reaches_the_disk_before_the_call_returns() {
        let dir = temp_dir("flush");
        let mut sink = Rotating::new(dir.clone(), "flux", MAX_BYTES, MAX_FILES);
        sink.write_line("buffered", 0, false);
        sink.write_line("urgent", 0, true);
        let text = fs::read_to_string(dir.join("flux-1970-01-01.jsonl")).unwrap();
        assert_eq!(text, "buffered\nurgent\n");
    }

    /// A new day opens a new file rather than appending to yesterday's, and the
    /// part counter restarts.
    #[test]
    fn a_new_day_opens_a_new_file() {
        let dir = temp_dir("day");
        let mut sink = Rotating::new(dir.clone(), "flux", MAX_BYTES, MAX_FILES);
        sink.write_line("one", 0, false);
        sink.write_line("two", 86_400, false);
        drop(sink);
        assert!(dir.join("flux-1970-01-01.jsonl").exists());
        assert!(dir.join("flux-1970-01-02.jsonl").exists());
    }

    /// Reopening the same day appends rather than truncating: a restart must not
    /// cost the user the lines that explain why it restarted.
    #[test]
    fn reopening_a_day_appends() {
        let dir = temp_dir("append");
        let mut first = Rotating::new(dir.clone(), "flux", MAX_BYTES, MAX_FILES);
        first.write_line("one", 0, false);
        // The buffered line has to survive the drop, or a restart loses the
        // lines that explain why it restarted.
        drop(first);
        let mut second = Rotating::new(dir.clone(), "flux", MAX_BYTES, MAX_FILES);
        second.write_line("two", 0, false);
        drop(second);
        let text = fs::read_to_string(dir.join("flux-1970-01-01.jsonl")).unwrap();
        assert_eq!(text, "one\ntwo\n");
    }

    // -- crash files (PA-48) -----------------------------------------------

    /// The prune keeps the newest, and "newest" has to mean something when a
    /// burst of panics lands inside one millisecond — which is the ordinary
    /// case, not a contrived one: a worker taking the main thread down with it
    /// writes two files a microsecond apart. The sequence in the name is the
    /// only thing that orders them, and the sort used to throw it away.
    #[test]
    fn a_burst_inside_one_millisecond_is_pruned_newest_first() {
        let dir = temp_dir("crash-order");
        let over = MAX_CRASH_FILES + 3;
        // Written out of order on purpose, so passing cannot be an accident of
        // the order `read_dir` happens to answer in.
        let mut order: Vec<usize> = (0..over).collect();
        order.rotate_left(over / 2);
        for seq in order {
            let name = if seq == 0 {
                "crash-1700000000000.json".to_string()
            } else {
                format!("crash-1700000000000-{seq}.json")
            };
            fs::write(dir.join(name), b"{}").expect("written");
        }

        prune_crashes(&dir);

        let mut kept: Vec<u64> = fs::read_dir(&dir)
            .expect("the directory is readable")
            .flatten()
            .filter_map(|e| crash_key(&e.path()).map(|(_, seq)| seq))
            .collect();
        kept.sort_unstable();
        let newest: Vec<u64> = ((over - MAX_CRASH_FILES) as u64..over as u64).collect();
        assert_eq!(
            kept, newest,
            "the {MAX_CRASH_FILES} highest sequences survive"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    /// PA-48's acceptance, both halves: what a crash file contains, and how
    /// many of them survive.
    ///
    /// The payload is redacted by the same rule the log is — `write_crash_file_in`
    /// runs `message` through `redact` at ERROR and the backtrace through
    /// `scrub_profile` — so a panic message that names a user's document does
    /// not put that document's name in a file the user is about to send us.
    #[test]
    fn a_crash_file_redacts_its_payload_and_is_pruned_to_the_budget() {
        let dir = temp_dir("crashes");
        let home = dirs::home_dir().expect("a home directory");
        let user = home
            .file_name()
            .and_then(|n| n.to_str())
            .expect("a profile name")
            .to_string();
        let secret = home.join("Documents").join("tax.pdf");

        // Two over the budget, so the prune has something to do and the newest
        // are demonstrably the survivors.
        let over = MAX_CRASH_FILES + 2;
        for _ in 0..over {
            write_crash_file_in(
                &dir,
                &format!("panicked while reading {}", secret.display()),
                "src/diag.rs:1:1",
                "flux-worker",
                &format!("0: flux::open at {}", secret.display()),
            );
        }

        let files: Vec<PathBuf> = fs::read_dir(&dir)
            .expect("the directory was created")
            .flatten()
            .map(|e| e.path())
            .collect();
        assert_eq!(
            files.len(),
            MAX_CRASH_FILES,
            "PA-48 keeps {MAX_CRASH_FILES} crash files"
        );

        let text = fs::read_to_string(&files[0]).expect("a crash file is readable");
        let body: serde_json::Value = serde_json::from_str(&text).expect("it is JSON");
        let message = body["message"].as_str().expect("a message");
        assert!(!message.contains(&user), "the username is gone: {message}");
        assert!(!message.contains("tax"), "and so is the stem: {message}");
        assert!(message.contains("<path>.pdf"), "{message}");
        let backtrace = body["backtrace"].as_str().expect("a backtrace");
        assert!(
            !backtrace.contains(&user),
            "the backtrace is scrubbed too: {backtrace}"
        );
        assert!(backtrace.contains("%USERPROFILE%"), "{backtrace}");
        assert_eq!(body["thread"], "flux-worker");
        assert_eq!(body["version"], env!("CARGO_PKG_VERSION"));

        let _ = fs::remove_dir_all(&dir);
    }

    /// "A debug-only command that panics a worker produces a crash file with a
    /// resolvable backtrace and leaves the app usable."
    ///
    /// The hook is installed over a temporary directory for the length of the
    /// test and restored afterwards, which is what makes the assertion about
    /// this panic rather than about whatever else is on the machine. "Leaves
    /// the app usable" is the plainest assertion in the file: the lines after
    /// the command run at all.
    // The command under test is `#[cfg(debug_assertions)]`, so without this the
    // whole test crate fails to compile in the release profile — which is the
    // profile CI's `perf` job runs the Rust benchmark in.
    #[cfg(debug_assertions)]
    #[test]
    fn a_worker_panic_is_captured_and_the_process_survives() {
        let dir = temp_dir("panic");
        let previous = std::panic::take_hook();
        let hooked = dir.clone();
        std::panic::set_hook(Box::new(move |info| record_panic(info, Some(&hooked))));

        let answer = debug_panic_worker();

        std::panic::set_hook(previous);
        assert!(answer.is_ok(), "the command reports the worker panicked");

        let crash = fs::read_dir(&dir)
            .expect("the hook created the directory")
            .flatten()
            .map(|e| e.path())
            .find_map(|p| {
                let text = fs::read_to_string(&p).ok()?;
                let body: serde_json::Value = serde_json::from_str(&text).ok()?;
                (body["thread"] == "flux-debug-panic").then_some(body)
            })
            .expect("the worker's panic was written to a crash file");
        assert!(
            crash["message"]
                .as_str()
                .is_some_and(|m| m.contains("PA-48")),
            "the panic message is recorded: {}",
            crash["message"]
        );
        assert!(
            crash["location"]
                .as_str()
                .is_some_and(|l| l.contains("diag.rs")),
            "with the `Location` it came from: {}",
            crash["location"]
        );
        assert!(
            crash["backtrace"]
                .as_str()
                .is_some_and(|b| b.contains("flux_lib") || b.contains("diag")),
            "and a backtrace with resolvable frames: {}",
            crash["backtrace"]
        );

        let _ = fs::remove_dir_all(&dir);
    }

    // -- PR-7: nothing distinctive survives into an export -------------------

    /// A deterministic stream of "random" bytes, so a failure is reproducible.
    /// PA-61's bar rules out a crate for sixteen lines of arithmetic, and a
    /// fuzz test whose seed changes per run is a bug report nobody can act on.
    fn lcg(seed: u64) -> impl FnMut() -> u64 {
        let mut state = seed;
        move || {
            state = state
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            state >> 11
        }
    }

    /// PR-7's fuzz test: "seeds the app with distinctive path and query strings
    /// and asserts none appear in the export."
    ///
    /// The export is assembled by `diagnostics::copy_diagnostics`, and every
    /// user-derived string in it arrives by one of two routes: a log line,
    /// which passes through `redact` on the way *in* (PA-47), or the config,
    /// which passes through `redacted_config`. So those two are what is seeded
    /// — driving `copy_diagnostics` itself would need a running `AppHandle`
    /// and would assert the same two functions through a longer pipe.
    ///
    /// "Distinctive" is the point: each seed carries a nonce that appears
    /// nowhere else in the process, so a survivor cannot be mistaken for
    /// coincidence and the failure message names exactly which one lived.
    ///
    /// The query half of PR-7's sentence is the second nonce, and it is seeded
    /// where a query actually persists rather than where it is typed. On the
    /// config route that is the four fields holding text the user entered
    /// (`weather_place`, a pin, a workspace app, a command target), and
    /// `redacted_config` has no level, so "absent at every level" is one
    /// assertion. On the log route it is the directory a search ran in, and the
    /// assertion is per level: gone at `ERROR`, `WARN` and `INFO`, where a path
    /// collapses to its extension, and kept at `DEBUG` and `TRACE`, which is
    /// PA-47's stated bargain and the reason a query must never reach a log
    /// line except as part of a path. That last clause is asserted too — as the
    /// exact shape of what survives — so a change that starts logging queries
    /// bare has to come past this test to do it.
    #[test]
    fn seeded_paths_and_queries_do_not_survive_into_a_diagnostics_export() {
        let mut next = lcg(0x_f10c_5eed);
        let home = dirs::home_dir().expect("a home directory");
        let user = home
            .file_name()
            .and_then(|n| n.to_str())
            .expect("a profile name")
            .to_string();
        let folders = [
            "Documents",
            "Desktop",
            "Downloads",
            "OneDrive\\Payroll",
            "src\\flux",
        ];
        let extensions = ["pdf", "docx", "kdbx", "png", "log"];

        for round in 0..200u32 {
            let nonce = format!("zq{:x}nonce{round}", next());
            let query = format!("qx{:x}query{round}", next());
            let folder = folders[(next() % folders.len() as u64) as usize];
            let extension = extensions[(next() % extensions.len() as u64) as usize];
            let path = home.join(folder).join(format!("{nonce}.{extension}"));
            // The query as it persists on the log route: the folder a search
            // was scoped to, on the way to a file the search found.
            let searched = home
                .join(folder)
                .join(&query)
                .join(format!("{nonce}.{extension}"));

            for level in [Level::ERROR, Level::WARN, Level::INFO] {
                let line = redact(&searched.display().to_string(), level);
                assert!(
                    !line.contains(&query),
                    "PR-7: the query survived at {level}: {line}"
                );
            }
            for level in [Level::DEBUG, Level::TRACE] {
                let line = redact(&searched.display().to_string(), level);
                assert!(
                    !line.contains(&user),
                    "PR-7: the username survived at {level}: {line}"
                );
                // Kept, deliberately, and asserted so that a future call site
                // logging a bare query has to change this line to pass.
                assert!(
                    line.contains(&format!("%USERPROFILE%\\{folder}\\{query}\\")),
                    "PA-47 keeps the path below DEBUG, query directory and all: {line}"
                );
            }

            // The config route. The query goes in every field that holds text
            // the user typed; the directories are the query, so a survivor is
            // unambiguous even though `redacted_config` keeps basenames.
            let under_query = |leaf: &str| home.join(&query).join(leaf).display().to_string();
            let cfg = crate::config::FluxConfig {
                weather_place: query.clone(),
                pins: vec![under_query(&format!("{nonce}.lnk"))],
                workspaces: vec![crate::config::Workspace {
                    name: "seeded".into(),
                    icon: String::new(),
                    apps: vec![under_query(&format!("{nonce}.exe"))],
                }],
                commands: vec![crate::config::CustomCommand {
                    id: "seeded".into(),
                    name: "seeded".into(),
                    kind: "path".into(),
                    target: under_query(&format!("{nonce}.exe")),
                    args: None,
                    description: None,
                }],
                ..Default::default()
            };
            let exported = crate::diagnostics::redacted_config(&cfg);
            assert!(
                !exported.contains(&query),
                "PR-7: the query survived into the exported config: {exported}"
            );
            assert!(
                !exported.contains(&user),
                "PR-7: the username survived into the exported config: {exported}"
            );

            // The shapes a seeded path reaches a log line in: bare, inside a
            // sentence, and quoted with a Windows error code after it.
            let seeds = [
                path.display().to_string(),
                format!("flux: could not open {} (0x80070005)", path.display()),
                format!("flux: opening \"{}\" took 3 ms", path.display()),
            ];

            for seed in seeds {
                for level in [Level::ERROR, Level::WARN, Level::INFO] {
                    let line = redact(&seed, level);
                    assert!(
                        !line.contains(&nonce),
                        "PR-7: the file name survived at {level}: {line}"
                    );
                    assert!(
                        !line.contains(&user),
                        "PR-7: the username survived at {level}: {line}"
                    );
                    assert!(
                        !line.contains(folder),
                        "PR-7: the folder survived at {level}: {line}"
                    );
                    assert!(
                        line.contains(&format!("<path>.{extension}")),
                        "the extension is what is left, and it is left: {line}"
                    );
                }
                // DEBUG and TRACE keep the path — PA-47 says so, and a
                // developer chasing a file-system bug needs it — but the
                // username is scrubbed at every level, in every build.
                for level in [Level::DEBUG, Level::TRACE] {
                    let line = redact(&seed, level);
                    assert!(
                        !line.contains(&user),
                        "PR-7: the username survived at {level}: {line}"
                    );
                    assert!(
                        line.contains("%USERPROFILE%"),
                        "the profile is named, not spelled: {line}"
                    );
                }
            }
        }
    }
}
