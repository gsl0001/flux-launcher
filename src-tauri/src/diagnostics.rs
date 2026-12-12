//! The diagnostics surface: the copy block (PA-51), the crash notice (PA-50)
//! and the webview crash budget (PA-49).
//!
//! Commands only. Section 05's ST-16 renders these; nothing here draws anything,
//! and nothing here sends anything anywhere — PA-52 is a product commitment, so
//! "it is written, never sent" is a property of the code rather than of a
//! default somebody could flip.

use std::path::PathBuf;

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::diag;

// ---------------------------------------------------------------------------
// PA-49: the webview crash budget
// ---------------------------------------------------------------------------

/// At most 3 recreations in 10 minutes; past that, Flux goes tray-only.
const RECREATE_LIMIT: usize = 3;
const RECREATE_WINDOW_MS: u64 = 10 * 60 * 1000;

/// What a window's recreation history allows next.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Recreate {
    /// Rebuild the window.
    Allowed,
    /// The budget is spent: go tray-only, show the balloon, keep the hotkey.
    GiveUp,
}

/// A sliding window of recreation timestamps, in Unix milliseconds.
///
/// Separated from the Tauri wiring because the rule is the interesting part and
/// the rule is the part that is easy to get wrong: "3 in 10 minutes" must be a
/// sliding window, not a counter that resets, or a webview that dies every
/// eleven minutes forever never trips it and never gets fixed either.
#[derive(Default)]
pub struct CrashBudget {
    at: Vec<u64>,
}

impl CrashBudget {
    /// Records a crash at `now_ms` and says what to do about it.
    pub fn record(&mut self, now_ms: u64) -> Recreate {
        let cutoff = now_ms.saturating_sub(RECREATE_WINDOW_MS);
        self.at.retain(|&t| t >= cutoff);
        self.at.push(now_ms);
        if self.at.len() > RECREATE_LIMIT {
            Recreate::GiveUp
        } else {
            Recreate::Allowed
        }
    }
}

/// One budget per window label.
///
/// PA-49: "Widget windows are recreated independently and do not count against
/// the main window's budget." A single shared budget would let a clock widget
/// crashing three times take the launcher tray-only, which is the opposite of
/// what the requirement is protecting.
#[derive(Default)]
pub struct CrashBudgets {
    per_window: std::collections::HashMap<String, CrashBudget>,
}

impl CrashBudgets {
    pub fn record(&mut self, label: &str, now_ms: u64) -> Recreate {
        self.per_window
            .entry(label.to_string())
            .or_default()
            .record(now_ms)
    }
}

// ---------------------------------------------------------------------------
// PA-50: the crash notice
// ---------------------------------------------------------------------------

/// The newest crash, and whether the user has already been told about it.
#[derive(Serialize, Default)]
pub struct CrashNotice {
    /// `crash-<unix-ms>.json`'s millisecond stamp, or 0 when there is none.
    pub at_ms: u64,
    /// True when there is a crash newer than the last acknowledged one.
    pub unacknowledged: bool,
    pub count: u32,
}

fn ack_path() -> Option<PathBuf> {
    diag::crash_dir().map(|d| d.join("acknowledged"))
}

fn acknowledged_at() -> u64 {
    ack_path()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| s.trim().parse().ok())
        .unwrap_or(0)
}

/// PA-50. A single dismissible line in Settings, shown once.
#[tauri::command(async)]
pub fn crash_notice() -> CrashNotice {
    let crashes = diag::recent_crashes(7);
    let newest = crashes.first().and_then(|p| crash_stamp(p)).unwrap_or(0);
    CrashNotice {
        at_ms: newest,
        unacknowledged: newest > acknowledged_at(),
        count: crashes.len() as u32,
    }
}

/// Dismissal. Records the acknowledgement so reopening Settings is quiet.
#[tauri::command(async)]
pub fn acknowledge_crash(at_ms: u64) -> Result<(), String> {
    let path = ack_path().ok_or("no local data directory")?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(path, at_ms.to_string()).map_err(|e| e.to_string())
}

