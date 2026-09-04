# Handover — Flux production Horizon 1 build
_Updated: 2026-09-05T02:00:00Z · branch: feat/production-h1 · last commit: 3d4d186_

## Goal
Build Horizon 1 of the Flux 1.0 production spec (`docs/superpowers/specs/production/`):
capture ladder, pool foundation with result stability, settings/Control Panel
catalogue, clipboard history, snippets, Quick Look, audio switching + toggles,
instrumentation, Settings/onboarding updates. Horizon 2/3 are blocked on the
product owner's open questions (RECONCILIATION.md §2) and are out of scope.

## Done
- Mission Control removed; spec + research committed (55cc12d)
- WAVE 1 — T1 capture, T2 pool, T4 settings, T5 clipboard, T9 audio/toggles:
  all spec-compliant and quality-approved.
- WAVE 2 approved: T3 windows (a63b792), T7 snippets (faf8018), T10 platform
  (b31870b + 9b69a7b + 60c1013; CI gates clippy -D warnings + fmt), T8 Quick
  Look (f2c9e04 + 8c911b9; Pane/ClipPane `usePaneScroll` dedup landed after).
- T6: DONE — spec-compliant and quality APPROVED (3a01bc6 + 27fffc3 non-blocking
  `SHOWING` flag + b5a9ef5 `begin_showing` seam tests).
- T11: DONE — spec-compliant (6cbbc01/ea652aa rulings) and quality APPROVED
  (4f99d96 twelve fixes + 22a9f93). ALL TWELVE TASKS T1–T11 CLOSED.

