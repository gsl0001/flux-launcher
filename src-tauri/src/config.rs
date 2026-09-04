use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{AppHandle, Manager};

const CONFIG_FILE: &str = "flux.config.json";

/// The range the dim slider offers, enforced here as well as there.
///
/// `opacity` is the alpha of the full-screen dim, and the config file is
/// hand-editable: a 0 written by hand meant no dim at all, which took every
/// panel's backdrop down to the raw desktop and every contrast guarantee with
/// it. The frontend cannot be the only thing holding this, because the value it
/// reads has already been loaded by then.
const OPACITY_MIN: f32 = 0.5;
const OPACITY_MAX: f32 = 1.0;

/// The range the launch strip's row length offers, enforced here as well as
/// there. Below three a "row" is barely a row; above fifteen a strip is wider
/// than most of the screen it is meant to sit on the edge of.
const COLUMNS_MIN: usize = 3;
const COLUMNS_MAX: usize = 15;

/// The clipboard history's byte budget and the range Settings offers, CL-11.
/// Taken from the store rather than restated, so the clamp the config applies
/// on load and the clamp the store applies on write cannot drift apart.
use crate::clipboard_store::{
    DEFAULT_BUDGET_BYTES as CLIPBOARD_BUDGET_DEFAULT, MAX_BUDGET_BYTES as CLIPBOARD_BUDGET_MAX,
    MIN_BUDGET_BYTES as CLIPBOARD_BUDGET_MIN,
};

#[derive(Serialize, Deserialize, Clone)]
#[serde(default)]
pub struct FluxConfig {
    pub onboarded: bool,
    pub hotkey: String,
    pub accent: String,
    /// How panels are drawn: "glass" | "solid" | "minimal". Unknown values
    /// resolve to glass in the frontend rather than rendering untokenised.
    pub surface: String,
    /// How much the overlay shows: "workbench" | "sheet". Unknown values
    /// resolve to workbench in the frontend, which is what every install had
    /// before the setting existed.
    pub layout: String,
    /// Animation preset: "instant" | "subtle" | "smooth" | "cinematic".
    /// Defaults to subtle, which is exactly the behaviour before presets
    /// existed — an existing install moves identically until it is changed.
    pub motion: String,
    pub autostart: bool,
    /// Whether window previews keep refreshing while the overlay is up.
    ///
    /// Off by default (PA-24). Windows draws a yellow capture border around
    /// anything Windows.Graphics.Capture has a session open on, and suppressing
    /// it needs a restricted capability an unpackaged app cannot have — so the
    /// default is one still per showing, where the border is a flash rather
    /// than a frame left painted on every previewed window. Turning this on
    /// restores continuous capture at 1 Hz, and the Settings copy says plainly
    /// what that costs.
    pub live_window_previews: bool,
    /// Whether the desktop widget layer is up. Off by default: it is furniture
    /// on the user's desktop, and furniture nobody asked for is clutter.
    pub widgets: bool,
    /// Where each card was left, in physical pixels, keyed by card name. A card
    /// with no entry has never been moved and places itself on first paint.
    /// Written by the cards as they are dragged, not by Settings.
    pub widget_pos: BTreeMap<String, [f64; 2]>,
    /// How big each card was pulled, as a multiplier on its drawn size, keyed by
    /// card name. A card with no entry is at 1.0. Written by the cards as their
    /// corner is dragged, not by Settings.
    pub widget_scale: BTreeMap<String, f64>,
    /// Which cards the panel draws, in the order it draws them. An unknown name
    /// is skipped rather than rejected, so a config from a newer build loses a
    /// card instead of failing to load.
    pub widget_cards: Vec<String>,
    /// How the widgets are dressed. The names live in `widgetTheme.ts` rather
    /// than being listed here, because a list in a comment is a list that goes
    /// stale — this one already had, naming four of the seven. Unknown values
    /// resolve to slate in the frontend, which is what every install looked
    /// like before the setting existed.
    pub widget_theme: String,
    /// Which utilities the tools card draws, in the order it draws them. An
    /// unknown id is skipped rather than rejected, so a config from a newer
    /// build loses a tile instead of failing to load — the same rule
    /// `widget_cards` follows.
    pub widget_tools: Vec<String>,
    /// Whether the launch strip runs down the screen instead of across it.
    /// The count below then means tiles per column rather than per row — the
    /// strip is the same strip, turned.
    pub launch_vertical: bool,
    /// How many tiles fit across the launch strip. The tiles are sized to
    /// divide the card's width by this, so it is a density control as much as
    /// a count.
    pub launch_columns: usize,
    /// Where the weather card looks. Empty means unset, and the card says so
    /// rather than guessing from an IP address — a location lookup nobody asked
    /// for is a network call about the user, not for them.
    pub weather_place: String,
    pub opacity: f32,
    pub pins: Vec<String>,
    pub workspaces: Vec<Workspace>,
    /// The user's own `/commands`. Built-ins are not in here — they ship in
    /// `customCommands.ts` and need no storage, so this file holds only what
    /// somebody actually wrote.
    pub commands: Vec<CustomCommand>,