fn crash_stamp(path: &std::path::Path) -> Option<u64> {
    path.file_name()
        .and_then(|n| n.to_str())?
        .strip_prefix("crash-")?
        .strip_suffix(".json")?
        .parse()
        .ok()
}

// ---------------------------------------------------------------------------
// PA-51: copy diagnostics
// ---------------------------------------------------------------------------

/// The performance numbers the frontend holds, handed back so the copy block
/// and the Settings panel quote the same figures (PA-31: one implementation,
/// not two).
///
/// Passed *in* rather than read, because PA-27's ring buffer lives in the UI
/// process by construction — both of its timestamps have to be on one clock.
#[derive(serde::Deserialize, Default)]
pub struct PerfSummary {
    pub keystroke_p50: Option<f64>,
    pub keystroke_p95: Option<f64>,
    pub keystroke_p99: Option<f64>,
    pub keystroke_samples: Option<u32>,
    pub cold_invoke_last: Option<f64>,
    pub cold_invoke_p99: Option<f64>,
}

/// Assembles PA-51's Markdown block.
///
/// Everything in it is already redacted or reduced:
/// - log lines were redacted by the layer on the way in (PA-47);
/// - `pins` and `workspaces` paths are cut to basenames here;
/// - `weather_place` is removed outright — it is a place the user lives.
///
/// Queries, clipboard contents and window titles never appear because nothing
/// ever logs them, which is PA-47's rule rather than a filter applied here.
#[tauri::command(async)]
pub fn copy_diagnostics(app: AppHandle, perf: Option<PerfSummary>) -> Result<String, String> {
    let perf = perf.unwrap_or_default();
    let stats = crate::perf::process_stats();
    let cfg = crate::config::config_path(&app).and_then(|p| crate::config::load(&p));

    let mut out = String::new();
    out.push_str("## Flux diagnostics\n\n");

    out.push_str(&format!("- version: {}\n", env!("CARGO_PKG_VERSION")));
    out.push_str(&format!("- build: {}\n", build_sha()));
    out.push_str(&format!(
        "- config schema: {}\n",
        crate::config::CURRENT_SCHEMA
    ));
    out.push_str(&format!("- windows: {}\n", windows_version()));
    out.push_str(&format!("- webview2 runtime: {}\n", webview2_version()));
    out.push_str(&format!("- uptime: {} s\n", stats.uptime_ms / 1000));
    out.push_str(&format!(
        "- hotkey: {}\n",
        hotkey_line(&app, cfg.as_ref().ok())
    ));
    out.push_str(&format!("- {}\n", degradation_tier()));
    out.push_str("- network: no telemetry; updates and the weather widget are the only outbound calls, both user-controlled\n\n");

    out.push_str("### Machine\n\n");
    out.push_str(&format!("- cpu: {}\n", cpu_model()));
    out.push_str(&format!("- ram: {}\n", total_ram()));
    out.push_str(&format!("- gpu: {}\n\n", gpu_model()));

    out.push_str("### Memory (PA-29, private commit)\n\n");
    out.push_str(&format!("- host: {} MB\n", mb(stats.memory.host_bytes)));
    out.push_str(&format!(
        "- webview children: {} MB\n",
        mb(stats.memory.webview_bytes)
    ));
    out.push_str(&format!(
        "- tree total: {} MB over {} processes\n",
        mb(stats.memory.total_bytes),
        stats.memory.process_count
    ));
    out.push_str(&format!("- logs on disk: {} MB\n\n", mb(stats.log_bytes)));

    out.push_str("### Latency (PA-27, PA-28)\n\n");
    out.push_str(&format!(
        "- keystroke to paint: p50 {}, p95 {}, p99 {} over {} samples\n",
        ms(perf.keystroke_p50),
        ms(perf.keystroke_p95),
        ms(perf.keystroke_p99),
        perf.keystroke_samples.unwrap_or(0)
    ));
    out.push_str(&format!(
        "- cold invoke: last {}, p99 {}\n\n",
        ms(perf.cold_invoke_last),
        ms(perf.cold_invoke_p99)
    ));

    // T9's own diagnostics, quoted rather than re-derived: whatever those two
    // decide to report is what this block reports.
    out.push_str("### Devices and toggles\n\n");
    out.push_str(&format!(
        "```json\n{}\n```\n\n",
        json_of(crate::audio_devices::audio_diagnostics())
    ));
    out.push_str(&format!(
        "```json\n{}\n```\n\n",
        json_of(crate::toggles::toggles_diagnostics())
    ));

    out.push_str("### Settings index\n\n");
    out.push_str(&format!(
        "- {} entries\n\n",
        crate::settings_index::get_settings_index(app.clone(), None).len()
    ));

    out.push_str("### Config (redacted)\n\n");
    match cfg {
        Ok(cfg) => out.push_str(&format!("```json\n{}\n```\n\n", redacted_config(&cfg))),
        Err(e) => out.push_str(&format!("could not be read: {e}\n\n")),
    }

    out.push_str(&format!(
        "### Log (last {} lines)\n\n```\n",
        diag::DIAGNOSTIC_LOG_LINES
    ));
    for line in diag::tail(diag::DIAGNOSTIC_LOG_LINES) {
        out.push_str(&line);
        out.push('\n');
    }
    out.push_str("```\n");

    Ok(out)
}

