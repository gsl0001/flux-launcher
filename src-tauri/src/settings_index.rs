//! Windows Settings pages and Control Panel applets as a result source.
//!
//! SI-11 (row, identity, actions), SI-35 … SI-44 (the catalogue, its format,
//! gating and invocation). The catalogue itself is data — `resources/settings-index.toml`,
//! compiled to `settings-index.json` by `build.rs` — and everything here is
//! about which of it applies to *this* machine and how a row is launched.
//!
//! Two commands cross the bridge: `get_settings_index` hands the frontend the
//! entries that survived gating, and `launch_setting` opens one by id. The
//! frontend never sees an invocation string it could pass to a shell, which is
//! most of what makes SI-44 hold.

#[path = "catalogue.rs"]
mod catalogue;

pub use catalogue::Entry;
use catalogue::{cpl_file_name, sanitize, Catalogue, SCHEMA};

use std::collections::HashSet;
use std::sync::OnceLock;

use serde::Serialize;

/// The compiled catalogue, baked into the binary.
///
/// SI-37 calls it a bundled resource; it is also compiled in, because a
/// resource that fails to resolve is a launcher with no settings rows and the
/// file is 200 KB. The resource copy on disk stays authoritative for anyone
/// inspecting or patching a build — `load_shipped` reads it when it is there
/// and falls back to this — and this copy means the fallback always exists.
const EMBEDDED: &str = include_str!("../resources/settings-index.json");

/// Where a user's own additions live (SI-40). Same schema; an entry whose `id`
/// matches a shipped one replaces it, a new id is appended. No network, ever.
const OVERLAY_FILE: &str = "settings-index.user.json";

/// What this machine can do, probed once (SI-41).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Capabilities {
    pub build: u32,
    pub battery: bool,
    pub bluetooth: bool,
    pub touch: bool,
    pub pen: bool,
    pub multi_monitor: bool,
    pub domain_joined: bool,
    pub hyper_v: bool,
}

impl Capabilities {
    /// True when this machine satisfies `predicate`. An unknown predicate is
    /// false rather than true: the compile step rejects unknown predicates, so
    /// one reaching here came from a user overlay, and hiding a row the machine
    /// may not have is the safe direction.
    pub fn satisfies(&self, predicate: &str) -> bool {
        match predicate {
            "battery" => self.battery,
            "bluetooth" => self.bluetooth,
            "touch" => self.touch,
            "pen" => self.pen,
            "multi-monitor" => self.multi_monitor,
            "domain-joined" => self.domain_joined,
            "hyper-v" => self.hyper_v,
            _ => false,
        }
    }
}

/// One row's worth of catalogue, as the frontend reads it. The invocation is
/// deliberately absent from everything but `command`, which is the *display*
/// form for the copy-to-clipboard action (SI-11) — launching goes by `id`.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct SettingRow {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub title: String,
    pub group: String,
    pub glyph: String,
    pub path: Vec<String>,
    pub aliases: Vec<String>,
    pub keywords: Vec<String>,
    /// What `Ctrl+Enter` copies: the URI, or the command line that would run.
    pub command: String,
}

/// The command line a `setting` row stands for, in the form a person would
/// type it. Display only — `open` never builds a string like this.
pub fn command_line(entry: &Entry) -> String {
    match entry.kind.as_str() {
        "ms-settings" => entry.invoke.clone(),
        "cpl-canonical" => format!("control.exe /name {}", entry.invoke),
        "cpl-file" => format!("control.exe {}", entry.invoke),
        "shell-folder" => format!("explorer.exe {}", entry.invoke),
        _ => entry.invoke.clone(),
    }
}

fn row(entry: &Entry) -> SettingRow {
    SettingRow {
        id: entry.id.clone(),
        kind: entry.kind.clone(),
        title: entry.title.clone(),
        group: entry.group.clone(),
        glyph: entry.glyph.clone(),
        path: entry.path.clone(),
        aliases: entry.aliases.clone(),
        keywords: entry.keywords.clone(),
        command: command_line(entry),
    }
}