    // Clipboard history — section 04, CL-8 through CL-12 --------------------
    /// Whether Flux keeps a clipboard history at all. **Off until the user
    /// says otherwise** (CL-9 / OB-7): the listener is not installed while this
    /// is false, so a fresh profile records nothing.
    pub clipboard_enabled: bool,
    /// The byte budget the history is kept under (CL-12). Clamped to
    /// 128 MiB..=8 GiB on load as well as in the UI.
    pub clipboard_budget_bytes: u64,
    /// An optional age limit, applied on startup and hourly. `None` — the
    /// default — is "until I delete it".
    pub clipboard_max_age_days: Option<u32>,
    /// Exe base names whose copies are never recorded (CL-8). Case-insensitive,
    /// no paths, no globs.
    pub clipboard_exclude: Vec<String>,
    /// The global shortcut that opens the clipboard view directly — section
    /// 05's KB-1 row.
    pub clipboard_hotkey: String,

    // Audio devices — section 04, AU-3 and AU-5 -----------------------------
    /// Keeps the communications role on whatever device already has it, so a
    /// headset stays the meeting device while everything else moves (AU-3).
    /// False — the default — sets all three roles, which is what makes a switch
    /// look like a switch rather than leaving system sounds behind.
    pub audio_keep_comms_device: bool,
    /// Endpoint ids the cycle hotkey walks, in order (AU-5). Empty means every
    /// active render endpoint in enumeration order. An id that is not currently
    /// connected is skipped rather than dropped — the device may be a dock the
    /// user plugs in every morning — which is why nothing here prunes.
    pub audio_favourites: Vec<String>,
    /// The combo that moves the default output to the next device — section
    /// 05's KB-1 row for this action.
    pub audio_cycle_hotkey: String,

    // Quick toggles — section 04, QT-1 and QT-2 -----------------------------
    /// Which toggles the card draws, in the order it draws them. An unknown id
    /// is skipped rather than rejected, the same rule `widget_tools` follows:
    /// a config from a newer build loses a tile instead of failing to load.
    pub quick_toggles: Vec<String>,
    /// Night light and Focus assist (QT-2). Off by default and labelled
    /// experimental, because both depend on undocumented Windows internals and
    /// may stop working after an update.
    pub quick_toggles_experimental: bool,
    /// Writes only `AppsUseLightTheme`, leaving the taskbar light (QT-1).
    pub dark_mode_apps_only: bool,

