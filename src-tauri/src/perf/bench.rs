//! The Rust half of the performance harness: WS-20, WS-59 and PA-29's reading.
//!
//! *Why this is a gated test and not a `[[bench]]` or a `src/bin/`.* Both of
//! those are separate crates that link `flux_lib`, and `lib.rs` declares its
//! modules privately, so neither can reach `windows_list::keep_window` or
//! `window_focus::switch` — the two things WS-20 and WS-59 are about. Making
//! them public to be benchmarked would widen the crate's surface for the
//! harness's convenience, which is the wrong way round. A `#[test]` inside the
//! crate reaches them, needs no new dependency, and `cargo test` already runs
//! on every job. It is gated on `FLUX_BENCH=1` so it never sits in the ordinary
//! test run, where a timing assertion on a machine that is compiling something
//! else is a flake.
//!
//!   cd src-tauri && FLUX_BENCH=1 cargo test --locked flux_bench -- --nocapture
//!
//! Timing is `std::time::Instant`; the percentile is nearest-rank, the same
//! rule `src/lib/perf.ts` uses, so a number from this file and a number from
//! the frontend mean the same thing.

// The attribute is redundant — `perf.rs` already declares this module
// `#[cfg(test)]` — and it is here for PA-46's guard in `netpolicy.rs`, which
// reads a file as shipping code until the first `#[cfg(test)]` at column zero.
// Everything below it is a benchmark reporting its measurements to the run that
// asked for them, which is the one place `println!` is the output rather than a
// diagnostic that goes nowhere.
#[cfg(test)]
use std::time::Instant;

use crate::window_focus::{SwitchOutcome, Win32};
use crate::windows_list::{exe_base_name, identity_key, keep_window, WindowFacts};

/// How many timed iterations each measurement runs.
///
/// 500, matching the ring in `perf.ts`: a p99 is only a p99 over enough
/// samples, and 500 is the number the frontend's buffer holds and the panel
/// shows, so the two halves of the report are percentiles of the same depth.
const RUNS: usize = 500;

/// Iterations before the clock starts. The first pass through a code path
/// measures the page faults and the branch predictor, not the code.
const WARMUP: usize = 50;

/// WS-20's desktop: "a full enumeration on a 400-window desktop".
const DESKTOP_WINDOWS: usize = 400;

/// Nearest-rank, exactly as `percentile` in `src/lib/perf.ts`. An interpolated
/// p99 reports a duration that no iteration actually took.
fn percentile(samples: &mut [f64], p: f64) -> f64 {
    samples.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    if samples.is_empty() {
        return 0.0;
    }
    let rank = ((p / 100.0) * samples.len() as f64).ceil() as usize;
    samples[rank.clamp(1, samples.len()) - 1]
}

/// A synthetic desktop of 400 windows, of which most are kept.
///
/// It is not 400 identical rows: WS-20's ordering claim is about the cheap
/// local flags short-circuiting before anything leaves the process, and a
/// corpus where nothing is ever rejected would never exercise the short
/// circuits and would report the slow path as the whole cost. So one in eight
/// is a tool window, one in eleven a denylisted shell class, one in thirteen a
/// message sink, and one in seventeen cloaked.
fn synthetic_desktop() -> Vec<WindowFacts> {
    let classes = [
        "Chrome_WidgetWin_1",
        "CabinetWClass",
        "Notepad",
        "ApplicationFrameWindow",
        "MozillaWindowClass",
        "CASCADIA_HOSTING_WINDOW_CLASS",
        "XLMAIN",
        "SunAwtFrame",
    ];
    let denied = [
        "Progman",
        "WorkerW",
        "Shell_TrayWnd",
        "MultitaskingViewFrame",
    ];

    (0..DESKTOP_WINDOWS)
        .map(|i| {
            let sink = i % 13 == 0;
            WindowFacts {
                visible: true,
                tool_window: i % 8 == 0,
                ex_appwindow: i % 5 == 0,
                root_owner_is_self: i % 5 != 0,
                cloaked: i % 17 == 0,
                on_current_desktop: Some(true),
                class_name: if i % 11 == 0 {
                    denied[i % denied.len()].to_string()
                } else {
                    classes[i % classes.len()].to_string()
                },
                title: format!("Document {i} - Application {}", i % 23),
                pid: 2000 + i as u32,
                width: if sink { 1 } else { 1280 },
                height: if sink { 1 } else { 800 },
            }
        })
        .collect()
}

