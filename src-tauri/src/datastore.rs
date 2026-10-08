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
    /// `%LocalAppData%\Flux` — thumbnails, stores, logs, crashes and, since
    /// PA-42, the icon cache.
    Local,
}

/// What a row points at, which decides both how it is measured and how the
/// walk recognises it.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Shape {
    File,
    Dir,
    /// Every sibling whose file name starts with the row's `rel`, except one
    /// another row names exactly. The config backups are
    /// `flux.config.json.bak` and `flux.config.json.v<n>.bak`, so the set is
    /// open-ended by design (PA-40).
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
        // `flux.config.` rather than `flux.config.json.`: PA-40's per-schema
        // copies and the corruption slot are both named from the config, and
        // so is anything a user or an earlier build left beside it. A sibling
        // of the config that is a copy of the config belongs to this row —
        // `flux.config.json` itself excepted, which has its own.
        rel: "flux.config.",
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
        // PA-42: local, not roaming. It is a derived cache of another machine's
        // executables and roaming it synchronised megabytes of PNGs that the
        // receiving machine could not use. All four resolvers now ask
        // `icon_cache_dir`, which is also where the one-time move lives.
        root: Root::Local,
        rel: "icons",
        shape: Shape::Dir,
        wipe: true,
    },
    InventoryRow {
        id: "notes",
        what: "Widget notes and tasks",
        root: Root::Roaming,
        // A prefix, because `notes.rs` keeps two copies beside the file it
        // writes — `notes.json.bak` for bytes that would not parse and
        // `notes.json.last` for a list that was emptied. They hold the user's
        // own words as much as the file does, so they are measured and wiped
        // with it rather than sitting on disk unclaimed.
        rel: "notes.json",
        shape: Shape::Prefix,
        wipe: true,
    },
    InventoryRow {
        id: "settings_index_user",
        what: "Your own settings-catalogue entries",
        root: Root::Roaming,
        // `settings_index.rs` resolves it through `app_config_dir()`, which on
        // Windows is the same roaming folder `app_data_dir()` returns.
        rel: "settings-index.user.json",
        shape: Shape::File,
        wipe: true,
    },
    InventoryRow {
        id: "widget_themes",
        what: "Your own widget themes",
        root: Root::Local,
        // `themes.rs` reads every `.css` file here; Flux writes only the
        // example it seeds the first time the folder is opened.
        rel: "themes",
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

// ---------------------------------------------------------------------------
// PA-42: the icon cache moves to the local root
// ---------------------------------------------------------------------------

/// The icon cache's one true location (§6.2), and the migration onto it.
///
/// Every resolver — `apps`, `recent`, `packaged`, `windows_list` — asks here
/// rather than composing `app_data_dir()\icons` for itself, so there is one
/// place the path is written down and one place the move had to happen.
///
/// The move is copy-then-delete and runs at most once per process: read the
/// old, write the new, remove the old, in that order, so an interruption
/// leaves a readable cache at one of the two paths and never at neither. Every
/// failure is silent and non-fatal — the cache refills itself, which is why
/// `README.md` can say deleting it is safe.
pub fn icon_cache_dir(app: &AppHandle) -> Option<PathBuf> {
    static MIGRATED: std::sync::OnceLock<()> = std::sync::OnceLock::new();
    let new = crate::diag::local_root()?.join("icons");
    MIGRATED.get_or_init(|| {
        if let Some(old) = roaming(app).map(|dir| dir.join("icons")) {
            migrate_icon_cache(&old, &new);
        }
    });
    Some(new)
}

/// Written into the new directory once every file has been copied, and what
/// "the move has already happened" means. The directory existing does not mean
/// it: a copy that failed half-way leaves exactly the same thing behind, and
/// reading that as a finished move strands whatever the failed half held.
const ICON_MIGRATION_MARKER: &str = ".migrated";

/// The body of the above, against two directories the caller names.
///
/// A read-only old directory is the second acceptance case: the copy succeeds
/// (reading is still allowed), the removal fails, and the app starts anyway
/// with the new location populated — the old one is left where it is rather
/// than retried on every launch, because a directory that cannot be removed
/// this run cannot be removed next run either. The marker is what carries that
/// "rather than retried" across launches, and it is written only when every
/// file arrived: a half-copied cache is retried instead.
fn migrate_icon_cache(old: &Path, new: &Path) {
    if !old.is_dir() || new.join(ICON_MIGRATION_MARKER).is_file() {
        return;
    }
    if let Err(e) = std::fs::create_dir_all(new) {
        tracing::warn!("flux: could not create the icon cache at its new location: {e}");
        return;
    }
    let Ok(entries) = std::fs::read_dir(old) else {
        return;
    };
    let mut copied = 0usize;
    let mut failed = 0usize;
    let mut nested = 0usize;
    for entry in entries.flatten() {
        let from = entry.path();
        if from.is_dir() {
            nested += 1;
            continue;
        }
        if !from.is_file() {
            continue;
        }
        let Some(name) = from.file_name() else {
            continue;
        };
        match std::fs::copy(&from, new.join(name)) {
            Ok(_) => copied += 1,
            Err(_) => failed += 1,
        }
    }
    if failed > 0 {
        tracing::warn!(
            "flux: {failed} icon cache files could not be moved; the old copy stays \
             and the next launch tries again"
        );
        return;
    }
    if let Err(e) = std::fs::write(new.join(ICON_MIGRATION_MARKER), []) {
        tracing::warn!("flux: the icon cache move could not be marked finished: {e}");
    }
    if nested > 0 {
        tracing::warn!(
            "flux: the old icon cache holds {nested} subdirectories the move does not \
             copy, so it is left where it is rather than removed with them in it"
        );
        return;
    }
    match std::fs::remove_dir_all(old) {
        Ok(()) => tracing::info!("flux: moved {copied} cached icons to the local data root"),
        Err(e) => tracing::warn!("flux: the old icon cache could not be removed: {e}"),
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

/// Whether some row under `root` names `name` exactly, so a `Prefix` row that
/// also matches it must leave it alone — one file, one row, or the page counts
/// the config twice and the wipe deletes it as a backup of itself.
fn named_exactly(root: Root, name: &str) -> bool {
    INVENTORY
        .iter()
        .any(|r| r.root == root && r.shape != Shape::Prefix && r.rel == name)
}

/// Files beside `path` whose name starts with its own (the `Prefix` shape).
fn prefix_siblings(root: Root, path: &Path) -> Vec<PathBuf> {
    let (Some(dir), Some(stem)) = (path.parent(), path.file_name()) else {
        return Vec::new();
    };
    let stem = stem.to_string_lossy().to_string();
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            name.starts_with(&stem) && !named_exactly(root, &name)
        })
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
            let found = prefix_siblings(row.root, path);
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
#[derive(Serialize, Clone, Default)]
pub struct WipeReport {
    /// Inventory rows that existed and are gone.
    pub removed: Vec<String>,
    /// Rows that could not be removed, with the reason. Reported rather than
    /// swallowed: "delete everything" that silently left a store behind is the
    /// one failure this button may not have.
    pub failed: Vec<String>,
    /// The defaults `reset_config` wrote, so the caller can hand them to the
    /// running app rather than keep rendering the settings it just deleted.
    /// `None` when the rewrite itself failed — which is in `failed`.
    pub config: Option<crate::config::FluxConfig>,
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

    // The tracing sink is still appending to today's log file, so the buffered
    // lines go to disk before the folder holding them does. What cannot be
    // removed after that is the file this process has open, which `wipe_dir`
    // leaves behind by name.
    crate::diag::flush();

    for row in INVENTORY.iter().filter(|r| r.wipe) {
        let Some(path) = resolve(&app, row) else {
            continue;
        };
        let targets: Vec<PathBuf> = match row.shape {
            Shape::Prefix => prefix_siblings(row.root, &path),
            _ => vec![path],
        };
        wipe_row(row.what, targets, &mut report);
    }

    // The snippet store and the keyboard hook each hold their own copy; without
    // this, triggers keep expanding and the next edit rewrites the deleted file.
    crate::snippets::forget();
    crate::keyhook::refresh(&app);

    // Last, and unconditionally: PR-3's acceptance is that the data folder is
    // left holding a freshly written default config and Flux keeps running. A
    // rewrite that failed is reported beside what was deleted rather than
    // thrown away with it — the deletions happened either way, and the user is
    // owed the list.
    match reset_config(app) {
        Ok(fresh) => report.config = Some(fresh),
        Err(e) => report.failed.push(format!("Settings — {e}")),
    }
    Ok(report)
}

/// Deletes one inventory row's targets and records the outcome once.
///
/// Once per *row*, not once per file: the config backups are one row and any
/// number of siblings, and a page that listed "Config backups" four times
/// would be reading the user their file count rather than what was deleted.
fn wipe_row(what: &str, targets: Vec<PathBuf>, report: &mut WipeReport) {
    let mut removed = false;
    let mut reasons: Vec<String> = Vec::new();
    for target in targets {
        let outcome = if target.is_dir() {
            wipe_dir(&target)
        } else if target.exists() {
            std::fs::remove_file(&target).map_err(|e| e.to_string())
        } else {
            continue;
        };
        match outcome {
            Ok(()) => removed = true,
            Err(e) => {
                tracing::warn!("flux: could not delete {}: {e}", target.display());
                reasons.push(e);
            }
        }
    }
    if removed {
        report.removed.push(what.to_string());
    }
    if !reasons.is_empty() {
        reasons.dedup();
        report
            .failed
            .push(format!("{what} — {}", reasons.join("; ")));
    }
}

/// The name a rotating log file the process still has open would carry.
fn live_log_name() -> Option<std::ffi::OsString> {
    crate::diag::current_log_path()?
        .file_name()
        .map(|n| n.to_os_string())
}

/// Removes a directory, and on the one Windows failure that is expected —
/// the log Flux is writing right now cannot be unlinked while it is open —
/// removes everything else and says which file was kept.
fn wipe_dir(dir: &Path) -> Result<(), String> {
    let first = match std::fs::remove_dir_all(dir) {
        Ok(()) => return Ok(()),
        Err(e) => e.to_string(),
    };

    let Some(live) = live_log_name() else {
        return Err(first);
    };
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Err(first);
    };
    let mut kept = false;
    for entry in entries.flatten() {
        if entry.file_name() == live {
            kept = true;
            continue;
        }
        let path = entry.path();
        let outcome = if path.is_dir() {
            std::fs::remove_dir_all(&path)
        } else {
            std::fs::remove_file(&path)
        };
        if let Err(e) = outcome {
            return Err(format!("{} — {e}", path.display()));
        }
    }
    if kept {
        return Err(format!(
            "everything except {}, which Flux is writing to right now",
            live.to_string_lossy()
        ));
    }
    // The folder emptied on the second pass; only the directory entry is left.
    std::fs::remove_dir(dir).map_err(|e| e.to_string())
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
    // Atomic like every other config writer: a torn write here loses
    // `onboarded` and sends the next start back through setup.
    crate::config::write_atomic(&path, json.as_bytes())?;

    // The file is only the record. Two things hold their own copy of it and
    // would otherwise keep answering with the settings that were just thrown
    // away: the clipboard listener's class switches, and the combos registered
    // with Windows.
    crate::clipboard::apply_classes(&fresh);
    crate::rebind_from_config(&app, &fresh);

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
        outbound: crate::netpolicy::OUTBOUND
            .iter()
            .map(|row| OutboundKind {
                id: row.id.to_string(),
                what: row.what.to_string(),
                when: row.when.to_string(),
                hosts: row.hosts.iter().map(|h| h.to_string()).collect(),
                user_initiated: row.user_initiated,
            })
            .collect(),
    }
}