/// The config with everything identifying taken out (PA-51).
///
/// Paths are cut to basenames rather than dropped, because "which pins" is the
/// question a diagnostics block usually has to answer and a basename answers it
/// without saying where the user keeps their files. `weather_place` goes
/// entirely: it is not a path, it is where somebody lives.
pub fn redacted_config(cfg: &crate::config::FluxConfig) -> String {
    let mut value = serde_json::to_value(cfg).unwrap_or(serde_json::Value::Null);
    if let Some(obj) = value.as_object_mut() {
        obj.remove("weather_place");
        if let Some(pins) = obj.get_mut("pins").and_then(|v| v.as_array_mut()) {
            for pin in pins.iter_mut() {
                if let Some(s) = pin.as_str() {
                    *pin = basename(s).into();
                }
            }
        }
        if let Some(spaces) = obj.get_mut("workspaces").and_then(|v| v.as_array_mut()) {
            for space in spaces.iter_mut() {
                let Some(apps) = space.get_mut("apps").and_then(|v| v.as_array_mut()) else {
                    continue;
                };
                for app in apps.iter_mut() {
                    if let Some(s) = app.as_str() {
                        *app = basename(s).into();
                    }
                }
            }
        }
        // Not a path, but the same reasoning: an exe name the user added is a
        // list of what they run, and the defaults are already public.
        if let Some(commands) = obj.get_mut("commands").and_then(|v| v.as_array_mut()) {
            for command in commands.iter_mut() {
                if let Some(target) = command.get_mut("target") {
                    if let Some(s) = target.as_str() {
                        *target = basename(s).into();
                    }
                }
                // Arguments carry profile paths and sometimes tokens; whether
                // there were any is all a diagnosis needs.
                if let Some(obj) = command.as_object_mut() {
                    for field in ["args", "description"] {
                        if obj.contains_key(field) {
                            obj.insert(field.into(), "[redacted]".into());
                        }
                    }
                }
            }
        }
    }
    serde_json::to_string_pretty(&value).unwrap_or_default()
}

fn basename(path: &str) -> String {
    path.rsplit(['\\', '/']).next().unwrap_or(path).to_string()
}

fn mb(bytes: u64) -> String {
    format!("{:.1}", bytes as f64 / (1024.0 * 1024.0))
}

fn ms(v: Option<f64>) -> String {
    v.map(|v| format!("{v:.1} ms"))
        .unwrap_or_else(|| "—".into())
}

/// The commit this was built from (PA-22: build metadata, shown in Diagnostics,
/// never in the version string the installer uses).
///
/// `build.rs` sets `FLUX_BUILD_SHA`; a build from a tarball with no git history
/// reports `unknown` rather than failing, because a source build is a supported
/// thing to do.
pub(crate) fn build_sha() -> &'static str {
    option_env!("FLUX_BUILD_SHA").unwrap_or("unknown")
}