/// Applies build-number and capability gating, and the `.cpl` existence probe.
///
/// `present_cpls` is the set of `.cpl` names found in `%SystemRoot%\System32`
/// (SI-41 clause 3); `None` skips that clause entirely, which is what the unit
/// tests use and what a non-Windows build would do. `cpl-canonical` entries are
/// never probed — clause 4.
pub fn available(
    entries: &[Entry],
    caps: &Capabilities,
    present_cpls: Option<&HashSet<String>>,
) -> Vec<Entry> {
    entries
        .iter()
        .filter(|e| caps.build >= e.min_build)
        .filter(|e| e.max_build.map_or(true, |max| caps.build < max))
        .filter(|e| e.requires.iter().all(|p| caps.satisfies(p)))
        .filter(|e| match (present_cpls, cpl_file_name(e)) {
            (Some(present), Some(file)) => present.contains(&file.to_lowercase()),
            _ => true,
        })
        .cloned()
        .collect()
}

/// Merges a user overlay over the shipped entries (SI-40): a matching `id`
/// replaces, a new one is appended, and shipped order is otherwise preserved.
pub fn merge_overlay(shipped: Vec<Entry>, overlay: Vec<Entry>) -> Vec<Entry> {
    let mut out = shipped;
    for entry in overlay {
        match out.iter_mut().find(|e| e.id == entry.id) {
            Some(existing) => *existing = entry,
            None => out.push(entry),
        }
    }
    out
}

/// Parses a catalogue file, refusing a schema this build does not know.
///
/// A refusal is zero entries and one log line, never a partial parse (SI-40):
/// a newer schema's fields could mean anything, and guessing at them is how a
/// row ends up launching the wrong thing.
pub fn parse(source: &str, what: &str) -> Vec<Entry> {
    let parsed: Catalogue = match serde_json::from_str(source) {
        Ok(parsed) => parsed,
        Err(e) => {
            eprintln!("flux: {what} is not a readable settings catalogue ({e}); ignoring it");
            return Vec::new();
        }
    };
    if parsed.schema != SCHEMA {
        eprintln!(
            "flux: {what} declares schema {} and this build knows {SCHEMA}; ignoring it",
            parsed.schema
        );
        return Vec::new();
    }

    let (kept, errors) = sanitize(parsed.entries);
    for error in &errors {
        eprintln!("flux: {what}: dropping an entry — {error}");
    }
    kept
}

// ----------------------------------------------------------------- Windows --

#[cfg(windows)]
mod probe {
    use super::Capabilities;
    use std::collections::HashSet;