#[derive(Serialize, Clone, Debug)]
pub struct NetworkPolicy {
    /// PR-8's one unattended outbound call, by origin.
    pub updater_origin: String,
    /// Every host the PA-52 gate allows this build's source to name.
    pub hosts: Vec<String>,
    /// PR-8's kinds of outbound request, so the Privacy page can list them
    /// rather than restate them in prose that can go out of date.
    pub outbound: Vec<OutboundKind>,
}

/// One `netpolicy::Outbound` row, as the frontend sees it.
#[derive(Serialize, Clone, Debug)]
pub struct OutboundKind {
    pub id: String,
    pub what: String,
    pub when: String,
    pub hosts: Vec<String>,
    pub user_initiated: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    /// PR-2's acceptance, over the roots this build actually writes to:
    /// anything on disk that the table does not claim fails.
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

    /// The things under a real root that are on disk, are not Flux stores,
    /// and never will be. Named here with the reason rather than passed over in
    /// the walk, because a skip nobody can read is an allow-list.
    ///
    /// The two executables are what a pre-0.2 NSIS install left behind: it
    /// installed per-user into `%LocalAppData%\<product>`, the folder §6.2
    /// defines as the local data root. PA-12 landed (`bundle.targets` is
    /// `["msi"]`, per-machine to `%ProgramFiles%\Flux\`), so a 0.2 install
    /// never puts them here — but a machine that had 0.1 still has them until
    /// it is uninstalled, and an executable is never a store.
    fn not_a_store(root: Root, rel: &str) -> bool {
        match root {
            // WebView2's own user-data folder. Tauri points the webview at the
            // app data directory, so the runtime's cache and its lock files
            // land beside Flux's stores; they are the runtime's to write and to
            // clear, Flux never reads them, and PR-3's wipe leaves them alone.
            // `icons`: PA-42's *old* icon cache location. It is claimed by the
            // `icons` row under the local root now, and a machine that has not
            // yet had the migration run — or whose old directory could not be
            // removed — still has one here. It is not an unclaimed store; it is
            // the same store, at the address this build has stopped writing to.
            Root::Roaming => rel == "EBWebView" || rel == "icons",
            Root::Local => rel == "flux.exe" || rel == "uninstall.exe",
        }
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
            if claim(root, &child).is_some() || not_a_store(root, &child) {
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

    /// The roaming root, as this build's own manifest defines it.
    ///
    /// `app_data_dir()` needs an `AppHandle` and a unit test has none, so the
    /// identifier is read from `tauri.conf.json` — the same file Tauri resolves
    /// it from at run time — rather than spelled a second time here, where it
    /// could drift from the folder the app actually writes to.
    fn roaming_root() -> Option<PathBuf> {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))
            .expect("tauri.conf.json should parse");
        let id = conf.get("identifier")?.as_str()?;
        dirs::data_dir().map(|d| d.join(id))
    }