    // Snippets — section 04, SN-8 and SN-11 ---------------------------------
    /// Whether the trigger hook is installed at all (SN-8). **`false`, and the
    /// default is not negotiable**: the overlay path (SN-9) is a complete
    /// feature without it, and PA-19 sanctions the one `WH_KEYBOARD_LL` in the
    /// product only on the condition that the user turned it on knowing what it
    /// is. Nothing installs a hook while this is false.
    pub snippets_expand_enabled: bool,
    /// Exe base names expansion never fires in (SN-11). Case-insensitive, no
    /// paths, no globs — the same rule `clipboard_exclude` follows.
    /// Terminals are **not** here by default; Settings offers the one-click
    /// "Disable in terminals" preset instead.
    pub snippets_exclude: Vec<String>,
    /// Flips the list above into an allow-list: expand *only* in the exes it
    /// names (SN-11 step 3). An empty allow-list therefore means nowhere, which
    /// is the only reading that is not a trap.
    pub snippets_exclude_is_allowlist: bool,
}

/// The password managers CL-8 ships excluded by default. Not a security
/// boundary — the markers in CL-5 are — but the list costs nothing and covers
/// the apps whose whole job is holding the thing that must never be recorded.
pub fn default_clipboard_exclude() -> Vec<String> {
    [
        "bitwarden.exe",
        "1password.exe",
        "keepass.exe",
        "keepassxc.exe",
        "dashlane.exe",
        "lastpass.exe",
        "enpass.exe",
        "nordpass.exe",
        "protonpass.exe",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect()
}

/// One `/command` the user wrote.
///
/// `kind` is a plain string rather than an enum for the same reason
/// `widget_theme` is: a config written by a newer build must lose a command
/// rather than fail to load, and a stricter reader here would take the whole
/// file down over one unfamiliar word.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct CustomCommand {
    /// Stable across renames — the launch history is keyed on it.
    pub id: String,
    /// What you type after the slash.
    pub name: String,
    /// "url" | "app" | "path" | "action"; resolved in `customCommands.ts`.
    pub kind: String,
    /// The URL template, executable, file path or action id.
    pub target: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub args: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Workspace {
    pub name: String,
    pub icon: String,
    pub apps: Vec<String>,
}

impl Default for FluxConfig {
    fn default() -> Self {
        Self {
            onboarded: false,
            hotkey: "Ctrl+Space".into(),
            accent: "orange".into(),
            surface: "glass".into(),
            layout: "workbench".into(),
            motion: "subtle".into(),
            autostart: false,
            // Off: see the field. The border is the reason, not performance.
            live_window_previews: false,
            widgets: false,
            widget_pos: BTreeMap::new(),
            widget_scale: BTreeMap::new(),
            // Clock and meters: the two that need no setup and no network.
            widget_cards: vec!["clock".into(), "system".into()],
            widget_theme: "slate".into(),
            // The four that open something and cannot cost you work. The rest
            // of the catalogue is added from the card itself.
            widget_tools: vec![
                "lock".into(),
                "clipboard".into(),
                "snipping".into(),
                "terminal".into(),
            ],
            launch_vertical: false,
            launch_columns: 5,
            weather_place: String::new(),
            opacity: 0.85,
            pins: Vec::new(),
            commands: Vec::new(),
            workspaces: Vec::new(),
            clipboard_enabled: false,
            clipboard_budget_bytes: CLIPBOARD_BUDGET_DEFAULT,
            clipboard_max_age_days: None,
            clipboard_exclude: default_clipboard_exclude(),
            clipboard_hotkey: "Ctrl+Alt+V".into(),
            audio_keep_comms_device: false,
            audio_favourites: Vec::new(),
            audio_cycle_hotkey: "Ctrl+Alt+O".into(),
            // The three that are documented APIs and that everybody wants; the
            // power-plan picker is drawn from the machine's own schemes rather
            // than being named here.
            quick_toggles: vec!["wifi".into(), "bluetooth".into(), "dark_mode".into()],
            quick_toggles_experimental: false,
            dark_mode_apps_only: false,
            snippets_expand_enabled: false,
            snippets_exclude: crate::inject::default_exclude(),
            snippets_exclude_is_allowlist: false,
        }
    }
}

/// Reads the config. A missing file yields defaults, and a file that exists but
/// does not parse is moved aside to `<name>.bak` (also yielding defaults) so the
/// user can recover it. Any other I/O failure — a locked file, a permissions
/// problem — is an error rather than defaults, because returning defaults would
/// let the next save overwrite a config that is merely unreadable right now.
pub fn load(path: &Path) -> Result<FluxConfig, String> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(FluxConfig::default()),
        Err(e) => return Err(format!("failed to read {}: {e}", path.display())),
    };

    // Notepad and Windows PowerShell both write a UTF-8 BOM, and serde_json
    // reads those three bytes as a syntax error — so a config someone opened to
    // fix a typo would come back "corrupt" and be replaced by defaults.
    let bytes = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);

    match serde_json::from_slice::<FluxConfig>(bytes) {
        Ok(cfg) => Ok(sanitize(cfg)),
        Err(e) => {
            eprintln!(
                "flux: {} is not valid config JSON (it must be UTF-8; a UTF-16 \
                 save from an editor will not parse): {e}",
                path.display()
            );
            back_up_corrupt(path);
            Ok(FluxConfig::default())
        }
    }
}