    use windows::Win32::Devices::Bluetooth::{
        BluetoothFindFirstRadio, BluetoothFindRadioClose, BLUETOOTH_FIND_RADIO_PARAMS,
    };
    use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetSystemMetrics, SM_CMONITORS, SM_DIGITIZER, SM_TABLETPC,
    };

    /// `NID_INTEGRATED_TOUCH` / `NID_EXTERNAL_TOUCH` and their pen counterparts,
    /// as returned by `GetSystemMetrics(SM_DIGITIZER)`.
    const NID_INTEGRATED_TOUCH: i32 = 0x01;
    const NID_EXTERNAL_TOUCH: i32 = 0x02;
    const NID_INTEGRATED_PEN: i32 = 0x04;
    const NID_EXTERNAL_PEN: i32 = 0x08;

    /// The OS build number, from `RtlGetVersion` (SI-41 clause 1).
    ///
    /// Not `GetVersionEx`, which lies to a process whose manifest does not claim
    /// the current Windows — the entire build table would then read 9200 and
    /// every Windows 11 page would be filtered out. Resolved through
    /// `GetProcAddress` rather than the `Wdk` bindings so this needs no
    /// kernel-mode feature on the `windows` crate.
    pub fn build_number() -> u32 {
        #[repr(C)]
        struct OsVersionInfoW {
            size: u32,
            major: u32,
            minor: u32,
            build: u32,
            platform: u32,
            csd: [u16; 128],
        }
        type RtlGetVersion = unsafe extern "system" fn(*mut OsVersionInfoW) -> i32;

        use windows::core::s;
        use windows::Win32::System::LibraryLoader::{GetModuleHandleA, GetProcAddress};

        unsafe {
            let Ok(ntdll) = GetModuleHandleA(s!("ntdll.dll")) else {
                return 0;
            };
            let Some(symbol) = GetProcAddress(ntdll, s!("RtlGetVersion")) else {
                return 0;
            };
            let get: RtlGetVersion = std::mem::transmute(symbol);
            let mut info = OsVersionInfoW {
                size: std::mem::size_of::<OsVersionInfoW>() as u32,
                major: 0,
                minor: 0,
                build: 0,
                platform: 0,
                csd: [0; 128],
            };
            if get(&mut info) != 0 {
                return 0;
            }
            info.build
        }
    }

    fn has_battery() -> bool {
        // BatteryFlag 128 is "no system battery"; 255 is "unknown", which on a
        // desktop is common enough that treating it as a battery would put three
        // dead rows in front of every desktop user.
        let mut status = SYSTEM_POWER_STATUS::default();
        let read = unsafe { GetSystemPowerStatus(&mut status) };
        read.is_ok() && status.BatteryFlag != 128 && status.BatteryFlag != 255
    }

    /// Whether the machine has a Bluetooth radio at all — not whether one is on.
    /// A radio that is switched off still makes the Bluetooth pages worth
    /// offering; a machine with no radio makes them a dead end.
    fn has_bluetooth() -> bool {
        let mut params = BLUETOOTH_FIND_RADIO_PARAMS {
            dwSize: std::mem::size_of::<BLUETOOTH_FIND_RADIO_PARAMS>() as u32,
        };
        let mut radio = Default::default();
        unsafe {
            match BluetoothFindFirstRadio(&mut params, &mut radio) {
                Ok(find) => {
                    let _ = BluetoothFindRadioClose(find);
                    true
                }
                Err(_) => false,
            }
        }
    }

    /// `%SystemRoot%\System32`. Read from the environment rather than through
    /// `GetSystemDirectoryW`: the variable is set by the OS on every session,
    /// and a fixed-size wide buffer is not worth writing for a directory name.
    pub fn system_directory() -> Option<String> {
        std::env::var("SystemRoot")
            .ok()
            .map(|root| format!("{}\\System32", root.trim_end_matches('\\')))
    }

    /// The `.cpl` files actually present in System32, lowercased (SI-41 clause 3).
    /// One directory read rather than ~40 stats, and a failure reads as "probe
    /// nothing" rather than as "nothing is present".
    pub fn present_cpls() -> Option<HashSet<String>> {
        let dir = system_directory()?;
        let read = std::fs::read_dir(dir).ok()?;
        Some(
            read.flatten()
                .filter_map(|e| e.file_name().into_string().ok())
                .map(|n| n.to_lowercase())
                .filter(|n| n.ends_with(".cpl"))
                .collect(),
        )
    }

    pub fn capabilities() -> Capabilities {
        let digitizer = unsafe { GetSystemMetrics(SM_DIGITIZER) };
        Capabilities {
            build: build_number(),
            battery: has_battery(),
            bluetooth: has_bluetooth(),
            touch: digitizer & (NID_INTEGRATED_TOUCH | NID_EXTERNAL_TOUCH) != 0,
            pen: digitizer & (NID_INTEGRATED_PEN | NID_EXTERNAL_PEN) != 0
                || unsafe { GetSystemMetrics(SM_TABLETPC) } != 0,
            multi_monitor: unsafe { GetSystemMetrics(SM_CMONITORS) } > 1,
            domain_joined: std::env::var("USERDNSDOMAIN").is_ok(),
            hyper_v: system_directory()
                .map(|dir| std::path::Path::new(&format!("{dir}\\vmms.exe")).exists())
                .unwrap_or(false),
        }
    }
}

