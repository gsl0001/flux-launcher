use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{AppHandle, Manager};

const CONFIG_FILE: &str = "flux.config.json";

/// The shape this build writes (PA-40).
///
/// 1 — everything before the `schema` key existed.
/// 2 — the accent aliases (`orange`, `purple`) normalised on disk.
///
/// Moving this means adding a step to `MIGRATIONS`, a fixture test for that
/// step, and a `CHANGELOG.md` line (PA-22).
pub const CURRENT_SCHEMA: u32 = 2;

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

// The clipboard history's byte budget and the range Settings offers, CL-11.
// Imported from the store rather than restated here, so the clamp the config
// applies on load and the clamp the store applies on write cannot drift apart.
use crate::clipboard_store::{
    DEFAULT_BUDGET_BYTES as CLIPBOARD_BUDGET_DEFAULT, MAX_BUDGET_BYTES as CLIPBOARD_BUDGET_MAX,
    MIN_BUDGET_BYTES as CLIPBOARD_BUDGET_MIN,
};

/// One module on the overlay's right column (`FluxConfig::sidebar`).
///
/// `default` because the one on `FluxConfig` does not reach a nested struct: an
/// entry missing a field would otherwise fail the whole parse and the file would
/// be treated as corrupt. Missing becomes empty, and `sanitize` drops it.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(default)]
pub struct SidebarEntry {
    /// A module id from the frontend's catalogue (`sidebarModules.ts`).
    pub id: String,
    /// `small`, `wide` or `large`.
    pub size: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(default)]
pub struct FluxConfig {
    /// Which shape this file is in (PA-40). A file with no `schema` key is
    /// schema 1 — every file in the wild before this field existed. `load`
    /// runs the migration chain up to `CURRENT_SCHEMA` before deserialising,
    /// so by the time this struct exists the number is always the current one
    /// *or* higher, and higher means a downgrade that must never be written
    /// back.
    pub schema: u32,
    pub onboarded: bool,
    pub hotkey: String,
    pub accent: String,
    /// How panels are drawn: "noir" | "glass" | "solid" | "minimal" |
    /// "liquid". Unknown
    /// values resolve to noir in the frontend rather than rendering untokenised.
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
    /// Whether the user has pressed Connect on the weather card. Off until
    /// they do: naming a place is not the same as agreeing to send it.
    pub weather_connect: bool,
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
    /// Opens Flux with the theme turned off. Unbound by default: it is a way
    /// out of a broken theme, not a feature everyone wants a key for.
    pub safe_mode_hotkey: String,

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
    /// The overlay's right column as the user arranged it in edit mode, in draw
    /// order. Empty means never arranged, and the frontend draws its default.
    /// The ids belong to the frontend's catalogue; this side checks the shape.
    pub sidebar: Vec<SidebarEntry>,

    /// Quick Look's opt-out from KB-9's disambiguation (04, QL-1).
    ///
    /// Off by default, which is the rule: Space types a space unless it cannot
    /// be part of the query. On, Space always previews — for users who never
    /// type multi-word queries and would rather not press it twice.
    pub quicklook_space_always: bool,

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

    /// High contrast (ST-14, AX-6): `"auto"` — follow the OS — or `"always"`.
    ///
    /// A string rather than a bool or an enum for `widget_theme`'s reason: a
    /// third mode (`"never"`, say) must lose the setting rather than the file,
    /// and the frontend resolves an unknown value to `auto`.
    pub high_contrast: String,

    /// Whether images are kept in the clipboard history at all (05, §4.4).
    /// On by default; off makes `choose_formats` never ask for a bitmap, so a
    /// screenshot is not read into process memory and then discarded.
    pub clipboard_store_images: bool,
    /// The same switch for `CF_HDROP` file lists.
    pub clipboard_store_files: bool,
    /// CL-11's item ceiling, editable 100..=10_000 (ST-4 §4.4). Clamped here as
    /// well as in the UI, and the store's `MAX_ITEMS` is the upper bound.
    pub clipboard_max_items: usize,

    /// PA-38's opt-out from the exclusive-fullscreen guard.
    ///
    /// Off, which is the guard on: a full-screen always-on-top window over an
    /// exclusive-fullscreen D3D app forces a display-mode switch that can
    /// minimise the game and lose the session. On, the overlay shows anyway,
    /// for the user who wants it there and accepts that. Borderless fullscreen,
    /// which is what most modern games actually use, reports neither state and
    /// is unaffected either way.
    ///
    /// A new field with a default needs no migration: the struct is
    /// `#[serde(default)]`, so a file written before this key existed loads as
    /// the shipped default.
    pub show_over_fullscreen: bool,

    /// Whether the launcher dresses itself in `widget_theme` rather than in its
    /// own surface. Off by default: the surfaces are what the contrast matrix
    /// covers, and the widget themes include light ones the overlay was never
    /// drawn for. Needs no migration for the same `#[serde(default)]` reason.
    pub launcher_follows_widgets: bool,