/// The Windows edition and build number (PA-51 asks for both).
///
/// The edition matters because half the capability questions Flux has to answer
/// — group policy, Windows Search's availability, whether the machine is
/// domain-joined — differ between Home and Enterprise, and "build 26200" alone
/// does not say which.
fn windows_version() -> String {
    let edition = sysinfo::System::long_os_version().unwrap_or_else(|| "Windows".into());
    match sysinfo::System::kernel_version() {
        Some(build) => format!("{edition} (build {build})"),
        None => edition,
    }
}

/// The WebView2 runtime version — the single most useful number when a rendering
/// bug is only reproducible on one machine.
///
/// Taken from Tauri rather than the `EdgeUpdate` registry keys, because Tauri
/// asks the loader that actually resolved the runtime this process is using:
/// with three possible installs (evergreen per-machine, evergreen per-user, and
/// a fixed-version folder) the registry can name one Flux is not running.
fn webview2_version() -> String {
    tauri::webview_version().unwrap_or_else(|e| format!("unknown ({e})"))
}

/// The hotkey and whether it actually holds an OS registration (PA-51).
///
/// Both halves, because they disagree in the case worth diagnosing: the combo
/// reads back fine from the config while another app holds it, and "my hotkey
/// does nothing" is what the user reports.
fn hotkey_line(app: &AppHandle, cfg: Option<&crate::config::FluxConfig>) -> String {
    let combo = cfg
        .map(|c| c.hotkey.clone())
        .unwrap_or_else(|| "unknown".into());
    let registered = app
        .try_state::<crate::HotkeyState>()
        .map(|state| crate::lock_hotkeys(&state.0).is_some());
    match registered {
        Some(true) => format!("{combo} (registered)"),
        Some(false) => format!("{combo} (NOT registered — another app holds it)"),
        None => format!("{combo} (registration state unavailable)"),
    }
}

/// PA-10's line: which tier of §1.7's ladder is answering file queries, and why
/// it is not tier 1.
///
/// Hardcoded to tier 4 because that is the truth today — the helper is Horizon 2
/// and the Windows Search and live-walk tiers are the search section's work, so
/// `recent.rs` is the only tier that exists. Written as a function rather than a
/// string so that when those land this is the one place that changes, and
/// written honestly rather than optimistically so nobody reads a capability into
/// the block that Flux does not have.
fn degradation_tier() -> String {
    "index: tier 4, recent files only (the indexing helper is not part of this build)".into()
}

fn cpu_model() -> String {
    let mut sys = sysinfo::System::new();
    sys.refresh_cpu_list(sysinfo::CpuRefreshKind::nothing());
    let cores = sys.cpus().len();
    match sys.cpus().first() {
        Some(cpu) if !cpu.brand().trim().is_empty() => {
            format!("{} ({cores} logical)", cpu.brand().trim())
        }
        _ => format!("unknown ({cores} logical)"),
    }
}

fn total_ram() -> String {
    let mut sys = sysinfo::System::new();
    sys.refresh_memory();
    format!("{:.1} GB", sys.total_memory() as f64 / 1024.0_f64.powi(3))
}

/// The display adapter's name, from DXGI.
///
/// `gpu.rs` reads a PDH utilisation counter and never learns the model, so this
/// asks DXGI directly. The first adapter rather than all of them: on a laptop
/// with switchable graphics the enumeration order puts the one the compositor is
/// using first, and a list of three would need explaining more than it explains.
#[cfg(windows)]
fn gpu_model() -> String {
    use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1};

    unsafe {
        let Ok(factory) = CreateDXGIFactory1::<IDXGIFactory1>() else {
            return "unknown".into();
        };
        let Ok(adapter) = factory.EnumAdapters1(0) else {
            return "unknown".into();
        };
        let Ok(desc) = adapter.GetDesc1() else {
            return "unknown".into();
        };
        let name: String = String::from_utf16_lossy(&desc.Description)
            .trim_end_matches('\0')
            .to_string();
        if name.is_empty() {
            "unknown".into()
        } else {
            name
        }
    }
}

