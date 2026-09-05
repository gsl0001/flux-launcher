# Handover — Flux Horizon 1, wave 4 (finish fully)
_Updated: 2026-09-05T12:00:00Z · branch: feat/production-h1 · last commit: 7ee8017_

## Goal
The owner said "keep going, finish horizon 1 fully" after the third
whole-implementation review returned READY (255/255 in-scope requirements
implemented or deviation-recorded). Wave 4 closes every DEVIATION-RECORDED row
and KNOWN-ISSUES residual that work on this machine can close; only items that
need other hardware, a hosted CI runner, a second Windows release, a signing
certificate, or a RECONCILIATION §2 owner decision may remain, and each must
say so.

## Done
- Waves 1–3 + T18/T19: nineteen tasks, three whole-implementation reviews,
  final verdict READY (3f82080; plan outcome section records it).
- Coverage tables: `docs/superpowers/plans/2026-09-05-horizon-1-coverage{,-2,-3}.md`.

## In progress
All five wave-4 branches MERGED at adebb59 (owner said "merge everything and
fix the memory and reproducibility issues"): live tests (26/29 pass, 3 not
runnable here; SI-43 control.exe exit-code defect fixed; drag cost 0.169 % of
a core), test gaps (SI-33 CI step, --hang-after per-window, SN-5 max, SI-90
clip row), verbs (runas, private window, SI-17 deep link), notifications
(tauri-plugin-notification, 35/171 Start Menu shortcuts recovered via IDList,
capture timeout), release build (MSI buildable via default-run; PA-30 gates
live: MSI 6.0 MB/12, footprint 17.8 MB/40; harness was being bundled; PA-29
799.6 MB measured vs 150; flux.exe not reproducible; PA-28 unmeasured since
SendKeys does not fire the hotkey; install test blocked by UAC). Tree: 1129
vitest / 590 cargo / 15 integration rows, no HTTP client, reports in sync.
Running now:
- PA-29 memory MERGED (65b45c1): the 799.6 MB was private *commit* quoted
  against a *resident* budget on a nine-card layout. Resident: clean 106.5 MB,
  shipped defaults 137.4 MB (< 150, now pinned and gated in verify-release.ps1),
  all nine cards 240.1 MB (> 200 hard fail; recorded decision: one host window
  per monitor would land ~150 MB but risks the widget layer, not taken for 0.2).
  Seven WebView2 browser-argument sets measured: none reduce renderer count.
- PA-62 reproducibility MERGED (8c2d663): root cause was 16 parallel codegen
  units; `codegen-units = 1` gives 8/8 identical clean links, binary 1.8 MB
  smaller, clean link 95 s → 210 s; `scripts/repro-check.ps1` links N times;
  remaining residual is path-independence (trim-paths unstable on 1.98).
- W4-T2 remainder MERGED (84692c5): matrix rows 3/4/5/8/9 PASS, 1 and 13
  BLOCKED (UAC consent; no Intel GPU), 14 partial; AX-9 36→6 sightings (six
  controls fixed, six exempt); AX-6 three real defects fixed (forced-colors
  block lost to accent selectors, --dim inline, buttons erasing selection);
  AX-11 Settings rail now scrolls at 768 px; ST-1 PASS. Record in
  `docs/release/verification-2026-09-05.md`, evidence 1.9 MB.
  NOTE: removing a worktree that junctioned node_modules into the main checkout
  deleted node_modules here; `npm ci` restored it.
Spec/KNOWN-ISSUES text from T3/T4/T5 is in their task outputs and goes to the
reconciliation task (W4-T6) after these land.

## Next steps
1. PA-29/PA-62 review DONE: PA-62 reproduced independently (one binary from
   two clean links, 15,391,232 B); PA-29 unit ruling upheld (four spec signals
   say resident; PrivateUsage is a mis-cited field); nine cards ruled an OPEN
   deviation → owner decision: cap at six enabled cards (~183 MB < 200 hard
   fail), per-card budget row, host-window redesign is the Horizon-2 path.
   Reconciliation MERGED (b9948b4: T3/T4/T5 spec text applied, KNOWN-ISSUES
   rewritten into six groups + 16 closures, SI-43 owner ruling, manual-matrix
   row 15 for the install test, CHANGELOG wave 4, README claims; doc gates
   green). Code fixer MERGED (d56e7f3: six-card cap with aria-disabled reason +
   sanitize truncation, two PA-29 memory fields, Get-TreeBytes fails closed,
   trap before the pinned write, two comments; perf report regenerated; 1133
   vitest / 592 cargo / 15 rows). PA-29/PA-62 review APPROVED. FOURTH whole-
   implementation review → NOT READY narrowly on doc truth + two gates:
   coverage 258/258 (202 impl / 56 deviation / 0 missing; table
   `docs/superpowers/plans/2026-09-05-horizon-1-coverage-4.md`; pass 3's
   03 tally was hand-balanced wrong, denominator is 258 in every pass);
   must-change: PA-30 weigh-in inert in CI (no job builds a bundle) while
   KNOWN-ISSUES says it ran; integration floor 14 vs 15 rows; PA-32 chord
   harness never fired (SendKeys). Folded in: SI-95 sub-floor sources entry,
   PA-48 PDB filing, PA-31 label, desk measurements vs report, stale 0.1.0 MSI.
   T20 MERGED (7ee8017): CI `bundle` job (tauri build, weigh-in, PDB artifact,
   version guard) feeding `perf` via artifact; floor 15 + a test that counts
   integration rows against ci.yml; SendInput scan-code chord (50/50, p50 16 ms,
   p99 34 ms on the debug build); SI-95 §6.8; PA-48 PDB archived (linker still
   emits it under debug=0); PA-31 relabelled; deskMeasured notes; stale 0.1.0
   MSI deleted. 1133 vitest / 593 cargo / 15 rows. Reviewer confirmation
   running (ad7e1e3).
2. On READY + APPROVED: PR to master; delete this file in the final commit.

## Verify
`npm ci && npx tsc --noEmit && npx vitest run --no-file-parallelism && npm run a11y:docs -- --check && npm run perf:report && git diff --exit-code docs/perf-report.md perf-report.json`
`cd src-tauri && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test && cargo build --bin flux-testwin && FLUX_INTEGRATION=1 cargo test integration:: -- --test-threads=1`

## Gotchas
- Agent worktrees branch from master: every implementer must `git reset --hard
  feat/production-h1` first; remove worktrees when done (disk).
- Bash cwd sticks after `cd src-tauri`; prefix repo commands with `cd /c/spy/contol-hud &&`.
- A `FLUX_BENCH=1` run writes only the gitignored `perf-report.local.json`; the
  tracked report is per-runner (stamped `local`); never promote laptop numbers.
- Reviewers must NOT edit spec files while implementers run; amendments come
  back as text and are applied by the coordinator.
- Generated docs (`docs/a11y/*.md`, `docs/perf-report.md`) are LF-pinned;
  `git checkout -- docs/a11y` after a test run if they show modified.
- `cargo test` never rebuilds `flux-testwin.exe`; the driver now builds it.