    /// ST-4 §4.2's per-source switches, keyed by `SOURCE_KINDS`.
    ///
    /// A map rather than five bools so a source added later is a key rather
    /// than a schema change, and a missing key means on — SI-13 turns a source
    /// off only when the user said so.
    pub sources: BTreeMap<String, bool>,
}

/// The sources ST-4 §4.2 gives a switch, in the order Settings draws them.
///
/// Files and Clipboard are not here: the file index is Horizon 1's T5 and the
/// clipboard follows the capture flag (CL-16), which is the Clipboard page's
/// switch rather than a second one that could disagree with it.
pub const SOURCE_KINDS: &[&str] = &["apps", "windows", "settings", "snippets", "web"];

/// Every source on, which is what an install with no `sources` key means.
pub fn default_sources() -> BTreeMap<String, bool> {
    SOURCE_KINDS.iter().map(|k| (k.to_string(), true)).collect()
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
            schema: CURRENT_SCHEMA,
            onboarded: false,
            hotkey: "Ctrl+Space".into(),
            // Signal noir (DESIGN.md) is what a new install is written with.
            // Every existing file names its own accent and surface, so this
            // changes nobody who already has one; `orange` still reads as amber
            // (see `resolveAccent`) and migration 1→2 rewrites it on disk.
            accent: "flux".into(),
            surface: "noir".into(),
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
            widget_theme: "noir".into(),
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
            weather_connect: false,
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
            safe_mode_hotkey: String::new(),
            // The three that are documented APIs and that everybody wants; the
            // power-plan picker is drawn from the machine's own schemes rather
            // than being named here.
            quick_toggles: vec!["wifi".into(), "bluetooth".into(), "dark_mode".into()],
            quick_toggles_experimental: false,
            dark_mode_apps_only: false,
            sidebar: Vec::new(),
            // KB-9 is the default rule; this removes its condition (QL-1).
            quicklook_space_always: false,
            snippets_expand_enabled: false,
            snippets_exclude: crate::inject::default_exclude(),
            snippets_exclude_is_allowlist: false,
            // Follow Windows. `always` is for a user who wants the treatment
            // without turning the whole OS over to it.
            high_contrast: "auto".into(),
            clipboard_store_images: true,
            clipboard_store_files: true,
            clipboard_max_items: crate::clipboard_store::MAX_ITEMS,
            show_over_fullscreen: false,
            launcher_follows_widgets: false,
            sources: default_sources(),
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

    match serde_json::from_slice::<serde_json::Value>(bytes) {
        Ok(value) => {
            let was = schema_of(&value);
            let value = migrate(value);
            // PA-40: the pre-migration file is kept once per schema, before the
            // first migration writes anything. Timestamp-free and one-per-schema,
            // so unlike the corruption backup it cannot accumulate.
            if was < CURRENT_SCHEMA && was < schema_of(&value) {
                back_up_schema(path, was);
                if let Ok(json) = serde_json::to_string_pretty(&value) {
                    if let Err(e) = write_atomic(path, json.as_bytes()) {
                        // The migration still applies in memory; the file is
                        // simply migrated again next time. Losing the settings
                        // over an unwritable disk would be the worse trade.
                        tracing::warn!("flux: could not write the migrated config: {e}");
                    }
                }
            }
            match serde_json::from_value::<FluxConfig>(value) {
                Ok(cfg) => Ok(sanitize(cfg)),
                Err(e) => {
                    tracing::warn!("flux: the config does not fit ({e}); using defaults");
                    back_up_corrupt(path);
                    Ok(FluxConfig::default())
                }
            }
        }
        Err(e) => {
            tracing::warn!(
                "flux: {} is not valid config JSON (it must be UTF-8; a UTF-16 \
                 save from an editor will not parse): {e}",
                path.display()
            );
            back_up_corrupt(path);
            Ok(FluxConfig::default())
        }
    }
}

/// The migration chain (PA-40).
///
/// Each entry takes a config *at* its index's schema and returns it at the next
/// one. Pure functions over `serde_json::Value`: no I/O, no clock, no config
/// struct — so a migration can be unit-tested against a captured real file and
/// cannot be silently broken by a later field rename.
///
/// `MIGRATIONS[0]` is 1→2. Field *addition* needs no migration and must not get
/// one; `#[serde(default)]` covers it and always will.
type Migration = fn(serde_json::Value) -> serde_json::Value;
const MIGRATIONS: &[Migration] = &[migrate_1_to_2];

/// Bumping `CURRENT_SCHEMA` without adding the step is a compile error rather
/// than an index panic on the first user's config that is one version behind.
const _: () = assert!(
    MIGRATIONS.len() == CURRENT_SCHEMA as usize - 1,
    "every schema bump needs a migration: MIGRATIONS is indexed by `schema - 1` \
     and must reach CURRENT_SCHEMA"
);