/// Brings a parsed config back inside the ranges the UI can express.
///
/// Not a rejection: a file that is merely out of range is still the user's
/// config, so it is pulled to the nearest legal value rather than replaced
/// wholesale by defaults. A NaN has no nearest legal value — `clamp` propagates
/// it — so that one falls back to the default.
fn sanitize(mut cfg: FluxConfig) -> FluxConfig {
    cfg.opacity = if cfg.opacity.is_nan() {
        FluxConfig::default().opacity
    } else {
        cfg.opacity.clamp(OPACITY_MIN, OPACITY_MAX)
    };
    // A hand-edited 0 here would divide the strip's width by nothing.
    cfg.launch_columns = cfg.launch_columns.clamp(COLUMNS_MIN, COLUMNS_MAX);
    // A hand-edited 0 budget would mean the history evicts everything it is
    // handed; the clamp is the same one the store applies (CL-11).
    cfg.clipboard_budget_bytes = cfg
        .clipboard_budget_bytes
        .clamp(CLIPBOARD_BUDGET_MIN, CLIPBOARD_BUDGET_MAX);
    // Base names only: a path or a glob here would silently match nothing, and
    // the user would think a password manager was excluded when it was not.
    cfg.clipboard_exclude = cfg
        .clipboard_exclude
        .into_iter()
        .map(|e| e.trim().to_lowercase())
        .filter(|e| !e.is_empty() && !e.contains(['\\', '/', '*', '?']))
        .collect();
    // A blank entry in either of these would be an id nothing matches, drawn
    // as a missing tile or silently skipped in the cycle. Dropped on load so
    // the file the user reads back says what Flux actually does. Duplicates go
    // the same way: a favourite listed twice would make the cycle stutter.
    cfg.audio_favourites = dedup_non_empty(cfg.audio_favourites);
    cfg.quick_toggles = dedup_non_empty(cfg.quick_toggles);
    // SN-11: exe base names, same rule and same reason as `clipboard_exclude`.
    // A path or a glob here would match nothing and the user would believe an
    // app was excluded when it was not — which on this list means a snippet
    // typed into somewhere it should never have been typed.
    cfg.snippets_exclude = dedup_non_empty(
        cfg.snippets_exclude
            .into_iter()
            .map(|e| e.trim().to_lowercase())
            .filter(|e| !e.contains(['\\', '/', '*', '?']))
            .collect(),
    );
    cfg
}

/// Trims, drops the empties and keeps the first of any repeat, preserving order
/// — both lists above are draw or visit orders, so order is the content.
fn dedup_non_empty(values: Vec<String>) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    values
        .into_iter()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty() && seen.insert(v.clone()))
        .collect()
}

fn back_up_corrupt(path: &Path) {
    let mut name = path.as_os_str().to_owned();
    name.push(".bak");
    let backup = PathBuf::from(name);

    // ponytail: one backup slot, so a second corruption is kept rather than
    // overwriting the first. Upgrade path: timestamped backups if this ever
    // needs history.
    if backup.exists() {
        eprintln!(
            "flux: keeping existing {}; corrupt config left in place",
            backup.display()
        );
        return;
    }

    if let Err(e) = std::fs::rename(path, &backup) {
        eprintln!(
            "flux: failed to back up corrupt config to {}: {e}",
            backup.display()
        );
    }
}

