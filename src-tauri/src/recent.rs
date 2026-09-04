use crate::apps;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use tauri::{AppHandle, Manager};

/// Explorer keeps far more than this; the launcher only ever shows a short list.
///
/// Raised from 20 when folders stopped being discarded. On the machine this was
/// measured on, keeping them took the survivors of a 40-entry scan from 18 to
/// 33 — an 83% larger list — so the old cap would have covered a much shorter
/// span of history than it used to.
const LIMIT: usize = 30;

/// How many shortcuts may be opened and stat'd before giving up, however few live
/// files that yielded. Resolving a target touches the filesystem, and a target on
/// a disconnected network drive blocks for seconds, so a Recent folder full of
/// dead links must not be allowed to cost more than a bounded number of probes.
const PROBE_CEILING: usize = 100;

/// What a recent entry points at. Serialised lowercase, like every other enum
/// crossing this bridge, so the frontend reads `"file"` and `"folder"`.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RecentKind {
    File,
    Folder,
}

#[derive(Serialize, Clone)]
pub struct RecentFile {
    pub name: String,
    pub path: String,
    /// Path to the cached PNG of the file type's icon, when one could be had.
    /// `None` falls back to the letter avatar, as everywhere else.
    pub icon: Option<String>,
    /// The shortcut's own mtime, which Explorer rewrites every time the file is
    /// opened — last *used*, not last edited.
    pub last_used_ms: u64,
    /// Whether this is a file or a folder. Explorer's Recent holds both, and
    /// the launcher used to discard every folder — more than a third of the
    /// list on a machine in daily use.
    pub kind: RecentKind,
}

/// Reads the `.lnk` files directly inside `dir` (Explorer's Recent folder is flat)
/// and resolves them newest-first until `limit` live files are found.
///
/// The cheap `DirEntry` mtimes decide the order before any shortcut is opened, so
/// the expensive half — parsing a link and stat-ing its target — runs at most
/// `PROBE_CEILING` times regardless of how many thousands of shortcuts are there.
pub fn recent_from_dir(dir: &Path, limit: usize, icon_cache: Option<&Path>) -> Vec<RecentFile> {
    let Ok(read) = std::fs::read_dir(dir) else {
        return Vec::new(); // no Recent folder yet is an empty list, not an error
    };

    let mut candidates: Vec<(PathBuf, u64)> = read
        .flatten()
        .filter(|e| {
            e.path()
                .extension()
                .is_some_and(|x| x.eq_ignore_ascii_case("lnk"))
        })
        .map(|e| {
            // Pre-epoch or unreadable mtimes sort last rather than dropping the
            // shortcut; it is still openable, just not confidently orderable.
            let mtime = e
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or_default();
            (e.path(), mtime)
        })
        .collect();

    candidates.sort_by_key(|(_, mtime)| std::cmp::Reverse(*mtime));

    let mut out = Vec::with_capacity(limit.min(candidates.len()));
    for (path, last_used_ms) in candidates.into_iter().take(PROBE_CEILING.max(limit)) {
        if out.len() == limit {
            break;
        }
        if let Some(entry) = parse_recent(&path, last_used_ms, icon_cache) {
            out.push(entry);
        }
    }
    out
}

fn parse_recent(
    lnk_path: &Path,
    last_used_ms: u64,
    icon_cache: Option<&Path>,
) -> Option<RecentFile> {
    let target = apps::resolve_lnk_target(lnk_path)?;

    // A deleted file leaves its `.lnk` behind, so a target that will not stat is
    // still dropped. A folder is not: Explorer's Recent holds both, and a folder
    // you opened this morning belongs in a list of what you opened.
    let kind = if std::fs::metadata(&target).ok()?.is_dir() {
        RecentKind::Folder
    } else {
        RecentKind::File
    };

    // The shell resolves a *file* the same way it resolves a program: by its
    // path. So the type icon — the .json, the .mp4 — comes from the same cache
    // the Start Menu index fills, and a file type already seen costs nothing.
    // Folders take the stock Windows folder icon instead: `cache_icon` asks the
    // shell with FILE_ATTRIBUTE_NORMAL, which hands a directory the generic
    // page. One shared `folder.png`, extracted once, the same icon Explorer draws.
    let icon = match kind {
        RecentKind::Folder => icon_cache.and_then(apps::folder_icon),
        RecentKind::File => icon_cache.and_then(|cache| apps::cache_icon(&target, cache)),
    };

    Some(RecentFile {
        name: Path::new(&target)
            .file_name()?
            .to_string_lossy()
            .into_owned(),
        path: target,
        icon,
        last_used_ms,
        kind,
    })
}

fn recent_dir() -> Option<PathBuf> {
    std::env::var_os("APPDATA").map(|base| PathBuf::from(base).join(r"Microsoft\Windows\Recent"))
}

/// `(async)` for the same reason as `index_apps`: icon extraction is a shell
/// call per new file type, and a synchronous command would run it on the thread
/// that owns the webview's message pump.
#[tauri::command(async)]
pub fn get_recent_files(
    app: AppHandle,
    // PA-33. Optional so a caller that is not a search — a widget refreshing
    // its tile — omits it and is never counted or cancelled.
    generation: Option<u64>,
) -> Result<Vec<RecentFile>, String> {
    let search = crate::search_gen::Search::begin(generation);
    let dir = recent_dir().ok_or("APPDATA is not set")?;
    let cache = app.path().app_data_dir().map(|dir| dir.join("icons")).ok();
    // The yield point: the directory walk and the icon extraction below are the
    // expensive part, so the check goes before them rather than after.
    search.bail_if_stale()?;
    Ok(recent_from_dir(&dir, LIMIT, cache.as_deref()))
}