/// What schema a file claims. A missing or non-numeric key is 1: every file
/// written before the key existed, plus anything hand-edited into nonsense,
/// which is safest treated as the oldest shape rather than the newest.
pub fn schema_of(value: &serde_json::Value) -> u32 {
    value
        .get("schema")
        .and_then(|v| v.as_u64())
        .and_then(|v| u32::try_from(v).ok())
        .unwrap_or(1)
        .max(1)
}

/// Runs every migration between the file's schema and this build's.
///
/// A file from the future is returned untouched — serde's defaults will fill in
/// whatever this build does not understand, and `set_config` refuses to write it
/// back (PA-40). Silently overwriting it with a lossy downgrade is the worse
/// failure.
pub fn migrate(mut value: serde_json::Value) -> serde_json::Value {
    let mut at = schema_of(&value);
    if !value.is_object() || at > CURRENT_SCHEMA {
        return value;
    }
    while at < CURRENT_SCHEMA {
        value = MIGRATIONS[(at - 1) as usize](value);
        at += 1;
        if let Some(obj) = value.as_object_mut() {
            obj.insert("schema".into(), at.into());
        }
    }
    value
}

/// 1→2: the accent aliases, normalised on disk.
///
/// `orange` shipped as the default name and `purple` as a palette entry, and
/// both were renamed when the palette grew to six. The read-time aliases in
/// `resolveAccent` stay forever regardless — a hand-edited file is a supported
/// input — but every file Flux itself writes should say the current name.
fn migrate_1_to_2(mut value: serde_json::Value) -> serde_json::Value {
    let Some(obj) = value.as_object_mut() else {
        return value;
    };
    if let Some(accent) = obj.get("accent").and_then(|v| v.as_str()) {
        let renamed = match accent {
            "orange" => Some("amber"),
            "purple" => Some("violet"),
            _ => None,
        };
        if let Some(renamed) = renamed {
            obj.insert("accent".into(), renamed.into());
        }
    }
    value
}

