//! The diagnostics surface: the copy block (PA-51), the crash notice (PA-50)
//! and the webview crash budget (PA-49).
//!
//! Commands only. Section 05's ST-16 renders these; nothing here draws anything,
//! and nothing here sends anything anywhere — PA-52 is a product commitment, so
//! "it is written, never sent" is a property of the code rather than of a
//! default somebody could flip.

use std::path::PathBuf;

use serde::Serialize;
use tauri::AppHandle;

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
#[tauri::command]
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
#[tauri::command]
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
#[tauri::command]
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
    out.push_str(&format!("- windows: {}\n", windows_build()));
    out.push_str(&format!("- uptime: {} s\n", stats.uptime_ms / 1000));
    out.push_str("- index: Windows Search (helper not running)\n");
    out.push_str("- network: no telemetry; updates and the weather widget are the only outbound calls, both user-controlled\n\n");

    out.push_str("### Memory (PA-29, private working set)\n\n");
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
        crate::settings_index::get_settings_index(app.clone()).len()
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
fn build_sha() -> &'static str {
    option_env!("FLUX_BUILD_SHA").unwrap_or("unknown")
}

/// The Windows build number, from `RtlGetVersion` by way of the registry-free
/// path `sysinfo` already uses.
fn windows_build() -> String {
    sysinfo::System::kernel_version()
        .map(|v| format!("build {v}"))
        .unwrap_or_else(|| "unknown".into())
}

/// Renders a diagnostics sub-report, or the reason it could not be read.
fn json_of<T: Serialize>(value: Result<T, String>) -> String {
    match value {
        Ok(value) => serde_json::to_string_pretty(&value).unwrap_or_default(),
        Err(e) => format!("{{ \"unavailable\": {:?} }}", e),
    }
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

    /// A pin that is already a bare name is left as it is rather than mangled.
    #[test]
    fn a_bare_name_is_its_own_basename() {
        assert_eq!(basename("notepad.exe"), "notepad.exe");
        assert_eq!(basename(r"C:\Windows\notepad.exe"), "notepad.exe");
        assert_eq!(basename("C:/Windows/notepad.exe"), "notepad.exe");
    }
}