#[cfg(not(windows))]
fn gpu_model() -> String {
    "unknown".into()
}

/// Renders a diagnostics sub-report, or the reason it could not be read.
fn json_of<T: Serialize>(value: Result<T, String>) -> String {
    match value {
        Ok(value) => serde_json::to_string_pretty(&value).unwrap_or_default(),
        Err(e) => format!("{{ \"unavailable\": {:?} }}", e),
    }
}

/// The members PA-51 declares a bundle contains, named here so the writer and
/// the test that checks it read one list.
///
/// "The same content plus the full current log file and any crash files from the
/// last 7 days." `diagnostics.md` is the text ST-16's preview showed, byte for
/// byte: the caller reads the report once and hands the same string to both.
pub const BUNDLE_REPORT: &str = "diagnostics.md";
pub const BUNDLE_LOG_DIR: &str = "logs";
pub const BUNDLE_CRASH_DIR: &str = "crashes";

/// PA-51's "Save diagnostics bundle (.zip)".
///
/// **It is written, never sent.** There is no upload path in this function, no
/// URL, and no code that could grow one without failing `netpolicy.rs`. The user
/// picks the path; Flux writes a file there and stops.
///
/// `report` is ST-16's previewed text, passed in rather than produced here.
/// This function used to call `copy_diagnostics` itself, which read the clock,
/// the counters and the log tail a second time — so the report the user
/// consented to and the report that landed in the zip were two different
/// documents. The consent is to *what is written*, so the bytes travel.
///
/// Everything inside is redacted before it arrives: the report by
/// `copy_diagnostics`, the log lines by PA-47's layer on the way *in*, the crash
/// files by the panic hook. Nothing is re-redacted here, because a second
/// implementation of the redaction rules is a second one to keep correct.
#[tauri::command(async)]
pub fn save_diagnostics_bundle(path: String, report: String) -> Result<String, String> {
    write_bundle(std::path::Path::new(&path), &report)?;
    Ok(path)
}

/// The bundle writer, split out so a test can drive it without a Tauri app.
fn write_bundle(path: &std::path::Path, report: &str) -> Result<(), String> {
    use std::io::Write as _;
    use zip::write::SimpleFileOptions;

    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let file =
        std::fs::File::create(path).map_err(|e| format!("could not create {path:?}: {e}"))?;
    let mut zip = zip::ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);

    zip.start_file(BUNDLE_REPORT, options)
        .map_err(|e| e.to_string())?;
    zip.write_all(report.as_bytes())
        .map_err(|e| e.to_string())?;

    // "the full current log file" — every retained one, because a rotation an
    // hour before the bug is exactly where the cause usually is, and five files
    // of five megabytes compress to very little.
    if let Some(dir) = diag::log_dir() {
        for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            let entry_path = entry.path();
            let Some(name) = entry_path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if !name.ends_with(".jsonl") {
                continue;
            }
            let Ok(body) = std::fs::read(&entry_path) else {
                continue;
            };
            zip.start_file(format!("{BUNDLE_LOG_DIR}/{name}"), options)
                .map_err(|e| e.to_string())?;
            zip.write_all(&body).map_err(|e| e.to_string())?;
        }
    }

    // "any crash files from the last 7 days" — the window `recent_crashes`
    // already applies, so the bundle and PA-50's notice agree on what counts as
    // recent.
    for crash in diag::recent_crashes(7) {
        let Some(name) = crash.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let Ok(body) = std::fs::read(&crash) else {
            continue;
        };
        zip.start_file(format!("{BUNDLE_CRASH_DIR}/{name}"), options)
            .map_err(|e| e.to_string())?;
        zip.write_all(&body).map_err(|e| e.to_string())?;
    }

    zip.finish().map_err(|e| e.to_string())?;
    Ok(())
}

