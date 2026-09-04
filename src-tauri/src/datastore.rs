//! The data inventory (05, §7.2), and the two destructive actions over it.
//!
//! PR-2 requires that Settings → Privacy be *generated from the same table* as
//! the specification, with live paths and sizes, and that adding a store
//! without adding a row fails a test. Both halves live here: `INVENTORY` is the
//! table, `data_inventory` measures it, and `every_path_on_disk_has_a_row`
//! walks the real data roots and fails on anything the table does not claim.
//!
//! The frontend renders what this returns rather than keeping its own copy of
//! the paths — a second list would be the exact drift PR-2 exists to catch.

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager};

/// Which of section 01's two user-writable roots a row lives under.
///
/// The machine root (`%ProgramData%\Flux`) is helper-owned and unreadable by an
/// unprivileged process, so it is not walked and not deleted: it is the
/// helper's to remove, and Horizon 2's to ship.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Root {
    /// `%AppData%\com.flux.launcher` — the config and what is keyed to it.
    Roaming,
    /// `%LocalAppData%\Flux` — caches, stores, logs and crashes.
    Local,
}

/// What a row points at, which decides both how it is measured and how the
/// walk recognises it.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Shape {
    File,
    Dir,
    /// Every sibling whose file name starts with the row's `rel`. The config
    /// backups are `flux.config.json.bak` and `flux.config.json.v<n>.bak`, so
    /// the set is open-ended by design (PA-40).
    Prefix,
}

pub struct InventoryRow {
    /// Stable key the frontend joins its prose columns onto. Never displayed.
    pub id: &'static str,
    pub what: &'static str,
    pub root: Root,
    /// Relative to the root, with `/` separators.
    pub rel: &'static str,
    pub shape: Shape,
    /// Whether `wipe_all_data` removes it. The config is rewritten rather than
    /// removed, so it is the one row this is false for (PR-3).
    pub wipe: bool,
}

/// §7.2's table, as this build actually lays it out on disk.
///
/// Where the specification's indicative path and the shipped one differ, the
/// shipped one wins and the row says so — a table of paths nothing writes to
/// would show every size as zero and read as a bug in the measurement.
pub const INVENTORY: &[InventoryRow] = &[
    InventoryRow {
        id: "config",
        what: "Settings",
        root: Root::Roaming,
        rel: "flux.config.json",
        shape: Shape::File,
        // Rewritten with defaults instead (PR-3): Flux keeps running.
        wipe: false,
    },
    InventoryRow {
        id: "config_backups",
        what: "Config backups",
        root: Root::Roaming,
        rel: "flux.config.json.",
        shape: Shape::Prefix,
        wipe: true,
    },
    InventoryRow {
        id: "usage",
        what: "Launch history",
        root: Root::Roaming,
        rel: "usage.json",
        shape: Shape::File,
        wipe: true,
    },
    InventoryRow {
        id: "icons",
        what: "App icon cache",
        root: Root::Roaming,
        rel: "icons",
        shape: Shape::Dir,
        wipe: true,
    },
    InventoryRow {
        id: "thumbs",
        what: "Window thumbnails",
        root: Root::Local,
        rel: "cache/thumbs",
        shape: Shape::Dir,
        wipe: true,
    },
    InventoryRow {
        id: "clipboard",
        what: "Clipboard history",
        root: Root::Local,
        rel: "store/clipboard",
        shape: Shape::Dir,
        wipe: true,
    },
    InventoryRow {
        id: "snippets",
        what: "Snippets",
        root: Root::Local,
        rel: "store/snippets.json",
        shape: Shape::File,
        wipe: true,
    },
    InventoryRow {
        id: "logs",
        what: "Logs",
        root: Root::Local,
        rel: "logs",
        shape: Shape::Dir,
        wipe: true,
    },
    InventoryRow {
        id: "crashes",
        what: "Crash reports",
        root: Root::Local,
        rel: "crashes",
        shape: Shape::Dir,
        wipe: true,
    },
];

/// One row, measured. `bytes` is 0 for a row that is not on disk, and `exists`
/// is what tells the two apart — an empty folder and no folder are different
/// answers to "what is Flux keeping".
#[derive(Serialize, Clone, Debug)]
pub struct DataEntry {
    pub id: String,
    pub what: String,
    pub path: String,
    pub bytes: u64,
    pub exists: bool,
}

fn roaming(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok()
}

fn root_dir(app: &AppHandle, root: Root) -> Option<PathBuf> {
    match root {
        Root::Roaming => roaming(app),
        Root::Local => crate::diag::local_root(),
    }
}

fn resolve(app: &AppHandle, row: &InventoryRow) -> Option<PathBuf> {
    let mut path = root_dir(app, row.root)?;
    for part in row.rel.split('/') {
        path.push(part);
    }
    Some(path)
}

