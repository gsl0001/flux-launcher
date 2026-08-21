use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

/// One entry per launchable thing, keyed by the string the result list uses.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct UsageEntry {
    pub count: u32,
    pub last_used_ms: u64,
}

pub type Usage = HashMap<String, UsageEntry>;

const USAGE_FILE: &str = "usage.json";

/// The store would otherwise grow forever, one entry per one-off file opened.
const MAX_ENTRIES: usize = 500;

/// Kept separate from the config on purpose: this file is rewritten on every
/// launch, and churning a file the user is invited to hand-edit — and risking
/// their pins to a corrupt counter — is a bad trade for a ranking hint.
fn usage_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("no app data dir: {e}"))?;
    Ok(dir.join(USAGE_FILE))
}

/// Ranking history is a nicety, so every failure here reads as "no history"
/// rather than propagating. Losing the ordering hint is invisible; failing a
/// launch because a counter file went bad would not be.
pub fn load(path: &Path) -> Usage {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Usage::new(),
        Err(e) => {
            eprintln!("flux: could not read {path:?} ({e}); starting with no history");
            return Usage::new();
        }
    };
    // Strip a BOM: an editor that saved this file would otherwise make it
    // unparseable, the same trap the config hit.
    let text = String::from_utf8_lossy(&bytes);
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    serde_json::from_str(text).unwrap_or_else(|e| {
        eprintln!("flux: {path:?} is not valid usage history ({e}); starting fresh");
        Usage::new()
    })
}

pub fn save(path: &Path, usage: &Usage) -> Result<(), String> {
    let json = serde_json::to_vec_pretty(usage).map_err(|e| e.to_string())?;
    crate::config::write_atomic(path, &json)
}

pub fn record(usage: &mut Usage, key: &str, now_ms: u64) {
    let entry = usage.entry(key.to_string()).or_default();
    entry.count += 1;
    entry.last_used_ms = now_ms;
}

pub fn prune(usage: &mut Usage) {
    if usage.len() <= MAX_ENTRIES {
        return;
    }
    let mut by_recency: Vec<(String, u64)> = usage
        .iter()
        .map(|(k, v)| (k.clone(), v.last_used_ms))
        .collect();
    by_recency.sort_by_key(|(_, last_used_ms)| std::cmp::Reverse(*last_used_ms));
    let keep: std::collections::HashSet<String> = by_recency
        .into_iter()
        .take(MAX_ENTRIES)
        .map(|(k, _)| k)
        .collect();
    usage.retain(|k, _| keep.contains(k));
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[tauri::command(async)]
pub fn get_usage(app: AppHandle) -> Result<Usage, String> {
    Ok(load(&usage_path(&app)?))
}

/// Serialises the whole read-modify-write below.
///
/// `record_launch` is `(async)`, so Tauri runs it on a worker and two calls
/// genuinely overlap — Enter auto-repeat while the previous `pick` is still in
/// flight is enough. Without this, two passes both load the same history and the
/// later save loses the earlier count; worse, both writers use the same temp file
/// and one can truncate it mid-write of the other, so the interleaved bytes get
/// renamed over `usage.json` and the next `load` reads it as corrupt and returns
/// empty. That is every count the user ever accumulated, gone.
///
/// Poison-tolerant for the same reason as `lock_hotkeys`: there is no invariant a
/// panic could leave half-written here, and refusing the data forever would turn
/// one panic into a dead ranking system for the rest of the session.
static USAGE_LOCK: Mutex<()> = Mutex::new(());

/// The whole read-modify-write, under the lock. Split out from the command so a
/// test can run it concurrently without an `AppHandle`.
fn record_at(path: &Path, key: &str, now_ms: u64) -> Result<(), String> {
    let _guard = USAGE_LOCK.lock().unwrap_or_else(|e| e.into_inner());

    let mut usage = load(path);
    record(&mut usage, key, now_ms);
    prune(&mut usage);
    save(path, &usage)
}

#[tauri::command(async)]
pub fn record_launch(app: AppHandle, key: String) -> Result<(), String> {
    record_at(&usage_path(&app)?, &key, now_ms())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("flux-usage-{tag}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("usage.json")
    }

    #[test]
    fn missing_file_is_an_empty_history() {
        let path = temp("missing");
        std::fs::remove_file(&path).ok();
        assert!(load(&path).is_empty());
    }

    #[test]
    fn a_launch_round_trips() {
        let path = temp("roundtrip");
        let mut usage = Usage::new();
        record(&mut usage, "app:C:\\a.lnk", 1_700_000_000_000);
        save(&path, &usage).unwrap();

        let back = load(&path);
        let entry = back.get("app:C:\\a.lnk").expect("entry survived");
        assert_eq!(entry.count, 1);
        assert_eq!(entry.last_used_ms, 1_700_000_000_000);
        std::fs::remove_dir_all(path.parent().unwrap()).ok();
    }

    #[test]
    fn recording_again_counts_up_and_restamps() {
        let mut usage = Usage::new();
        record(&mut usage, "app:x", 1_000);
        record(&mut usage, "app:x", 2_000);
        let entry = usage.get("app:x").unwrap();
        assert_eq!(entry.count, 2);
        assert_eq!(entry.last_used_ms, 2_000);
    }

    #[test]
    fn a_corrupt_file_reads_as_empty_rather_than_failing_a_launch() {
        let path = temp("corrupt");
        std::fs::write(&path, b"{ not json").unwrap();
        assert!(load(&path).is_empty());
        std::fs::remove_dir_all(path.parent().unwrap()).ok();
    }

    /// `record_launch` is `(async)`, so Tauri runs overlapping calls on worker
    /// threads. Unlocked, they load the same history and the last save wins —
    /// and when both writers share a temp file, the interleaved bytes get
    /// renamed over `usage.json` and the whole history reads back as corrupt.
    #[test]
    fn concurrent_records_neither_lose_counts_nor_corrupt_the_file() {
        const WRITERS: u32 = 16;
        let path = temp("concurrent");
        std::fs::remove_file(&path).ok();

        std::thread::scope(|scope| {
            for i in 0..WRITERS {
                let path = path.clone();
                scope.spawn(move || record_at(&path, "app:x", 1_000 + i as u64).unwrap());
            }
        });

        let back = load(&path);
        assert_eq!(
            back.get("app:x").map(|e| e.count),
            Some(WRITERS),
            "every launch should be counted, and the file should still parse"
        );
        std::fs::remove_dir_all(path.parent().unwrap()).ok();
    }

    #[test]
    fn pruning_keeps_the_most_recent() {
        let mut usage = Usage::new();
        for i in 0..(MAX_ENTRIES + 50) {
            record(&mut usage, &format!("app:{i}"), i as u64);
        }
        prune(&mut usage);
        assert_eq!(usage.len(), MAX_ENTRIES);
        // The oldest went; the newest stayed.
        assert!(!usage.contains_key("app:0"));
        assert!(usage.contains_key(&format!("app:{}", MAX_ENTRIES + 49)));
    }
}