/// PA-40's one-per-schema pre-migration backup.
///
/// Never overwritten: the first time a schema is migrated is the only time the
/// file is in that shape, so the first copy is the one worth keeping.
///
/// `exists()` then `copy()` is a TOCTOU, and deliberately left as one: two Flux
/// processes migrating the same file at the same moment would both be copying
/// the identical pre-migration bytes, so the loser overwrites the winner with
/// what the winner wrote. The atomic alternative buys nothing and costs the
/// clarity of the two lines above.
fn back_up_schema(path: &Path, from: u32) {
    let mut name = path.as_os_str().to_owned();
    name.push(format!(".v{from}.bak"));
    let backup = PathBuf::from(name);
    if backup.exists() {
        return;
    }
    if let Err(e) = std::fs::copy(path, &backup) {
        tracing::warn!(
            "flux: could not keep a pre-migration copy at {}: {e}",
            backup.display()
        );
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
    // The column's layout. A blank id or an unknown size is a module nothing
    // can draw, and a repeated id would draw one module twice. The cap only
    // stops a hand-edited file asking for thousands: the catalogue is under 40.
    let mut seen = std::collections::HashSet::new();
    cfg.sidebar.retain(|e| {
        !e.id.trim().is_empty()
            && matches!(e.size.as_str(), "small" | "wide" | "large")
            && seen.insert(e.id.clone())
    });
    cfg.sidebar.truncate(MAX_SIDEBAR_ENTRIES);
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
    // ST-4 §4.4: 100 is the floor a history stops being one below, and CL-11's
    // 10,000 is the ceiling the store enforces regardless of what is written
    // here — so clamping to it keeps the number on screen honest.
    cfg.clipboard_max_items = cfg
        .clipboard_max_items
        .clamp(CLIPBOARD_MIN_ITEMS, crate::clipboard_store::MAX_ITEMS);
    // PA-29's owner ruling. Settings refuses the seventh switch, and this is
    // the other way in: a hand-edited file naming all nine cards would put the
    // tree at about 240 MB against a 200 MB hard fail, and a config cannot be
    // allowed to spend memory the release gate would fail the build over.
    if cfg.widget_cards.len() > MAX_WIDGET_CARDS {
        tracing::warn!(
            "flux: config asks for {} widget cards; keeping the first {} (PA-29's memory budget)",
            cfg.widget_cards.len(),
            MAX_WIDGET_CARDS
        );
        cfg.widget_cards.truncate(MAX_WIDGET_CARDS);
    }
    // An unknown key is dropped rather than kept: `sources` is read by kind
    // name, and a key nothing asks about is a setting that appears to do
    // something and does not.
    cfg.sources
        .retain(|k, _| SOURCE_KINDS.contains(&k.as_str()));
    cfg
}

/// How many widget cards may be drawn at once (PA-29).
///
/// The widget layer costs about 11.4 MB resident per card, so all nine read
/// around 240 MB against PA-29's 200 MB hard fail; six is about 183 MB. The
/// same number is in `src/components/settings/General.tsx`, which is where a
/// person meets it.
pub const MAX_WIDGET_CARDS: usize = 6;

/// How many modules the right column may hold. Well above the catalogue, so it
/// only ever trims a file nobody arranged by hand.
pub const MAX_SIDEBAR_ENTRIES: usize = 64;

/// ST-4 §4.4's floor for the entry cap.
pub const CLIPBOARD_MIN_ITEMS: usize = 100;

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
        tracing::warn!(
            "flux: keeping existing {}; corrupt config left in place",
            backup.display()
        );
        return;
    }

    if let Err(e) = std::fs::rename(path, &backup) {
        tracing::warn!(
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

/// The message Settings shows when the file on disk was written by a newer
/// build. Held here so the wording PA-40 specifies lives beside the rule.
pub const NEWER_SCHEMA_MESSAGE: &str =
    "This settings file was written by a newer version of Flux; changes will not be saved.";

/// Whether the file at `path` was written by a build newer than this one.
///
/// Read rather than remembered from `load`, because the two are minutes apart
/// and a user who upgraded in between should not have this build's memory of an
/// old file authorise a write over the new one.
fn is_from_the_future(path: &Path) -> bool {
    let Ok(bytes) = std::fs::read(path) else {
        return false;
    };
    let bytes = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
    serde_json::from_slice::<serde_json::Value>(bytes)
        .map(|v| schema_of(&v) > CURRENT_SCHEMA)
        .unwrap_or(false)
}

/// Writes via a temp file and renames over the target, so an interrupted write
/// cannot leave a truncated config behind.
///
/// Refuses outright when the file on disk claims a newer schema (PA-40): a user
/// who ran a newer build and then downgraded keeps their settings, and Settings
/// says so rather than the downgrade quietly eating them.
#[cfg(test)]
pub fn save(path: &Path, cfg: &FluxConfig) -> Result<(), String> {
    let _held = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    save_unlocked(path, cfg)
}

/// Held across every write of the config, and across the read that precedes
/// one in `update`.
static WRITING: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Changes the config on disk: read, `change`, write, as one step.
///
/// The commands that own a single field each used to load, set and save on
/// their own, on different threads, so two landing together both read the same
/// file and the second write undid the first. `change` answers whether it
/// changed anything; a `false` writes nothing.
pub fn update(path: &Path, change: impl FnOnce(&mut FluxConfig) -> bool) -> Result<bool, String> {
    let _held = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    let mut cfg = load(path)?;
    if !change(&mut cfg) {
        return Ok(false);
    }
    save_unlocked(path, &cfg)?;
    Ok(true)
}

/// Every setting back to its default, under the same lock as the other
/// writers so one that read just before cannot write the old settings back.
///
/// `onboarded` is not a setting, and ST-17 gives re-running setup its own row
/// on the same page. A Reset that also dropped the user back into the wizard
/// would make that row meaningless and would surprise anyone who pressed this
/// one to fix their shortcuts.
///
/// Written directly rather than through `save`: Reset is the way out of a file
/// this build cannot otherwise write, so it is not refused for a newer schema.
pub fn reset(path: &Path) -> Result<FluxConfig, String> {
    let _held = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    let mut fresh = FluxConfig::default();
    if let Ok(existing) = load(path) {
        fresh.onboarded = existing.onboarded;
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(&fresh).map_err(|e| e.to_string())?;
    // Atomic like every other config writer: a torn write here loses
    // `onboarded` and sends the next start back through setup.
    write_atomic(path, json.as_bytes())?;
    Ok(fresh)
}

fn save_unlocked(path: &Path, cfg: &FluxConfig) -> Result<(), String> {
    if is_from_the_future(path) {
        return Err(NEWER_SCHEMA_MESSAGE.to_string());
    }
    let mut cfg = cfg.clone();
    // Whatever the frontend round-tripped, what lands on disk is this build's
    // shape — it is the only shape this build can actually have written.
    cfg.schema = CURRENT_SCHEMA;
    let json = serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())?;
    write_atomic(path, json.as_bytes())
}

/// Where the config lives. Also read at startup by `lib.rs`, which needs the
/// hotkey before any window or command exists.
pub fn config_path<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join(CONFIG_FILE))
        .map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn get_config(app: AppHandle) -> Result<FluxConfig, String> {
    load(&config_path(&app)?)
}

/// The Connect button's answer is about one place. A different place, or none,
/// is a question that has not been asked yet, so it does not carry over.
fn consent_follows_the_place(before: &FluxConfig, after: &mut FluxConfig) {
    let same = before
        .weather_place
        .trim()
        .eq_ignore_ascii_case(after.weather_place.trim());
    if !same || after.weather_place.trim().is_empty() {
        after.weather_connect = false;
    }
}

#[tauri::command(async)]
pub fn set_config(app: AppHandle, mut cfg: FluxConfig) -> Result<(), String> {
    let path = config_path(&app)?;
    {
        let _held = WRITING.lock().unwrap_or_else(|e| e.into_inner());
        if let Ok(before) = load(&path) {
            consent_follows_the_place(&before, &mut cfg);
        }
        save_unlocked(&path, &cfg)?;
    }
    apply_saved(&app, &cfg);
    Ok(())
}

/// Changes the named settings and nothing else, as one step.
///
/// Settings used to read the config, merge its change and post the whole thing
/// back through `set_config`: two calls, with room between them for a widget's
/// own write to land and then be overwritten by the copy read before it. Only
/// the keys in `patch` are touched here, under the same lock as every other
/// writer. Answers with the config as it now is on disk.
#[tauri::command(async)]
pub fn patch_config(
    app: AppHandle,
    patch: serde_json::Map<String, serde_json::Value>,
) -> Result<FluxConfig, String> {
    let path = config_path(&app)?;
    let mut outcome: Result<FluxConfig, String> = Err("the settings were not changed".into());
    update(&path, |cfg| match patched(cfg, patch) {
        Ok(next) => {
            *cfg = next.clone();
            outcome = Ok(next);
            true
        }
        Err(e) => {
            outcome = Err(e);
            false
        }
    })?;
    let cfg = outcome?;
    apply_saved(&app, &cfg);
    Ok(cfg)
}

/// `cfg` with `patch`'s keys laid over it. A key this build does not know, or
/// a value of the wrong type, refuses the whole patch.
fn patched(
    cfg: &FluxConfig,
    patch: serde_json::Map<String, serde_json::Value>,
) -> Result<FluxConfig, String> {
    let serde_json::Value::Object(mut fields) =
        serde_json::to_value(cfg).map_err(|e| e.to_string())?
    else {
        return Err("the config is not an object".into());
    };
    for (key, value) in patch {
        if !fields.contains_key(&key) {
            return Err(format!("there is no setting called {key}"));
        }
        fields.insert(key, value);
    }
    let mut next: FluxConfig =
        serde_json::from_value(serde_json::Value::Object(fields)).map_err(|e| e.to_string())?;
    consent_follows_the_place(cfg, &mut next);
    Ok(next)
}

/// What a saved config has to be told to the rest of the app.
fn apply_saved(app: &AppHandle, cfg: &FluxConfig) {
    // Settings is a different window from the widgets, and they read the config
    // once when they open. Without this, changing the theme there would restyle
    // nothing until the next restart.
    crate::widgets::announce_change(app);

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

    // SN-8 and PA-19 together: the low-level keyboard hook exists only while
    // the user has expansion on. Without this pair the flag would be honoured
    // for *expanding* — the worker reads `EXPAND_ENABLED` — while
    // `WH_KEYBOARD_LL` stayed installed until the next restart, which is
    // precisely the state PA-19 says Flux may never be in. `refresh` re-reads
    // the snippet set and reconciles, so turning the flag off uninstalls now.
    crate::keyhook::set_expand_enabled(cfg.snippets_expand_enabled);
    crate::keyhook::refresh(app);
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

    /// Eight single-field writers at once, the way a widget's pin and a
    /// Settings toggle can land together. Unlocked, each read the same file
    /// and the last write kept one pin.
    #[test]
    fn updates_that_land_together_all_survive() {
        let path = temp_dir("update").join(CONFIG_FILE);
        save(&path, &FluxConfig::default()).unwrap();
        let before = load(&path).unwrap().pins.len();

        let writers: Vec<_> = (0..8)
            .map(|i| {
                let path = path.clone();
                std::thread::spawn(move || {
                    update(&path, |cfg| {
                        cfg.pins.push(format!("C:\\apps\\{i}.exe"));
                        true
                    })
                    .unwrap();
                })
            })
            .collect();
        for writer in writers {
            writer.join().unwrap();
        }

        assert_eq!(load(&path).unwrap().pins.len(), before + 8);
    }

    fn patch(json: &str) -> serde_json::Map<String, serde_json::Value> {
        serde_json::from_str(json).unwrap()
    }

    /// A patch touches its own keys and leaves the rest as they are on disk,
    /// which is what stops Settings writing back a stale copy of a field a
    /// widget owns.
    #[test]
    fn a_patch_changes_only_the_settings_it_names() {
        let before = FluxConfig {
            pins: vec!["C:\\apps\\a.exe".into()],
            ..FluxConfig::default()
        };
        let after = patched(&before, patch(r#"{"launch_columns": 6}"#)).unwrap();
        assert_eq!(after.launch_columns, 6);
        assert_eq!(after.pins, before.pins);

        assert!(patched(&before, patch(r#"{"no_such_setting": 1}"#)).is_err());
        assert!(patched(&before, patch(r#"{"launch_columns": "six"}"#)).is_err());
    }

    /// Connect was pressed for one place. Naming another, or none, asks again.
    #[test]
    fn the_weather_connection_does_not_outlive_its_place() {
        assert!(
            !FluxConfig::default().weather_connect,
            "off until the user presses Connect"
        );
        let connected = FluxConfig {
            weather_place: "Vancouver".into(),
            weather_connect: true,
            ..FluxConfig::default()
        };

        let same = patched(&connected, patch(r#"{"weather_place": " vancouver "}"#)).unwrap();
        assert!(same.weather_connect);
        let other = patched(&connected, patch(r#"{"weather_place": "Leeds"}"#)).unwrap();
        assert!(!other.weather_connect);
        let cleared = patched(&connected, patch(r#"{"weather_place": ""}"#)).unwrap();
        assert!(!cleared.weather_connect);
        let unrelated = patched(&connected, patch(r#"{"launch_columns": 5}"#)).unwrap();
        assert!(unrelated.weather_connect);
    }

    /// A config written before the field existed reads as not connected.
    #[test]
    fn an_older_config_is_not_connected() {
        let path = temp_dir("old-weather").join(CONFIG_FILE);
        std::fs::write(&path, r#"{"schema": 2, "weather_place": "Leeds"}"#).unwrap();
        let cfg = load(&path).unwrap();
        assert_eq!(cfg.weather_place, "Leeds");
        assert!(!cfg.weather_connect);
    }

    #[test]
    fn an_update_that_changes_nothing_writes_nothing() {
        let path = temp_dir("update-noop").join(CONFIG_FILE);
        assert_eq!(update(&path, |_| false), Ok(false));
        assert!(!path.exists());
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
        assert_eq!(cfg.accent, "flux");
        assert_eq!(cfg.surface, "noir");
        assert_eq!(cfg.widget_theme, "noir");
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

    /// PA-38 ships the guard on, and the setting is what turns it off.
    #[test]
    fn the_fullscreen_guard_is_on_by_default() {
        assert!(!FluxConfig::default().show_over_fullscreen);
    }

    #[test]
    fn partial_config_fills_missing_fields_from_defaults() {
        let dir = temp_dir("migrate");
        let path = dir.join("flux.config.json");
        std::fs::write(&path, r#"{"onboarded": true}"#).unwrap();

        let cfg = load(&path).unwrap();

        assert!(cfg.onboarded);
        assert_eq!(cfg.hotkey, "Ctrl+Space");
        assert_eq!(cfg.accent, "flux");
        // The two fields an existing install's file predates.
        assert_eq!(cfg.surface, "noir");
        assert_eq!(cfg.motion, "subtle");
        assert_eq!(cfg.opacity, 0.85);
        assert!(!cfg.autostart);
        // A config predating the setting reads as off, which is the default the
        // yellow capture border forces (PA-24).
        assert!(!cfg.live_window_previews);
        assert!(cfg.pins.is_empty());
        assert!(cfg.workspaces.is_empty());
        // PA-38's setting is off in a file that predates it, which is the guard
        // on, and it arrived with no migration: the schema below is what this
        // asserts as much as the value itself.
        assert!(!cfg.show_over_fullscreen);
        // The launcher keeps its own surface in a file that predates the switch.
        assert!(!cfg.launcher_follows_widgets);
        assert_eq!(cfg.schema, CURRENT_SCHEMA);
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

    /// PA-29's owner ruling: at most six cards on at once. Settings stops at
    /// six, and a hand-edited file is the other way in — so the file is
    /// truncated on load rather than trusted.
    #[test]
    fn hand_edited_widget_cards_are_capped() {
        let dir = temp_dir("widget-cards");
        let path = dir.join("flux.config.json");
        std::fs::write(
            &path,
            r#"{"widget_cards": ["clock","weather","system","launch","recent","audio","tasks","workspace","tools"]}"#,
        )
        .unwrap();

        let cfg = load(&path).unwrap();

        assert_eq!(
            cfg.widget_cards,
            vec![
                "clock".to_string(),
                "weather".to_string(),
                "system".to_string(),
                "launch".to_string(),
                "recent".to_string(),
                "audio".to_string()
            ],
            "the first six survive, in the order they were written"
        );
        assert!(
            !dir.join("flux.config.json.bak").exists(),
            "too many cards is a value to trim, not corruption"
        );

        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// The column's layout is the frontend's to interpret; this side only
    /// refuses entries nothing could draw, and draws each module once.
    #[test]
    fn the_sidebar_drops_bad_entries_and_repeats() {
        let dir = temp_dir("sidebar");
        let path = dir.join("flux.config.json");
        std::fs::write(
            &path,
            r#"{"sidebar": [
                {"id": "tool:terminal", "size": "small"},
                {"id": "", "size": "small"},
                {"id": "ring:cpu", "size": "huge"},
                {"id": "tool:terminal", "size": "wide"},
                {"id": "media", "size": "large"}
            ]}"#,
        )
        .unwrap();

        let cfg = load(&path).unwrap();

        assert_eq!(
            cfg.sidebar,
            vec![
                SidebarEntry {
                    id: "tool:terminal".into(),
                    size: "small".into()
                },
                SidebarEntry {
                    id: "media".into(),
                    size: "large".into()
                },
            ]
        );

        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Absent means never arranged, which the frontend draws as its default.
    #[test]
    fn a_config_without_a_sidebar_loads_as_never_arranged() {
        let dir = temp_dir("sidebar-absent");
        let path = dir.join("flux.config.json");
        std::fs::write(&path, r#"{"widgets": true}"#).unwrap();

        assert!(load(&path).unwrap().sidebar.is_empty());

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_sidebar_is_capped() {
        let dir = temp_dir("sidebar-cap");
        let path = dir.join("flux.config.json");
        let entries: Vec<String> = (0..100)
            .map(|i| format!(r#"{{"id":"m{i}","size":"small"}}"#))
            .collect();
        std::fs::write(&path, format!(r#"{{"sidebar":[{}]}}"#, entries.join(","))).unwrap();

        assert_eq!(load(&path).unwrap().sidebar.len(), MAX_SIDEBAR_ENTRIES);

        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// `#[serde(default)]` on `FluxConfig` does not reach a nested struct, so an
    /// entry missing a field used to fail the whole parse and the file was
    /// treated as corrupt. It is one bad entry to drop, not a config to lose.
    #[test]
    fn a_sidebar_entry_missing_a_field_does_not_discard_the_config() {
        let dir = temp_dir("sidebar-partial");
        let path = dir.join("flux.config.json");
        std::fs::write(
            &path,
            r#"{"hotkey": "Alt+A", "sidebar": [{"id": "media"}, {"id": "tool:terminal", "size": "small"}]}"#,
        )
        .unwrap();

        let cfg = load(&path).unwrap();

        assert_eq!(
            cfg.hotkey, "Alt+A",
            "the rest of the file was read, not replaced by defaults"
        );
        assert_eq!(
            cfg.sidebar,
            vec![SidebarEntry {
                id: "tool:terminal".into(),
                size: "small".into()
            }]
        );
        assert!(
            !dir.join("flux.config.json.bak").exists(),
            "one bad entry is a value to drop, not corruption"
        );

        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// The cap is a ceiling, not a setting: what Flux ships with is well inside
    /// it and must come back untouched.
    #[test]
    fn the_two_default_cards_are_not_touched_by_the_cap() {
        let dir = temp_dir("widget-cards-default");
        let path = dir.join("flux.config.json");
        std::fs::write(&path, r#"{"widget_cards": ["clock","system"]}"#).unwrap();

        let cfg = load(&path).unwrap();

        assert_eq!(
            cfg.widget_cards,
            vec!["clock".to_string(), "system".to_string()]
        );
        assert_eq!(FluxConfig::default().widget_cards.len(), 2);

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

    // -- schema versioning and migration (PA-40) ---------------------------

    /// A captured real 0.1.0 file: the shape every install in the wild has,
    /// including the `orange` accent that migration 1->2 exists to rename.
    const V1_FIXTURE: &str = r#"{
  "onboarded": true,
  "hotkey": "Ctrl+Alt+Space",
  "accent": "orange",
  "surface": "glass",
  "layout": "workbench",
  "motion": "subtle",
  "autostart": true,
  "live_window_previews": false,
  "widgets": true,
  "widget_pos": { "clock": [100.0, 200.0] },
  "widget_scale": { "clock": 1.5 },
  "widget_cards": ["clock", "system"],
  "widget_theme": "slate",
  "widget_tools": ["lock", "terminal"],
  "launch_vertical": false,
  "launch_columns": 6,
  "weather_place": "Leeds",
  "opacity": 0.75,
  "pins": ["C:\\Users\\somebody\\notes.txt"],
  "workspaces": [{ "name": "Work", "icon": "code", "apps": ["C:\\code.exe"] }],
  "commands": []
}"#;

    /// A file with no `schema` key is schema 1, whatever else it says.
    #[test]
    fn a_file_without_a_schema_key_is_version_one() {
        let value: serde_json::Value = serde_json::from_str(V1_FIXTURE).unwrap();
        assert_eq!(schema_of(&value), 1);
        assert_eq!(schema_of(&serde_json::json!({ "schema": 2 })), 2);
        // Nonsense reads as the oldest shape rather than the newest: migrating
        // a file that needs it is recoverable, skipping one is not.
        assert_eq!(schema_of(&serde_json::json!({ "schema": "two" })), 1);
        assert_eq!(schema_of(&serde_json::json!({ "schema": 0 })), 1);
    }

    /// Migration 1->2 in isolation: the accent is renamed and nothing else moves.
    #[test]
    fn migration_one_to_two_renames_the_accent_aliases() {
        for (before, after) in [("orange", "amber"), ("purple", "violet")] {
            let out = migrate_1_to_2(serde_json::json!({ "accent": before, "opacity": 0.7 }));
            assert_eq!(out["accent"], after);
            assert_eq!(out["opacity"], 0.7);
        }
        // A current name is left alone, and so is one nobody recognises - the
        // read-time resolver deals with those and this must not guess.
        for name in ["amber", "violet", "chartreuse"] {
            let out = migrate_1_to_2(serde_json::json!({ "accent": name }));
            assert_eq!(out["accent"], name);
        }
    }

    /// The chain, end to end: a real v1 file comes out at the current schema
    /// with every value preserved. PA-40's acceptance, spelled as a test.
    #[test]
    fn the_v1_fixture_migrates_and_round_trips() {
        let dir = temp_dir("migrate-v1");
        let path = dir.join("flux.config.json");
        std::fs::write(&path, V1_FIXTURE).unwrap();

        let cfg = load(&path).unwrap();

        assert_eq!(cfg.schema, CURRENT_SCHEMA);
        assert_eq!(cfg.accent, "amber");
        assert_eq!(cfg.hotkey, "Ctrl+Alt+Space");
        assert_eq!(cfg.opacity, 0.75);
        assert_eq!(cfg.launch_columns, 6);
        assert_eq!(cfg.weather_place, "Leeds");
        assert!(cfg.onboarded && cfg.autostart && cfg.widgets);
        assert_eq!(cfg.widget_tools, vec!["lock", "terminal"]);
        assert_eq!(cfg.widget_pos.get("clock"), Some(&[100.0, 200.0]));
        assert_eq!(cfg.workspaces[0].name, "Work");
        assert_eq!(cfg.pins.len(), 1);

        // Stamped on disk, so the next load is a no-op rather than a re-migration.
        let on_disk: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(schema_of(&on_disk), CURRENT_SCHEMA);
        assert_eq!(on_disk["accent"], "amber");

        // And the pre-migration copy PA-40 asks for.
        let backup = dir.join("flux.config.json.v1.bak");
        assert_eq!(std::fs::read_to_string(&backup).unwrap(), V1_FIXTURE);

        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Every schema this build has ever written still loads. The loop is the
    /// point: adding a schema without adding it here is the failure mode.
    #[test]
    fn a_config_from_every_past_schema_loads() {
        for version in 1..=CURRENT_SCHEMA {
            let dir = temp_dir(&format!("every-{version}"));
            let path = dir.join("flux.config.json");
            let mut value: serde_json::Value = serde_json::from_str(V1_FIXTURE).unwrap();
            value["schema"] = version.into();
            std::fs::write(&path, serde_json::to_string(&value).unwrap()).unwrap();

            let cfg = load(&path).expect("every past schema should load");
            assert_eq!(cfg.schema, CURRENT_SCHEMA, "schema {version}");
            assert_eq!(cfg.hotkey, "Ctrl+Alt+Space", "schema {version}");

            std::fs::remove_dir_all(&dir).unwrap();
        }
    }

    /// A migration that has already run does not run again, and does not take a
    /// second backup.
    #[test]
    fn an_already_current_file_is_not_rewritten() {
        let dir = temp_dir("current");
        let path = dir.join("flux.config.json");
        let body = format!(r#"{{"schema": {CURRENT_SCHEMA}, "accent": "amber"}}"#);
        std::fs::write(&path, &body).unwrap();

        let cfg = load(&path).unwrap();
        assert_eq!(cfg.accent, "amber");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), body);
        assert!(!dir.join("flux.config.json.v1.bak").exists());

        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// PA-40's downgrade rule: a file from the future loads with defaults for
    /// what this build does not know, and `save` refuses rather than writing a
    /// lossy downgrade over it.
    #[test]
    fn a_newer_schema_loads_but_is_never_written_back() {
        let dir = temp_dir("future");
        let path = dir.join("flux.config.json");
        let body = r#"{"schema": 99, "hotkey": "Ctrl+Alt+F", "something_new": 5}"#;
        std::fs::write(&path, body).unwrap();

        let cfg = load(&path).unwrap();
        assert_eq!(cfg.hotkey, "Ctrl+Alt+F");
        assert_eq!(cfg.schema, 99);

        let refused = save(&path, &cfg).unwrap_err();
        assert_eq!(refused, NEWER_SCHEMA_MESSAGE);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), body);

        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// What this build writes always says this build's schema, whatever the
    /// struct it was handed happened to be carrying.
    #[test]
    fn save_always_stamps_the_current_schema() {
        let dir = temp_dir("stamp");
        let path = dir.join("flux.config.json");
        let cfg = FluxConfig {
            schema: 1,
            ..FluxConfig::default()
        };
        save(&path, &cfg).unwrap();
        let on_disk: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(schema_of(&on_disk), CURRENT_SCHEMA);

        std::fs::remove_dir_all(&dir).unwrap();
    }

    // -- semver single-sourcing (PA-22) ------------------------------------

    /// `package.json`, `Cargo.toml` and `tauri.conf.json` must agree. Today all
    /// three say the same thing and nothing enforced it; this does, and CI runs
    /// the same check independently so a bad merge fails before a build.
    #[test]
    fn the_three_manifests_agree_on_the_version() {
        let crate_version = env!("CARGO_PKG_VERSION");
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));

        let tauri: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(root.join("tauri.conf.json")).unwrap())
                .unwrap();
        assert_eq!(
            tauri["version"], crate_version,
            "tauri.conf.json disagrees with Cargo.toml"
        );

        let package: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(root.parent().unwrap().join("package.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(
            package["version"], crate_version,
            "package.json disagrees with Cargo.toml"
        );
    }
}