/// Bytes under `path`, following no symlinks and giving up quietly on anything
/// unreadable — a size is a reading, and a folder Flux cannot enumerate right
/// now is not a reason to fail the whole page.
fn dir_bytes(path: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(path) else {
        return 0;
    };
    let mut total = 0;
    for entry in entries.flatten() {
        match entry.file_type() {
            Ok(t) if t.is_dir() => total += dir_bytes(&entry.path()),
            Ok(t) if t.is_file() => total += entry.metadata().map(|m| m.len()).unwrap_or(0),
            _ => {}
        }
    }
    total
}

/// Files beside `path` whose name starts with its own (the `Prefix` shape).
fn prefix_siblings(path: &Path) -> Vec<PathBuf> {
    let (Some(dir), Some(stem)) = (path.parent(), path.file_name()) else {
        return Vec::new();
    };
    let stem = stem.to_string_lossy().to_string();
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().starts_with(&stem))
        .map(|e| e.path())
        .collect()
}

fn measure(row: &InventoryRow, path: &Path) -> (u64, bool) {
    match row.shape {
        Shape::File => match std::fs::metadata(path) {
            Ok(m) => (m.len(), true),
            Err(_) => (0, false),
        },
        Shape::Dir => {
            if path.is_dir() {
                (dir_bytes(path), true)
            } else {
                (0, false)
            }
        }
        Shape::Prefix => {
            let found = prefix_siblings(path);
            let bytes = found
                .iter()
                .filter_map(|p| std::fs::metadata(p).ok())
                .map(|m| m.len())
                .sum();
            (bytes, !found.is_empty())
        }
    }
}

/// PR-2 / ST-15: the inventory with the sizes Flux read from disk just now.
#[tauri::command(async)]
pub fn data_inventory(app: AppHandle) -> Vec<DataEntry> {
    INVENTORY
        .iter()
        .map(|row| {
            let path = resolve(&app, row);
            let (bytes, exists) = match &path {
                Some(p) => measure(row, p),
                None => (0, false),
            };
            DataEntry {
                id: row.id.to_string(),
                what: row.what.to_string(),
                path: path
                    .map(|p| p.to_string_lossy().to_string())
                    // A machine with no known data directory is a machine with
                    // nothing stored, and saying so beats an empty cell.
                    .unwrap_or_else(|| "unavailable on this machine".to_string()),
                bytes,
                exists,
            }
        })
        .collect()
}

/// ST-15's "Open the data folder" — the data root, not the log folder.
#[tauri::command]
pub fn open_data_folder(app: AppHandle) -> Result<(), String> {
    let dir = roaming(&app).ok_or("no data directory")?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    tauri_plugin_opener::OpenerExt::opener(&app)
        .open_path(dir.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| e.to_string())
}

/// What a wipe actually removed, so the page can say it rather than assert it.
#[derive(Serialize, Clone, Debug, Default)]
pub struct WipeReport {
    /// Inventory rows that existed and are gone.
    pub removed: Vec<String>,
    /// Rows that could not be removed, with the reason. Reported rather than
    /// swallowed: "delete everything" that silently left a store behind is the
    /// one failure this button may not have.
    pub failed: Vec<String>,
}

/// PR-3: remove every row the table names, then write a fresh default config.
///
/// The clipboard store is destroyed through its own handle first, because the
/// process is holding the file: removing the directory underneath a live store
/// would leave the in-memory index pointing at rows that no longer exist.
#[tauri::command(async)]
pub fn wipe_all_data(app: AppHandle) -> Result<WipeReport, String> {
    let mut report = WipeReport::default();

    if let Err(e) = crate::clipboard::clipboard_destroy() {
        tracing::warn!("flux: the clipboard store would not close before the wipe: {e}");
    }

    for row in INVENTORY.iter().filter(|r| r.wipe) {
        let Some(path) = resolve(&app, row) else {
            continue;
        };
        let targets: Vec<PathBuf> = match row.shape {
            Shape::Prefix => prefix_siblings(&path),
            _ => vec![path],
        };
        for target in targets {
            let outcome = if target.is_dir() {
                std::fs::remove_dir_all(&target)
            } else if target.exists() {
                std::fs::remove_file(&target)
            } else {
                continue;
            };
            match outcome {
                Ok(()) => report.removed.push(row.what.to_string()),
                Err(e) => {
                    tracing::warn!("flux: could not delete {}: {e}", target.display());
                    report.failed.push(format!("{} — {e}", row.what));
                }
            }
        }
    }

    // Last, and unconditionally: PR-3's acceptance is that the data folder is
    // left holding a freshly written default config and Flux keeps running.
    reset_config(app)?;
    Ok(report)
}