// --------------------------------------------------------------- The state --

struct Loaded {
    entries: Vec<Entry>,
    caps: Capabilities,
}

static LOADED: OnceLock<Loaded> = OnceLock::new();

fn overlay_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    use tauri::Manager;
    app.path().app_config_dir().ok().map(|d| d.join(OVERLAY_FILE))
}

/// Reads the shipped catalogue: the bundled resource when it resolves, the
/// compiled-in copy otherwise. Both are the same bytes in a normal build.
fn load_shipped(app: &tauri::AppHandle) -> Vec<Entry> {
    use tauri::Manager;

    let from_resource = app
        .path()
        .resolve("resources/settings-index.json", tauri::path::BaseDirectory::Resource)
        .ok()
        .and_then(|path| std::fs::read_to_string(path).ok());

    match from_resource {
        Some(source) => parse(&source, "the settings catalogue resource"),
        None => parse(EMBEDDED, "the built-in settings catalogue"),
    }
}

fn loaded(app: &tauri::AppHandle) -> &'static Loaded {
    LOADED.get_or_init(|| {
        let shipped = load_shipped(app);
        let overlay = overlay_path(app)
            .and_then(|path| std::fs::read_to_string(path).ok())
            .map(|source| parse(&source, "the user settings catalogue"))
            .unwrap_or_default();

        Loaded {
            entries: merge_overlay(shipped, overlay),
            caps: capabilities(),
        }
    })
}

#[cfg(windows)]
fn capabilities() -> Capabilities {
    probe::capabilities()
}

#[cfg(not(windows))]
fn capabilities() -> Capabilities {
    Capabilities {
        build: 0,
        battery: false,
        bluetooth: false,
        touch: false,
        pen: false,
        multi_monitor: false,
        domain_joined: false,
        hyper_v: false,
    }
}

#[cfg(windows)]
fn present_cpls() -> Option<HashSet<String>> {
    probe::present_cpls()
}

#[cfg(not(windows))]
fn present_cpls() -> Option<HashSet<String>> {
    None
}

/// The catalogue entries this machine can actually open (SI-11, SI-41).
///
/// `(async)` for the same reason every other blocking command here is: the
/// first call probes the capabilities and reads System32, and a synchronous
/// command runs inline on the thread that pumps the message loop.
#[tauri::command(async)]
pub fn get_settings_index(app: tauri::AppHandle) -> Vec<SettingRow> {
    let state = loaded(&app);
    available(&state.entries, &state.caps, present_cpls().as_ref())
        .iter()
        .map(row)
        .collect()
}

/// Why a launch did not happen. A named reason rather than a bare string so the
/// frontend can say something true about it (SI-43).
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "reason", rename_all = "kebab-case")]
pub enum LaunchError {
    /// No entry with that id — a stale row from a previous catalogue.
    UnknownSetting { id: String },
    /// The entry failed validation on the way out. Should be unreachable for a
    /// shipped entry; reachable for a user overlay.
    Rejected { id: String, detail: String },
    /// The shell or `control.exe` refused it.
    Failed { id: String, detail: String },
}

/// Opens one catalogue entry (SI-44).
///
/// Four types, four code paths, and none of them builds a command line out of
/// catalogue text: `ms-settings:` and `shell:` go to `ShellExecuteW` as one
/// opaque string, and `control.exe` is spawned with an argument vector.
pub fn open(entry: &Entry) -> Result<(), LaunchError> {
    catalogue::validate_invoke(&entry.kind, &entry.invoke).map_err(|detail| {
        LaunchError::Rejected {
            id: entry.id.clone(),
            detail,
        }
    })?;

    let failed = |detail: String| LaunchError::Failed {
        id: entry.id.clone(),
        detail,
    };

    match entry.kind.as_str() {
        "ms-settings" | "shell-folder" => crate::apps::shell_open(&entry.invoke).map_err(failed),
        "cpl-canonical" => spawn_control(&["/name", &entry.invoke]).map_err(failed),
        "cpl-file" => spawn_control(&[&entry.invoke]).map_err(failed),
        other => Err(LaunchError::Rejected {
            id: entry.id.clone(),
            detail: format!("unknown entry type `{other}`"),
        }),
    }
}