/// Writes `bytes` to `path` without ever leaving a half-written file there.
///
/// The write lands on a temp file first and is renamed into place, because a
/// process that dies mid-write would otherwise truncate the real one — and the
/// next read would treat that as corruption and move it aside.
pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("could not create {parent:?}: {e}"))?;
    }
    // Appended to the whole name rather than replacing the extension:
    // `with_extension` turns `flux.config.json` into `flux.config.tmp`, which is
    // both a plausible real filename and one that two callers whose names differ
    // only after the first dot would collide on.
    //
    // The pid and counter make it unique per call. Callers are expected to
    // serialise their own read-modify-write — `usage::record_launch` holds a lock
    // for exactly that reason — but a shared temp name turns a lost update into a
    // corrupted file, because two writers truncating the same temp can get their
    // bytes interleaved and then renamed over the real thing. Belt to that lock's
    // braces; not a substitute for it.
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(format!(
        ".{}.{}.tmp",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    let tmp = PathBuf::from(tmp);
    std::fs::write(&tmp, bytes).map_err(|e| format!("could not write {tmp:?}: {e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| {
        // A unique name is not self-cleaning the way a fixed one was: a failed
        // rename would leave this file behind forever.
        let _ = std::fs::remove_file(&tmp);
        format!("could not replace {path:?}: {e}")
    })
}

/// Writes via a temp file and renames over the target, so an interrupted write
/// cannot leave a truncated config behind.
pub fn save(path: &Path, cfg: &FluxConfig) -> Result<(), String> {
    let json = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    write_atomic(path, json.as_bytes())
}

/// Where the config lives. Also read at startup by `lib.rs`, which needs the
/// hotkey before any window or command exists.
pub fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join(CONFIG_FILE))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_config(app: AppHandle) -> Result<FluxConfig, String> {
    load(&config_path(&app)?)
}

