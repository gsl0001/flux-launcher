# Production Horizon 1 (0.2.x) — Implementation Plan

Date: 2026-09-03
Branch: `feat/production-h1`
Spec: `docs/superpowers/specs/production/` (00–05 + RECONCILIATION.md)
Process: subagent-driven development — one implementer per task, then a
spec-compliance review, then a code-quality review.

## Scope

Horizon 1 is everything the spec sequences before the elevated helper and the
signed `uiAccess` build: no new privileges, no new distribution requirements.
Horizon 2 (file index, service, signing) and Horizon 3 are blocked on open
questions the product owner holds (RECONCILIATION.md §2: certificate entity,
update origin, helper install policy) and are not in this plan.

## Waves

Tasks in one wave touch disjoint files and run in parallel, each in its own
git worktree; the controller merges them. Waves are sequential.

### Wave 1 — foundations and new backends (parallel)

| Task | Requirements | Files owned | Worktree |
| --- | --- | --- | --- |
| T1 Capture ladder | PA-22…PA-27 | `src-tauri/src/thumbs.rs`, `config.rs` (one field), `LiveWindows.tsx`, `useVisiblePoll.ts`, `shotCache.ts` | yes |
| T2 Pool foundation | SI-1…SI-6, SI-66…SI-75, PA-33, PA-34 | `src/lib/buildResults.ts`, `SearchBar.tsx`, `limits.ts`, `usage.rs::KNOWN_PREFIXES`, tests | main tree |
| T4 Settings catalogue backend | SI-36…SI-45 | new `src-tauri/src/settings_index.rs`, new `src-tauri/resources/settings-index.toml`, `build.rs` compile step, new `src/lib/sources/settings.ts` | yes |
| T5 Clipboard backend | CL-1…CL-15 | new `src-tauri/src/clipboard.rs`, new `clipboard_store.rs`, `config.rs` (fields), commands in `lib.rs` | yes |
| T9 Audio + toggles backend | AU-1…AU-8, QT-1…QT-6 | `src-tauri/src/actions.rs`, new `audio_devices.rs`, new `toggles.rs`, commands | yes |

### Wave 2 — integration (sequential, main tree)

| Task | Requirements | Depends on |
| --- | --- | --- |
| T3 Window model, focus chain, switch-don't-launch | WS-1…WS-23, WS-26 (result-list capture), SI-5…SI-10, SI-20…SI-35, SI-75 hook | T2 |
| T6 Clipboard mode UI + paste | CL-15…CL-24 (incl. `//` prefix + hotkey), FR-1…FR-5 | T2, T3, T5 |
| T7 Snippets | SN-1…SN-18 | T2, T3 |
| T8 Quick Look | QL-1…QL-14, KB-9 | T2 |
| T10 Instrumentation, logging, CSP, config schema | PA-28…PA-32, PA-40, PA-46, PA-53, clipboard flush-on-exit | T2 |
| T11 Settings IA + onboarding | ST-*, OB-* (Horizon-1 rows only), the "Live window previews" toggle (PA-24 / 05 §4.3), hotkey registration for audio cycle (KB-1; clipboard hotkey is T6's), the Settings → Diagnostics panel (ST-16: PA-31 perf readouts, PA-50 crash line, PA-46 log-level toggle, T9's audio/toggle diagnostics), `flux://notice` listener if T6 did not add it, quick-toggle tiles + 2 s visible poll (QT-1), call `set_current_view` on every in-app navigation so PA-49's crash recovery restores the live view (Rust only knows the last view it asked for) | all above |
| T12 README, known issues, final review; fix the pre-existing `WidgetWindow.test.tsx` "opens on a press, and closes on the next one" flake (~1 in 5, in isolation); T4 leftovers — `settings.ts` `copy` docstring/test, three tautological assertions in `settings.test.ts`, TOML header note on single-word aliases and the `(applet)` suffix rule; CI `cargo clippy -D warnings` + `cargo fmt --check` gate once T10's CI lands; correct 05 §7.2's data inventory (no Quick Look preview cache exists — nothing is cached); KB-1's global `Ctrl+Alt+Space` Explorer-selection Quick Look is blocked on SA-4 (Horizon 3) — record; **PA-49 crash trigger** — Flux currently recognises a webview crash as `RunEvent::WindowEvent { Destroyed }`, which is a proxy: it fires for a genuine renderer death but says nothing about *why* the window went, and a future Tauri that destroys windows for another reason would be misread as a crash. The precise signal is WebView2's own `ICoreWebView2::add_ProcessFailed`, reachable through `WebviewWindow::with_webview` and a COM cast; the budget, the per-window independence and the recovery are already implemented and tested against the proxy, so this is a swap of the trigger, not of the mechanism | QA-40, RL-1 | all above |

