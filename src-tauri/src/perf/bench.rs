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

/// How many measured rounds the reported numbers are the median of (T19).
///
/// One round was the whole measurement, and a round taken while the runner was
/// busy with something else is a number SI-95's regression gate cannot tell
/// from a code change. Taking each round's percentile and then the median of
/// those throws away the bad round without treating the best one as the truth
/// the way a minimum would. It applies to WS-20's enumeration and PA-29's
/// reading; `switch_samples` needs none, because every run of it against the
/// fake clock produces the same constant.
const ROUNDS: usize = 3;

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

/// The middle value, for an odd `ROUNDS`.
fn median(values: &mut [f64]) -> f64 {
    values.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    values.get(values.len() / 2).copied().unwrap_or(0.0)
}

/// `ROUNDS` rounds of one measurement, reduced to the median p50, the median
/// p99 and the median sample count.
///
/// Each round's percentile is taken first and the median is of those, rather
/// than the percentile of every round's samples pooled: pooling would hide a
/// bad round inside a bigger population instead of discarding it, which is the
/// whole point of taking three.
fn median_of_rounds(mut take: impl FnMut() -> Vec<f64>) -> (f64, f64, usize) {
    let mut p50s = Vec::with_capacity(ROUNDS);
    let mut p99s = Vec::with_capacity(ROUNDS);
    let mut counts = Vec::with_capacity(ROUNDS);
    for _ in 0..ROUNDS {
        let mut samples = take();
        counts.push(samples.len() as f64);
        p50s.push(percentile(&mut samples, 50.0));
        p99s.push(percentile(&mut samples, 99.0));
    }
    (
        median(&mut p50s),
        median(&mut p99s),
        median(&mut counts) as usize,
    )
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

/// A desktop that answers every call instantly, grants the foreground at the
/// step the caller names, and keeps the chain's clock.
///
/// What WS-59 cannot be given in CI is a real switch: a real one is dominated
/// by the target process deciding to paint, which needs a desktop with real
/// windows on it. What it can be given is the chain's own decision path and its
/// own waiting — the guard, the restricted check, the step order, and the polls
/// between them — with the clock faked so that waiting is counted rather than
/// slept through. The number below is that, and is labelled as modelled waiting
/// rather than as a switch.
struct FastDesktop {
    wins_at_step: u8,
    foreground: std::cell::Cell<isize>,
    /// The chain's own clock, in milliseconds, advanced by `sleep_ms`.
    ///
    /// It used to be `elapsed_ms() -> 0` and `sleep_ms` a no-op, which made the
    /// reported `switch_chain_modelled_ms` the wall-clock cost of a few
    /// branches and a `Cell` write: tens of nanoseconds against 450 ms, a number
    /// that could not regress if the chain grew a fourth verifying step or
    /// doubled its poll interval. With the clock fake and advancing, what is
    /// reported is the waiting the chain would do, which is what WS-59 budgets
    /// and what a change to `VERIFY_POLLS` or the step order moves.
    now_ms: std::cell::Cell<u64>,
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
        self.now_ms.get()
    }
    fn sleep_ms(&self, ms: u64) {
        self.now_ms.set(self.now_ms.get() + ms);
    }
}

/// WS-59's chain, measured as the time it would spend waiting.
///
/// The desktop grants the foreground at step 6, so the chain verifies at 4, at
/// 5 and again at 6 — three verifications, of which the first two poll and
/// sleep — which is the shape a slow but succeeding switch has and the one the
/// budget is about. The number is the fake clock's, not the wall clock's: what
/// this run costs in real time is a few hundred nanoseconds and says nothing,
/// while the modelled wait moves the moment `VERIFY_POLLS`, `VERIFY_INTERVAL_MS`
/// or the order of the steps does.
fn switch_samples() -> Vec<f64> {
    let mut samples = Vec::with_capacity(RUNS);
    for run in 0..(WARMUP + RUNS) {
        let desktop = FastDesktop {
            wins_at_step: 6,
            foreground: std::cell::Cell::new(0),
            now_ms: std::cell::Cell::new(0),
        };
        let outcome = crate::window_focus::switch(&desktop, 0x100);
        assert!(matches!(outcome, Ok(SwitchOutcome::Focused { steps: 6 })));
        if run >= WARMUP {
            samples.push(desktop.now_ms.get() as f64);
        }
    }
    samples
}