/// PA-51's "Open log folder".
#[tauri::command]
pub fn open_log_folder(app: AppHandle) -> Result<(), String> {
    let dir = diag::log_dir().ok_or("no local data directory")?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    tauri_plugin_opener::OpenerExt::opener(&app)
        .open_path(dir.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| e.to_string())
}

/// PA-46's Settings toggle for `DEBUG`/`TRACE`, live.
#[tauri::command]
pub fn set_log_level(level: String) -> Result<(), String> {
    diag::set_level(&level)
}

/// The name a bundle is offered under, so the two call sites cannot drift.
fn bundle_name() -> String {
    format!(
        "flux-diagnostics-{}.zip",
        diag::day_stamp((diag::unix_millis() / 1000) as i64)
    )
}

/// ST-16: "it writes to a path the user picks".
///
/// A separate command from the write, on purpose. The preview has to show what
/// is *about* to be written before anything is, so the order is: pick a path,
/// read the report, show it, and only then write — and a picker fused to the
/// writer could not be put in the middle of that.
///
/// `Ok(None)` is a cancelled dialog, which is not an error and must not be
/// reported as one. Anything else that goes wrong is an `Err` the page shows.
///
/// The calling window is handed to the dialog as its owner, so it is modal to
/// Settings rather than parented to the desktop — where it can fall behind the
/// window that opened it and leave that window clickable underneath.
#[tauri::command(async)]
pub fn pick_bundle_path(window: tauri::WebviewWindow) -> Result<Option<String>, String> {
    let owner = match window.hwnd() {
        Ok(h) => Some(h.0 as isize),
        Err(e) => {
            tracing::warn!("flux: no window handle for the save dialog: {e}");
            None
        }
    };
    Ok(crate::savedialog::save_file(
        owner,
        "Save diagnostics bundle",
        &bundle_name(),
        "Zip archive",
        "*.zip",
    )?
    .map(|p| p.to_string_lossy().to_string()))
}

/// ST-17's Logs row: the last `n` lines, in-app.
///
/// `diag::tail` is the same reader `copy_diagnostics` uses, so what the page
/// shows and what an export carries are the same lines with the same PA-47
/// redaction already applied on the way in.
#[tauri::command(async)]
pub fn log_tail(lines: Option<usize>) -> Vec<String> {
    diag::tail(lines.unwrap_or(200).min(2000))
}

/// ST-17's Capture row.
#[derive(serde::Serialize, Clone, Debug)]
pub struct CaptureDiagnostics {
    /// Whether this machine has Windows.Graphics.Capture at all (PA-23).
    pub wgc_available: bool,
    /// Always false before the packaged build: suppressing WGC's yellow border
    /// needs a restricted capability an unpackaged app cannot hold (PA-24).
    pub border_suppression: bool,
    /// How many windows came back with no picture at all this session.
    pub failures: u32,
}

