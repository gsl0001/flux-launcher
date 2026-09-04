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