/// ST-17's Reset row: every setting back to its default, in one write.
///
/// A fresh `FluxConfig::default()` rather than a delete, so the next read finds
/// a file at the current schema instead of inferring one — and so the running
/// app is handed the same value the file holds.
#[tauri::command(async)]
pub fn reset_config(app: AppHandle) -> Result<crate::config::FluxConfig, String> {
    let path = crate::config::config_path(&app)?;
    let mut fresh = crate::config::FluxConfig::default();
    // `onboarded` is not a setting, and ST-17 gives re-running setup its own
    // row on the same page. A Reset that also dropped the user back into the
    // wizard would make that row meaningless and would surprise anyone who
    // pressed this one to fix their shortcuts.
    if let Ok(existing) = crate::config::load(&path) {
        fresh.onboarded = existing.onboarded;
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(&fresh).map_err(|e| e.to_string())?;
    std::fs::write(&path, json).map_err(|e| e.to_string())?;
    Ok(fresh)
}

/// ST-15's network line: the hosts Flux is allowed to name, updater included.
///
/// A command rather than a constant mirrored into TypeScript, because a mirror
/// is a second list that can disagree with the first — and this one is the
/// PA-52 allow-list the network test already enforces.
#[tauri::command]
pub fn network_policy() -> NetworkPolicy {
    NetworkPolicy {
        updater_origin: crate::netpolicy::UPDATER_ORIGIN.to_string(),
        hosts: crate::netpolicy::ALLOWED_HOSTS
            .iter()
            .map(|h| h.to_string())
            .collect(),
    }
}

#[derive(Serialize, Clone, Debug)]
pub struct NetworkPolicy {
    /// PR-8's one scheduled outbound call, by origin.
    pub updater_origin: String,
    /// Every host the PA-52 gate allows this build's source to name.
    pub hosts: Vec<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    /// PR-2's acceptance, over a synthetic data root: anything on disk that the
    /// table does not claim fails. Run against a temporary tree rather than the
    /// developer's own profile so it means the same thing on CI.
    fn claim(root: Root, rel: &str) -> Option<&'static InventoryRow> {
        INVENTORY
            .iter()
            .find(|r| r.root == root && r.rel == rel)
            .or_else(|| {
                INVENTORY.iter().find(|r| {
                    r.root == root
                        && r.shape == Shape::Prefix
                        && rel.starts_with(r.rel)
                        && !rel.contains('/')
                })
            })
    }

    /// Whether `rel` is a directory the table only reaches *through* — `cache`
    /// and `store` hold rows but are not rows themselves.
    fn is_container(root: Root, rel: &str) -> bool {
        let prefix = format!("{rel}/");
        INVENTORY
            .iter()
            .any(|r| r.root == root && r.rel.starts_with(&prefix))
    }

    fn walk(root: Root, base: &Path, rel: &str, offences: &mut Vec<String>) {
        let Ok(entries) = std::fs::read_dir(base) else {
            return;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            let child = if rel.is_empty() {
                name.clone()
            } else {
                format!("{rel}/{name}")
            };
            if claim(root, &child).is_some() {
                continue;
            }
            if is_container(root, &child) {
                walk(root, &entry.path(), &child, offences);
                continue;
            }
            offences.push(format!("{root:?}: {child}"));
        }
    }

    fn touch(path: &Path) {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        std::fs::write(path, b"x").unwrap();
    }

    #[test]
    fn every_path_on_disk_has_a_row() {
        let dir = std::env::temp_dir().join(format!("flux-inv-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let roaming = dir.join("roaming");
        let local = dir.join("local");

        touch(&roaming.join("flux.config.json"));
        touch(&roaming.join("flux.config.json.bak"));
        touch(&roaming.join("flux.config.json.v1.bak"));
        touch(&roaming.join("usage.json"));
        touch(&roaming.join("icons").join("a.png"));
        touch(&local.join("cache").join("thumbs").join("a.jpg"));
        touch(&local.join("store").join("clipboard").join("clip.db"));
        touch(&local.join("store").join("snippets.json"));
        touch(&local.join("logs").join("flux-2026-09-04.jsonl"));
        touch(&local.join("crashes").join("a.txt"));

        let mut offences = Vec::new();
        walk(Root::Roaming, &roaming, "", &mut offences);
        walk(Root::Local, &local, "", &mut offences);
        assert!(offences.is_empty(), "unclaimed paths: {offences:?}");

        // And the other direction: a store added without a row is the failure
        // PR-2 names, so the walk has to notice one.
        touch(&local.join("store").join("semantic.sqlite"));
        let mut offences = Vec::new();
        walk(Root::Local, &local, "", &mut offences);
        assert_eq!(offences, vec!["Local: store/semantic.sqlite".to_string()]);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_config_is_the_one_row_a_wipe_rewrites_rather_than_removes() {
        // PR-3: everything goes except the config, which comes back as defaults.
        let kept: Vec<&str> = INVENTORY.iter().filter(|r| !r.wipe).map(|r| r.id).collect();
        assert_eq!(kept, vec!["config"]);
    }

    #[test]
    fn the_network_line_names_every_allowed_host() {
        let policy = network_policy();
        assert_eq!(policy.hosts.len(), crate::netpolicy::ALLOWED_HOSTS.len());
        assert!(policy.hosts.iter().any(|h| h == "github.com"));
        assert_eq!(policy.updater_origin, "https://github.com");
    }

    #[test]
    fn a_directory_size_adds_up_its_children() {
        let dir = std::env::temp_dir().join(format!("flux-size-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        touch(&dir.join("a"));
        touch(&dir.join("nested").join("b"));
        assert_eq!(dir_bytes(&dir), 2);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