## In progress
Final whole-implementation review (ad7e1e3) → NOT READY: CI parity all green
(903 vitest / 497 cargo, clippy, fmt, every ci.yml grep), but the coverage table
(`docs/superpowers/plans/2026-09-05-horizon-1-coverage.md`) found 56 Horizon-1
requirements the twelve-task plan never owned, plus 8 seam findings (Critical:
the Privacy page's "exactly two kinds of network request" is false — the weather
card calls open-meteo). WAVE 3 dispatched, five worktrees on disjoint files (see
the plan's Wave 3 table): T13 seams+privacy (abe5a27), T14 hotkey §5 (ae22655),
T15 perf harness (ad5de86), T16 a11y+keyboard (a7a2e6b), T17 testwin harness +
CI gates + PA leftovers (a120dd3). Stale worktree branches deleted.
T14 MERGED (de27bda via 48d6b38: hotkeys.rs classification/Retry, reserved
list, hold-hotkey.ps1, ST-3 note; 914 vitest / 510 cargo); spec review → rulings
4444d5b + PA-39 harness fix 8522418 → SPEC-COMPLIANT; quality review → 10 items
(Critical: retry re-registers a replaced chord; retry slot unkeyed; plugin
AlreadyRegistered reported Taken; Wait-ForLogLine stale lines; script leaks;
reserved list unpinned); implementer ab4ccf6 fixing.
T15 MERGED (c20a454 via 9656328: fixtures, per-source rings, benches, perf CI
job, perf-report; 941 vitest / 513 cargo). Three SI-84 breaches measured (app
6.82 / setting 4.59 / snippet 3.80 ms p99 vs 4/4/2) — gate armed, perf job red
until ruled; spec review running (a602714 — has an uncommitted ruling in 01 in
the main checkout, which blocks merging T17 until it commits).
T13 MERGED (58c0570; buildResults union: per-source timing records on the
past-deadline exit); spec review running (abea5e4).
T16 MERGED (a61c712; 1012 vitest / 526 cargo; contrast matrix, keys.json,
focus trap, KB-8 alternates, Esc bug fixed); spec review running (a91be94).
T17 MERGED (f017902; unions in KNOWN-ISSUES + verify-release.ps1); spec review
running (a61a811).
T13 spec review → 4 code items + 4 amendments (applied 11e71e4: SI-87 warm on
show, PA-38 toggle ships, ST-12 note repaired, PR-8 disclosure at the setting);
fixer MERGED (b710ddc via 0fa5a81: warm on show via defaultSources, PA-38
toggle `show_over_fullscreen`, weather hint at the setting; 1020 vitest / 548
cargo) → SPEC-COMPLIANT; quality review → 11 items (Important: recovery notice
claims a tooltip with no tray yet → tray stuck on "starting"; weather geocoded
per keystroke vs the disclosure); fixes MERGED (487b4df via 115aa75; 1068
vitest / 561 cargo) → APPROVED; two non-blocking minors (weather write lost on
unmount, owner guard across the tray write) MERGED (5e6250b). T13: DONE.
A thumbs test race surfaced under the full suite (the failure-counter test ran
the ladder outside `session_lock()`); serialised.
T16 quality fixes MERGED (9a1bf2f, nine commits: shellverbs.rs with
current_dir / ShellExecuteEx openas / SHOpenFolderAndSelectItems, focus
visibility, widget timers + coalesced nudges, anchored CSS block parser,
chord-does-something test, a11y docs generator + CI check; 1063 vitest / 555
cargo); re-review → 3 Important regressions (StrictMode-dead nudges, flaky
chord oracle, portal-blind sweep) + transcripts must move → fixes MERGED
(fe39bb4; 1078 vitest / 573 cargo; transcripts now drift-checked, 10/10 green
loop) -> APPROVED. T16: DONE (residual extended-length UNC spelling fixed inline).
T15 spec review → rulings dd5c4c2 (SI-84 budgets STAND; root cause: toResult on
every corpus item; 10 items incl. gate fails open); fixes MERGED (b709881:
`fields()` accessor, score-before-materialise, incremental narrowing, gate fails
closed, PERF_FIELDS card; SI-85 total 45.4→3.03 ms p99, all SI-84 budgets met;
1071 vitest / 65 bench / 562 cargo) → SPEC-COMPLIANT (amendments eb9d053);
quality review → 15 items (Important: SI-85 omits recents + actions sources;
rejecting source records no latency; NUL byte in fuzzy.ts; narrowing untested;
allowlist without context; report provenance) → fixes MERGED (6b053fa, seven
commits: `synchronous` flag, scorePool.ts split, narrowing equivalence tests,
provenance, tracked perf-report.json; SI-85 3.37 ms over all seven sources;
1088 vitest / 73 bench / 573 cargo); re-review → pool half clean; report
plumbing ruled: benches write untracked perf-report.local.json, perf:report
reads the tracked JSON, CI promotes explicitly, build job diff-checks the two
committed files (they were committed out of sync); + 3 minors → fixes MERGED
(4e2903b: perf-report.local.json, perf:promote, drift step, scorePool.test.ts,
pool-vs-registry test; 1098 vitest / 82 bench / 573 cargo; bench runs leave
the tree clean; perf:report is a no-op diff) → APPROVED. T15: DONE.
ALL SEVENTEEN TASKS T1–T17 CLOSED. Second whole-implementation review → NOT
READY narrowly: coverage 256/258 (99.2%, table in
`docs/superpowers/plans/2026-09-05-horizon-1-coverage-2.md`), every CI job
green locally incl. reproducible + integration, flake did not reproduce (3×
full suite). Four items ruled: PA-38 guard exempts VIEW_SETTINGS (PA-39);
SI-95 gets a 2× baseline comparison against the promoted report; WS-59's real
switch row gated at 450 ms best-of-three; the three unwritable config fields
(audio_favourites, quick_toggles, audio_keep_comms_device) get controls. Plus
residue (stale cross-refs, reproducible cargo clean, Cargo.toml metadata,
QT-2). T18 MERGED (94c99d5, five commits; real switch 30/30/30 ms vs 450;
SI-95 baseline gate; three controls; 1106 vitest / 574 cargo / 13 rows);
review → rulings all hold; 2 Important (reorder drops hidden toggle ids;
wrong --baseline silently disables the gate) + 5 minors → fixes MERGED
(1fa7a7d; 1110 vitest / 574 cargo) → APPROVED. T18: DONE. Third whole-
implementation review → READY: 255/255 in-scope requirements implemented or
deviation-recorded (table `docs/superpowers/plans/2026-09-05-horizon-1-coverage-3.md`),
every CI job green locally except the perf promote step, which fails on
runner noise because the committed baseline is stamped runner=local. T19
(a0dd065) damps SI-95 (like-for-like runner comparison, median-of-three
benches, 3× aggregate factor, 0.25 ms floor), WS-59 median-of-five, CHANGELOG
for the T18 controls, --no-taskbar correction, favourites reorder — MERGED
(3d4d186; 1114 vitest / 574 cargo / 13 rows; switch median 30 ms of five);
reviewer confirmation running (ad7e1e3). Memory notes written:
agent-worktrees-branch-from-master, perf-baselines-are-per-runner.
T16 spec review → 4 code items + 8 amendments (A–H) MERGED (ebad40e via
c5925df + 07a8ff0) → SPEC-COMPLIANT; quality review → 12 items (Critical:
`openTerminalAt` builds a cmd line so a folder named `x&calc` runs calc;
openWith/reveal via console shims; focus trap enters display:none; widget
timers shared; doc-writing tests) → fixer a6c0984 running (Rust shellverbs.rs
with current_dir / ShellExecuteEx / SHOpenFolderAndSelectItems).
T17 spec review → 9 code items + 4 owner rulings (01 PA-48/PA-62, 03 WS-57/
WS-58) → fixes MERGED (nine items; reproducible flux.exe verified by identical
hashes, /Brepro in .cargo/config.toml + release debug=0; 1022 vitest / 549
cargo); PR-4/PR-9 notes applied to 05 → SPEC-COMPLIANT (residual: not
path-independent until trim-paths stabilises; no golden hash across machines);
quality review → 15 items (Important: half-failed icon migration permanent;
wedged harness hangs CI; PA-54 gate misses toml/json5/subdirs; About sentence
hardcodes 0.2) → fixes MERGED (9657a29, nine commits; integration rows 8→13;
1076 vitest / 572 cargo) + my e431107 (the min-size row failed here: an
unchanged SetWindowPos never re-queries WM_GETMINMAXINFO; masked by a stale
target/debug/flux-testwin.exe); re-review APPROVED. T17: DONE. Residuals
done inline (adfeb0e): the driver now builds the harness itself, --elevated-fake
and the note channel are gone, the panic hook's guard covers its log line.
T14: DONE — spec-compliant and quality APPROVED (f47ffb2 + c03ae3a: a named
slot on the launcher's chord reports Taken, not bound).
NOTE: `Onboarding.steps.test.tsx` "asks with two buttons and pre-selects
neither" failed once under the full suite and passed alone and on a rerun —
order-dependent; hand to the second whole-implementation review.
Reviewers are now told NOT to edit spec files; amendments come to me.

## Next steps
1. Reviewer confirmation → final commit deleting HANDOVER.md.

## Verify
`npm ci && npm run build && npx tsc --noEmit && npx vitest run --no-file-parallelism`
and `cd src-tauri && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test`
(the bundle-size tests read `dist/`; CI builds before vitest — be24454)

## Gotchas
- Never register any `Win+…` chord (WS-31). Launcher default stays Ctrl+Space (KB-1).
- Clipboard capture is OFF until the one-time question (OB-7/CL-9).
- Clips do not enter the general pool; `//` enters clipboard mode (CL-16).
- Live previews default off; on-demand stills (PA-24). WGC border cannot be removed.
- `usage.rs::KNOWN_PREFIXES` must gain every new key namespace (SI-3) or the
  migration rewrites keys.
- `eprintln!` goes nowhere in release (`windows_subsystem = "windows"`); PA-46.
- Never hold `LAST_VIEW` (or any lock a synchronous command takes) across a
  main-thread round-trip such as `show_overlay`; see `lock_hotkeys`' note.
- The Bash tool's cwd sticks after `cd src-tauri`; prefix repo commands with
  `cd /c/spy/contol-hud &&`.
- Worktrees created by the Agent tool branch from `master`; every agent must
  `git reset --hard feat/production-h1` first. Remove finished worktrees
  (`git worktree remove --force` + branch delete) — the disk hit 100% once.
- Merge conflicts have all been "both added": union `Cargo.toml` features,
  `lib.rs` mod/handler/Exit lines, `commands.ts` blocks, `SearchBar.tsx` deps.
- `settings-index.json` is regenerated by build.rs; `.gitattributes` pins LF.
- Spec says TWO non-zero kind priors (window +2, semantic −∞), not one.