#[tauri::command]
pub fn set_config(app: AppHandle, cfg: FluxConfig) -> Result<(), String> {
    save(&config_path(&app)?, &cfg)?;
    // Settings is a different window from the widgets, and they read the config
    // once when they open. Without this, changing the theme there would restyle
    // nothing until the next restart.
    crate::widgets::announce_change(&app);

    // The backend's own copies of the audio and toggle settings (AU-3, AU-5,
    // QT-1, QT-2). They are read into process state at startup so that neither
    // a keystroke nor a hotkey has to touch the disk, which means a save has to
    // hand them the new values — otherwise turning a toggle on in Settings
    // would take a restart to do anything. Re-seeding also drops the caches
    // those settings feed.
    crate::audio_devices::init(cfg.audio_keep_comms_device, cfg.audio_favourites.clone());
    crate::toggles::init(
        cfg.quick_toggles_experimental,
        cfg.dark_mode_apps_only,
        cfg.quick_toggles.clone(),
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// Each test gets its own temp dir so they can run in parallel without
    /// fighting over the same config file.
    fn temp_dir(tag: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("flux-config-test-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn fixture() -> FluxConfig {
        FluxConfig {
            onboarded: true,
            hotkey: "Alt+Space".into(),
            accent: "purple".into(),
            surface: "solid".into(),
            layout: "sheet".into(),
            motion: "cinematic".into(),
            autostart: true,
            live_window_previews: true,
            widgets: true,
            widget_pos: BTreeMap::from([("clock".to_string(), [120.0, 80.0])]),
            widget_scale: BTreeMap::from([("clock".to_string(), 1.25)]),
            widget_cards: vec!["clock".into(), "weather".into()],
            widget_theme: "paper".into(),
            widget_tools: vec!["lock".into(), "terminal".into()],
            launch_vertical: true,
            launch_columns: 6,
            weather_place: "Vancouver".into(),
            opacity: 0.5,
            pins: vec!["C:\\a.exe".into(), "C:\\b.exe".into()],
            commands: vec![CustomCommand {
                id: "c1".into(),
                name: "gh".into(),
                kind: "url".into(),
                target: "https://github.com/search?q={query}".into(),
                args: None,
                description: Some("Search GitHub".into()),
            }],
            workspaces: vec![Workspace {
                name: "Dev".into(),
                icon: "code".into(),
                apps: vec!["C:\\code.exe".into()],
            }],
            // The clipboard settings are not what this fixture is about, and a
            // field added there should not mean editing every test here.
            ..FluxConfig::default()
        }
    }

    #[test]
    fn load_missing_path_returns_defaults() {
        let dir = temp_dir("missing");
        let cfg = load(&dir.join("flux.config.json")).unwrap();

        assert_eq!(cfg.hotkey, "Ctrl+Space");
        assert_eq!(cfg.accent, "orange");
        assert_eq!(cfg.surface, "glass");
        assert_eq!(cfg.motion, "subtle");
        assert_eq!(cfg.opacity, 0.85);
        assert!(!cfg.onboarded);
        assert!(cfg.pins.is_empty());
        assert!(cfg.workspaces.is_empty());

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn save_then_load_round_trips() {
        let dir = temp_dir("roundtrip");
        // nested path proves save creates parent dirs
        let path = dir.join("nested").join("flux.config.json");
        let original = fixture();

        save(&path, &original).unwrap();
        let loaded = load(&path).unwrap();

        assert_eq!(loaded.onboarded, original.onboarded);
        assert_eq!(loaded.hotkey, original.hotkey);
        assert_eq!(loaded.accent, original.accent);
        assert_eq!(loaded.surface, original.surface);
        assert_eq!(loaded.motion, original.motion);
        assert_eq!(loaded.autostart, original.autostart);
        assert_eq!(loaded.live_window_previews, original.live_window_previews);
        assert_eq!(loaded.opacity, original.opacity);
        // The whole command, not just its count: `kind` and `target` are what a
        // stricter reader would have choked on, and `args: None` must survive a
        // `skip_serializing_if` round trip rather than coming back as a string.
        assert_eq!(loaded.commands, original.commands);
        assert_eq!(loaded.pins, original.pins);
        assert_eq!(loaded.workspaces.len(), 1);
        assert_eq!(loaded.workspaces[0].name, "Dev");
        assert_eq!(loaded.workspaces[0].icon, "code");
        assert_eq!(loaded.workspaces[0].apps, vec!["C:\\code.exe".to_string()]);

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn load_corrupt_file_backs_it_up_and_returns_defaults() {
        let dir = temp_dir("corrupt");
        let path = dir.join("flux.config.json");
        let corrupt = b"{ this is not json";
        std::fs::write(&path, corrupt).unwrap();

        let cfg = load(&path).unwrap();

        assert_eq!(cfg.hotkey, "Ctrl+Space");
        let backup = dir.join("flux.config.json.bak");
        assert!(backup.exists(), "corrupt file should be renamed to .bak");
        assert_eq!(std::fs::read(&backup).unwrap(), corrupt);
        assert!(
            !path.exists(),
            "corrupt file should have been moved, not copied"
        );

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn partial_config_fills_missing_fields_from_defaults() {
        let dir = temp_dir("migrate");
        let path = dir.join("flux.config.json");
        std::fs::write(&path, r#"{"onboarded": true}"#).unwrap();

        let cfg = load(&path).unwrap();

        assert!(cfg.onboarded);
        assert_eq!(cfg.hotkey, "Ctrl+Space");
        assert_eq!(cfg.accent, "orange");
        // The two fields an existing install's file predates.
        assert_eq!(cfg.surface, "glass");
        assert_eq!(cfg.motion, "subtle");
        assert_eq!(cfg.opacity, 0.85);
        assert!(!cfg.autostart);
        // A config predating the setting reads as off, which is the default the
        // yellow capture border forces (PA-24).
        assert!(!cfg.live_window_previews);
        assert!(cfg.pins.is_empty());
        assert!(cfg.workspaces.is_empty());
        assert!(
            !dir.join("flux.config.json.bak").exists(),
            "a partial config is valid, not corrupt"
        );

        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A hand-edited file is the only way to get here, and a 0 there used to
    /// mean "no dim", which took the panels' backdrop down to the raw desktop.
    #[test]
    fn hand_edited_opacity_is_clamped_to_the_slider_range() {
        let dir = temp_dir("opacity");
        let path = dir.join("flux.config.json");

        for (written, expected) in [
            (r#"{"opacity": 0}"#, OPACITY_MIN),
            (r#"{"opacity": 0.2}"#, OPACITY_MIN),
            (r#"{"opacity": 1.9}"#, OPACITY_MAX),
            (r#"{"opacity": -3}"#, OPACITY_MIN),
            // In range, so it must survive untouched.
            (r#"{"opacity": 0.7}"#, 0.7),
        ] {
            std::fs::write(&path, written).unwrap();
            let cfg = load(&path).unwrap();
            assert_eq!(cfg.opacity, expected, "loading {written}");
        }

        assert!(
            !dir.join("flux.config.json.bak").exists(),
            "an out-of-range value is clamped, not treated as corruption"
        );

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn utf8_bom_is_not_corruption() {
        let dir = temp_dir("bom");
        let path = dir.join("flux.config.json");
        let mut bytes = vec![0xEF, 0xBB, 0xBF];
        bytes.extend_from_slice(br#"{"hotkey": "Alt+Space"}"#);
        std::fs::write(&path, &bytes).unwrap();

        let cfg = load(&path).unwrap();

        assert_eq!(cfg.hotkey, "Alt+Space");
        assert!(
            !dir.join("flux.config.json.bak").exists(),
            "a BOM is how Notepad saves, not corruption"
        );

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn save_leaves_no_temp_file_behind() {
        let dir = temp_dir("atomic");
        let path = dir.join("flux.config.json");

        save(&path, &fixture()).unwrap();

        assert!(path.exists());
        // Scanned rather than named: an assertion spelling out one temp
        // filename silently stops testing anything the moment the scheme
        // changes, which is exactly what happened when the write was extracted
        // into `write_atomic` and the name went from `flux.config.json.tmp` to
        // `flux.config.tmp`.
        let leftovers: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|name| name.ends_with(".tmp"))
            .collect();
        assert!(
            leftovers.is_empty(),
            "temp files left behind: {leftovers:?}"
        );

        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Two writers racing on one path must each land a whole file. With a fixed
    /// temp name they share it, and one truncating it mid-write of the other
    /// leaves spliced bytes to be renamed into place.
    #[test]
    fn concurrent_writes_never_splice_two_payloads_together() {
        let dir = temp_dir("race");
        let path = dir.join("flux.config.json");
        let payloads: Vec<Vec<u8>> = (0..8u8)
            .map(|i| vec![b'a' + i; 4096 * (i as usize + 1)])
            .collect();

        std::thread::scope(|scope| {
            for payload in &payloads {
                let path = path.clone();
                scope.spawn(move || write_atomic(&path, payload).unwrap());
            }
        });

        let landed = std::fs::read(&path).unwrap();
        assert!(
            payloads.contains(&landed),
            "the file should be exactly one writer's bytes, got {} bytes starting {:?}",
            landed.len(),
            &landed[..8.min(landed.len())]
        );

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn existing_backup_is_not_clobbered() {
        let dir = temp_dir("keepbak");
        let path = dir.join("flux.config.json");
        let backup = dir.join("flux.config.json.bak");
        std::fs::write(&backup, b"first corruption").unwrap();
        std::fs::write(&path, b"second corruption").unwrap();

        let cfg = load(&path).unwrap();

        assert_eq!(cfg.hotkey, "Ctrl+Space");
        assert_eq!(std::fs::read(&backup).unwrap(), b"first corruption");

        std::fs::remove_dir_all(&dir).unwrap();
    }
}