/// PA-29's reading, timed, and reported without a ceiling.
///
/// The budget is not the memory number — CI cannot produce an idle Flux tree.
/// Nor is there a spec clause budgeting the *cost* of taking the reading: the
/// 250 ms this used to assert against was invented at the keyboard, and a
/// ceiling nobody wrote down fails a release on a number the spec never agreed
/// to. So the reading is measured, reported and left ungated; see the field's
/// note in `src/lib/perf/report.ts`.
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

/// The commit this run's numbers were taken on, where one can be read.
///
/// CI checks out a detached HEAD, so the workflow's own SHA is preferred over
/// what `git` would say about it. `None` outside a checkout, which is honest:
/// a report with no commit is one nobody can tie to a tree.
fn commit() -> Option<String> {
    if let Ok(sha) = std::env::var("GITHUB_SHA") {
        if sha.len() >= 12 {
            return Some(sha[..12].to_string());
        }
    }
    let out = std::process::Command::new("git")
        .args(["rev-parse", "--short=12", "HEAD"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let sha = String::from_utf8(out.stdout).ok()?.trim().to_string();
    (!sha.is_empty()).then_some(sha)
}

/// Merges this run's fields into `perf-report.local.json` at the repository
/// root.
///
/// Local, not tracked: `perf-report.json` is committed and
/// `docs/perf-report.md` is generated from it, so a benchmark that wrote the
/// tracked file left two modified files behind on every run. The `perf` job's
/// `perf:promote` step is the one place a measured number becomes a tracked
/// one. The tracked file is read only to seed a run that has not written yet,
/// because a promote is a copy and the local file has to carry the fields this
/// run's harnesses do not produce.
///
/// Merged, not written: the vitest benches and `verify-release.ps1` write their
/// own fields into the same file, and a writer that replaced it would delete
/// whichever half ran first and produce a report that looked complete.
///
/// Every field carries its own `at` and `commit`, and the file's
/// `generated_at` is restamped. Four authors that do not run together make one
/// top-level timestamp a claim about numbers it did not write.
fn merge_report(fields: &[(&str, f64, usize)]) {
    use serde_json::{json, Map, Value};

    let root = std::path::Path::new("..");
    let path = root.join("perf-report.local.json");
    let mut report: Value = std::fs::read_to_string(&path)
        .ok()
        .or_else(|| std::fs::read_to_string(root.join("perf-report.json")).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_else(|| {
            json!({
                "schema": 1,
                "runner": std::env::var("FLUX_PERF_RUNNER").unwrap_or_else(|_| "local".into()),
                "fields": Map::new(),
            })
        });

    let Some(object) = report.as_object_mut() else {
        return;
    };
    // `diag::rfc3339` is the tree's one timestamp formatter; a second one here
    // would be a second way for two files to disagree about what a time is.
    let at = crate::diag::rfc3339(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0),
    );
    let sha = commit();
    let entry = object
        .entry("fields")
        .or_insert_with(|| Value::Object(Map::new()));
    if let Some(map) = entry.as_object_mut() {
        for (name, value, samples) in fields {
            let mut written = json!({ "value": value, "samples": samples, "at": at });
            if let (Some(slot), Some(sha)) = (written.as_object_mut(), sha.as_ref()) {
                slot.insert("commit".into(), json!(sha));
            }
            map.insert((*name).to_string(), written);
        }
    }
    object.insert("generated_at".into(), json!(at));
    // The version is the crate's, never a literal: `Cargo.toml` and
    // `package.json` are bumped together, and a report that named a build it
    // was not taken on would attribute every number in it to the wrong one.
    object.insert("version".into(), json!(env!("CARGO_PKG_VERSION")));
    if let Some(sha) = sha {
        object.insert("commit".into(), json!(sha));
    }
    if let Ok(text) = serde_json::to_string_pretty(&report) {
        let _ = std::fs::write(&path, format!("{text}\n"));
    }
}

/// WS-20's ceiling: a full enumeration on a 400-window desktop, p99 < 25 ms.
///
/// WS-59's 450 ms is deliberately not a constant here. It used to be, asserted
/// against `switch_samples`' output, and that assertion was a constant compared
/// to a ceiling: the fake clock produces the same 120 ms of modelled waiting on
/// every run, so it could not fail for any reason a code change would cause,
/// and it read as a gated switch budget when the only real one is the WS-58
/// integration row in `window_focus.rs`. What the model *can* fail on is a
/// change to the constants it is derived from, and
/// `the_switch_chain_bench_matches_its_two_constants` below is that check.
const ENUMERATION_BUDGET_MS: f64 = 25.0;

#[test]
fn flux_bench() {
    if std::env::var("FLUX_BENCH").as_deref() != Ok("1") {
        // A job that meant to run the harness says so, and this fails rather
        // than passing quietly. Without it, a `perf` job that lost the
        // environment variable — or one whose benchmark had been renamed out
        // from under the filter — was green having measured nothing, which is
        // RL-1's "a budget with no measurement is recorded as unmeasured, never
        // as a pass" failing open.
        assert!(
            std::env::var("FLUX_BENCH_REQUIRED").as_deref() != Ok("1"),
            "flux_bench: FLUX_BENCH_REQUIRED=1 but FLUX_BENCH is not 1, so nothing was measured"
        );
        eprintln!("flux_bench: set FLUX_BENCH=1 to run the performance harness");
        return;
    }

    let desktop = synthetic_desktop();
    assert_eq!(desktop.len(), DESKTOP_WINDOWS);
    let kept = desktop.iter().filter(|f| keep_window(f, 1234)).count();
    // A corpus where nothing survives measures the reject path only.
    assert!(kept > DESKTOP_WINDOWS / 4, "only {kept} of 400 kept");

    let (enum_p50, enum_p99, enum_samples) = median_of_rounds(|| enumeration_samples(&desktop));
    let (stats_p50, stats_p99, stats_samples) = median_of_rounds(process_stats_samples);
    let mut switching = switch_samples();
    let switch_p99 = percentile(&mut switching, 99.0);

    println!("WS-20 enumeration, {DESKTOP_WINDOWS} windows, {kept} kept: p50 {enum_p50:.4} ms, p99 {enum_p99:.4} ms, {enum_samples} samples, median of {ROUNDS} rounds");
    println!(
        "WS-59 switch_chain_modelled_ms: {switch_p99:.4} ms of modelled waiting, over {} runs of the chain",
        switching.len()
    );
    println!(
        "PA-29 process_stats: p50 {stats_p50:.4} ms, p99 {stats_p99:.4} ms, {stats_samples} samples, median of {ROUNDS} rounds"
    );

    // `switch_chain_modelled_ms` is deliberately not among them. Every run of
    // the chain against the fake desktop produces the same number, the polls
    // it would wait multiplied out, so a p99 over five hundred of them is a
    // constant wearing a percentile's name, and a "samples" count beside it
    // claims a spread that does not exist. It is asserted as a model instead,
    // by `the_switch_chain_bench_matches_its_two_constants` below, which is
    // where a change to `VERIFY_POLLS` or the step order actually shows up.
    merge_report(&[
        ("window_enumeration_p99", enum_p99, enum_samples),
        ("process_stats_p99", stats_p99, stats_samples),
    ]);

    assert!(
        enum_p99 < ENUMERATION_BUDGET_MS,
        "WS-20: enumeration p99 {enum_p99:.4} ms is over the {ENUMERATION_BUDGET_MS} ms budget"
    );
    // `switch_p99` is deliberately not asserted against WS-59's 450 ms: see
    // `ENUMERATION_BUDGET_MS`' note. `stats_p99` is not asserted either: see
    // `process_stats_samples`.
    assert!(switch_p99 > 0.0 && stats_p99 >= 0.0);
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

    /// WS-59's `switch_chain_modelled_ms`, asserted as the model it is.
    ///
    /// It is not in `perf-report.json` and carries no sample count, because
    /// every run produces the same number: the chain verifies at step 4 and at
    /// step 5 without winning, which is two polls' worth of sleeping each, and
    /// the fake clock counts exactly that. Pinning it to the two constants it
    /// is derived from is the regression a budget row could not be: a change
    /// to `VERIFY_POLLS`, `VERIFY_INTERVAL_MS` or the step order fails here,
    /// where a 450 ms ceiling over a 120 ms constant never would.
    #[test]
    fn the_switch_chain_bench_matches_its_two_constants() {
        use crate::window_focus::{VERIFY_INTERVAL_MS, VERIFY_POLLS};
        let expected = (2 * (VERIFY_POLLS as u64 - 1) * VERIFY_INTERVAL_MS) as f64;
        assert!(expected > 0.0);
        let samples = switch_samples();
        assert_eq!(samples.len(), RUNS);
        assert!(
            samples.iter().all(|s| (s - expected).abs() < f64::EPSILON),
            "expected {expected} ms of modelled waiting, got {:?}",
            &samples[..4]
        );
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