    /// PR-2's acceptance: **the data roots this build actually writes to**,
    /// walked, with every entry checked against the table.
    ///
    /// Not a fixture tree. A test that fabricates its own tree and walks it
    /// asserts that the fixture agrees with the table, which cannot catch a
    /// store nobody remembered to add to either — the requirement says so in as
    /// many words. A root that does not exist yet is not a failure: a fresh
    /// machine has written nothing, and the table is still true of it.
    #[test]
    fn every_path_on_disk_has_a_row() {
        let mut offences = Vec::new();
        for (root, base) in [
            (Root::Roaming, roaming_root()),
            (Root::Local, crate::diag::local_root()),
        ] {
            let Some(base) = base else { continue };
            if !base.is_dir() {
                continue;
            }
            walk(root, &base, "", &mut offences);
        }
        assert!(
            offences.is_empty(),
            "these are on disk and no inventory row claims them: {offences:?}"
        );
    }

    /// The other direction, which the walk above can only demonstrate on a
    /// machine that is already broken: a store with no row has to be found.
    #[test]
    fn a_store_with_no_row_fails_the_walk() {
        let dir = std::env::temp_dir().join(format!("flux-inv-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);

        touch(&dir.join("store").join("snippets.json"));
        touch(&dir.join("store").join("semantic.sqlite"));

        let mut offences = Vec::new();
        walk(Root::Local, &dir, "", &mut offences);
        assert_eq!(offences, vec!["Local: store/semantic.sqlite".to_string()]);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_config_is_the_one_row_a_wipe_rewrites_rather_than_removes() {
        // PR-3: everything goes except the config, which comes back as defaults.
        let kept: Vec<&str> = INVENTORY.iter().filter(|r| !r.wipe).map(|r| r.id).collect();
        assert_eq!(kept, vec!["config"]);
    }

    /// A row with several files on disk — the config backups are the reason
    /// `Shape::Prefix` exists — is one line in the report, not one per file.
    #[test]
    fn a_row_with_many_siblings_is_reported_once() {
        let dir = std::env::temp_dir().join(format!("flux-wipe-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let siblings: Vec<PathBuf> = [
            "flux.config.json.bak",
            "flux.config.json.v1.bak",
            "flux.config.json.v2.bak",
        ]
        .iter()
        .map(|name| {
            let path = dir.join(name);
            touch(&path);
            path
        })
        .collect();

        let mut report = WipeReport::default();
        wipe_row("Config backups", siblings, &mut report);

        assert_eq!(report.removed, vec!["Config backups".to_string()]);
        assert!(report.failed.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A row nothing on disk answers to is not "removed" either.
    #[test]
    fn a_row_with_nothing_on_disk_is_not_reported_at_all() {
        let mut report = WipeReport::default();
        wipe_row(
            "Launch history",
            vec![std::env::temp_dir().join("flux-not-a-file-that-exists")],
            &mut report,
        );
        assert!(report.removed.is_empty());
        assert!(report.failed.is_empty());
    }

    #[test]
    fn the_network_line_names_every_allowed_host() {
        let policy = network_policy();
        assert_eq!(policy.hosts.len(), crate::netpolicy::ALLOWED_HOSTS.len());
        assert!(policy.hosts.iter().any(|h| h == "github.com"));
        assert_eq!(policy.updater_origin, "https://github.com");
    }

    /// PR-8 as amended: three kinds, and the weather one is there — the clause
    /// that used to say "exactly two" was false for as long as the card shipped.
    #[test]
    fn the_network_line_lists_every_kind_of_outbound_request() {
        let policy = network_policy();
        let ids: Vec<&str> = policy.outbound.iter().map(|k| k.id.as_str()).collect();
        assert_eq!(ids, vec!["updater", "web_search", "weather"]);
        let weather = policy
            .outbound
            .iter()
            .find(|k| k.id == "weather")
            .expect("the weather row");
        assert!(
            weather.user_initiated,
            "the card is off until you turn it on"
        );
        assert_eq!(weather.hosts.len(), 2, "a place lookup and a forecast");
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

    // -- PA-42: the icon cache moves to the local root ----------------------

    fn icon_dirs(tag: &str) -> (PathBuf, PathBuf) {
        let base = std::env::temp_dir().join(format!("flux-icons-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        (
            base.join("roaming").join("icons"),
            base.join("local").join("icons"),
        )
    }

    /// PA-42's first acceptance: "with a populated old cache present, first run
    /// leaves the new location populated and the old directory gone".
    #[test]
    fn the_icon_cache_moves_and_the_old_directory_goes() {
        let (old, new) = icon_dirs("moved");
        std::fs::create_dir_all(&old).expect("a temporary old cache");
        std::fs::write(old.join("0123456789abcdef.png"), b"a cached icon").expect("written");
        // The negative cache is a zero-byte file and carries as much meaning as
        // a PNG does: losing it means every failed extraction is retried.
        std::fs::write(old.join("fedcba9876543210.png"), b"").expect("written");

        migrate_icon_cache(&old, &new);

        assert!(!old.exists(), "the old directory is gone");
        assert_eq!(
            std::fs::read(new.join("0123456789abcdef.png")).expect("moved"),
            b"a cached icon"
        );
        assert_eq!(
            std::fs::metadata(new.join("fedcba9876543210.png"))
                .expect("moved")
                .len(),
            0,
            "the negative cache moves with the rest"
        );

        let _ = std::fs::remove_dir_all(old.parent().and_then(|p| p.parent()).expect("a base"));
    }

    /// PA-42's second: "with the old directory read-only, first run still
    /// starts and logs". Copying out of it is still allowed, so the new
    /// location ends up populated; removing it is not, so the old copy stays
    /// where it is rather than the run failing.
    ///
    /// The undeletable state is produced by holding a file open against
    /// deletion rather than by setting the read-only attribute, because
    /// `remove_dir_all` clears that attribute itself on Windows and would
    /// succeed. A handle nobody will release is also the failure that actually
    /// happens in the field — an indexer or an AV scanner reading the cache —
    /// and it is the same class: a file this process cannot delete.
    #[test]
    fn an_old_cache_that_cannot_be_removed_is_copied_and_left_alone() {
        use std::os::windows::fs::OpenOptionsExt;

        let (old, new) = icon_dirs("undeletable");
        std::fs::create_dir_all(&old).expect("a temporary old cache");
        let file = old.join("00000000deadbeef.png");
        std::fs::write(&file, b"a cached icon").expect("written");
        let held = std::fs::OpenOptions::new()
            .read(true)
            // FILE_SHARE_READ and nothing else: another reader may still copy
            // the bytes out, which is the half of the migration that has to
            // keep working, but nobody may delete it.
            .share_mode(1)
            .open(&file)
            .expect("the file opens");

        migrate_icon_cache(&old, &new);

        assert!(
            new.join("00000000deadbeef.png").is_file(),
            "the new location is populated"
        );
        assert!(
            old.is_dir(),
            "a directory that could not be removed is left where it is"
        );

        drop(held);
        let _ = std::fs::remove_dir_all(old.parent().and_then(|p| p.parent()).expect("a base"));
    }

    /// The move is once, not once a launch: a cache the user has since emptied
    /// must not be refilled from an old directory that was left behind.
    ///
    /// "Once" is the marker, not the directory: the new location existing is
    /// what a half-finished copy also looks like, and the test below is the
    /// half-finished one.
    #[test]
    fn an_existing_new_cache_is_never_overwritten() {
        let (old, new) = icon_dirs("existing");
        std::fs::create_dir_all(&old).expect("a temporary old cache");
        std::fs::create_dir_all(&new).expect("a temporary new cache");
        std::fs::write(new.join(ICON_MIGRATION_MARKER), []).expect("a finished migration");
        std::fs::write(old.join("1111111111111111.png"), b"old").expect("written");

        migrate_icon_cache(&old, &new);

        assert!(
            !new.join("1111111111111111.png").exists(),
            "the new location already existed, so nothing was moved into it"
        );
        assert!(old.is_dir(), "and the old one is not touched either");

        let _ = std::fs::remove_dir_all(old.parent().and_then(|p| p.parent()).expect("a base"));
    }

    /// A copy that half failed is not a migration. Without the marker the new
    /// directory merely existing was taken for a finished move, so whatever the
    /// failed half held was never copied again and the old directory sat there
    /// for the life of the install holding the only copy.
    ///
    /// The failure is produced the way the read-only case above is: a handle
    /// opened with no sharing at all, so this process cannot even read the file
    /// and `fs::copy` fails.
    #[test]
    fn a_half_copied_cache_is_migrated_again_on_the_next_launch() {
        use std::os::windows::fs::OpenOptionsExt;

        let (old, new) = icon_dirs("partial");
        std::fs::create_dir_all(&old).expect("a temporary old cache");
        std::fs::write(old.join("2222222222222222.png"), b"copyable").expect("written");
        let blocked = old.join("3333333333333333.png");
        std::fs::write(&blocked, b"unreadable while held").expect("written");
        let held = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&blocked)
            .expect("the file opens");

        migrate_icon_cache(&old, &new);

        assert!(
            !new.join("3333333333333333.png").exists(),
            "the blocked file could not be copied"
        );
        assert!(
            !new.join(ICON_MIGRATION_MARKER).exists(),
            "and a half-copied cache is not marked as migrated"
        );
        assert!(old.is_dir(), "so the only copy of it is still where it was");

        drop(held);
        migrate_icon_cache(&old, &new);

        assert_eq!(
            std::fs::read(new.join("3333333333333333.png")).expect("copied on the retry"),
            b"unreadable while held"
        );
        assert!(new.join(ICON_MIGRATION_MARKER).is_file(), "and now marked");
        assert!(!old.exists(), "the old directory goes with the retry");

        let _ = std::fs::remove_dir_all(old.parent().and_then(|p| p.parent()).expect("a base"));
    }

    /// The copy loop takes files and skips directories, and the removal used to
    /// take everything: a subdirectory under the old cache was deleted without
    /// ever having been copied. Nothing Flux writes there puts one in, so this
    /// is about whatever else ended up in that folder — and deleting a user's
    /// data because it was in the way is not a migration.
    #[test]
    fn a_subdirectory_under_the_old_cache_is_not_deleted() {
        let (old, new) = icon_dirs("nested");
        std::fs::create_dir_all(old.join("keepme")).expect("a temporary old cache");
        std::fs::write(old.join("4444444444444444.png"), b"an icon").expect("written");
        std::fs::write(old.join("keepme").join("notes.txt"), b"not ours").expect("written");

        migrate_icon_cache(&old, &new);

        assert_eq!(
            std::fs::read(old.join("keepme").join("notes.txt")).expect("still there"),
            b"not ours",
            "the subdirectory the copy skipped is the subdirectory the removal skips"
        );
        assert!(
            new.join("4444444444444444.png").is_file(),
            "the files beside it moved"
        );
        assert!(
            new.join(ICON_MIGRATION_MARKER).is_file(),
            "and the move is finished, so it is not attempted again"
        );

        let _ = std::fs::remove_dir_all(old.parent().and_then(|p| p.parent()).expect("a base"));
    }

    /// The row and the resolvers have to agree, and the only thing that would
    /// otherwise notice them drifting apart is a user whose icons stopped
    /// appearing in Settings → Privacy.
    #[test]
    fn the_inventory_row_names_the_root_the_resolver_uses() {
        let row = INVENTORY
            .iter()
            .find(|r| r.id == "icons")
            .expect("the icon cache has a row");
        assert_eq!(row.root, Root::Local, "PA-42 moved it off the roaming root");
        assert_eq!(row.rel, "icons");
        let root = crate::diag::local_root().expect("a local data root");
        assert!(
            root.join(row.rel).ends_with("Flux\\icons"),
            "the row resolves to the directory `icon_cache_dir` returns"
        );
    }
}