/// `control.exe` with an argument vector — never a constructed command line, so
/// there is no shell between the catalogue and the applet (SI-44).
fn spawn_control(args: &[&str]) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        std::process::Command::new("control.exe")
            .args(args)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("control.exe {}: {e}", args.join(" ")))
    }
    #[cfg(not(windows))]
    {
        Err(format!("control.exe {} is Windows-only", args.join(" ")))
    }
}

#[tauri::command(async)]
pub fn launch_setting(app: tauri::AppHandle, id: String) -> Result<(), LaunchError> {
    let state = loaded(&app);
    let entry = state
        .entries
        .iter()
        .find(|e| e.id == id)
        .ok_or(LaunchError::UnknownSetting { id: id.clone() })?;
    open(entry)
}

#[cfg(test)]
mod tests {
    use super::*;

    const WIN10_22H2: u32 = 19045;
    const WIN11_21H2: u32 = 22000;
    const WIN11_24H2: u32 = 26100;

    fn caps(build: u32) -> Capabilities {
        Capabilities {
            build,
            battery: false,
            bluetooth: false,
            touch: false,
            pen: false,
            multi_monitor: false,
            domain_joined: false,
            hyper_v: false,
        }
    }

    fn entry(id: &str) -> Entry {
        Entry {
            id: id.into(),
            kind: "ms-settings".into(),
            invoke: format!("ms-settings:{id}"),
            title: id.into(),
            group: "System".into(),
            glyph: "system".into(),
            path: vec!["System".into(), id.into()],
            aliases: vec![],
            keywords: vec![],
            min_build: 0,
            max_build: None,
            requires: vec![],
        }
    }

    fn shipped() -> Catalogue {
        serde_json::from_str(EMBEDDED).expect("the shipped catalogue is valid JSON")
    }

    // ------------------------------------------------------------- gating --

    #[test]
    fn build_gating_is_a_half_open_range() {
        let mut win11_only = entry("controlcenter");
        win11_only.min_build = WIN11_21H2;
        let mut win10_only = entry("tabletmode");
        win10_only.max_build = Some(WIN11_21H2);
        let always = entry("about");
        let all = vec![win11_only, win10_only, always];

        let on_win10: Vec<_> = available(&all, &caps(WIN10_22H2), None)
            .into_iter()
            .map(|e| e.id)
            .collect();
        assert_eq!(on_win10, ["tabletmode", "about"]);

        let on_win11: Vec<_> = available(&all, &caps(WIN11_24H2), None)
            .into_iter()
            .map(|e| e.id)
            .collect();
        assert_eq!(on_win11, ["controlcenter", "about"]);

        // minBuild is inclusive, maxBuild exclusive — the boundary build itself.
        assert_eq!(available(&all, &caps(WIN11_21H2), None).len(), 2);
    }

    #[test]
    fn a_predicate_hides_an_entry_until_the_hardware_is_there() {
        let mut battery = entry("batterysaver");
        battery.requires = vec!["battery".into()];
        let mut both = entry("pen-and-touch");
        both.requires = vec!["pen".into(), "touch".into()];
        let all = vec![battery, both, entry("about")];

        assert_eq!(available(&all, &caps(WIN11_24H2), None).len(), 1);

        let mut has = caps(WIN11_24H2);
        has.battery = true;
        let ids: Vec<_> = available(&all, &has, None).into_iter().map(|e| e.id).collect();
        assert_eq!(ids, ["batterysaver", "about"]);

        has.pen = true;
        assert_eq!(available(&all, &has, None).len(), 2, "touch is still missing");
        has.touch = true;
        assert_eq!(available(&all, &has, None).len(), 3);
    }