#[tauri::command(async)]
pub fn capture_diagnostics() -> CaptureDiagnostics {
    CaptureDiagnostics {
        wgc_available: crate::thumbs::wgc_available(),
        border_suppression: false,
        failures: crate::thumbs::capture_failures(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::FluxConfig;

    // -- PA-49 -------------------------------------------------------------

    #[test]
    fn three_crashes_are_recreated_and_the_fourth_is_not() {
        let mut budget = CrashBudget::default();
        assert_eq!(budget.record(0), Recreate::Allowed);
        assert_eq!(budget.record(1_000), Recreate::Allowed);
        assert_eq!(budget.record(2_000), Recreate::Allowed);
        assert_eq!(budget.record(3_000), Recreate::GiveUp);
    }

    /// The window slides: a webview that dies every eleven minutes is recreated
    /// every time, which is right — it is not the failure PA-49 is protecting
    /// the user from.
    #[test]
    fn crashes_outside_the_window_do_not_count() {
        let mut budget = CrashBudget::default();
        for i in 0..10 {
            let at = i * (RECREATE_WINDOW_MS + 1_000);
            assert_eq!(budget.record(at), Recreate::Allowed, "crash {i}");
        }
    }

    /// Once the budget is spent it stays spent for as long as the crashes keep
    /// arriving inside the window.
    #[test]
    fn giving_up_is_not_a_one_off() {
        let mut budget = CrashBudget::default();
        for _ in 0..4 {
            budget.record(0);
        }
        assert_eq!(budget.record(1), Recreate::GiveUp);
    }

    /// PA-49's independence rule. A widget crashing repeatedly must not spend
    /// the launcher's budget — the launcher is the product, and losing it
    /// because a clock card is unhappy is exactly backwards.
    #[test]
    fn a_widget_burning_its_budget_leaves_the_main_window_untouched() {
        let mut budgets = CrashBudgets::default();
        for _ in 0..4 {
            budgets.record("widget-clock", 0);
        }
        assert_eq!(budgets.record("widget-clock", 0), Recreate::GiveUp);
        assert_eq!(budgets.record("main", 0), Recreate::Allowed);
        assert_eq!(budgets.record("widget-system", 0), Recreate::Allowed);
    }

    /// And each widget is independent of every other widget, for the same
    /// reason: two cards failing for unrelated causes is two problems, not one.
    #[test]
    fn each_window_keeps_its_own_window() {
        let mut budgets = CrashBudgets::default();
        for _ in 0..3 {
            assert_eq!(budgets.record("widget-clock", 0), Recreate::Allowed);
            assert_eq!(budgets.record("widget-system", 0), Recreate::Allowed);
        }
        assert_eq!(budgets.record("widget-clock", 0), Recreate::GiveUp);
        assert_eq!(budgets.record("widget-system", 0), Recreate::GiveUp);
        assert_eq!(budgets.record("main", 0), Recreate::Allowed);
    }

    // -- PA-51 -------------------------------------------------------------

    /// PA-51's own acceptance: a config with pins under a user profile yields
    /// only basenames, and the place the user lives is gone entirely.
    #[test]
    fn the_redacted_config_carries_only_basenames() {
        let cfg = FluxConfig {
            pins: vec![
                r"C:\Users\alice\Documents\tax.pdf".into(),
                r"D:\work\deck.pptx".into(),
            ],
            weather_place: "Leeds".into(),
            workspaces: vec![crate::config::Workspace {
                name: "Work".into(),
                icon: "code".into(),
                apps: vec![r"C:\Users\alice\AppData\Local\Programs\code.exe".into()],
            }],
            commands: vec![crate::config::CustomCommand {
                id: "1".into(),
                name: "notes".into(),
                kind: "path".into(),
                target: r"C:\Users\alice\notes.txt".into(),
                args: None,
                description: None,
            }],
            ..FluxConfig::default()
        };

        let out = redacted_config(&cfg);

        assert!(!out.contains("alice"), "{out}");
        assert!(!out.contains("Leeds"), "{out}");
        assert!(!out.contains("weather_place"), "{out}");
        assert!(!out.contains(r"C:\\"), "{out}");
        assert!(out.contains("tax.pdf"), "{out}");
        assert!(out.contains("deck.pptx"), "{out}");
        assert!(out.contains("code.exe"), "{out}");
        assert!(out.contains("notes.txt"), "{out}");
        // The workspace itself survives; only its paths are cut.
        assert!(out.contains("Work"), "{out}");
    }

    /// PA-51's bundle acceptance: it opens as a valid zip and contains exactly
    /// the declared members.
    ///
    /// The log and crash members come from the real `%LocalAppData%` locations,
    /// which a test cannot populate without stamping on the developer's own
    /// data — so what is asserted is the shape: a readable archive, the report
    /// present and byte-identical to what was handed in, and every other member
    /// under one of the two declared directories and nowhere else.
    #[test]
    fn the_bundle_is_a_valid_zip_holding_only_declared_members() {
        let dir = std::env::temp_dir().join(format!("flux-bundle-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join("flux-diagnostics.zip");

        let report = "## Flux diagnostics\n\n- version: test\n";
        write_bundle(&path, report).expect("the bundle should be written");

        let file = std::fs::File::open(&path).expect("the bundle should open");
        let mut zip = zip::ZipArchive::new(file).expect("the bundle should be a valid zip");

        let names: Vec<String> = (0..zip.len())
            .map(|i| zip.by_index(i).unwrap().name().unwrap().to_string())
            .collect();
        assert!(names.contains(&BUNDLE_REPORT.to_string()), "{names:?}");
        for name in &names {
            let declared = name == BUNDLE_REPORT
                || name.starts_with(&format!("{BUNDLE_LOG_DIR}/"))
                || name.starts_with(&format!("{BUNDLE_CRASH_DIR}/"));
            assert!(declared, "undeclared member in the bundle: {name}");
        }

        // ST-16: the preview and the archive's `diagnostics.md` member are
        // byte-identical, which is only true if the bundle carries the report
        // unchanged.
        let mut entry = zip.by_name(BUNDLE_REPORT).expect("the report member");
        let mut body = String::new();
        std::io::Read::read_to_string(&mut entry, &mut body).expect("the report should read back");
        assert_eq!(body, report);

        drop(entry);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// ST-16: the bundle's `diagnostics.md` is the text the command was handed.
    ///
    /// Through the command rather than through `write_bundle`, because the gap
    /// this closes was in the command: it produced its own report and the
    /// preview's was discarded. The fixture is a string `copy_diagnostics`
    /// could never return, so a command that went back to reading the machine
    /// fails here rather than passing on a coincidence.
    #[test]
    fn the_written_report_is_the_text_the_command_was_handed() {
        let dir = std::env::temp_dir().join(format!("flux-bundle-preview-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join("flux-diagnostics.zip");

        let previewed = "## What the user read\n\nexactly these bytes, and no others\n";
        let written = save_diagnostics_bundle(path.to_string_lossy().to_string(), previewed.into())
            .expect("the bundle should be written");
        assert_eq!(written, path.to_string_lossy());

        let file = std::fs::File::open(&path).expect("the bundle should open");
        let mut zip = zip::ZipArchive::new(file).expect("the bundle should be a valid zip");
        let mut entry = zip.by_name(BUNDLE_REPORT).expect("the report member");
        let mut body = Vec::new();
        std::io::Read::read_to_end(&mut entry, &mut body).expect("the report should read back");
        assert_eq!(body, previewed.as_bytes());

        drop(entry);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The bundle is written where it is asked for, creating the directory if
    /// the user picked one that does not exist yet.
    #[test]
    fn the_bundle_creates_its_parent_directory() {
        let dir = std::env::temp_dir().join(format!("flux-bundle-nested-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join("deeper").join("bundle.zip");

        write_bundle(&path, "report").expect("the bundle should be written");
        assert!(path.exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    // -- the copy block's own members (PA-51) ------------------------------

    /// Every line PA-51 names is present, and none of them is silently empty.
    ///
    /// The values are machine-dependent, so what is asserted is that each fact
    /// was *asked for and answered* — the failure this catches is a member that
    /// was never added, or one whose probe returns an empty string and renders
    /// as a dangling label.
    #[test]
    fn every_declared_machine_fact_answers() {
        for (label, value) in [
            ("windows", windows_version()),
            ("webview2", webview2_version()),
            ("cpu", cpu_model()),
            ("ram", total_ram()),
            ("gpu", gpu_model()),
            ("tier", degradation_tier()),
        ] {
            assert!(!value.trim().is_empty(), "{label} reported nothing");
        }
        // The edition is what distinguishes this from a bare build number, and
        // it is the half PA-51 gained in review.
        assert!(
            windows_version().contains("build") || windows_version() != "Windows",
            "{}",
            windows_version()
        );
        assert!(degradation_tier().starts_with("index: tier"));
    }

    /// A pin that is already a bare name is left as it is rather than mangled.
    #[test]
    fn a_bare_name_is_its_own_basename() {
        assert_eq!(basename("notepad.exe"), "notepad.exe");
        assert_eq!(basename(r"C:\Windows\notepad.exe"), "notepad.exe");
        assert_eq!(basename("C:/Windows/notepad.exe"), "notepad.exe");
    }
}