/// WS-20: the filter and the identity derivation, over the whole desktop.
///
/// What this measures and what it does not. The Win32 calls that fill a
/// `WindowFacts` — `EnumWindows`, `GetWindowTextW`, the cloak query — are not
/// here, because they need a real desktop with 400 real windows on it, which CI
/// does not have (RL-1). What is here is every decision the enumeration makes
/// per handle, which is the part a code change can regress and the part that
/// scales with the window count.
fn enumeration_samples(desktop: &[WindowFacts]) -> Vec<f64> {
    let mut samples = Vec::with_capacity(RUNS);
    for run in 0..(WARMUP + RUNS) {
        let started = Instant::now();
        let mut kept = 0usize;
        let mut keys = 0usize;
        for facts in desktop {
            if !keep_window(facts, 1234) {
                continue;
            }
            kept += 1;
            let exe = format!("C:\\Program Files\\App{}\\app{}.exe", facts.pid, facts.pid);
            keys += identity_key(None, &exe, &facts.class_name).len();
            keys += exe_base_name(&exe).len();
        }
        let elapsed = started.elapsed().as_secs_f64() * 1000.0;
        // Consumed so the optimiser cannot delete the work being measured.
        assert!(kept > 0 && keys > 0);
        if run >= WARMUP {
            samples.push(elapsed);
        }
    }
    samples
}

/// A desktop that answers every call instantly and grants the foreground at the
/// step the caller names.
///
/// The chain's *waiting* is not what WS-59 can measure in CI — `verified`
/// sleeps between polls and a real switch is dominated by the target process
/// deciding to paint. What is measurable is the decision path: the guard, the
/// restricted check, the ordering, and the outcome it returns. That is what
/// this fake exposes, and the number below is labelled as the chain's pure
/// parts rather than as a switch.
struct FastDesktop {
    wins_at_step: u8,
    foreground: std::cell::Cell<isize>,
}

impl Win32 for FastDesktop {
    fn is_window(&self, _hwnd: isize) -> bool {
        true
    }
    fn activation_target(&self, hwnd: isize) -> isize {
        hwnd
    }
    fn root_owner(&self, hwnd: isize) -> isize {
        hwnd
    }
    fn is_iconic(&self, _hwnd: isize) -> bool {
        false
    }
    fn is_hung(&self, _hwnd: isize) -> bool {
        false
    }
    fn is_restricted(&self, _hwnd: isize) -> bool {
        false
    }
    fn restore(&self, _hwnd: isize) {}
    fn minimize(&self, _hwnd: isize) {}
    fn allow_set_foreground(&self, _hwnd: isize) {}
    fn set_foreground(&self, hwnd: isize) {
        if self.wins_at_step <= 4 {
            self.foreground.set(hwnd);
        }
    }
    fn attach_and_focus(&self, hwnd: isize) {
        if self.wins_at_step <= 5 {
            self.foreground.set(hwnd);
        }
    }
    fn switch_to_this_window(&self, hwnd: isize) {
        if self.wins_at_step <= 6 {
            self.foreground.set(hwnd);
        }
    }
    fn foreground(&self) -> isize {
        self.foreground.get()
    }
    fn elapsed_ms(&self) -> u64 {
        0
    }
    fn sleep_ms(&self, _ms: u64) {}
}

fn switch_samples() -> Vec<f64> {
    let mut samples = Vec::with_capacity(RUNS);
    for run in 0..(WARMUP + RUNS) {
        let desktop = FastDesktop {
            wins_at_step: 4,
            foreground: std::cell::Cell::new(0),
        };
        let started = Instant::now();
        let outcome = crate::window_focus::switch(&desktop, 0x100);
        let elapsed = started.elapsed().as_secs_f64() * 1000.0;
        assert!(matches!(outcome, Ok(SwitchOutcome::Focused { .. })));
        if run >= WARMUP {
            samples.push(elapsed);
        }
    }
    samples
}

/// PA-29's reading, timed. The budget is not the memory number — CI cannot
/// produce an idle Flux tree — it is the cost of taking the reading, which is
/// what makes the Diagnostics panel's Refresh either instant or a stall.
fn process_stats_samples() -> Vec<f64> {
    // Fewer runs than the others: this one enumerates every process on the
    // machine and opens a handle to each, so 500 of them is a minute of CI for
    // a number that does not move.
    const STATS_RUNS: usize = 10;
    let mut samples = Vec::with_capacity(STATS_RUNS);
    for _ in 0..STATS_RUNS {
        let started = Instant::now();
        let stats = super::process_stats();
        samples.push(started.elapsed().as_secs_f64() * 1000.0);
        // On a non-Windows build `sample_processes` returns nothing, so the
        // count is zero and only the call is being timed. That is stated rather
        // than asserted away: CI runs this on `windows-latest`.
        let _ = stats.memory.process_count;
    }
    samples
}