    #[test]
    fn an_unknown_predicate_hides_the_entry_rather_than_offering_it() {
        let mut wishful = entry("teleport");
        wishful.requires = vec!["teleporter".into()];
        assert!(available(&[wishful], &caps(WIN11_24H2), None).is_empty());
    }

    #[test]
    fn a_missing_cpl_removes_its_entry_and_nothing_else() {
        let mut present = entry("mouse");
        present.kind = "cpl-file".into();
        present.invoke = "main.cpl,,2".into();
        let mut absent = entry("infrared");
        absent.kind = "cpl-file".into();
        absent.invoke = "irprops.cpl".into();
        let mut canonical = entry("sound");
        canonical.kind = "cpl-canonical".into();
        canonical.invoke = "Microsoft.Sound".into();

        let probe: HashSet<String> = ["main.cpl".to_string()].into_iter().collect();
        let ids: Vec<_> = available(
            &[present, absent, canonical],
            &caps(WIN11_24H2),
            Some(&probe),
        )
        .into_iter()
        .map(|e| e.id)
        .collect();

        assert_eq!(
            ids,
            ["mouse", "sound"],
            "cpl-canonical entries are never probed (SI-41 clause 4)"
        );
    }

    // ------------------------------------------------------- schema, merge --

    #[test]
    fn a_schema_it_does_not_know_loads_nothing() {
        let future = r#"{"schema":2,"generated":"2030-01-01","entries":[]}"#;
        assert!(parse(future, "a future catalogue").is_empty());
        assert!(parse("{ not json", "a broken catalogue").is_empty());
    }

    #[test]
    fn a_user_overlay_replaces_by_id_and_appends_new_ones() {
        let shipped = vec![entry("about"), entry("clipboard")];
        let mut replacement = entry("clipboard");
        replacement.title = "Clipboard, my way".into();
        let overlay = vec![replacement, entry("my-own-page")];

        let merged = merge_overlay(shipped, overlay);
        assert_eq!(merged.len(), 3);
        assert_eq!(merged[1].title, "Clipboard, my way");
        assert_eq!(merged[2].id, "my-own-page");
    }

