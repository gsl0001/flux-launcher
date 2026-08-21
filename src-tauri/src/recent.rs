use crate::apps;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

/// Explorer keeps far more than this; the launcher only ever shows a short list.
const LIMIT: usize = 20;

#[derive(Serialize, Clone)]
pub struct RecentFile {
    pub name: String,
    pub path: String,
    pub modified_ms: u64,
}

/// Reads the `.lnk` files directly inside `dir` (Explorer's Recent folder is flat)
/// and resolves each to its target. Newest shortcut first, capped at `LIMIT`.
pub fn recent_from_dir(dir: &Path) -> Vec<RecentFile> {
    let Ok(read) = std::fs::read_dir(dir) else {
        return Vec::new(); // no Recent folder yet is an empty list, not an error
    };

    let mut entries: Vec<RecentFile> = read
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e.eq_ignore_ascii_case("lnk")))
        .filter_map(|p| parse_recent(&p))
        .collect();

    // Descending by the shortcut's own mtime, which Explorer rewrites on each open.
    entries.sort_by_key(|e| std::cmp::Reverse(e.modified_ms));
    entries.truncate(LIMIT);
    entries
}

fn parse_recent(lnk_path: &Path) -> Option<RecentFile> {
    let link = lnk::ShellLink::open(lnk_path, lnk::encoding::WINDOWS_1252).ok()?;
    let target = apps::resolve_target(&link)?;

    // Recent holds shortcuts to folders too, and a deleted file leaves its .lnk
    // behind; neither belongs in a recent *files* list.
    let meta = std::fs::metadata(&target).ok()?;
    if meta.is_dir() {
        return None;
    }

    let name = Path::new(&target)
        .file_name()?
        .to_string_lossy()
        .into_owned();
    let modified_ms = std::fs::metadata(lnk_path)
        .and_then(|m| m.modified())
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_millis() as u64;

    Some(RecentFile {
        name,
        path: target,
        modified_ms,
    })
}

fn recent_dir() -> Option<PathBuf> {
    std::env::var_os("APPDATA").map(|base| PathBuf::from(base).join(r"Microsoft\Windows\Recent"))
}

#[tauri::command]
pub fn get_recent_files() -> Result<Vec<RecentFile>, String> {
    let dir = recent_dir().ok_or("APPDATA is not set")?;
    Ok(recent_from_dir(&dir))
}

/// Opens a recent file with its associated program, through the same
/// `cmd /C start` launcher `launch_app` uses.
#[tauri::command]
pub fn open_path(path: String) -> Result<(), String> {
    apps::start(&path)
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

        let entries = recent_from_dir(&dir);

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
            entries[0].modified_ms > 1_600_000_000_000,
            "modified_ms should be the lnk's mtime in epoch ms, got {}",
            entries[0].modified_ms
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
    fn skips_folder_targets_and_orders_newest_first() {
        let dir = temp_dir("order");
        let folder = dir.join("a folder");
        std::fs::create_dir_all(&folder).unwrap();
        make_lnk(&dir.join("a folder.lnk"), &folder);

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

        let entries = recent_from_dir(&dir);

        assert_eq!(
            entries.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(),
            vec!["newer.txt", "older.txt"],
            "a directory target is not a recent file, and newest comes first"
        );

        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Hits the real Recent folder, so it is opt-in: `cargo test -- --ignored`.
    #[test]
    #[ignore]
    fn recent_returns_entries() {
        let entries = get_recent_files().unwrap();

        for entry in &entries {
            println!("{} -> {} @{}", entry.name, entry.path, entry.modified_ms);
        }
        assert!(entries.len() <= LIMIT, "the list is capped at {LIMIT}");
    }
}