## Definition of done per task

- Requirements listed implemented; each acceptance criterion has a test or a
  documented manual check.
- `npx tsc --noEmit`, `npx vitest run`, `cargo test` pass.
- Committed with a message naming the requirement IDs.
- Spec review: no missing requirement, nothing built outside the task.
- Quality review: approved.

## Wave 3 (2026-09-05) — coverage gaps found by the final review

The final whole-implementation review (coverage table:
`2026-09-05-horizon-1-coverage.md`) found 56 Horizon-1 requirements no wave-1/2
task owned, plus eight seam findings. Wave 3 covers them, five worktrees on
disjoint files:

| Task | Owns | Requirements |
|---|---|---|
| T13 seams + privacy truth | Privacy.tsx, WidgetCards weather, Snippets export, clipboard.rs, notices.rs, show path, actions source | PR-8/PR-1 (weather is a third request kind), clipboard corruption notice via raise, crash tooltip owner, prune-thread stop, snippets export via save dialog, clip-search key, on_navigation guard, PA-38, SI-19/SI-87 warm(), CL-21/FR-5 remainders |
| T14 hotkey robustness | lib.rs hotkey region / hotkeys.rs, General.tsx, verify-tray.ps1 | PA-35, PA-36, PA-37, PA-39, ST-3 |
| T15 performance harness | perf.ts/perf.rs, fixtures, benches, ci.yml `perf` job, Diagnostics Performance card, perf-report.json | PA-27, PA-28, PA-29, PA-31, SI-84, SI-85, SI-88, SI-89, SI-90, SI-95, WS-20, WS-59, ST-18, RL-1 |
| T16 accessibility + keyboard | SearchBar.tsx, Overlay.tsx, About.tsx, theme contrast, widget arrow keys, keys.json | AX-1…AX-10, ST-13, KB-5, KB-6, KB-8, KB-10, KB-12, KB-13, KB-15, SI-12, WS-50 |
| T17 harness + CI gates + PA leftovers | flux-testwin bin, integration tests, ci.yml `integration`/`capabilities`/`reproducible`, diag.rs, datastore icon migration, threat model | WS-57, WS-58, WS-23, WS-49, WS-60, SI-94, PA-42, PA-48, PA-54, PA-62, PR-4, PR-7, PR-9 |

Each task then goes through the same spec-compliance and code-quality review
loops as waves 1 and 2, followed by a second whole-implementation review.

## Outcome (2026-09-05)

Horizon 1 (0.2.0) is complete on `feat/production-h1`. Nineteen tasks (T1–T19)
each passed a spec-compliance review and a code-quality review to approval; three
whole-implementation reviews ran, the last returning READY with no must-change
items. Coverage: 255 of 255 in-scope requirements implemented or
deviation-recorded (`2026-09-05-horizon-1-coverage-3.md`). Final tree: 1114
vitest, 89 bench, 574 cargo, 13 integration rows, every CI job green locally
(supply-chain tools not installed here). `docs/KNOWN-ISSUES.md` carries every
recorded deviation and residual; Horizon 2/3 remain blocked on RECONCILIATION §2.

## Wave 4 (2026-09-05) — the deviations that were worth closing

The wave-3 outcome above recorded 0.2.0 as complete with its deviations named.
Wave 4 revisited the named list and closed the entries whose blocker had turned
out to be smaller than the note recording it. Six worktrees on disjoint files:

| Task | Owns | What it closed |
|---|---|---|
| T1-W4 real notifications, `.lnk` readers, capture timeout | `notices.rs`, `audio_devices.rs`, `apps.rs`, `thumbs.rs`, `lib.rs` | FR-4, PA-38, PA-49 and AU-5 all raise a real Windows notification through `tauri-plugin-notification`; the Start Menu reader resolves IDList-only and MSI advertised shortcuts (35 of 171 recovered); each live capture tier takes a 750 ms ceiling (PA-24) |
| T2-W4 KB-8's last cells | `shellverbs.rs`, `commands.ts`, `sources/shell.ts`, `sources/apps.ts`, `buildResults.ts`, `openView.ts`, `Snippets.tsx` | Launch elevated, search in a private window, and `Shift+Enter` on a snippet opening Settings on that snippet (KB-8, SI-17, ST-9) |
| T3-W4 harness and CI assertions | `flux-testwin.rs`, `windows_list.rs`, `keyhook.rs`, `ranking.fixture.test.ts`, `ci.yml` | `--hang-after` rebuilt as a per-window flag with a caller (WS-57, WS-58), SI-33's dependency-graph step, SN-5's max clause, SI-90's clipboard-mode golden row |
| T4-W4 the MSI and the build | `tauri.conf.json`, `Cargo.toml`, `.cargo/config.toml`, the PA-30 weigh-in steps | PA-12 and PA-30 executed for the first time (`default-run`), PA-62 fixed by `codegen-units = 1` |
| T5-W4 accessibility against the running app | `theme.css`, the Settings rail, target sizes | AX-6's emulated paths, AX-11's 200 % pass, AX-9's six under-size controls, ST-13's dim floors |
| T6-W4 reconciliation | this file, the five specs, `KNOWN-ISSUES.md`, `README.md`, `CHANGELOG.md` | The documents now describe the code waves 3 and 4 landed |

### What stays blocked, and why

Nothing below is a task somebody skipped. Each is blocked on something no code
change reaches, and `docs/KNOWN-ISSUES.md` groups them by that blocker.

- **A person at a keyboard.** The elevated-window cases (FR-5, SI-94, WS-60 row
  1) need one UAC consent on the secure desktop, which no automation can answer.
  The MSI's install, upgrade and uninstall walk (PA-12) needs the same, since
  `msiexec /quiet` still raises a prompt for a package no policy deploys. The
  package half of PA-12 was read out of the MSI's own tables instead and passes.
- **Hardware nobody has to hand.** QT-2's second night-light capture needs a
  machine on a different Windows release; WS-60 row 13 needs Intel graphics; row
  14 needs a screen reader; the 24-hour soak needs a machine left running for a
  day; WS-30 needs monitors to unplug. AX-6's OS-level pass needs the four
  Windows high-contrast themes applied for real, because emulation resolves the
  system colour keywords against Chromium's palette instead.
- **A quiet runner.** WS-58's two foreground-taking rows fail intermittently on
  a desktop somebody else is using, reproduced against an unmodified tree. The
  chain is behaving as WS-6 specifies and the rows are not being loosened; the
  recorded fallback is a self-hosted interactive label. SI-94's elevated row is
  permanently vacuous on a hosted runner, and CI raises a `::warning::` rather
  than showing a green tick.
- **The specification.** Placement and layouts are Horizon 2, so WS-58's six
  deferred rows, WS-59's layout-restore budget and KB-8's one remaining empty
  cell stay deferred with the code they test. The elevated switch and elevated
  snippet expansion wait on the signed `uiAccess` build.
- **An owner decision.** RECONCILIATION §2's five open questions are unchanged
  by this wave, and each still gates work that has not started.

Two measured residuals are recorded rather than fixed. PA-29's nine-card
configuration reads 240.1 MB resident against a 200 MB hard fail, and the only
remaining remedy would collapse the widget layer into one window per monitor,
landing on the ceiling rather than under it while costing the independent
placement `widgets.rs` exists for. PA-62's binary is reproducible without being
path-independent, because `trim-paths` is unstable on the pinned toolchain, and
the MSI is unreproducible because WiX mints a fresh component GUID per build.

## Outcome, wave 4 (2026-09-05)

The owner asked for Horizon 1 to be finished fully rather than left READY with
recorded deviations. Wave 4 audited the 54 deviations, closed every one that
this machine could close, and ran everything only a live desktop or a real
release build can run: all 29 desktop tests, eight manual-matrix rows, the
accessibility passes against the running app, the first MSI build, PA-62
reproducibility (fixed: codegen-units = 1), PA-29 memory (re-measured in the
right unit, gated, six-card cap). The fourth whole-implementation review
returned READY with no must-change items. Coverage: 258 of 258 in-scope
requirements implemented or deviation-recorded, zero missing
(`2026-09-05-horizon-1-coverage-4.md`). Final tree: 1133 vitest, 593 cargo,
15 integration rows, every CI job green locally including the new `bundle`
job. What remains open is listed in `docs/KNOWN-ISSUES.md` by blocker: other
hardware, a hosted runner's first run, a signing certificate, or one of the
RECONCILIATION §2 owner decisions.