/// Opens a recent file with its associated program, through the same launcher
/// `launch_app` uses. Also the route the search bar's web-search fallback takes,
/// which is why it must go through `apps::open` rather than `apps::start`: a URL
/// cannot survive `cmd`'s `%VAR%` expansion.
#[tauri::command]
pub fn open_path(path: String) -> Result<(), String> {
    apps::open(&path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("flux-recent-test-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Creates a real `.lnk` through the same COM object Explorer uses, so the
    /// tests exercise genuine shell-link bytes rather than a hand-rolled fixture.
    fn make_lnk(lnk: &Path, target: &Path) {
        let script = format!(
            "$s = (New-Object -ComObject WScript.Shell).CreateShortcut('{}'); \
             $s.TargetPath = '{}'; $s.Save()",
            lnk.display(),
            target.display()
        );
        let out = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &script])
            .output()
            .expect("powershell should be available on Windows");
        assert!(
            out.status.success() && lnk.exists(),
            "failed to create {}: {}",
            lnk.display(),
            String::from_utf8_lossy(&out.stderr)
        );
    }

    #[test]
    fn resolves_live_targets_and_skips_dead_ones() {
        let dir = temp_dir("live");
        let target = dir.join("report.txt");
        std::fs::write(&target, b"hello").unwrap();
        make_lnk(&dir.join("report.txt.lnk"), &target);

        let ghost = dir.join("ghost.txt");
        std::fs::write(&ghost, b"gone soon").unwrap();
        make_lnk(&dir.join("ghost.txt.lnk"), &ghost);
        std::fs::remove_file(&ghost).unwrap();

        let entries = recent_from_dir(&dir, LIMIT, None);

        assert_eq!(
            entries.len(),
            1,
            "the dead-target shortcut should be skipped, got {:?}",
            entries.iter().map(|e| &e.name).collect::<Vec<_>>()
        );
        assert_eq!(
            entries[0].name, "report.txt",
            "name is the target file name, extension included"
        );
        // Compared canonically: WScript.Shell writes an 8.3 short path into the
        // fixture, where Explorer's own Recent shortcuts carry the long one.
        assert_eq!(
            std::fs::canonicalize(&entries[0].path).unwrap(),
            std::fs::canonicalize(&target).unwrap(),
            "path should resolve to the target file, got {}",
            entries[0].path
        );
        assert!(
            entries[0].last_used_ms > 1_600_000_000_000,
            "last_used_ms should be the lnk's mtime in epoch ms, got {}",
            entries[0].last_used_ms
        );

        std::fs::remove_dir_all(&dir).unwrap();
    }

    fn set_mtime(path: &Path, stamp: &str) {
        let script = format!(
            "(Get-Item '{}').LastWriteTime = [datetime]'{stamp}'",
            path.display()
        );
        let out = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &script])
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
    }

    #[test]
    fn keeps_folder_targets_and_orders_newest_first() {
        let dir = temp_dir("order");
        let folder = dir.join("a folder");
        std::fs::create_dir_all(&folder).unwrap();
        let folder_lnk = dir.join("a folder.lnk");
        make_lnk(&folder_lnk, &folder);
        set_mtime(&folder_lnk, "2025-01-01 09:00");

        for (file, stamp) in [
            ("older.txt", "2024-01-01 09:00"),
            ("newer.txt", "2025-06-01 09:00"),
        ] {
            let target = dir.join(file);
            std::fs::write(&target, b"x").unwrap();
            let lnk = dir.join(format!("{file}.lnk"));
            make_lnk(&lnk, &target);
            set_mtime(&lnk, stamp);
        }

        let entries = recent_from_dir(&dir, LIMIT, None);

        assert_eq!(
            entries.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(),
            vec!["newer.txt", "a folder", "older.txt"],
            "the folder is kept, not skipped, and newest comes first"
        );
        let folder_row = entries
            .iter()
            .find(|r| r.name == "a folder")
            .expect("folder present");
        assert_eq!(folder_row.kind, RecentKind::Folder);
        let file_row = entries
            .iter()
            .find(|r| r.name == "newer.txt")
            .expect("file present");
        assert_eq!(file_row.kind, RecentKind::File);

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn truncates_to_the_limit_keeping_the_most_recent() {
        const LIMIT: usize = 3;
        let dir = temp_dir("limit");

        // Oldest first, so the last-created files are the ones that must survive.
        for i in 0..LIMIT + 1 {
            let target = dir.join(format!("file{i}.txt"));
            std::fs::write(&target, b"x").unwrap();
            let lnk = dir.join(format!("file{i}.txt.lnk"));
            make_lnk(&lnk, &target);
            set_mtime(&lnk, &format!("2024-01-0{} 09:00", i + 1));
        }

        let entries = recent_from_dir(&dir, LIMIT, None);

        assert_eq!(
            entries.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(),
            vec!["file3.txt", "file2.txt", "file1.txt"],
            "the limit keeps the newest, and file0 (the oldest) is the one dropped"
        );

        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Hits the real Recent folder, so it is opt-in: `cargo test -- --ignored`.
    /// Goes through the helper rather than the command: the command needs an
    /// `AppHandle` for the icon cache, which a unit test has no way to make.
    #[test]
    #[ignore]
    fn recent_returns_entries() {
        let dir = recent_dir().expect("APPDATA is not set");
        let entries = recent_from_dir(&dir, LIMIT, None);

        for entry in &entries {
            println!("{} -> {} @{}", entry.name, entry.path, entry.last_used_ms);
        }
        assert!(entries.len() <= LIMIT, "the list is capped at {LIMIT}");
    }
}