/// Merges this run's fields into `perf-report.json` at the repository root.
///
/// Merged, not written: the vitest benches and `verify-release.ps1` write their
/// own fields into the same file, and a writer that replaced it would delete
/// whichever half ran first and produce a report that looked complete.
fn merge_report(fields: &[(&str, f64, usize)]) {
    use serde_json::{json, Map, Value};

    let path = std::path::Path::new("..").join("perf-report.json");
    let mut report: Value = std::fs::read_to_string(&path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_else(|| {
            json!({
                "schema": 1,
                "runner": std::env::var("FLUX_PERF_RUNNER").unwrap_or_else(|_| "local".into()),
                "version": env!("CARGO_PKG_VERSION"),
                "fields": Map::new(),
            })
        });

    let Some(object) = report.as_object_mut() else {
        return;
    };
    let entry = object
        .entry("fields")
        .or_insert_with(|| Value::Object(Map::new()));
    if let Some(map) = entry.as_object_mut() {
        for (name, value, samples) in fields {
            map.insert(
                (*name).to_string(),
                json!({ "value": value, "samples": samples }),
            );
        }
    }
    if let Ok(text) = serde_json::to_string_pretty(&report) {
        let _ = std::fs::write(&path, format!("{text}\n"));
    }
}

/// WS-20's ceiling: a full enumeration on a 400-window desktop, p99 < 25 ms.
const ENUMERATION_BUDGET_MS: f64 = 25.0;
/// WS-59's ceiling for a switch, which the chain's pure parts are a floor for.
const SWITCH_BUDGET_MS: f64 = 450.0;
/// The Diagnostics panel refreshes on demand; a reading that took longer than
/// this would be a visible stall on a button press.
const STATS_BUDGET_MS: f64 = 250.0;

#[test]
fn flux_bench() {
    if std::env::var("FLUX_BENCH").as_deref() != Ok("1") {
        eprintln!("flux_bench: set FLUX_BENCH=1 to run the performance harness");
        return;
    }

    let desktop = synthetic_desktop();
    assert_eq!(desktop.len(), DESKTOP_WINDOWS);
    let kept = desktop.iter().filter(|f| keep_window(f, 1234)).count();
    // A corpus where nothing survives measures the reject path only.
    assert!(kept > DESKTOP_WINDOWS / 4, "only {kept} of 400 kept");

    let mut enumeration = enumeration_samples(&desktop);
    let mut switching = switch_samples();
    let mut stats = process_stats_samples();

    let enum_p99 = percentile(&mut enumeration, 99.0);
    let switch_p99 = percentile(&mut switching, 99.0);
    let stats_p99 = percentile(&mut stats, 99.0);

    println!("WS-20 enumeration, {DESKTOP_WINDOWS} windows, {kept} kept: p50 {:.4} ms, p99 {enum_p99:.4} ms, {} samples", percentile(&mut enumeration, 50.0), enumeration.len());
    println!(
        "WS-59 switch chain, pure parts: p50 {:.4} ms, p99 {switch_p99:.4} ms, {} samples",
        percentile(&mut switching, 50.0),
        switching.len()
    );
    println!(
        "PA-29 process_stats: p50 {:.4} ms, p99 {stats_p99:.4} ms, {} samples",
        percentile(&mut stats, 50.0),
        stats.len()
    );

    merge_report(&[
        ("window_enumeration_p99", enum_p99, enumeration.len()),
        ("switch_chain_p99", switch_p99, switching.len()),
        ("process_stats_p99", stats_p99, stats.len()),
    ]);

    assert!(
        enum_p99 < ENUMERATION_BUDGET_MS,
        "WS-20: enumeration p99 {enum_p99:.4} ms is over the {ENUMERATION_BUDGET_MS} ms budget"
    );
    assert!(
        switch_p99 < SWITCH_BUDGET_MS,
        "WS-59: the switch chain's pure parts took {switch_p99:.4} ms, over the {SWITCH_BUDGET_MS} ms budget"
    );
    assert!(
        stats_p99 < STATS_BUDGET_MS,
        "PA-29: a memory reading took {stats_p99:.4} ms, over the {STATS_BUDGET_MS} ms budget"
    );
}

/// The harness itself, checked in the ordinary test run.
///
/// The benchmark above does not run without `FLUX_BENCH=1`, so nothing else
/// compiles or exercises the corpus or the percentile on an ordinary `cargo
/// test`. These two do, which is what stops the gate rotting silently between
/// the releases that arm it.
#[cfg(test)]
mod harness_tests {
    use super::*;

    #[test]
    fn the_synthetic_desktop_has_the_shapes_ws_20_needs() {
        let desktop = synthetic_desktop();
        assert_eq!(desktop.len(), 400);
        assert!(desktop.iter().any(|f| f.tool_window));
        assert!(desktop.iter().any(|f| f.cloaked));
        assert!(desktop.iter().any(|f| f.width < 8));
        assert!(desktop
            .iter()
            .any(|f| crate::windows_list::CLASS_DENYLIST.contains(&f.class_name.as_str())));
        let kept = desktop.iter().filter(|f| keep_window(f, 1234)).count();
        assert!(kept > 100 && kept < 400, "kept {kept}");
    }

    /// Nearest-rank, and the same rule as `percentile` in `src/lib/perf.ts`:
    /// the p99 of a hundred samples is the largest, not an interpolation
    /// between the last two.
    #[test]
    fn the_percentile_is_nearest_rank() {
        let mut samples: Vec<f64> = (1..=100).map(|n| n as f64).collect();
        assert_eq!(percentile(&mut samples, 99.0), 99.0);
        assert_eq!(percentile(&mut samples, 50.0), 50.0);
        assert_eq!(percentile(&mut samples, 100.0), 100.0);
        let mut none: [f64; 0] = [];
        assert_eq!(percentile(&mut none, 99.0), 0.0);
    }
}