    #[test]
    fn a_bad_overlay_entry_is_dropped_and_the_rest_still_load() {
        let source = r#"{
          "schema": 1, "generated": "2026-09-03",
          "entries": [
            {"id":"good","type":"cpl-file","invoke":"main.cpl","title":"Good","group":"System",
             "glyph":"system","path":["System","Good"],"aliases":[],"keywords":[],
             "minBuild":0,"maxBuild":null,"requires":[]},
            {"id":"evil","type":"cpl-file","invoke":"main.cpl & calc.exe","title":"Evil","group":"System",
             "glyph":"system","path":["System","Evil"],"aliases":[],"keywords":[],
             "minBuild":0,"maxBuild":null,"requires":[]}
          ]
        }"#;
        let entries = parse(source, "a test catalogue");
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].id, "good");
    }

    // ------------------------------------------------------- the real file --

    #[test]
    fn shipped_json_matches_the_toml() {
        let source = include_str!("../resources/settings-index.toml");
        let recompiled = catalogue::compile(source).expect("the shipped TOML compiles");
        assert_eq!(
            recompiled,
            shipped(),
            "resources/settings-index.json is stale; `cargo build` regenerates it"
        );
    }

    /// SI-36's coverage target, pinned. Falling below any of these means a page
    /// was dropped, which is the exact defect this section exists to fix.
    #[test]
    fn the_shipped_catalogue_meets_its_coverage_minimums() {
        let entries = shipped().entries;
        let count = |kind: &str| entries.iter().filter(|e| e.kind == kind).count();

        assert!(count("ms-settings") >= 210, "{}", count("ms-settings"));
        assert!(count("cpl-canonical") >= 45, "{}", count("cpl-canonical"));
        assert!(count("cpl-file") >= 30, "{}", count("cpl-file"));
        assert!(count("shell-folder") >= 10, "{}", count("shell-folder"));
        assert!(entries.len() >= 300, "{}", entries.len());
    }

    #[test]
    fn every_shipped_entry_has_a_title_a_glyph_and_a_breadcrumb() {
        for entry in shipped().entries {
            assert!(!entry.title.trim().is_empty(), "{}", entry.id);
            assert!(!entry.glyph.is_empty(), "{}", entry.id);
            assert!(entry.path.len() >= 2, "{}", entry.id);
            assert!(!command_line(&entry).is_empty(), "{}", entry.id);
        }
    }

    #[test]
    fn the_spec_named_synonyms_are_aliases_and_not_keywords() {
        let entries = shipped().entries;
        let advanced = entries
            .iter()
            .find(|e| e.aliases.iter().any(|a| a == "usb selective suspend"))
            .expect("`usb selective suspend` is an alias somewhere (SI-38)");
        assert_eq!(advanced.invoke, "powercfg.cpl,,3");
        assert!(
            advanced.keywords.contains(&"battery".to_string()),
            "`battery` is a keyword, not an alias (SI-38)"
        );
        assert!(
            !advanced.aliases.iter().any(|a| a == "battery"),
            "`battery` must not be an alias"
        );
    }

    #[test]
    fn filtering_the_shipped_catalogue_by_build_moves_the_count() {
        let entries = shipped().entries;
        let win10 = available(&entries, &caps(WIN10_22H2), None);
        let win11 = available(&entries, &caps(WIN11_24H2), None);

        assert!(
            win10.iter().all(|e| e.min_build <= WIN10_22H2),
            "no Windows-11-only entry survives at 19045"
        );
        assert!(
            win11.iter().any(|e| e.min_build >= WIN11_21H2),
            "the Windows 11 additions are present at 26100"
        );
        assert!(
            !win10.iter().any(|e| e.id == "ms-settings.easeofaccess-hearingaids"),
            "a 24H2 page must not be offered on Windows 10"
        );
        assert!(
            win10.iter().any(|e| e.id == "ms-settings.tabletmode"),
            "a Windows-10-only page is offered on Windows 10"
        );
        assert!(
            !win11.iter().any(|e| e.id == "ms-settings.tabletmode"),
            "…and not on Windows 11"
        );
    }

    #[test]
    fn every_shipped_invoke_survives_its_own_validation() {
        for entry in shipped().entries {
            assert!(
                catalogue::validate_invoke(&entry.kind, &entry.invoke).is_ok(),
                "{}: {}",
                entry.id,
                entry.invoke
            );
        }
    }

    #[test]
    fn the_display_command_names_the_right_launcher() {
        let mut e = entry("powersleep");
        assert_eq!(command_line(&e), "ms-settings:powersleep");

        e.kind = "cpl-canonical".into();
        e.invoke = "Microsoft.PowerOptions".into();
        assert_eq!(command_line(&e), "control.exe /name Microsoft.PowerOptions");

        e.kind = "cpl-file".into();
        e.invoke = "powercfg.cpl,,3".into();
        assert_eq!(command_line(&e), "control.exe powercfg.cpl,,3");

        e.kind = "shell-folder".into();
        e.invoke = "shell:ControlPanelFolder".into();
        assert_eq!(command_line(&e), "explorer.exe shell:ControlPanelFolder");
    }

    #[test]
    fn open_refuses_an_entry_that_failed_validation_before_touching_the_shell() {
        let mut evil = entry("evil");
        evil.kind = "cpl-file".into();
        evil.invoke = "main.cpl & calc.exe".into();
        assert!(matches!(open(&evil), Err(LaunchError::Rejected { .. })));
    }

    /// SI-93's live check. Ignored: it opens ~36 Control Panel windows.
    #[test]
    #[ignore]
    fn every_cpl_file_entry_opens_on_this_machine() {
        for entry in shipped().entries.iter().filter(|e| e.kind == "cpl-file") {
            assert!(open(entry).is_ok(), "{}", entry.id);
        }
    }
}
