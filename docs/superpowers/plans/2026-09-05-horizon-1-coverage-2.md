# Flux 0.2.0 — Horizon-1 coverage table, second pass

Reviewed at `feat/production-h1` HEAD **29a5e64** (131 commits after 7681b17).
Baseline is the committed first-pass table, `docs/superpowers/plans/2026-09-05-horizon-1-coverage.md`.
Working tree verified clean before and after every step below.

Universe unchanged: the 344 ids carried by the fourteen Horizon-1 prefixes
(PA, SI, WS, CL, SN, QL, QT, AU, ST, OB, PR, AX, KB, FR), plus section 04's
SA-* rows, emitted for completeness and all Horizon 3.

| Section | IMPLEMENTED | DEVIATION-RECORDED | MISSING | OUT-OF-SCOPE-BY-SPEC | rows |
| --- | ---: | ---: | ---: | ---: | ---: |
| 01 PA | 25 | 11 | 0 | 26 | 62 |
| 02 SI | 56 | 10 | 1 | 28 | 95 |
| 03 WS | 35 | 3 | 1 | 21 | 60 |
| 04 CL/SN/QL/QT/AU/FR/SA | 44 | 17 | 0 | 13 | 74 |
| 05 ST/OB/PR/AX/KB | 47 | 8 | 0 | 9 | 64 |
| **Total** | **207** | **49** | **2** | **97** | **355** |

Horizon-1 in-scope rows are 355 − 97 = 258. Of those, **256 (99.2%)** are
IMPLEMENTED or DEVIATION-RECORDED and **2 (0.8%)** are MISSING.

First pass: 177 / 25 / 56 / 97. Fifty-four of the fifty-six MISSING rows closed;
none regressed. Twenty-four closed by a recorded spec amendment rather than by
code, which is the honest outcome for a requirement whose acceptance a hosted
CI runner cannot produce.

## The two rows still MISSING

**SI-95.** The ceiling gate exists and fails closed — CI `perf` job steps
"Frontend benchmarks (PA-27, SI-84, SI-85)", "Rust benchmark (WS-20, WS-59,
PA-29)" with `FLUX_BENCH_REQUIRED=1`, "Promote this run's measurements",
"Fail on a budget breach or an absent measurement (SI-95, RL-1)". But the row's
acceptance — "a deliberately introduced 2x latency regression in any source
fails the pull request" — is not met. `scripts/perf-gate.mjs` and
`src/lib/perf/report.ts:324 breaches()` compare only against fixed ceilings,
never against the previously promoted numbers, and `scripts/perf-promote.mjs`
overwrites `perf-report.json` without comparing. The committed headroom makes
that decisive: app p99 0.868 ms against a 4 ms budget, tool 0.0097 against 4,
window 0.357 against 4, setting 0.471 against 4, snippet 0.396 against 2, clip
1.490 against 6, `sync_sources_p99` 3.373 against 16. A 2x regression in any of
them passes. No spec amendment records this.

**WS-59.** Two of its four numbers are not gated as behaviour and the spec
carries no amendment. (a) enumeration p99 — met, `src-tauri/src/perf/bench.rs`
`flux_bench`, measured 0.2010 ms against 25 ms. (b) switch p99 — the assertion
is over a constant: `bench.rs:409-414` calls it "a constant wearing a
percentile name", every run of `FastDesktop` yields the same 120 ms, the
`switch_chain_p99` field was removed from `perf-report.json`, and `bench.rs:424`
asserts that constant against a 450 ms ceiling. (c) 20-window layout restore
under 2 s — no harness; Horizon 2. (d) idle CPU with hooks installed under 0.5%
over 60 s — `docs/KNOWN-ISSUES.md:170` lists it as "not measured".
Mitigating: the `integration` job does switch a real window
(`switch_focuses_a_harness_window_inside_the_budget`, measured 0 ms), but
against a 2000 ms failure threshold rather than WS-59's 450 ms.

## Carried-forward deviations that are still open obligations

- **QT-2** (04:1674-1703) — its own note still says the acceptance criterion is
  unmet pending genuine captures from two Windows builds; the fixtures are
  synthetic. This is the one deviation that is an outstanding obligation rather
  than a design substitution.
- **SI-33** — the amended acceptance's dependency-graph test (no
  `IVirtualDesktop`-family symbol beyond the three documented methods) still
  does not exist as a CI step or a unit test.
- **SI-94** — the "`app_key` resolves for at least one window" clause is
  satisfied by an `identity_key` assertion instead, and that substitution is
  recorded nowhere in the spec.
- **PA-39** — the 2026-09-04 owner ruling at 01:1226 still reads "PA-39's
  acceptance is not met and stands". T17 met it (`scripts/verify-tray.ps1:216-241`
  clicks Open, waits on the "overlay shown" log line, `exit 1`s otherwise); the
  ruling should be marked closed.
- **WS-58** — the owner ruling at 03:1116-1118 asserts the harness carries
  `--hang-after`, and `flux-testwin.rs:37-40` records that `--hang-after` and
  `--no-taskbar` were removed as untested. The hung-window row is therefore a
  harness to build, not "a test to write".
- **WS-59 cross-reference** — `window_focus.rs:948-955` still points readers at
  a `switch_chain_p99` field that `docs/KNOWN-ISSUES.md:216-224` says was deleted.


---

﻿# Section 01 — PA-1…PA-62, second-pass coverage audit

Branch `feat/production-h1`, HEAD 29a5e64. Read-only pass.

Totals: IMPLEMENTED 25 · DEVIATION-RECORDED 11 · MISSING 0 · OUT-OF-SCOPE-BY-SPEC 26 (62 rows)

| id | status | evidence |
| --- | --- | --- |
| PA-1 | OUT-OF-SCOPE-BY-SPEC | Two-process model / non-elevated UI manifest — Horizon 2 |
| PA-2 | OUT-OF-SCOPE-BY-SPEC | Helper `Request` enum — Horizon 2 |
| PA-3 | OUT-OF-SCOPE-BY-SPEC | Helper-absent degradation — Horizon 2 |
| PA-4 | OUT-OF-SCOPE-BY-SPEC | `flux-ipc` crate — Horizon 2 |
| PA-5 | OUT-OF-SCOPE-BY-SPEC | Pipe server authenticates client — Horizon 2 |
| PA-6 | OUT-OF-SCOPE-BY-SPEC | Per-caller ACL filtering — Horizon 2 |
| PA-7 | OUT-OF-SCOPE-BY-SPEC | Client authenticates server — Horizon 2 |
| PA-8 | OUT-OF-SCOPE-BY-SPEC | `PROTOCOL_VERSION` gate — Horizon 2 |
| PA-9 | OUT-OF-SCOPE-BY-SPEC | IPC deadlines — Horizon 2 |
| PA-10 | OUT-OF-SCOPE-BY-SPEC | Degradation-ladder tier naming — Horizon 2; placeholder `diagnostics.rs:377 degradation_tier` |
| PA-11 | OUT-OF-SCOPE-BY-SPEC | Everything IPC accelerator — Horizon 2 |
| PA-12 | IMPLEMENTED | `src-tauri/tauri.conf.json:36` "targets": ["msi"]; spec closed note 01:419; `datastore.rs:543 not_a_store` |
| PA-13 | OUT-OF-SCOPE-BY-SPEC | Authenticode signing — Horizon 2 |
| PA-14 | OUT-OF-SCOPE-BY-SPEC | `uiaccess` build-profile switch — Horizon 2 |
| PA-15 | OUT-OF-SCOPE-BY-SPEC | Focus over elevated windows — Horizon 2 |
| PA-16 | OUT-OF-SCOPE-BY-SPEC | SmartScreen publisher identity — Horizon 2 |
| PA-17 | OUT-OF-SCOPE-BY-SPEC | VirusTotal release gate — Horizon 2 |
| PA-18 | OUT-OF-SCOPE-BY-SPEC | AV false-positive submission process — Horizon 2 |
| PA-19 | DEVIATION-RECORDED | 01:559 accepted deviation — two low-level hooks, both carrying `av-exempt:`. CI step "Behavioural justification (PA-19)" (.github/workflows/ci.yml:219) |
| PA-20 | OUT-OF-SCOPE-BY-SPEC | Auto-update signature enforcement — Horizon 2 |
| PA-21 | OUT-OF-SCOPE-BY-SPEC | Updates-off zero-traffic — Horizon 2 |
| PA-22 | IMPLEMENTED | CI step "Version agreement"; `config.rs:the_three_manifests_agree_on_the_version` |
| PA-23 | IMPLEMENTED | `thumbs.rs:wgc_wins_and_nothing_below_it_is_asked`, `only_device_loss_rebuilds_the_device` |
| PA-24 | IMPLEMENTED | `thumbs.rs:sessions_close_on_every_way_out_of_a_capture`; `settings/Windows.tsx:27` default-off "Live window previews" |
| PA-25 | IMPLEMENTED | `thumbs.rs:is_blank_compares_pixels_not_bytes`, `a_blank_wgc_frame_falls_through_the_whole_ladder` |
| PA-26 | IMPLEMENTED | `thumbs.rs:a_bogus_handle_is_an_error_not_an_empty_thumbnail` |
| PA-27 | DEVIATION-RECORDED | Closed by T15, with two owner rulings in the spec. Harness `src/lib/perf/keystroke.bench.test.ts`: QUERY = "microsoft ed" (12 chars), KEYSTROKE_MS = 40, tests "the corpus is PA-27's 250,000 files", "every keystroke of every run was measured", "p99 is inside PA-27's 32 ms" (asserted against `perfField("keystroke_p99").budget`, not a literal). Run in CI by step "Frontend benchmarks (PA-27, SI-84, SI-85)" with FLUX_BENCH=1; fail-closed by step "Fail on a budget breach or an absent measurement (SI-95, RL-1)" — `scripts/perf-gate.mjs` `owed`, and keystroke_p50/p99 are measuredBy "vitest-bench". Deviations recorded at 01:881 (corpus built from a 5,000-record seed x FILE_SCALE=50 rather than committed) and 01:891 (the file source's cost sits outside the keystroke sample, in SI-84's `file` ring) |
| PA-28 | DEVIATION-RECORDED | 01:857 — not measured in CI and cannot be. Measured by `scripts/verify-release.ps1:133` ($invokes = 50), `:139 Invoke-ColdOnce`, `:178-179` p50/p99, `:250-251 Set-Field 'cold_invoke_p50'/'cold_invoke_p99'`. The 120 ms assertion is `src/lib/perf/report.ts:162` budget 120, enforced by `scripts/perf-gate.mjs breaches()`. What the script times is the outside view, which the spec records beside the field |
| PA-29 | DEVIATION-RECORDED | 01:866 — the memory figure is the release script's (`scripts/verify-release.ps1:186 Get-TreeBytes`, `:252 idle_memory_ui_tree_bytes`), not a CI job on a fixed runner. What CI measures is the cost of taking the reading: `src-tauri/src/perf/bench.rs:247 process_stats_samples`, CI step "Rust benchmark (WS-20, WS-59, PA-29)" on the pinned `windows-latest` `perf` job, fail-closed by `src-tauri/src/perf/bench.rs:375 FLUX_BENCH_REQUIRED` |
| PA-30 | IMPLEMENTED | CI steps "Weigh the MSI, if there is one (PA-30)", "Weigh the installed footprint (PA-30)", `bundle-size` → "Report dist size" |
| PA-31 | DEVIATION-RECORDED | The acceptance's test now exists: `src/lib/perf/report.test.ts:70 "the panel and the harness share one percentile function"` (expect(panel.percentile).toBe(percentile)). Build SHA rendered at `src/components/settings/Diagnostics.tsx:280`. Process-start time renders as a row with no value — `src/components/settings/Diagnostics.tsx:91` process_start_ms: undefined — which 01:874 records as unmeasured |
| PA-32 | IMPLEMENTED | `scripts/verify-first-keystroke.ps1` (20 runs, one drop fails); `src/lib/preboot.ts`; index loaded before shortcut registration in `lib.rs`/`apps.rs` |
| PA-33 | IMPLEMENTED | `src-tauri/src/search_gen.rs:the_in_flight_counter_follows_the_guards`; `src/lib/generation.ts` |
| PA-34 | IMPLEMENTED | `src/lib/resultList.test.ts:29 "PA-34, the committed prefix"`; `SearchBar.test.tsx:692` |
| PA-35 | DEVIATION-RECORDED | 01:1200 and 01:1210. Built: `src-tauri/src/hotkeys.rs:30 enum Registration` (Registered/Unbound/Invalid/Taken/Reserved), `:235 classify`, `:277 refusal`. Three classification tests, each asserting the user-visible sentence: `hotkeys.rs:a_malformed_chord_is_invalid`, `hotkeys.rs:a_refused_registration_is_taken`, `hotkeys.rs:win_space_is_reserved`, plus `hotkeys.rs:the_states_serialise_as_the_frontend_union`. The harness-held Taken case runs live at `scripts/verify-tray.ps1:123-128` |
| PA-36 | IMPLEMENTED | `src-tauri/src/hotkeys.rs:the_retry_makes_forty_attempts_thirty_seconds_apart_and_stops` (40 x 30 s = 20 min; exhausted stays exhausted), `hotkeys.rs:a_registration_that_succeeds_ends_the_schedule_early`, `hotkeys.rs:the_retry_slot_is_keyed_to_the_chord_it_is_chasing`. Live acceptance: `scripts/verify-tray.ps1:252-262` releases the chord and exits 1 on "HOTKEY NOT RECLAIMED WITHIN 35 SECONDS", with `scripts/hold-hotkey.ps1` as the holder. The #[ignore]d `hotkeys.rs:hotkey_is_reclaimed_within_the_acceptance_window` pins only the budget and does not on its own close the row |
| PA-37 | DEVIATION-RECORDED | 01:1219. Built: `src-tauri/src/hotkeys.rs:146 RESERVED_CHORDS` + `:206 is_reserved`, mirrored by `src/lib/commands.ts:423 isReservedChord`, with `hotkeys.rs:the_reserved_list_is_the_shared_fixture` proving one list. Warning before commit: `src/components/settings/General.tsx:326 guard={reservedGuard}` and `:360`; `src/components/settings/Shortcuts.test.tsx:129 "warns on the field and sends nothing when Win+Space is pressed"` asserts the alert text and that no command was sent |
| PA-38 | DEVIATION-RECORDED | 01:1113 and the 01:1124 amendment. Built: `src-tauri/src/lib.rs:441 QUNS_RUNNING_D3D_FULL_SCREEN`, `:442 QUNS_PRESENTATION_MODE`, `:448 show_verdict`, `:485 hold_for_fullscreen`, guard on the show path at `:406`. `src-tauri/src/lib.rs:2015` and `:2034` assert the two held states, the five ordinary ones, a failed query showing, and the setting-on case. Setting: `src-tauri/src/config.rs:221 show_over_fullscreen` default false (`config.rs:861`), UI `src/components/settings/General.tsx:464`, `src/components/settings/pages.test.tsx:299` and `:307` |
| PA-39 | IMPLEMENTED | `scripts/verify-tray.ps1:200-207` asserts Open and Settings are offered while the chord is held, and `:216-241` now clicks Open and waits for the "overlay shown" log line, exiting 1 on "TRAY OPEN DID NOT SHOW THE OVERLAY WHILE THE HOTKEY IS HELD". This closes the gap the 01:1226 owner ruling recorded; that paragraph is now stale |
| PA-40 | IMPLEMENTED | `config.rs:the_v1_fixture_migrates_and_round_trips`, `config.rs:a_file_without_a_schema_key_is_version_one`, newer-schema refusal at `config.rs:651` |
| PA-41 | OUT-OF-SCOPE-BY-SPEC | ACL on %ProgramData%\Flux\index — Horizon 2 |
| PA-42 | IMPLEMENTED | `src-tauri/src/datastore.rs:100` the icons row is now Root::Local; `:210 icon_dir` and `:234 migrate_icon_cache` (copy-then-delete, marker at `:223`). Both acceptance cases tested: `datastore.rs:the_icon_cache_moves_and_the_old_directory_goes` and `datastore.rs:an_old_cache_that_cannot_be_removed_is_copied_and_left_alone`, plus `datastore.rs:an_existing_new_cache_is_never_overwritten` |
| PA-43 | IMPLEMENTED | `clipboard_store.rs:the_sentinel_is_not_readable_in_the_file`, `sealing_round_trips`, `a_corrupt_index_is_kept_aside_and_the_store_still_opens` |
| PA-44 | IMPLEMENTED | `clipboard.rs:an_excluded_source_is_dropped_before_anything_is_enumerated` |
| PA-45 | OUT-OF-SCOPE-BY-SPEC | MSI uninstall sequence — Horizon 2 |
| PA-46 | IMPLEMENTED | `diag.rs:writing_past_the_ceiling_rolls_the_file`, `diag.rs:no_more_than_five_files_survive`; `netpolicy.rs:652 no_shipping_rust_writes_to_a_console_nobody_has` |
| PA-47 | IMPLEMENTED | `diag.rs:info_level_paths_keep_only_the_extension`, `diag.rs:debug_level_keeps_the_path_but_never_the_username` |
| PA-48 | DEVIATION-RECORDED | 01:1490 owner ruling narrowing "must not allocate". Built and tested: `src-tauri/src/diag.rs:719 debug_panic_worker` (#[cfg(debug_assertions)], registered at `src-tauri/src/lib.rs:1213`) and `src-tauri/src/diag.rs:1303 a_worker_panic_is_captured_and_the_process_survives`, which asserts the crash file's message, its Location, and a backtrace with resolvable frames; the file-format and 10-file retention half is `diag.rs:1232` |
| PA-49 | DEVIATION-RECORDED | 01:1515 "Implementation note — v1 does not fire a balloon, for AU-5's reason." `diagnostics.rs:three_crashes_are_recreated_and_the_fourth_is_not`, `diagnostics.rs:giving_up_is_not_a_one_off` |
| PA-50 | IMPLEMENTED | `diagnostics.rs:105 crash_notice` + `acknowledge_crash`; `settings/Diagnostics.tsx:165`; `pages.test.tsx:606` and `:616` |
| PA-51 | IMPLEMENTED | `diagnostics.rs:the_bundle_is_a_valid_zip_holding_only_declared_members`, `diagnostics.rs:the_redacted_config_carries_only_basenames` |
| PA-52 | IMPLEMENTED | CI step "No HTTP client on the Windows target"; `netpolicy.rs:257 no_source_file_names_a_host_outside_the_allow_list`, `netpolicy.rs:no_http_client_is_in_the_dependency_tree`, `netpolicy.rs:328 no_analytics_package_is_in_the_npm_tree` |
| PA-53 | IMPLEMENTED | `src-tauri/tauri.conf.json:26`; `netpolicy.rs:the_content_security_policy_is_set_and_has_no_script_concession`; `QuickLook.test.tsx:157` |
| PA-54 | IMPLEMENTED | CI step "Capability drift (PA-54)" (.github/workflows/ci.yml:359) hashes every file under src-tauri/capabilities/ recursively against `src-tauri/capabilities.snapshot.json`; exits 1 on an added or removed file without the `capabilities-reviewed` label, and exits 1 on a stale hash even with the label. Snapshot present and independently verified to match both files' SHA-256 (default.json a0f96f8a..., widgets.json 327500c4...). Spec note 01:1658 |
| PA-55 | IMPLEMENTED | `src-tauri/tauri.conf.json:30` scope is now $LOCALDATA/Flux/icons/* and /**, moved with PA-42 and not widened; `preview.rs:1625 the_configured_scope_is_the_icon_cache_alone` asserts every entry starts with $LOCALDATA/Flux/icons; `preview.rs:a_grant_is_issued_once_per_path_and_lasts_the_process` |
| PA-56 | OUT-OF-SCOPE-BY-SPEC | Pipe frame validation / cargo-fuzz over flux-ipc — Horizon 2 |
| PA-57 | OUT-OF-SCOPE-BY-SPEC | flux-indexer.exe process mitigations — Horizon 2 |
| PA-58 | OUT-OF-SCOPE-BY-SPEC | Helper firewall block rule — Horizon 2 |
| PA-59 | OUT-OF-SCOPE-BY-SPEC | Helper returns no file contents — Horizon 2 |
| PA-60 | OUT-OF-SCOPE-BY-SPEC | Code-signing key custody / docs/release/signing.md — Horizon 2 |
| PA-61 | IMPLEMENTED | CI `supply-chain` job: "cargo deny", "cargo audit", "npm audit"; `netpolicy.rs:609 ci_reads_the_node_version_from_nvmrc`, `netpolicy.rs:ci_uses_the_pinned_toolchain` |
| PA-62 | DEVIATION-RECORDED | 01:1874 implementation note. Built: CI job `reproducible`, step "Build twice and compare (PA-62)" (.github/workflows/ci.yml:817) — two `cargo build --release --locked --bin flux` with `cargo clean --release -p flux` between them, SHA-256 compared, exit 1 on a difference, and the job refuses to run if RUSTFLAGS is set. The two load-bearing settings live with the build: `src-tauri/.cargo/config.toml` rustflags = ["-Clink-arg=/Brepro"] and `src-tauri/Cargo.toml:106` debug = 0. Deviations: SOURCE_DATE_EPOCH and --remap-path-prefix are deliberately gone, and only flux.exe is compared — flux-indexer.exe, the MSI and the frontend bundle are outside the gate |

## Changes versus the committed baseline

Closed (MISSING -> IMPLEMENTED): PA-36, PA-39, PA-42, PA-54.
Closed (MISSING -> DEVIATION-RECORDED): PA-27, PA-28, PA-29, PA-31, PA-35, PA-37, PA-38, PA-48, PA-62.
Regressed: none.
Evidence updated without a status change: PA-55 (asset scope moved from $APPDATA/icons to $LOCALDATA/Flux/icons with PA-42).

---

# Second-pass coverage — 02 Search & Indexing (SI-1 … SI-95)

Branch `feat/production-h1`, HEAD `29a5e64`. Baseline: `docs/superpowers/plans/2026-09-05-horizon-1-coverage.md` section "Coverage — 02 Search & Indexing".
Read-only audit; no file in the repository was modified.

Horizon classification unchanged from the committed table: §4 file index (SI-45–SI-59), §5 Windows Search / content (SI-60–SI-64) and SI-92 are Horizon 2; §7 semantic (SI-77–SI-83) is Horizon 3 / 1.1.

## Totals

| Status | Count |
| --- | --- |
| IMPLEMENTED | 56 |
| DEVIATION-RECORDED | 10 |
| MISSING | 1 |
| OUT-OF-SCOPE-BY-SPEC | 28 |
| Total | 95 |

DEVIATION-RECORDED ids: SI-5, SI-16, SI-17, SI-19, SI-25, SI-33, SI-39, SI-84, SI-85, SI-87.
MISSING ids: SI-95.

## Rows

| SI-n | STATUS | evidence |
| --- | --- | --- |
| SI-1 | IMPLEMENTED | src/lib/kinds.ts:ResultKind (9 kinds, one pool); src/lib/buildResults.test.ts:"a setting and an app compete on score alone (SI-1)" |
| SI-2 | IMPLEMENTED | src/lib/kinds.ts:KEY_PREFIX/keyFor/commandKey; src/lib/kinds.test.ts:"gives every kind a namespace no other kind uses", :"cannot let two key builders collide on the same id" |
| SI-3 | IMPLEMENTED | src-tauri/src/usage.rs:41 KNOWN_PREFIXES; usage.rs:319 known_prefixes_match_the_frontend; usage.rs:359 known_prefixes_and_web_are_left_alone |
| SI-4 | IMPLEMENTED | src/lib/sources/types.ts:ResultSource; src/lib/buildResults.ts:buildResults; src/lib/buildResults.test.ts:"hands the signal to every source it asks", :"tells each source the candidate limit". The 1.1 paragraph amended 2026-09-04 (spec:119) now states both warm() and deadlineMs are honoured, and they are - see SI-84, SI-87 |
| SI-5 | DEVIATION-RECORDED | docs/superpowers/specs/production/02-search-and-indexing.md:137 - app_key is resolved on the frontend (amended 2026-09-04). Built: src-tauri/src/windows_list.rs:53 z_order, :74 aumid; src/lib/sources/windows.ts:appLookup/resolveAppKey; windows.test.ts:"joins a win32 window to its shortcut and a packaged one to its aumid" |
| SI-6 | IMPLEMENTED | src-tauri/src/window_store.rs:COALESCE_MS + SetWinEventHook range table; tests a_burst_of_marks_coalesces_into_one_emission, a_name_change_emits_and_an_identical_re_read_does_not, a_foreground_event_moves_a_window_to_z_order_zero; src/lib/sources/windows.ts:load returns the pre-warmed array |
| SI-7 | IMPLEMENTED | src/lib/sources/windows.ts:windowKey; src/lib/buildResults.ts:108 usageKeyOf; windows.test.ts:"records a launch under the app key, never under the window key" |
| SI-8 | IMPLEMENTED | src/lib/sources/windows.ts:displayTitle/badges; windows.test.ts:"strips a trailing app-name suffix the subtitle already carries", :"names the monitor only when there is more than one" |
| SI-9 | IMPLEMENTED | src/lib/sources/windows.ts:primary via switchToWindow; src-tauri/src/window_focus.rs:561 a_minimized_window_is_restored_first; src/components/SearchBar.tsx ArrowRight/Left expand and Space to Quick Look |
| SI-10 | IMPLEMENTED | src/lib/sources/windows.ts:WINDOW_INHERIT=0.85 / windowMruBonus; buildResults.ts:rowBoost; windows.test.ts:"inherits the owning app history at 0.85 and adds the z-order bonus", :"records nothing at all for a window with no app to record under" |
| SI-11 | IMPLEMENTED | src-tauri/src/settings_index.rs:95 row(); src/lib/sources/settings.test.ts:101 "carries a title, a subtitle and a drawn glyph for every row (SI-11)"; settings_index.rs:983 every_shipped_entry_has_a_title_a_glyph_and_a_breadcrumb; settings_index.rs:936 every_glyph_is_one_the_frontend_can_draw |
| SI-12 | IMPLEMENTED | Horizon-1 half now built: src/lib/sources/recents.ts:67 fileAlternates - Shift+Enter "Open with..." (src/lib/sources/shell.ts:51 openWith), Ctrl+Enter "Show in Explorer" (shell.ts:48 revealInExplorer); Ctrl+C copy-path at src/components/SearchBar.tsx:1262 via src/lib/resultName.ts:78 canonicalText (a file row key is its path). Tests: src/lib/sources/alternates.test.ts:70 "KB-8 / SI-12: a file row", :71 "opens the chooser on Shift+Enter", :82 "reveals it in Explorer on Ctrl+Enter, with the file selected", :118 "copies the path on Ctrl+Enter". The row stated Acceptance (recents-plus-index dedup) is unreachable in Horizon 1 - the file index is section 4 / Horizon 2 |
| SI-13 | IMPLEMENTED | src/lib/sources/index.ts:on(kind) omits a disabled source; src/lib/sources/switches.test.ts:35 "leaves a disabled source out of the array entirely (SI-13)" |
| SI-14 | IMPLEMENTED | src/lib/sources/clips.ts row spec; src-tauri/src/clipboard_store.rs content_hash + dedup; clipboard_store.rs:copying_the_same_string_five_times_is_one_row; src/lib/sources/clips.test.ts |
| SI-15 | IMPLEMENTED | src/lib/sources/clips.ts:35 CLIP_MIN_QUERY=3 with minQueryLength/floor; clips.test.ts:"returns nothing below the three-character floor, and everything above it", :"lists the history by recency with pinned above it when nothing is typed"; SearchBar.tsx keep-typing hint |
| SI-16 | DEVIATION-RECORDED | docs/superpowers/specs/production/02-search-and-indexing.md:219 - Implementation note (2026-09-04, accepted deviation): a full trigger match reaches SI-70 collapse through a row-declared exact?: string[] on ResultRowSpec. Built: src/lib/sources/types.ts:exact; buildResults.ts:322 matchesExactly; snippets.test.ts:"matches on name and trigger, both at full weight"; ranking.fixture.test.ts golden sig |
| SI-17 | DEVIATION-RECORDED | docs/superpowers/specs/production/02-search-and-indexing.md:238 - Implementation note (2026-09-04, accepted deviation): Shift+Enter (edit in Flux Settings) is absent rather than stubbed, and the trigger is shown in the row subtitle rather than in a monospace badge. Built: src/lib/sources/snippets.ts; snippets.test.ts:"has no Shift+Enter verb until the editor exists", :"subtitles with the first line of the body and the trigger" |
| SI-18 | IMPLEMENTED | src/lib/sources/actions.ts:createActionSource; actions.test.ts:"keys every row in the shared act: namespace, on ids rather than names", :"names output and input endpoints as imperative sentences", :"offers no toggle alternates, per SI-18"; ranking.fixture.test.ts golden headphones |
| SI-19 | DEVIATION-RECORDED | docs/superpowers/specs/production/02-search-and-indexing.md:260 - Implementation note, 2026-09-04, T13 final review; ACTION_CACHE_MS is a 30-second backstop for a showing left open. Built: src/lib/sources/actions.ts:168 ACTION_CACHE_MS, :240 warmActions (module-level snapshot), :270 warm, :287 load serves the snapshot without awaiting. Instrumented acceptance: src/lib/sources/actions.test.ts:351 "answers a cold keystroke with nothing and never awaits the bridge", :388 "populates the cache from warm, and the keystrokes after it cost nothing" |
| SI-20 | IMPLEMENTED | src/lib/buildResults.ts:245 SWITCH_MARGIN=6, :236 suppressLaunchable; windows.test.ts:"returns one Chrome row, of kind window, when Chrome is open"; ranking.fixture.test.ts goldens chrome and notepad (running) |
| SI-21 | IMPLEMENTED | src/lib/buildResults.ts per-app filter; windows.test.ts:"leaves an app with no open window at its ordinary rank"; ranking.fixture.test.ts:302 golden notepad (not running) to app |
| SI-22 | IMPLEMENTED | src/lib/sources/windows.ts:appNameFor falls back to exe_name and resolveAppKey returns null; windows.test.ts:"stands on its own executable when the app is not in the index" |
| SI-23 | IMPLEMENTED | src/lib/sources/windows.ts:FIELD_WEIGHTS=[1,0.95,0.85]; src/lib/scorePool.ts:bestFieldScore (max, never a sum); buildResults.test.ts:"takes the best field rather than the first", :"scales a field by its weight" |
| SI-24 | IMPLEMENTED | src/lib/sources/windows.ts matches w.exe_name and never w.exe; src-tauri/src/windows_list.rs:1131 exe_base_name_drops_the_directory_and_the_extension; windows.test.ts:"never matches a window on a directory in its exe path" |
| SI-25 | DEVIATION-RECORDED | docs/superpowers/specs/production/02-search-and-indexing.md:306 - the source-level refine(scored) hook, "Recorded rather than fixed: 50 matching windows of a single app is not a desktop anyone has... (Recorded 2026-09-04.)". Built: src/lib/sources/windows.ts:collapseWindowGroups; sources/types.ts:refine; windows.test.ts:"collapses three windows to the frontmost, subtitled with the count", :"expands in place, in z-order, once the group is opened" |
| SI-26 | IMPLEMENTED | src/lib/sources/windows.ts:TITLE_PROMOTE_MARGIN=8, promotion measured on leadFieldScore; windows.test.ts:"promotes a title-distinct window alongside the collapsed row", :"measures the margin against the head title, not against its row score"; ranking.fixture.test.ts golden gmail |
| SI-27 | IMPLEMENTED | src/lib/sources/windows.ts:MAX_PROMOTED_WINDOWS=3 and groupKeyFor; windows.test.ts:"promotes at most three windows of one app", :"keeps two different apps in two different groups" |
| SI-28 | IMPLEMENTED | src/lib/sources/windows.ts:newInstance; windows.test.ts:"offers Shift+Enter as a new instance of the owning app, and no Ctrl+Enter", :"re-runs the executable when the owning app is not in the index", :"omits the modifier entirely when there is nothing to launch"; src/lib/sources/alternates.test.ts:47 "starts another instance on Shift+Enter" |
| SI-29 | IMPLEMENTED | src/components/RowActions.tsx builds the menu from row.alternates and shows each verb chord; src/lib/sources/windows.ts supplies the labelled "Launch a new <app> window" entry; alternates.test.ts labels every verb |
| SI-30 | IMPLEMENTED | src/lib/sources/windows.ts Minimized badge; windows.test.ts:"badges minimized, elevated and another desktop"; src-tauri/src/window_focus.rs:561 a_minimized_window_is_restored_first |
| SI-31 | IMPLEMENTED | src-tauri/src/windows_list.rs:keep_window; windows_list.rs:998 cloaked_on_this_desktop_is_a_ghost_and_on_another_is_a_window; windows_list.rs:983 drops_the_denylisted_shell_classes |
| SI-32 | IMPLEMENTED | src/lib/sources/windows.ts monitor badge only when monitors > 1 plus Off-screen; windows.test.ts:"labels a window the backend says intersects no monitor"; src-tauri/src/windows_list.rs:1094 off_screen_is_an_intersection_with_the_real_monitor_set |
| SI-33 | DEVIATION-RECORDED | docs/superpowers/specs/production/02-search-and-indexing.md:345 - "Superseded in part by WS-11 (owner: section 03), amended 2026-09-04... MoveWindowToDesktop remains unused. See RECONCILIATION.md section 1, row 42." Built: src-tauri/src/windows_list.rs:332 virtual_desktop_manager, :338 on_current_desktop, :345 desktop_id - documented reads only; windows.ts "Another desktop" badge. The amended acceptance dependency-graph test still does not exist: no CI step or unit test greps for IVirtualDesktop-family symbols |
| SI-34 | IMPLEMENTED | src-tauri/src/windows_list.rs restricted path; windows_list.rs:1034 the_filter_does_not_depend_on_a_readable_exe; windows.test.ts Elevated badge; src-tauri/src/window_focus.rs:606 an_elevated_window_is_refused_after_step_four. The signed-uiAccess half is Horizon 2 by the spec own text |
| SI-35 | IMPLEMENTED | src-tauri/src/catalogue.rs:430 accepts_every_documented_invocation_shape; catalogue.rs:496 rejects_unknown_type_group_and_predicate |
| SI-36 | IMPLEMENTED | src-tauri/resources/settings-index.toml plus documented-ms-settings.txt; src-tauri/src/settings_index.rs:883 every_documented_ms_settings_uri_is_in_the_catalogue; settings_index.rs:917 the_shipped_catalogue_meets_its_coverage_minimums |
| SI-37 | IMPLEMENTED | src-tauri/resources/settings-index.json (schema 1); src-tauri/src/catalogue.rs:566 compile_fills_the_defaults_in; catalogue.rs:595 compile_refuses_an_unknown_schema_and_an_unknown_field |
| SI-38 | IMPLEMENTED | src/lib/fuzzy.ts:201 wordAnchoredMatcher; src/lib/scorePool.ts mode selection; src/lib/sources/settings.ts weights 1.0/0.7; fuzzy.test.ts:"word-anchored matching (SI-38)"; settings.test.ts:"matches the title and aliases at full weight and keywords at 0.7"; ranking.fixture.test.ts:506 the four anchors against the shipped pool |
| SI-39 | DEVIATION-RECORDED | docs/superpowers/specs/production/02-search-and-indexing.md:423 - "As built: one file, src-tauri/resources/settings-index.toml, compiled to src-tauri/resources/settings-index.json by src-tauri/build.rs", replacing the spec directory-per-group and scripts/build-settings-index.ts. Drift guard: .github/workflows/ci.yml step "Settings catalogue drift"; settings_index.rs:870 the_toml_compiles_to_what_the_loader_reads |
| SI-40 | IMPLEMENTED | src-tauri/src/settings_index.rs:821 a_schema_it_does_not_know_loads_nothing; :828 a_user_overlay_replaces_by_id_and_appends_new_ones; :841 a_bad_overlay_entry_is_dropped_and_the_rest_still_load |
| SI-41 | IMPLEMENTED | src-tauri/src/settings_index.rs:730 build_gating_is_a_half_open_range; :755 a_predicate_hides_an_entry_until_the_hardware_is_there; :790 a_missing_cpl_removes_its_entry_and_nothing_else |
| SI-42 | IMPLEMENTED | src-tauri/src/settings_index.rs:1011 filtering_the_shipped_catalogue_by_build_moves_the_count |
| SI-43 | IMPLEMENTED | src-tauri/src/settings_index.rs:1127 a_control_exe_that_will_not_start_retires_the_entry; :1153 a_non_zero_exit_within_the_watch_window_also_retires_the_entry; :1203 an_ms_settings_failure_is_reported_but_never_retires_the_page; :1230 a_retired_entry_is_dropped_from_the_offered_catalogue |
| SI-44 | IMPLEMENTED | src-tauri/src/settings_index.rs:659 open_setting; catalogue.rs:448 rejects_shell_metacharacters_in_every_type; catalogue.rs:463 rejects_malformed_cpl_names_and_tabs; settings_index.rs:1071 open_refuses_an_entry_that_failed_validation_before_touching_the_shell; settings.test.ts:"launches by id, never by invocation string (SI-44)" |
| SI-45 | OUT-OF-SCOPE-BY-SPEC | Section 4 file index - Horizon 2 (00-overview, 05 section 9.1) |
| SI-46 | OUT-OF-SCOPE-BY-SPEC | Section 4.1 index-build exclusions - Horizon 2 file index |
| SI-47 | OUT-OF-SCOPE-BY-SPEC | Section 4.1 excluded entries are not stored - Horizon 2 file index |
| SI-48 | OUT-OF-SCOPE-BY-SPEC | Section 4.2 initial MFT build - Horizon 2 elevated helper |
| SI-49 | OUT-OF-SCOPE-BY-SPEC | Section 4.2 USN change-journal tail - Horizon 2 elevated helper |
| SI-50 | OUT-OF-SCOPE-BY-SPEC | Section 4.2 index memory and latency budgets - Horizon 2. Its fields are declared measuredBy "verify-release" in src/lib/perf/report.ts and are reported as unmeasured by scripts/perf-gate.mjs rather than counted as passes |
| SI-51 | OUT-OF-SCOPE-BY-SPEC | Section 4.2 persisted memory-mapped index at startup - Horizon 2 |
| SI-52 | OUT-OF-SCOPE-BY-SPEC | Section 4.3 .fxi on-disk format - Horizon 2 |
| SI-53 | OUT-OF-SCOPE-BY-SPEC | Section 4.3 query_files helper IPC - Horizon 2 |
| SI-54 | OUT-OF-SCOPE-BY-SPEC | Section 4.4 query grammar - Horizon 2; src/lib/query.ts and parseQuery do not exist |
| SI-55 | OUT-OF-SCOPE-BY-SPEC | Section 4.4 filter tokens - Horizon 2. buildResults carries the fileFilter flag but nothing parses tokens; src/lib/ranking.fixture.test.ts:323 keeps the ext:pdf invoice golden row as pending |
| SI-56 | OUT-OF-SCOPE-BY-SPEC | Section 4.4 an unrecognised word: token matched literally - Horizon 2 |
| SI-57 | OUT-OF-SCOPE-BY-SPEC | Section 4.4 src/lib/query.ts and ParsedQuery - Horizon 2; the module is absent |
| SI-58 | OUT-OF-SCOPE-BY-SPEC | Section 4.5 Windows Search fallback - Horizon 2 |
| SI-59 | OUT-OF-SCOPE-BY-SPEC | Section 4.5 Everything IPC accelerator - Horizon 2 |
| SI-60 | OUT-OF-SCOPE-BY-SPEC | Section 5.1 Windows Search content search - Horizon 2 |
| SI-61 | OUT-OF-SCOPE-BY-SPEC | Section 5.1 CONTENT_MIN_QUERY and the 300 ms deadline - Horizon 2 |
| SI-62 | OUT-OF-SCOPE-BY-SPEC | Section 5.1 Content / Windows Search badge and coverage hint row - Horizon 2 |
| SI-63 | OUT-OF-SCOPE-BY-SPEC | Section 5.1 Windows Search as the file-name fallback - Horizon 2 |
| SI-64 | OUT-OF-SCOPE-BY-SPEC | Section 5.2 ContentSearchProvider trait - the spec marks it "later phase, interface only" |
| SI-65 | IMPLEMENTED | src/lib/buildResults.ts rank() = score + rowBoost + kindPrior; src/lib/frecency.ts:42 BOOST_CAP=14; buildResults.test.ts:"orders by match + boost + kindPrior and by nothing else", :"names the three terms for each row, so the sum is inspectable" |
| SI-66 | IMPLEMENTED | src/lib/kinds.ts:155 KIND_PRIOR; kinds.test.ts:"has exactly two non-zero arms"; buildResults.test.ts:"lets an open window beat an equally-matching app", :"is small enough that a materially better match still wins" |
| SI-67 | IMPLEMENTED | src/lib/kinds.ts KIND_TIEBREAK; kinds.test.ts:"orders window, app, setting, action, tool, snippet, file"; buildResults.test.ts:"orders a genuine tie by kind and ignores input order" |
| SI-68 | IMPLEMENTED | src/lib/kinds.ts MAX_PER_KIND = { file: 3 }; src/lib/buildResults.ts:287 applyQuota; buildResults.test.ts cap / lift-on-file-filter / lift-when-only-files-matched / apps-uncapped; ranking.fixture.test.ts golden report |
| SI-69 | IMPLEMENTED | src/lib/buildResults.ts LIMITS.total = 8; src/lib/scorePool.ts POOL_CANDIDATES = 50, passed into load(); buildResults.test.ts:"tells each source the candidate limit, and still renders eight" |
| SI-70 | IMPLEMENTED | src/lib/buildResults.ts:311 collapseExact plus the collapsedOf footer count; SearchBar.tsx expanded-query state, footer and arrow key; buildResults.test.ts collapse rows; SearchBar.test.tsx:"the collapsed row and its footer (SI-70)"; ranking.fixture.test.ts golden teams |
| SI-71 | IMPLEMENTED | src/lib/buildResults.ts refuses to collapse unless exactly one row matches; buildResults.test.ts:"does not collapse when two rows claim the same exact string", :"does not collapse when two candidates share the exact name", :"expands to the ordinary list once the right arrow has been pressed" |
| SI-72 | IMPLEMENTED | src/lib/resultList.ts epoch guard; resultList.test.ts:"discards rows stamped with a superseded epoch without rendering them"; src/lib/buildResults.ts:433 QueryAborted; buildResults.test.ts:"refuses to answer once the epoch has been superseded" |
| SI-73 | IMPLEMENTED | src/lib/resultList.ts fluid/frozen model; resultList.test.ts:"re-sorts while fluid - a late source with the user idle", :"appends once the settle has frozen it, with no key pressed", :"commits each batch as it is painted, so the next one goes below it" |
| SI-74 | IMPLEMENTED | src/lib/resultList.ts:28 SETTLE_MS=250 and the freeze; SearchBar.tsx settle timers and commitment on a selection move; resultList.test.ts:"treats a pointer hover as a commitment"; SearchBar.test.tsx:"the settle, on a fake clock (SI-91, SI-74)", :"Tab and the right arrow are commitments", :"a drag does not restart the search" |
| SI-75 | IMPLEMENTED | src/lib/resultList.ts:178 markStale; buildResults.ts stale flag; resultList.test.ts:"dims a vanished row and moves nothing"; SearchBar.test.tsx:"stale rows in the rendered list (SI-75)" |
| SI-76 | IMPLEMENTED | src/lib/buildResults.ts signal plus abort throw; sources/settings.ts and sources/actions.ts both honour it; buildResults.test.ts:"scores exactly one epoch when eight keystrokes arrive in a row", :"hands the signal to every source it asks", :"does not log a source that rejected only because its epoch was superseded"; settings.test.ts and actions.test.ts abort rows |
| SI-77 | OUT-OF-SCOPE-BY-SPEC | Section 7 semantic search - the heading is "Horizon 3, and 1.1 at the earliest" (RL-7) |
| SI-78 | OUT-OF-SCOPE-BY-SPEC | Section 7 no Phi Silica / Windows AI APIs - Horizon 3 |
| SI-79 | OUT-OF-SCOPE-BY-SPEC | Section 7 semantic model budgets - Horizon 3 |
| SI-80 | OUT-OF-SCOPE-BY-SPEC | Section 7 what is embedded - Horizon 3 |
| SI-81 | OUT-OF-SCOPE-BY-SPEC | Section 7 semantic.sqlite vector storage - Horizon 3 |
| SI-82 | OUT-OF-SCOPE-BY-SPEC | Section 7 semantic labelling and ranking - Horizon 3. The negative-infinity prior is pre-wired at src/lib/kinds.ts KIND_PRIOR but the kind ships no source |
| SI-83 | OUT-OF-SCOPE-BY-SPEC | Section 7 phase gate, disabled by default - Horizon 3 |
| SI-84 | DEVIATION-RECORDED | docs/superpowers/specs/production/02-search-and-indexing.md:796-841 - "Owner ruling, 2026-09-04, T15 review", point 3: the table sentence "measured from the keystroke that starts the epoch" is amended to thread occupancy for the in-process rows. Built: src/lib/perf/sources.ts:34 SOURCE_BUDGET_MS (SI-84 table keyed by ResultKind), :63 SYNC_SOURCE_BUDGET_MS, :66 sourceBudgetMs. The deadline is really enforced, not just declared: src/lib/buildResults.ts:396 withDeadline races each load() and :547 returns without that source on PAST_DEADLINE, so the pool composes without waiting; src/lib/buildResults.test.ts:1060 "paints without a source that missed its deadline (SI-84)", :1075 "waits for a source that answers inside its deadline", :1086 "waits for a source that declares no deadline at all". CI: .github/workflows/ci.yml step "Frontend benchmarks (PA-27, SI-84, SI-85)" and step "Fail on a budget breach or an absent measurement (SI-95, RL-1)"; src/lib/perf/sources.bench.test.ts:150 "per-source budgets (SI-84, SI-85, SI-95)" asserts each measured p99 is at or under SOURCE_BUDGET_MS[kind]; scripts/perf-gate.mjs:82 sourcesOwed plus the empty-row check fail closed when the bench is skipped or writes an empty sources array. perf-report.json carries 7 measured kinds at 350-500 samples each. The Deadline column rows are all out-of-process sources that are Horizon 2/3, so there is no shipped source to assert a deadline against |
| SI-85 | DEVIATION-RECORDED | docs/superpowers/specs/production/02-search-and-indexing.md:782 "Implementation note, 2026-09-04, T15 - what a per-source sample is" and :796 "Owner ruling, 2026-09-04, T15 review - the budgets stand, and what a sample is". Built: src/lib/perf/sources.ts:24 SYNC_BUDGET_MS=16, :147 recordSyncTotal, :151 syncTotalReport; src/lib/perf/sources.bench.test.ts:197 "the synchronous sources together fit one frame (SI-85)" run over the SI-89 corpus; src/lib/perf/report.ts:110 field sync_sources_p99, budget SYNC_BUDGET_MS, requirement SI-85, measuredBy vitest-bench; perf-report.json sync_sources_p99 = 3.373 ms over 500 samples; scripts/perf-gate.mjs fails on a breach and on an absent field when vitest-bench is named |
| SI-86 | IMPLEMENTED | Acceptance is "covered by the test in SI-76": src/lib/buildResults.test.ts:"scores exactly one epoch when eight keystrokes arrive in a row" and :"hands the signal to every source it asks" |
| SI-87 | DEVIATION-RECORDED | docs/superpowers/specs/production/02-search-and-indexing.md:843 - "Amended 2026-09-05, T13 review. This requirement said at tray start...". There is a real call site, not just an interface member: src/lib/RefreshProvider.tsx:166 calls warmSources(defaultSources(WARM_DEPS)) on the showing announcement; src/lib/buildResults.ts:418 warmSources; src/lib/sources/actions.ts:270 warm. Acceptance test: src/lib/warmOnShow.test.tsx:130 "takes the round trips on the showing, and answers the first keystroke without a hint" - asserts list_audio_devices and list_toggles occur before typing, the query holds the first keystroke, and no "Indexing apps" hint row is rendered. Also src/lib/buildResults.test.ts:1097 "warms every source that declares one, and survives one that throws". Note: the readiness-target table (50 ms / 2.5 s / 300 ms / 500 ms) has no test or CI step behind it, but it carries no acceptance clause of its own |
| SI-88 | IMPLEMENTED | src/lib/perf/sources.ts:103 recordSourceLatency (one 500-entry Ring per ResultKind), :120 sourceReport (p50/p99/samples/budget); the pool records around each load at src/lib/buildResults.ts record(); rendered per source at src/components/settings/Diagnostics.tsx:283-302 as "p50 / p99 (budget N ms)" plus "Synchronous total, p99". The acceptance that the values come from the ring rather than from constants: src/lib/perf/sources.test.ts:68 "the numbers move with the samples", :83 "keeps one ring per kind, at the shared 500-entry capacity", and src/lib/perf/sources.test.ts:134 "the pool records around each load (SI-88)" |
| SI-89 | IMPLEMENTED | All six fixtures exist: src/lib/__fixtures__/apps.json, usage.json, windows.json, files.json, clips.json, plus the shipped catalogue via SETTINGS_FIXTURE_PATH. src/lib/__fixtures__/fixtures.test.ts:29 "SI-89 fixtures" - :32 "every fixture SI-89 lists is present" (reads the directory), :42 "no corpus sits in the directory unlisted", :50 "every fixture is loaded, and at the size SI-89 names" (5000 files, 200 clips, 40+ windows), :63 "the window corpus carries the six shapes SI-89 asks for". The four anchors are preserved at src/lib/ranking.fixture.test.ts:506-509. CI drift gate: .github/workflows/ci.yml step "Perf fixtures are deterministic (SI-89)" |
| SI-90 | IMPLEMENTED | src/lib/ranking.fixture.test.ts:223 GOLDEN encodes all fifteen spec rows, including the four the baseline found absent - :302 notepad (not running) to app, :309 notepad (running) to window, :317 change account type to User Accounts, :323 ext:pdf invoice, :329 the clipboard-mode a. The coverage assertion at :470 counts only non-pending rows ("letting one satisfy the coverage rule would be exactly the kind added without a golden row this test exists to catch"), and :485 "encodes every row of SI-90 table" asserts GOLDEN.length is at least 15. Caveat: two rows are still it.todo and assert nothing - ext:pdf invoice (blocked on SI-55, Horizon 2) and the clipboard-mode a (SI-15, driven by buildClipResults, asserted instead at src/lib/sources/clips.test.ts:"returns nothing below the three-character floor, and everything above it") |
| SI-91 | IMPLEMENTED | src/lib/resultList.test.ts fluid re-sort, late append and stale dim; src/components/SearchBar.test.tsx:"the settle, on a fake clock"; src/lib/buildResults.test.ts eight-keystrokes-one-epoch. vi.useFakeTimers throughout; all run in the CI build job step "Frontend tests" |
| SI-92 | OUT-OF-SCOPE-BY-SPEC | Synthetic NTFS volume / VHDX index-correctness job - it tests the Horizon-2 file index |
| SI-93 | IMPLEMENTED | src-tauri/src/settings_index.rs:1041 every_shipped_invoke_survives_its_own_validation; catalogue.rs:539 rejects_duplicate_ids_and_cross_group_aliases; settings_index.rs:1011 build-gated counts at pinned builds; settings_index.rs:1253 every_cpl_file_entry_exits_zero_on_this_machine is the ignored live applet test the row itself requires to be ignored |
| SI-94 | IMPLEMENTED | (a) keep_window elevated cases: src-tauri/src/windows_list.rs:1034 the_filter_does_not_depend_on_a_readable_exe plus windows_list.rs:1370 an_elevated_window_is_kept_and_marked_rather_than_dropped. (b) the active_windows case now exists: src-tauri/src/windows_list.rs:1225 two_windows_of_one_process_are_two_entries_with_one_identity - assert_ne on the two HWNDs, assert_eq on pid and on identity_key. It runs in CI: .github/workflows/ci.yml step "WS-58 integration rows" sets FLUX_INTEGRATION=1 and fails the job unless at least 13 integration rows pass, so a filter matching nothing cannot pass. (c) the live desktop test src-tauri/src/windows_list.rs:1139 lists_the_real_desktop is still ignored as the row requires, and windows_list.rs:1167-1174 asserts z_order strictly increasing across the vector. Substitution to note: the "app_key resolves for at least one window" clause is asserted as a non-empty identity_key for every window, because SI-5 2026-09-04 amendment moved app_key resolution to the frontend and WindowInfo carries identity_key instead (windows_list.rs:1221 says so in terms). That substitution is not itself recorded in the spec |
| SI-95 | MISSING | The ceiling gate now exists and fails closed - .github/workflows/ci.yml perf job: "Frontend benchmarks (PA-27, SI-84, SI-85)" (FLUX_BENCH=1), "Rust benchmark (WS-20, WS-59, PA-29)" (FLUX_BENCH=1 and FLUX_BENCH_REQUIRED=1, which src-tauri/src/perf/bench.rs panics on when FLUX_BENCH is unset), "Promote this run measurements (QA-2, QA-40)", "Fail on a budget breach or an absent measurement (SI-95, RL-1)". But the row Acceptance - "a deliberately introduced 2x latency regression in any source fails the pull request" - is not met: scripts/perf-gate.mjs and src/lib/perf/report.ts:324 breaches() compare only against fixed ceilings, never against the previously promoted numbers, and scripts/perf-promote.mjs overwrites perf-report.json without comparing. The committed headroom makes that decisive: perf-report.json records app p99 0.868 ms against a 4 ms budget, tool 0.0097 against 4, window 0.357 against 4, setting 0.471 against 4, snippet 0.396 against 2, clip 1.490 against 6, and sync_sources_p99 3.373 against 16 - a 2x regression in any of them passes the gate. Separately, the frontend bench half is fail-open in itself (describe.skipIf(!BENCH) at src/lib/perf/sources.bench.test.ts:150 and src/lib/perf/keystroke.bench.test.ts:134, with no FLUX_BENCH_REQUIRED equivalent); the gate owed/sourcesOwed/empty-row checks are what make the job as a whole fail closed |

## Changes versus the committed baseline

| id | baseline | now | why |
| --- | --- | --- | --- |
| SI-12 | MISSING | IMPLEMENTED | T16 added the KB-8 file alternates and the Ctrl+C copy-path, with src/lib/sources/alternates.test.ts covering all three |
| SI-19 | MISSING | DEVIATION-RECORDED | T13 moved the two COM round trips off the keystroke path into warm(); a new spec Implementation note records the 30 s ACTION_CACHE_MS backstop |
| SI-84 | MISSING | DEVIATION-RECORDED | T15 added SOURCE_BUDGET_MS, real deadline enforcement in the pool and the CI perf job; a new Owner ruling amends what a per-source sample is |
| SI-85 | MISSING | DEVIATION-RECORDED | T15 added SYNC_BUDGET_MS, the sync-total bench and the sync_sources_p99 gated field; two new spec paragraphs record the measurement change |
| SI-87 | MISSING | DEVIATION-RECORDED | T13 gave warm() a real caller in RefreshProvider and added warmOnShow.test.tsx; the spec was amended from "at tray start" to "on show" |
| SI-88 | MISSING | IMPLEMENTED | T15 added the per-kind 500-entry rings, the Diagnostics Performance card rows and the not-a-constant test |
| SI-89 | MISSING | IMPLEMENTED | T15 added windows.json, files.json and clips.json plus fixtures.test.ts and the CI determinism step |
| SI-90 | MISSING | IMPLEMENTED | T15 encoded the four absent golden rows; the coverage assertion now explicitly excludes pending rows |
| SI-94 | MISSING | IMPLEMENTED | T17 added the two-windows integration case and the strictly-increasing z assertion in the ignored live test |
| SI-95 | MISSING | MISSING | The CI benchmarks and the fail-closed gate landed, but the gate is a ceiling gate only; a 2x regression still passes |

No row moved in the other direction. All symbols and test names cited by the baseline for the other 85 rows were re-checked at HEAD and still resolve.

---

﻿# Second-pass coverage — Section 03 (WS-1…WS-60)

Audited at `feat/production-h1` HEAD 29a5e64. Read-only.

Totals: IMPLEMENTED 35 · DEVIATION-RECORDED 3 · MISSING 1 · OUT-OF-SCOPE-BY-SPEC 21 (60 rows)

Baseline (`docs/superpowers/plans/2026-09-05-horizon-1-coverage.md` section 03): 31 / 0 / 8 / 21.

| id | status | evidence |
| --- | --- | --- |
| WS-1 | IMPLEMENTED | `src-tauri/src/windows_list.rs:WindowInfo` + `Row`, `list_windows`, deprecated alias `get_active_apps`; `windows_list.rs:the_row_serializes_flat_rather_than_nested` |
| WS-2 | IMPLEMENTED | `src-tauri/src/window_store.rs:two_reads_with_no_activity_return_identical_timestamps`; `stamp`/`promote`/`z_order` in `active_windows` |
| WS-3 | IMPLEMENTED | `src/lib/sources/windows.ts:windowSource` primary + `newInstance` (windows.ts:380, :421); `src/lib/sources/windows.test.ts:"offers Shift+Enter as a new instance of the owning app, and no Ctrl+Enter"` |
| WS-4 | IMPLEMENTED | `src-tauri/src/window_focus.rs:Live::activation_target` (GA_ROOTOWNER, GetLastActivePopup) |
| WS-5 | IMPLEMENTED | `src-tauri/src/window_focus.rs:switch` steps 1-7; `window_focus.rs:the_chain_walks_attach_then_switch_then_minimize_restore` |
| WS-6 | IMPLEMENTED | `src-tauri/src/window_focus.rs:verified`, `SWITCH_BUDGET_MS`/`VERIFY_POLLS`; `the_chain_aborts_at_the_450ms_ceiling`, `verification_polls_rather_than_looking_once` |
| WS-7 | IMPLEMENTED | `src/components/ActiveApps.tsx:63`, `src/components/LiveWindows.tsx:274` — `hide()` after `await switchToWindow` |
| WS-8 | IMPLEMENTED | `src-tauri/src/window_focus.rs:SwitchOutcome`/`RefusedReason` incl. `TimedOut`; `an_elevated_window_is_refused_after_step_four` |
| WS-9 | IMPLEMENTED | `src-tauri/src/window_focus.rs:switch` restricted branch; `an_elevated_window_that_verifies_is_focused_not_refused`. uiAccess half is H2 by the spec own text |
| WS-10 | IMPLEMENTED | `src-tauri/src/windows_list.rs:the_filter_does_not_depend_on_a_readable_exe`; `restricted` set in `window_for`; integration row `windows_list.rs:an_elevated_window_is_kept_and_marked_rather_than_dropped` (vacuous on a hosted runner — see WS-58) |
| WS-11 | IMPLEMENTED | `src-tauri/src/windows_list.rs:virtual_desktop_manager`/`on_current_desktop`/`desktop_id`; `src/lib/sources/windows.ts:162` "Another desktop" badge |
| WS-12 | IMPLEMENTED | `src-tauri/src/windows_list.rs:keep_window`; `cloaked_on_this_desktop_is_a_ghost_and_on_another_is_a_window` |
| WS-13 | IMPLEMENTED | `src-tauri/src/window_focus.rs:switch_resolving`; `a_stale_handle_is_re_resolved_once_by_identity`; integration rows `window_focus.rs:a_handle_killed_between_list_and_focus_reports_the_window_as_gone`, `window_focus.rs:a_window_recreated_with_the_same_identity_is_re_resolved_silently` |
| WS-14 | IMPLEMENTED | `src-tauri/src/windows_list.rs:keep_window`; `drops_owned_satellite_windows_unless_they_ask_for_alt_tab`; integration `windows_list.rs:an_owned_window_that_asks_for_the_taskbar_is_kept` |
| WS-15 | IMPLEMENTED | `src-tauri/src/windows_list.rs:MIN_WINDOW_PX`; `drops_zero_and_near_zero_size_windows` |
| WS-16 | IMPLEMENTED | `src-tauri/src/windows_list.rs:CLASS_DENYLIST`; `drops_the_denylisted_shell_classes` |
| WS-17 | IMPLEMENTED | `src-tauri/src/windows_list.rs:uwp_content_pid`/`window_aumid`/`uwp_fallback_exe`; `a_suspended_uwp_frame_falls_back_to_the_store_then_the_aumid` |
| WS-18 | IMPLEMENTED | `src-tauri/src/windows_list.rs:active_windows` flat; grouping in `src/lib/sources/windows.ts:collapseWindowGroups` (:235); integration `windows_list.rs:two_windows_of_one_process_are_two_entries_with_one_identity` |
| WS-19 | IMPLEMENTED | `src-tauri/src/windows_list.rs:keep_window` pid rule; `drops_our_own_overlay_and_pidless_windows` |
| WS-20 | IMPLEMENTED | Ordering plus its comments at `src-tauri/src/windows_list.rs:238-296`; the benchmark now exists — `src-tauri/src/perf/bench.rs:flux_bench` asserts `enum_p99 < ENUMERATION_BUDGET_MS` (25.0) over `synthetic_desktop()` 400 windows (bench.rs:360, :421), fails closed on `FLUX_BENCH_REQUIRED` (bench.rs:375), run by `.github/workflows/ci.yml` step "Rust benchmark (WS-20, WS-59, PA-29)". Caveat: `bench.rs:enumeration_samples` measures `keep_window` plus `identity_key`/`exe_base_name` over pre-built `WindowFacts` and deliberately excludes EnumWindows/GetWindowTextW/the cloak query (bench.rs:107-116), so it is not the "full enumeration" the acceptance names and cannot detect a regression in the ordering itself. The narrowing is recorded in code, not in the spec |
| WS-21 | IMPLEMENTED | `src-tauri/src/window_store.rs:start`/`spawn_hook_thread`/`spawn_pump_thread`/`apply_event`; `the_store_keeps_order_and_answers_in_z_order` |
| WS-22 | IMPLEMENTED | `src-tauri/src/window_store.rs:five_seconds_of_dragging_stays_under_the_budget` (emission count, runs) and `measures_what_a_five_second_drag_costs` (CPU half, `#[ignore]`; the spec records the reason at 03:436) |
| WS-23 | IMPLEMENTED | `src-tauri/src/window_store.rs:hook_loss_is_recovered_by_the_sweep_within_six_seconds` (:1156) now has a real body: installs the hooks, spawns a harness window, calls `shutdown()`, asserts nothing arrives through the hooks for 750 ms, then asserts a `sweep_due`-driven EnumWindows pass recovers the window inside 6 s. No `#[ignore]`, no `unimplemented!()`; gated on `integration_gate()` (FLUX_INTEGRATION=1) and run by ci.yml step "WS-58 integration rows". Cadence unit test `the_sweep_cadence_follows_the_overlay` (:1416) unchanged |
| WS-24 | IMPLEMENTED | `src-tauri/src/thumbs.rs:no_capture_session_outlives_a_walk_of_the_ladder`, `sessions_close_on_every_way_out_of_a_capture` |
| WS-25 | IMPLEMENTED | `src-tauri/src/thumbs.rs:83` first-frame timeout; `thumbs.rs:wgc_closes_every_session` |
| WS-26 | IMPLEMENTED | `src/lib/useRowCapture.ts`; `src/lib/useRowCapture.test.tsx` three named cases |
| WS-27 | IMPLEMENTED | `src/components/LiveWindows.tsx:211`; `src/components/LiveWindows.test.tsx` three named cases |
| WS-28 | IMPLEMENTED | `src/lib/shotCache.ts:19-57`; `src/lib/shotCache.test.ts:"does not return one window picture for another at the same handle"` |
| WS-29 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — keyboard window placement |
| WS-30 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — placement cycle state machine |
| WS-31 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — placement chords |
| WS-32 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — command-id map for placement chords |
| WS-33 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — work-area placement math |
| WS-34 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — placement DPI conversion |
| WS-35 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — frame inset |
| WS-36 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — restore-before-place |
| WS-37 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — SetWindowPos driver |
| WS-38 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — placement resistance classifier |
| WS-39 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — placement_gap |
| WS-40 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — next/prev monitor |
| WS-41 | IMPLEMENTED | H1 half: `src-tauri/src/windows_list.rs:identity_key` + `identity_prefers_the_aumid_and_falls_back_to_the_lowercased_exe` |
| WS-42 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — topology fingerprint (TODO(WS-42) at `src-tauri/src/windows_list.rs:465`) |
| WS-43 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — save_layout |
| WS-44 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — restore_layout |
| WS-45 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — layout conflict handling |
| WS-46 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — automatic restore |
| WS-47 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — restore toast with Undo |
| WS-48 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — layouts.json |
| WS-49 | IMPLEMENTED | Behavioural half holds (no SPI_SETFOREGROUNDLOCKTIMEOUT in source) and the CI check now exists: `.github/workflows/ci.yml` step "No focus-stealing defence (WS-49)" (:331) greps `SPI_SETFOREGROUNDLOCKTIMEOUT|0x2001` recursively over `src src-tauri/src src-tauri/build.rs scripts`, strips comment lines, exits 1 on any hit. It greps the name the acceptance names plus the raw constant. Two residual soft spots: no positive control, so a wrong path list would pass silently, and a decimal 8193 spelling would evade it |
| WS-50 | DEVIATION-RECORDED | Spec amendment at `docs/superpowers/specs/production/03-window-switching-and-placement.md:980-984`. Switch half built: `src/components/SearchBar.tsx:1063-1075` feeds the polite region (`SearchBar.tsx:1312`, `announce()` :604) with "Switched to {app}, {name}." / "Restored and switched to {name}."; tests `src/components/SearchBar.keys.test.tsx:462,470` and `src/components/SearchBar.transcript.test.tsx:217,240,254`. The three placement/layout wordings do not exist |
| WS-51 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — placement zone outline |
| WS-52 | IMPLEMENTED | H1 half: `src/lib/sources/windows.ts:switchMessage` (:206) routed to notify at :374; `windows.test.ts:"names every outcome and stays silent only on success"` |
| WS-53 | IMPLEMENTED | `src-tauri/src/window_store.rs:664`, `src/lib/useWindowList.ts:32`, `src/lib/useRowCapture.ts:91` |
| WS-54 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — placement fixture set |
| WS-55 | IMPLEMENTED | `src-tauri/src/windows_list.rs mod tests` — one test per new rule; the four pre-existing tests intact |
| WS-56 | IMPLEMENTED | H1 half: `src-tauri/src/windows_list.rs:identity_prefers_the_aumid_and_falls_back_to_the_lowercased_exe`. Topology-fingerprint half is H2 |
| WS-57 | DEVIATION-RECORDED | Spec amendment at `docs/superpowers/specs/production/03-window-switching-and-placement.md:1065-1078`. Harness is real: `src-tauri/src/bin/flux-testwin.rs` (480 lines, real CreateWindowExW plus a message pump), declared as an unconditional `[[bin]]` at `src-tauri/Cargo.toml:21-23`, built by `.github/workflows/ci.yml` step "Build the window harness (WS-57)" (`cargo build --bin flux-testwin --locked`) and rebuilt again inside `src-tauri/src/window_store.rs:Harness::start` (:1307) so a stale binary cannot run the rows. Protocol create/close/retitle/move/exit implemented; flags --class --title --size --at --tool --owned-by --min-size --minimized --maximized implemented. Unrecorded discrepancy: --hang-after and --no-taskbar from WS-57 own signature (03:1058-1061) are NOT implemented — `flux-testwin.rs:37-40` says they were removed as untested — while WS-58 owner ruling at 03:1116-1118 still asserts the harness carries --hang-after. The spec was not corrected for that |
| WS-58 | DEVIATION-RECORDED | Spec amendments at `docs/superpowers/specs/production/03-window-switching-and-placement.md:1097-1110` (env-gate rather than `#[ignore]`) and `:1112-1126` (six rows deferred with placement.rs/layouts.rs). Built: `mod integration` in `src-tauri/src/windows_list.rs:1183` (8 rows), `src-tauri/src/window_focus.rs:939` (4 rows), `src-tauri/src/window_store.rs:1139` (1 row) = 13 test fns, each opening with `if !integration_gate() { return; }` (`window_store.rs:integration_gate` :1243, reads FLUX_INTEGRATION). CI job `integration` runs `cargo test --locked integration:: -- --test-threads=1 --nocapture` with FLUX_INTEGRATION=1 and asserts `expected=13` passed rows. Deviation detail: only 6 of WS-58 own 12 table rows exist (enumerate, switch, switch-minimized, stale handle, re-resolution, hook loss); the floor of 13 is made up with 5 harness-flag rows and SI-94 pair row. One row is vacuous on a non-elevated runner — `windows_list.rs:an_elevated_window_is_kept_and_marked_rather_than_dropped` (:1370) returns having asserted nothing when no `restricted` window exists; the CI step emits `::warning::SI-94` when it sees "skipped: no elevated window", so the effective non-vacuous floor is 12 |
| WS-59 | MISSING | Two of the four numbers are still not gated as behaviour, and the spec carries no amendment for WS-59. (a) enumeration p99 — met, `src-tauri/src/perf/bench.rs:flux_bench` (see WS-20). (b) switch p99 — the assertion is over a constant, not a behaviour: `src-tauri/src/perf/bench.rs:409-414` calls it "a constant wearing a percentile name", every run of `FastDesktop` yields the same 120 ms, the `switch_chain_p99` field was removed from perf-report.json, and `bench.rs:424` asserts that 120 ms constant against a 450 ms ceiling; `docs/KNOWN-ISSUES.md:209-224` records this. (c) 20-window layout restore under 2 s — no harness (H2). (d) idle CPU with hooks installed under 0.5 percent over 60 s — `docs/KNOWN-ISSUES.md:170` lists it as "not measured". The fail-closed half is real (`bench.rs:375` FLUX_BENCH_REQUIRED) and `.github/workflows/ci.yml:567-573` sets both variables |
| WS-60 | IMPLEMENTED | `docs/release/manual-matrix.md` exists and carries all fourteen spec rows verbatim plus a 0.2 Run/N-A column and a reasons section; `scripts/verify-release.ps1:273-302` prints it as a numbered checklist and errors if the file is missing. Spec implementation note at 03:1155-1160 describes exactly this |

## Notes

- No regressions: every symbol and path cited by the baseline 31 IMPLEMENTED
  rows still resolves at 29a5e64.
- Integration rows found: 13. Vacuous on a non-elevated runner: 1
  (`an_elevated_window_is_kept_and_marked_rather_than_dropped`).

---

# Second-pass coverage — spec 04 (clipboard, snippets, Quick Look, selection actions, device switching)

Branch `feat/production-h1` @ 29a5e64. Spec: docs/superpowers/specs/production/04-clipboard-snippets-preview-actions.md (1877 lines).
Baseline: docs/superpowers/plans/2026-09-05-horizon-1-coverage.md:292-376 (reviewed at 35227a1).

Totals: IMPLEMENTED 44 · DEVIATION-RECORDED 17 · MISSING 0 · OUT-OF-SCOPE-BY-SPEC 13 (74 ids)
Baseline was 45 / 14 / 2 / 13. Status changes: CL-14 IMPLEMENTED->DEVIATION-RECORDED, CL-21 MISSING->DEVIATION-RECORDED, FR-5 MISSING->DEVIATION-RECORDED. No regressions.

| id | STATUS | evidence |
| --- | --- | --- |
| CL-1 | IMPLEMENTED | src-tauri/src/clipboard.rs:3368 three_copies_are_three_handler_entries; clipboard.rs:3204 toggling_capture_on_and_off_leaves_exactly_one_listener; clipboard.rs:3244 a_stop_during_startup_still_tears_the_listener_down |
| CL-2 | IMPLEMENTED | src-tauri/src/clipboard.rs:2616 dibv5_wins_over_dib_and_cf_bitmap_is_never_chosen; :2633 html_wins_over_rtf; :2872 a_dib_becomes_a_png; :2854 an_hdrop_round_trips |
| CL-3 | IMPLEMENTED | src-tauri/src/clipboard.rs:2645 thirty_advertised_formats_cost_at_most_six_fetches |
| CL-4 | IMPLEMENTED | src-tauri/src/clipboard.rs:62-65 HOLD_TARGET_MS/HOLD_CEILING_MS/OPEN_BACKOFF_MS; clipboard.rs:2740 the_hold_is_measured_against_the_target_in_both_directions; :2700 a_slow_provider_trips_the_deadline_and_the_item_is_still_stored; :2785 a_contended_clipboard_is_retried_five_times_and_then_dropped_silently; :2828 a_clipboard_that_frees_up_on_the_third_try_is_still_captured |
| CL-5 | IMPLEMENTED | src-tauri/src/clipboard.rs:2364 every_marker_drops_the_item_and_none_of_them_fetches_a_payload; :2460 a_marker_that_is_not_exactly_one_excludes; :2480 a_marker_of_any_length_but_four_is_a_read_failure; :2505 the_all_clear_case_is_the_only_one_that_stores; manual :3310 a_password_manager_copy_is_never_stored |
| CL-6 | IMPLEMENTED | src-tauri/src/clipboard.rs:2527 flux_never_records_its_own_write; :2899 a_self_write_that_bumps_the_sequence_more_than_once_is_still_recognised; :2921 a_multi_class_write_is_dropped_at_any_number_inside_its_range |
| CL-7 | IMPLEMENTED | src-tauri/src/clipboard.rs:59 FMT_CAN_UPLOAD as a hard exclusion, covered by clipboard.rs:2364 every_marker_drops_the_item_and_none_of_them_fetches_a_payload; disclosure copy src/components/settings/Clipboard.tsx:394 and settings/Privacy.tsx:48 |
| CL-8 | IMPLEMENTED | src-tauri/src/config.rs default_clipboard_exclude; clipboard.rs:2588 the_exclusion_matcher_is_a_base_name_not_a_substring; :2598 an_unknown_owner_is_stored_rather_than_feared; :2544 an_excluded_source_is_dropped_before_anything_is_enumerated |
| CL-9 | IMPLEMENTED | src-tauri/src/config.rs clipboard_enabled default false; clipboard.rs:3204 toggling_capture_on_and_off_leaves_exactly_one_listener; clipboard_store.rs:2453 turning_capture_off_with_the_checkbox_leaves_nothing; src/lib/clipboardNote.test.ts + src/views/Overlay.clipboardNote.test.tsx |
| CL-10 | DEVIATION-RECORDED | spec 04:341 (Resolved, and built — one DPAPI-sealed blob, no SQLite, no journal). Built: src-tauri/src/clipboard_store.rs:2179 the_store_round_trips_through_the_sealed_index; :2200 the_sentinel_is_not_readable_in_the_file; :1762 blob_names_say_nothing_about_what_is_in_them |
| CL-11 | DEVIATION-RECORDED | spec 04:410-413 (thumbnail specified WebP q=75, built JPEG q=75). Built: src-tauri/src/clipboard_store.rs:1696 a_nine_mib_string_is_kept_at_eight_and_badged; :1843 an_oversized_image_is_kept_as_a_thumbnail_only; :1994 a_file_list_is_capped_at_a_thousand_and_twenty_four; :1715 the_deadline_badge_and_the_cap_badge_are_different_things |
| CL-12 | IMPLEMENTED | src-tauri/src/clipboard_store.rs:2015 the_budget_evicts_the_oldest_and_leaves_the_pinned_alone; :2045 eviction_leaves_headroom_rather_than_running_every_insert; :2107 pinning_past_the_ceiling_is_refused_with_the_spec_wording; :2156 age_pruning_spares_pinned_items; T13 added clipboard_store.rs Pruner + a_stopped_pruner_wakes_out_of_its_interval_at_once, an_elapsed_interval_is_due, clipboard.rs shutdown_waits_for_the_prune_thread_before_the_last_write |
| CL-13 | IMPLEMENTED | src-tauri/src/clipboard_store.rs:1655 copying_the_same_string_five_times_is_one_row; :1671 case_and_leading_space_are_different_content; :1681 a_file_list_hashes_by_sorted_paths |
| CL-14 | DEVIATION-RECORDED | spec 04:466-482 (Implementation note, 2026-09-04, T13 final review: the two failures are split into Recovery::Unreadable vs Recovery::Undecryptable, and the notice moves off the dead clipboard://notice emit onto notices::enqueue). Built: src-tauri/src/clipboard_store.rs:2250 a_corrupt_index_is_kept_aside_and_the_store_still_opens; :2276 an_index_that_decrypts_but_will_not_parse_is_the_other_recovery; :2295 a_missing_blob_marks_one_item_rather_than_failing_the_query; :2331 a_blob_that_vanished_while_the_app_was_off_is_noticed_at_open; clipboard.rs:3378 the_recovery_notice_reaches_the_strip_rather_than_a_void |
| CL-15 | IMPLEMENTED | src/lib/customCommands.ts parseSlash; customCommands.test.ts "leaves the clipboard prefix alone", "returns the query behind the prefix", "only counts a leading prefix, so a path is not a mode"; src/lib/commands.ts:84 clipboard_hotkey; src/components/SearchBar.clipboard.test.tsx:181 "passes everything after the prefix down as the clipboard query"; :189 "does not treat / /foo as clipboard mode" |
| CL-16 | IMPLEMENTED | src/lib/sources/clips.ts:355-372 clipFallbackRow; src/lib/sources/clips.test.ts:261 and src/lib/buildResults.test.ts:152 assert the row text Search clipboard history for ... N matches; src/lib/sources/switches.test.ts "offers the web row when nothing matched" |
| CL-17 | IMPLEMENTED | src/components/SearchBar.clipboard.test.tsx:358 "opens Quick Look on Space over a clip row (CL-17)"; :487 "deletes the selected row on Delete with no dialog"; :528 "pins and unpins on Ctrl+P"; :549 "confirms before clearing everything, and says pinned items go too"; :207 "peels the mode before the query on Esc"; :219 "leaves the view on Backspace at an empty query" |
| CL-18 | IMPLEMENTED | src/components/SearchBar.clipboard.test.tsx:393 "writes, hides, then pastes (CL-18)"; :442 "keeps the overlay up and names a failed write"; :459 "does not re-open the overlay when the paste itself fails"; src-tauri/src/clipboard.rs:3045 a_successful_write_transfers_every_block_and_frees_none |
| CL-19 | IMPLEMENTED | src/components/SearchBar.clipboard.test.tsx:418 "pastes plain text on Ctrl+Enter and copies without pasting on Shift+Enter"; :341 "disables and explains the plain-text cell on a row with no text" |
| CL-20 | IMPLEMENTED | .github/workflows/ci.yml:260-276 "Windows clipboard history is never written" (EnableClipboardHistory must appear exactly once; RegSetValue/RegCreateKey/RegDeleteValue/RegSetKeyValue banned in clipboard.rs and clipboard_store.rs); the one occurrence is the read at src-tauri/src/clipboard.rs:1385 |
| CL-21 | DEVIATION-RECORDED | spec 04:593-601 (Implementation note, closed 2026-09-04, T13 final review: the tools-grid test landed and caught an aria-label defect). Built: src/components/ToolsGrid.test.tsx "swaps the view and invokes nothing", "still launches the tiles that launch something, and then gets out of the way", "names the view each swapping tile opens, rather than calling both Settings"; src/components/ToolsGrid.tsx:90-100 aria-label; src-tauri/src/actions.rs:62,331 every_documented_id_resolves |
| SN-1 | IMPLEMENTED | src-tauri/src/snippets.rs:1241 triggers_collide_case_insensitively; :1247 two_case_sensitive_triggers_may_differ_only_in_case; :1256 one_case_sensitive_side_is_not_enough; :1263 a_snippet_does_not_collide_with_itself_or_with_an_empty_trigger |
| SN-2 | IMPLEMENTED | src-tauri/src/snippets.rs:1215 a_one_character_trigger_is_refused; :1221 a_trigger_with_a_space_is_refused; :1227 a_thirty_three_character_trigger_is_refused; :1233 an_empty_trigger_is_the_overlay_only_snippet |
| SN-3 | DEVIATION-RECORDED | spec 04:696-702 (accepted deviation: hand-written strftime subset over GetLocalTime, uuid v4 over sha2) and 04:703-709 (warnings through the queued strip). Built: src-tauri/src/snippets.rs:1272 every_placeholder_expands; :1344 strftime_covers_the_documented_subset; :1355 a_uuid_is_v4_shaped; :1313 the_first_cursor_wins_and_a_second_is_literal |
| SN-4 | IMPLEMENTED | src-tauri/src/snippets.rs:1419 export_round_trips_through_import; :1385 the_espanso_fixture_imports_with_the_expected_mapping; :1412 an_espanso_body_maps_the_variables_it_knows; :1431 a_file_that_is_not_yaml_or_json_is_an_error_not_a_panic. T13 re-pointed the settings-UI export at src-tauri/src/savedialog.rs:148 pick_snippets_export_path / :165 write_snippets_export (ST-12); the backend export/import contract is unchanged |
| SN-5 | IMPLEMENTED | src-tauri/src/keyhook.rs:1850 the_ring_round_trips_in_order; :1863 a_full_ring_drops_the_oldest_rather_than_blocking; :1690 the_hook_procedure_stays_inside_its_budget; .github/workflows/ci.yml "Hook procedure discipline (SN-5)" |
| SN-6 | DEVIATION-RECORDED | spec 04:798-807 (accepted deviation: the foreground reset is a GetForegroundWindow poll on the worker, not a third global hook; a full buffer drops the oldest unit). Built: src-tauri/src/keyhook.rs:1941 every_reset_condition_empties_the_buffer; :1926 typing_two_hundred_characters_leaves_a_sixty_four_unit_buffer; :2005 a_trigger_typed_across_a_foreground_change_does_not_fire; :1996 backspace_removes_one_unit_rather_than_resetting; :2018 the_buffer_does_not_print_itself |
| SN-7 | DEVIATION-RECORDED | spec 04:819-838 (LIVENESS_THRESHOLD_MS = 5000 rather than "not older than the last known keystroke", plus three refinements: evidence-gating, two consecutive failing ticks, a decaying reinstall count). Built: src-tauri/src/keyhook.rs:2076 the_watchdog_reinstalls_three_times_and_then_gives_up; :2124 one_failing_tick_is_not_a_strike_and_a_clean_one_forgets_it; :2086 input_uipi_hid_from_us_is_not_a_lost_hook; :1751 a_removed_hook_is_reinstalled_and_reported |
| SN-8 | DEVIATION-RECORDED | spec 04:856-862 (accepted deviation: the gate is the flag AND at least one enabled snippet carrying a trigger). Built: src-tauri/src/keyhook.rs:2202 with_the_flag_off_the_hook_is_never_installed; :2210 with_the_flag_on_the_hook_is_installed_exactly_once; :2258 expansion_on_with_no_triggers_installs_nothing; :2219 the_hook_comes_down_when_the_last_trigger_goes_away |
| SN-9 | DEVIATION-RECORDED | spec 04:883-889 (accepted deviation: the inline named-fill field ships as components/FillPrompt.tsx, deliberately plain, pending T11's visual language). Built: src/components/FillPrompt.tsx + FillPrompt.test.tsx; src/lib/sources/snippets.test.ts "prompts for named fills in order of first appearance and calls again", "expands into the prior window on Enter and copies on Ctrl+Enter" |
| SN-10 | IMPLEMENTED | src-tauri/src/inject.rs:906 the_plan_is_erase_then_type_then_walk_back; :928 a_surrogate_pair_in_the_trigger_is_two_backspaces; :949 batches_are_at_most_twenty_events_and_keep_their_order; :966 a_surrogate_pair_is_never_split_across_two_send_input_calls; src-tauri/src/expand.rs:668 a_short_body_is_typed_and_the_trigger_is_erased_first; :686 a_cursor_marker_walks_the_caret_back_after_the_body |
| SN-11 | DEVIATION-RECORDED | spec 04:937-946 (accepted deviation: an empty allow-list means nowhere; focused_is_password is injectable into expand::gate_with). Built: src-tauri/src/inject.rs:1052 the_deny_list_matches_base_names_case_insensitively; :1064 the_allow_list_inverts_the_answer_and_an_empty_one_excludes_everything; :1086 terminals_are_not_excluded_by_default_and_the_preset_is_exactly_seven; src-tauri/src/expand.rs:517 a_uia_timeout_blocks_expansion; :526 the_password_probe_is_checked_before_the_exe_lists |
| SN-12 | DEVIATION-RECORDED | spec 04:975-982 (accepted deviation: save-for-restore covers CF_UNICODETEXT only, not all five classes). Built: src-tauri/src/inject.rs:1038 the_strategy_boundary_is_exactly_512; :1045 an_unsaveable_clipboard_downgrades_to_typing_however_long_the_body; src-tauri/src/expand.rs:702 a_long_body_with_no_saveable_clipboard_is_still_typed |
| QL-1 | IMPLEMENTED | src/lib/preview.test.ts "types a space in the middle of a word", "previews once the query already ends in a space", "previews when the query is exactly the highlighted row", "previews unconditionally under quicklook_space_always"; src/components/SearchBar.quicklook.test.tsx:162 "shows the preview hint only when Space would preview"; "gives every previewable row an eye labelled for the file" |
| QL-2 | IMPLEMENTED | src/components/SearchBar.quicklook.test.tsx "closes on a second Space", "Esc closes the preview before it clears the query", "typing closes the preview", "repoints at the newly highlighted row, debounced" |
| QL-3 | IMPLEMENTED | src-tauri/src/preview.rs:1750 twenty_moves_leave_one_completed_read; :1992 twenty_moves_leave_one_thumbnail_extraction; src/components/QuickLook.test.tsx "ignores an answer for a target it has moved off", "passes a rising generation to the command" |
| QL-4 | IMPLEMENTED | src-tauri/src/preview.rs:1474 routing_prefers_the_extension_until_the_bytes_disagree; :1462 language_hints_come_off_the_extension; :1786 utf16_decodes_through_its_bom; :1850 an_unknown_type_still_answers; :1494 an_archive_is_the_metadata_card |
| QL-5 | IMPLEMENTED | src/components/QuickLook.tsx; QuickLook.test.tsx "pdf: a sandboxed iframe on the asset URL", "pdf: falls back when the viewer never loads", "pdf: the fallback shows the shell thumbnail beside the offer" |
| QL-6 | DEVIATION-RECORDED | spec 04:1119-1130 (the raw ceiling was 120 KiB and is amended to 132 KiB, 2026-09-04; measured 128.5 KiB raw / 43.0 KiB gzipped). Built: src/lib/previewHighlight.ts; previewBundle.test.ts "keeps the highlighter within its budget", "keeps both out of the entry bundle"; preview.test.ts "registers every language QL-6 names"; previewRender.test.ts "fetches each chunk on its first use, once, and never the other" |
| QL-7 | DEVIATION-RECORDED | spec 04:1153-1160 (amended from 40 KiB and from "the same chunk", 2026-09-04: 45.6 KiB gzipped, two chunks not one). Built: src/lib/previewMarkdown.ts; previewBundle.test.ts "keeps the Markdown renderer within its budget"; preview.test.ts "renders Markdown with raw HTML disabled"; QuickLook.test.tsx "markdown: renders the source before the chunk lands, and never as HTML" |
| QL-8 | IMPLEMENTED | src-tauri/src/preview.rs:1870 a_shell_thumbnail_is_preferred_to_the_card; :1588 a_slow_thumbnail_factory_times_out_into_the_card; src/components/QuickLook.test.tsx "thumbnail: the shell" |
| QL-9 | IMPLEMENTED | src-tauri/src/preview.rs:1444 folders_cap_at_two_hundred_and_state_the_total; :1938 a_huge_folder_keeps_only_the_cap; :1962 an_unreadable_folder_and_an_unreadable_file_answer_with_errors; src/components/QuickLook.test.tsx "folder: lists its children and states the real total" |
| QL-10 | IMPLEMENTED | src-tauri/src/preview.rs:1850 an_unknown_type_still_answers; :2036 a_missing_file_is_unavailable_not_an_error; src/components/QuickLook.test.tsx "metadata: the icon, the product rows, and a copy affordance", "unavailable: names the refusal and still shows the card" |
| QL-11 | IMPLEMENTED | src-tauri/src/preview.rs:74-78 TEXT_CAP/HEAD_CAP/TAIL_CAP; :1415 a_large_file_reads_only_its_ends; :1911 an_over_cap_utf16_file_decodes_both_slices_the_same_way; :1538 an_over_cap_image_is_never_handed_to_the_webview; :1559 over_cap_markdown_is_head_and_tail_like_text; src/components/QuickLook.test.tsx "text: renders the body, and the head-and-tail divider over the cap" |
| QL-12 | IMPLEMENTED | src/components/QuickLook.test.tsx "shows a named skeleton for a slow read", "paints nothing for a read the backend abandoned" (no Acceptance line of its own) |
| QL-13 | IMPLEMENTED | src/components/SearchBar.quicklook.test.tsx "repoints at the newly highlighted row, debounced"; the result list in src/components/SearchBar.tsx remains single-select |
| QL-14 | IMPLEMENTED | src/components/QuickLook.test.tsx "is a non-modal dialog named for the file", "never takes focus", "announces a summary through a live region", "points aria-describedby at the visually-hidden summary", the axe sweep; SearchBar.quicklook.test.tsx "routes Ctrl+arrows to the panel only while it is open" |
| QL-15 | IMPLEMENTED | src/components/QuickLook.test.tsx "pdf: a sandboxed iframe on the asset URL", "markdown: ... never as HTML", "opens only http, https and mailto links"; src/lib/preview.test.ts "admits the three schemes a document links out with", "refuses anything that would reach the shell or the disk"; src-tauri/src/preview.rs:1800 path_validation_refuses_what_a_result_row_never_holds; :1625 the_configured_scope_is_the_icon_cache_alone |
| QT-1 | IMPLEMENTED | src-tauri/src/toggles.rs:1434 radio_states_map_to_readings; :1525 a_radio_is_set_and_reads_back_changed; :1451 a_denied_radio_is_disabled_with_a_reason_not_an_error; :1465 a_hard_blocked_radio_cannot_be_turned_on; :1613 dark_mode_writes_both_values_then_broadcasts_once; :1635 apps_only_leaves_the_taskbar_alone; :1648 a_failed_write_does_not_broadcast; :2098 live_dark_mode_roundtrip; :2066 power_rows_mark_exactly_the_active_scheme; src/components/QuickActions.toggles.test.tsx "picks up an external change on the next poll", "does not poll faster than the 2 s interval" |
| QT-2 | DEVIATION-RECORDED | spec 04:1674-1703 (Implementation note: the fixtures are synthetic and this acceptance criterion is not yet met; genuine captures from two Windows builds outstanding; Focus assist is read-only in v1). Built: src-tauri/src/toggles.rs:1700 the_checked_in_synthetic_fixtures_parse_to_the_states_their_names_claim; :1728 an_unknown_layout_is_refused_rather_than_guessed_at; :1832 a_write_that_does_not_take_is_reverted_disabled_and_recorded; :1866 an_unrecognised_blob_is_never_written_to_and_its_length_is_recorded; fixtures src-tauri/tests/fixtures/night_light_off_35.synthetic.bin and night_light_on_41.synthetic.bin |
| QT-3 | OUT-OF-SCOPE-BY-SPEC | spec 04:1705-1709 — airplane mode, hotspot, location and VPN are not built; no such toggles exist in src-tauri/src/toggles.rs, which is the required state |
| QT-4 | IMPLEMENTED | src/components/QuickActions.toggles.test.tsx "sets the toggle with no confirm dialog", "reports a refusal rather than leaving the tile looking changed", "puts the unavailable reason where both a pointer and a screen reader find it", "says the state is unknown rather than calling it off" |
| AU-1 | IMPLEMENTED | src-tauri/src/audio_devices.rs AudioEndpoint enumeration; :1053 init_seeds_the_settings_the_commands_read; live :1150 live_endpoint_listing |
| AU-2 | IMPLEMENTED | src-tauri/src/audio_devices.rs:1033 the_capability_probe_believes_the_com_call_both_ways; :1069 the_degraded_answer_points_at_windows_own_page; live :1176 live_switch_and_restore; src/lib/sources/actions.test.ts "leaves endpoints out of the pool when Windows will not let Flux switch" |
| AU-3 | IMPLEMENTED | src-tauri/src/audio_devices.rs:960 all_three_roles_are_set_in_order_by_default; :971 keeping_the_comms_device_sets_two; :997 a_partial_failure_names_which_roles_took_effect; :982 roles_are_applied_in_canonical_order_whatever_order_they_arrive_in; src/lib/sources/actions.test.ts "offers the communications family only when the user keeps one (AU-3)" |
| AU-4 | IMPLEMENTED | src/lib/sources/actions.ts; actions.test.ts "declares the query length AU-4 requires, and the action kind", "keys every row in the shared act: namespace, on ids rather than names", "weights the device name above the sentence around it" |
| AU-5 | DEVIATION-RECORDED | spec 04:1572-1595 (Implementation note — v1 does not fire a balloon; tray tooltip plus flux://notice instead). Built: src-tauri/src/audio_devices.rs:920 crate::notices::set_tooltip (announce path; T13 only changed it so ownership is recorded when the tray write landed — notices.rs record_owner, a_tooltip_that_could_not_be_written_is_not_owned, a_clear_cannot_interleave_with_the_ownership_record); audio_devices.rs:1087 the_cycle_wraps_through_enumeration_order; :1101 the_cycle_skips_a_favourite_that_is_unplugged; :1126 a_single_device_machine_does_not_cycle; src-tauri/src/lib.rs:1958 the_audio_cycle_default_is_the_registry_row |
| AU-6 | OUT-OF-SCOPE-BY-SPEC | spec 04:1597-1601 declares per-app routing not built, not planned; no IAudioSessionManager2 routing exists in src-tauri/src, which is the required state |
| FR-1 | IMPLEMENTED | src-tauri/src/inject.rs:190 record_prior / :245 debug_prior_window (cfg(debug_assertions), registered at src-tauri/src/lib.rs:1209); inject.rs:1126 the_prior_window_is_recorded_and_cleared; src-tauri/src/paste.rs:158 the_prior_window_is_reported_to_the_frontend |
| FR-2 | IMPLEMENTED | src-tauri/src/inject.rs:274 return_to_prior delegates to window_focus::switch_to_window; inject.rs has no AttachThreadInput call (only the doc comment at :264); src-tauri/src/window_focus.rs:49 SWITCH_BUDGET_MS = 450; :832 verification_polls_rather_than_looking_once; :650 the_chain_aborts_at_the_450ms_ceiling; :888 the_verification_budget_fits_inside_the_ceiling; CLIPBOARD_FOCUS_HANDOVER_MS is gone (src/components/ToolsGrid.tsx:41 records the deletion) |
| FR-3 | IMPLEMENTED | src-tauri/src/inject.rs:1019 a_partial_chord_releases_both_keys_and_errors; :1029 a_whole_chord_releases_nothing_extra; live src-tauri/src/paste.rs:275 pastes_into_notepad |
| FR-4 | DEVIATION-RECORDED | spec 04:140-151 (Implementation note — the channel is a tray tooltip plus the queued strip, not a balloon). Built: src-tauri/src/notices.rs:441 the_queue_holds_one_and_clears_when_taken; :284 the_age_is_coarse_and_reads_as_english; :353 the_idle_stamp_steps_around_an_owned_tooltip; :361 a_queued_only_notice_is_taken_like_any_other; src/lib/notify.test.tsx flux://notice cases; src/components/SearchBar.clipboard.test.tsx:574 "the notice channel (FR-4)" |
| FR-5 | DEVIATION-RECORDED | spec 04:164-174 (Implementation note, closed 2026-09-04, T13 final review: refusal is split into the pure refusal_for(exe, target, own), the manual half is the #[ignore] an_elevated_target_is_refused_by_name, and the residual is recorded in docs/KNOWN-ISSUES.md pending the signed uiAccess build in Horizon 2). Built: src-tauri/src/paste.rs:113 refusal_for; :219 the_refusal_picks_its_sentence_and_names_the_exe_by_its_base (not ignored); :265 an_elevated_target_is_refused_by_name (the #[ignore] manual test the acceptance itself asks for); :192 only_a_genuinely_elevated_target_gets_the_administrator_wording; src-tauri/src/inject.rs:1111 injection_is_blocked_only_upwards; :1118 the_elevated_message_names_the_exe |
| SA-1 | OUT-OF-SCOPE-BY-SPEC | Horizon 3 / 1.0 (selection actions). No src-tauri/src/selection.rs and no flux:selection capture path exist |
| SA-2 | OUT-OF-SCOPE-BY-SPEC | Horizon 3 / 1.0. No UIA TextPattern capture in src-tauri/src |
| SA-3 | OUT-OF-SCOPE-BY-SPEC | Horizon 3 / 1.0. selection_clipboard_fallback is unimplemented |
| SA-4 | OUT-OF-SCOPE-BY-SPEC | Horizon 3 / 1.0. No IShellWindows enumeration |
| SA-5 | OUT-OF-SCOPE-BY-SPEC | Horizon 3 / 1.0 (OCR). No src-tauri/src/ocr.rs |
| SA-6 | OUT-OF-SCOPE-BY-SPEC | Horizon 3 / 1.0. No text-selection action table |
| SA-7 | OUT-OF-SCOPE-BY-SPEC | Horizon 3 / 1.0. No IFileOperation file-action path |
| SA-8 | OUT-OF-SCOPE-BY-SPEC | Horizon 3 / 1.0. No src/components/SelectionChip.tsx |
| SA-9 | OUT-OF-SCOPE-BY-SPEC | Horizon 3 / 1.0 |
| SA-10 | OUT-OF-SCOPE-BY-SPEC | Horizon 3 / 1.0. No "With your selection" pinned group |
| SA-11 | OUT-OF-SCOPE-BY-SPEC | Horizon 3 / 1.0 |

---

# Section 05 — second-pass coverage audit (ST / OB / PR / AX / KB)

Re-reviewed at `feat/production-h1` 29a5e64, clean tree.
Baseline: `docs/superpowers/plans/2026-09-05-horizon-1-coverage.md` section 05 table.

Totals: IMPLEMENTED 47 · DEVIATION-RECORDED 8 · MISSING 0 · OUT-OF-SCOPE-BY-SPEC 9 (64 rows)
Per prefix: ST 11/3/0/4 · OB 7/0/0/4 · PR 5/4/0/0 · AX 10/1/0/0 · KB 14/0/0/1

| id | status | evidence |
| --- | --- | --- |
| ST-1 | DEVIATION-RECORDED | 05:845 "Amended 2026-09-04, T11 re-review" — ten pages incl. Commands, Advanced renamed Diagnostics; `src/views/Settings.tsx:54-63`; `src/components/settings/pages.test.tsx:191` |
| ST-2 | IMPLEMENTED | `src-tauri/src/hotkeys.rs:conflict_message` (moved out of `lib.rs` by T14); `a_slot_conflict_is_refused_by_name`, `the_launcher_row_sees_a_named_slot_holding_its_chord` |
| ST-3 | IMPLEMENTED | `src/components/settings/General.tsx:167 RegistrationNote`, rendered :330; `src/components/settings/Shortcuts.test.tsx:32` — `says nothing about a shortcut that is bound` (:38), `says a shortcut the user cleared is switched off` (:48), `names the app-holds-it reason when registration failed` (:54), `names the reserved reason when Windows keeps the combination` (:60) |
| ST-4 | OUT-OF-SCOPE-BY-SPEC | 05 9.2 v0.3 — Everything acceleration |
| ST-5 | OUT-OF-SCOPE-BY-SPEC | RL-7 — semantic search is 1.1+ |
| ST-6 | OUT-OF-SCOPE-BY-SPEC | 05 9.2 v0.3 — layout profiles |
| ST-7 | OUT-OF-SCOPE-BY-SPEC | 05 9.2 v0.3 — placement + uiAccess |
| ST-8 | IMPLEMENTED | `clipboard_store.rs:prune_by_age`, hourly prune in `clipboard.rs`; `age_pruning_spares_pinned_items`, `the_budget_evicts_the_oldest_and_leaves_the_pinned_alone` |
| ST-9 | IMPLEMENTED | `src/components/settings/Snippets.tsx:previewBody` + two-pane editor; `pages.test.tsx:391`, `snippets.rs:every_placeholder_expands` |
| ST-10 | IMPLEMENTED | `Snippets.tsx:triggerCollision`; `pages.test.tsx:372/380/385`, `snippets.rs:triggers_collide_case_insensitively` |
| ST-11 | IMPLEMENTED | `Snippets.tsx:269` switch + :290 exclusions; `expand.rs:a_denied_exe_blocks_even_with_no_password_field`; `pages.test.tsx:409` |
| ST-12 | IMPLEMENTED | `snippets.rs:import_espanso`/`import_any`/`snippets_export`; `the_espanso_fixture_imports_with_the_expected_mapping`, `export_round_trips_through_import`, `a_file_that_is_not_yaml_or_json_is_an_error_not_a_panic` |
| ST-13 | IMPLEMENTED | Floors are measured, not asserted as a constant: `src/lib/a11y/contrastMatrix.ts:dimsFor`/`buildMatrix` composites the real stack from `src/theme.css`; `src/lib/a11y/contrast.test.ts` — `records the corner ST-13's dim floor exists for` asserts tertiary-on-glass-over-white at the glass floor is >= 4.5 and that `resolveOpacity(0.4,"glass")` clamps to the floor; figures in `docs/a11y/contrast-matrix.md`; `docs/KNOWN-ISSUES.md:439` now reads "~~One contrast corner is short of AA.~~ Closed by ST-13's dim floors" |
| ST-14 | IMPLEMENTED | `Appearance.tsx:133`, `src/theme.css:313`, `src/App.tsx:applyHighContrast`; `pages.test.tsx:811/819` |
| ST-15 | IMPLEMENTED | `Privacy.tsx:151/315/341/352`; `datastore.rs:INVENTORY`/`wipe`; `netpolicy.rs:the_updater_origin_is_on_the_allow_list`; `pages.test.tsx:465/481/490/506/519` |
| ST-16 | DEVIATION-RECORDED | 05:1055 amendment (byte-identity against the archive's `diagnostics.md` member) + 05:1063 closed note; `diagnostics.rs:save_diagnostics_bundle`, tests :780, :738 |
| ST-17 | DEVIATION-RECORDED | 05:1089 ruling "what Reset does not touch" — `datastore.rs:462` carries `onboarded` across; `pages.test.tsx:566-685` |
| ST-18 | IMPLEMENTED | Spec 05:1195 "Closed, 2026-09-05, T15 re-review." The readout renders from the fixture: `src/components/settings/Diagnostics.tsx:17` imports `panelReadings` from `src/lib/perf/report.ts`, mapped at :262. README half is a whole-file scan: `src/lib/perf/report.test.ts:306 every figure in the README is a claim or an allowlisted fact`, :316, :331. Drift gate is CI step "The tracked report and its markdown agree (QA-40)". Note: the two "still open" bullets at 05:1198-1215 are stale prose sitting below the newer Closed note |
| OB-1 | IMPLEMENTED | `src/views/Onboarding.tsx:64 STEPS` (7); `Onboarding.steps.test.tsx:85/97` |
| OB-2 | IMPLEMENTED | `Onboarding.steps.test.tsx:164` |
| OB-3 | OUT-OF-SCOPE-BY-SPEC | 05 9.1 excludes the elevation moment; 9.2 v0.3 owns it |
| OB-4 | OUT-OF-SCOPE-BY-SPEC | 5.1 elevation moment; RL-3 |
| OB-5 | OUT-OF-SCOPE-BY-SPEC | Flux's own file index — 05 9.2 v0.3 |
| OB-6 | OUT-OF-SCOPE-BY-SPEC | Index health + Windows Search fallback — 05 9.2 v0.3 |
| OB-7 | IMPLEMENTED | `src/components/onboarding/steps.tsx:275-297`; `config.rs:clipboard_enabled` default false; `Onboarding.steps.test.tsx:104/118/130/144/294` |
| OB-8 | IMPLEMENTED | 05:1205 amendment applied; `Overlay.tsx:320`, :622 render `ClipboardNote`; `Overlay.clipboardNote.test.tsx:95/100/105` |
| OB-9 | IMPLEMENTED | `steps.tsx:353-368`; `Onboarding.steps.test.tsx:185` |
| OB-10 | IMPLEMENTED | `config.rs` migration; `the_v1_fixture_migrates_and_round_trips`, `a_config_from_every_past_schema_loads` |
| OB-11 | IMPLEMENTED | `src/components/onboarding/WhatsNew.tsx`, `Onboarding.tsx:93 WHATS_NEW_STEPS`; `Onboarding.steps.test.tsx:194/198/203/210/230` |
| PR-1 | IMPLEMENTED | The clause-to-requirement table now exists and is enforced both ways: `docs/PRIVACY-CLAUSES.md` (12 rows) and `src/components/settings/Privacy.clauses.test.ts` — `has a table row for every sentence Flux ships`, `has no table row that is not a sentence Flux ships`, `names a requirement for every row`, `says three kinds of network request, and names the third`. Asserted against the shipped `PRIVACY_STATEMENT` exported at `src/components/settings/Privacy.tsx:43` |
| PR-2 | IMPLEMENTED | `datastore.rs:62 INVENTORY`; `every_path_on_disk_has_a_row`, `a_store_with_no_row_fails_the_walk` |
| PR-3 | IMPLEMENTED | `datastore.rs:342 wipe`; `datastore.rs:641`, `pages.test.tsx:506/519` |
| PR-4 | DEVIATION-RECORDED | 05:1690 "Implementation note (2026-09-05). Not generated, but checked, which is the enforceable form of the same guarantee." `docs/threat-model.md` ships the table; `src-tauri/src/netpolicy.rs:702 no_threat_row_is_lost_on_the_way_to_the_docs` fails the build on any one-sided edit. The acceptance's "generated from one source" is declined |
| PR-5 | IMPLEMENTED | `clipboard.rs:57-59` markers, CL-5 order :169; `every_marker_drops_the_item_and_none_of_them_fetches_a_payload`, `a_marker_that_is_not_exactly_one_excludes`, `the_all_clear_case_is_the_only_one_that_stores` |
| PR-6 | IMPLEMENTED | `clipboard.rs:467-497`; `thirty_advertised_formats_cost_at_most_six_fetches`, `a_slow_provider_trips_the_deadline_and_the_item_is_still_stored` |
| PR-7 | IMPLEMENTED | The fuzz half now exists: `src-tauri/src/diag.rs:1366` seeds nonce-bearing paths and queries through `redact` (three shapes x three levels) and `redacted_config`, asserting the nonce, the username and the folder never survive; deterministic PRNG at :1355; not `#[ignore]`d. Plus `diag.rs:844/855/872/986` and ST-16's schema test |
| PR-8 | DEVIATION-RECORDED | 05:1739 "Amended 2026-09-04, T13 final review — the weather card was always there." plus 05:1755 "Owner ruling, 2026-09-05, where the third kind is disclosed." Enforced by `src-tauri/src/netpolicy.rs:71 OUTBOUND` (three rows), `every_outbound_row_names_only_allowed_hosts`, `only_the_updater_is_not_user_initiated`, `datastore.rs:821 the_network_line_lists_every_kind_of_outbound_request`. Disclosed in `Privacy.tsx:43` clause 3, `docs/PRIVACY-CLAUSES.md`, `README.md:10-13`, and the Settings General field hint `src/components/settings/General.tsx:632-635`. The acceptance's 24-hour packet-capture run remains a per-release gate with no artifact in-repo |
| PR-9 | DEVIATION-RECORDED | 05:1762 "Implementation note (2026-09-04). 0.2 ships no updater, so there is nothing to turn off and the acceptance is met by the absence." No updater plugin in `src-tauri/tauri.conf.json`, no update field in `config.rs`. The manual sentence ships at `src/components/settings/About.tsx:170` and is tested by `src/components/settings/About.updates.test.tsx:34/39/45/50`; also `docs/KNOWN-ISSUES.md:292-296` and `docs/release/manual-matrix.md:53` |
| AX-1 | IMPLEMENTED | Behaviour `src/views/Overlay.tsx:447-459`; `src/views/Overlay.a11y.test.tsx:103 puts the caret in the input, in both layouts` asserts `document.activeElement` is the combobox after a show (:105, :109), plus :112. Manual half is M-3 (05:1861) |
| AX-2 | IMPLEMENTED | Behaviour now exists, not just a test: `src/lib/a11y/focus.ts:useFocusTrap` owns every Tab inside the container, defers to a handler that already called `preventDefault`, and `isVisible` drops `short:hidden` controls; wired at `src/views/Overlay.tsx:26`. `Overlay.a11y.test.tsx:129 survives sixty presses and comes back to the input` asserts containment on each of the 60 presses; :146 reverse; :155 the deferral case |
| AX-3 | IMPLEMENTED | `src/components/SearchBar.tsx:146 COUNT_MS = 250`, the polite count effect at :945, region at :1312; `SearchBar.keys.test.tsx:412` — `says nothing until typing stops, then says the settled count` (:413), `says nothing at all for an empty query` (:437) |
| AX-4 | IMPLEMENTED | Real arithmetic: `src/lib/a11y/contrast.ts:contrastRatio`/`relativeLuminance`/`composite`/`BARS`; `src/lib/a11y/contrastMatrix.ts:buildMatrix` enumerates 6,060 cells from the shipped `src/theme.css`; `src/lib/a11y/contrast.test.ts:has no cell below its bar` fails on a breach, and `enumerates every surface, dim, accent and wallpaper` pins each axis exactly rather than with a floor; `docs/a11y/contrast-matrix.md` is written by `scripts/gen-a11y-docs.mjs` and gated by CI step "Accessibility docs are current" (`npm run a11y:docs -- --check`). Spec amendment at 05:1409 revises the quoted figures only |
| AX-5 | IMPLEMENTED | `src/views/Overlay.motion.test.tsx:27` stubs `matchMedia` so `prefers-reduced-motion` matches; :138 `puts nothing in flight, on the loudest preset there is`; :150 asserts the query was actually asked |
| AX-6 | IMPLEMENTED | `src/theme.css:313-345`, `src/lib/appearance.ts:resolveHighContrast`, `App.tsx:applyHighContrast`; `pages.test.tsx:811`. Acceptance is manual M-8 |
| AX-7 | IMPLEMENTED | `src/lib/resultName.ts:31 accessibleName` per the 05:1317 ruling; `resultName.test.ts:26/69/80/111/143`, `SearchBar.actions.test.tsx:88` |
| AX-8 | IMPLEMENTED | The named deliverable exists as behaviour: `src/views/WidgetWindow.tsx:444-446` arrow and Ctrl+arrow deltas, grip handler wired at :565. `src/views/WidgetWindow.keys.test.tsx:118` grip focusable and names its keys, :133 one px per press, :154 ten with Shift, :160 coalescing a held arrow, :204 Ctrl+arrows resize, :231 size floor, :241 Enter opens the card. The scripted keyboard-only run stays M-5 (05:1862) |
| AX-9 | DEVIATION-RECORDED | 05:1497 "Implemented 2026-09-04, T16, in halves." Reachability half is `src/lib/a11y/sweep.ts:unreachableClickables` (reads `onClick` off React fiber props, so a bare div-with-onClick is caught), swept over overlay, results, actions menu, confirm dialog and onboarding at `Overlay.a11y.test.tsx:169/175/198/210/230` with a control at :189. The 24x24 px measurement is explicitly not automated (jsdom has no layout) and stays a review item in `docs/KNOWN-ISSUES.md` |
| AX-10 | IMPLEMENTED | `docs/a11y/greyscale-review.md` is the recorded review the acceptance asks for (nine states, the question each answers without hue). The one failure it found is fixed in code: the stale row carries the word `Gone` (`src/components/SearchBar.tsx:1732`), asserted on the stale row and no other by `src/components/SearchBar.test.tsx:523-526` |
| AX-11 | IMPLEMENTED | `Overlay.tsx:568-570`, :610-620 scroll rather than clip; `short:` viewport variant :89/:164/:381; `Privacy.tsx:232` |
| KB-1 | IMPLEMENTED | `src-tauri/src/hotkeys.rs KB1_ROWS` with the 05:614 amendment; `no_fallback_shadows_a_default_and_no_default_is_repeated`, `no_kb1_row_names_the_windows_key`, `the_config_defaults_are_the_kb1_rows`, `the_audio_cycle_default_is_the_registry_row` |
| KB-2 | IMPLEMENTED | Default Ctrl+Space in `hotkeys.rs KB1_ROWS`; failed registration surfaced via `getHotkeyStatus` to `General.tsx:167/330`; `Shortcuts.test.tsx:54`, `pages.test.tsx:237` |
| KB-3 | IMPLEMENTED | `General.tsx` `useFallback` plus the "Use X instead" button; `Shortcuts.test.tsx:175/198`, `pages.test.tsx:237` |
| KB-4 | OUT-OF-SCOPE-BY-SPEC | Turns on the signed uiAccess build — 05 9.2 / RL-4; manual M-9 |
| KB-5 | IMPLEMENTED | Ctrl+comma is now bound: `src/components/SearchBar.tsx:1254`; `src/components/SearchBar.keys.test.tsx:335` — `calls the view swap and types no comma` (:336), `leaves a plain comma alone` (:348). The row is in `src/lib/keys.json` section `empty` |
| KB-6 | IMPLEMENTED | Bare Ctrl+C bound at `src/components/SearchBar.tsx:1262`; `SearchBar.keys.test.tsx:356` — file path (:357), an app's launch path (:366), the KB-8 copy alternates (:374), `stands aside for the field's own copy when text is selected` (:386), and a refusing clipboard reported through the assertive strip (:395) |
| KB-7 | IMPLEMENTED | Typed-query row set in the `SearchBar.tsx` keydown handler, swept per chord by `SearchBar.keys.test.tsx:293 it.each([...SEARCH_BAR_CHORDS]) binds %s in the search field`, with a negative control at :303 |
| KB-8 | DEVIATION-RECORDED | 05:783 "Implemented 2026-09-04, T16, with three cells open." The three open cells are named: `tool` web-search Shift+Enter (private window, unbindable in this build), `app` not-running Shift+Enter (launch elevated, needs a Rust runas verb), `window` Ctrl+Enter (placement, WS-29 Horizon 2). The baseline's three gap rows are closed: `src/lib/sources/apps.ts:44-49`, `src/lib/sources/recents.ts:49 fileAlternates`, `src/lib/sources/shell.ts:30/33/50/53`; `src/lib/sources/alternates.test.ts:47/55/62/71/82/94/118` per cell, plus :143 `closes no window, on any row — 03's non-goal 6`. `src/lib/sources/tools.ts` carries no alternates, which is the declined cell, and `src/lib/keys.json` shows it as such |
| KB-9 | IMPLEMENTED | `SearchBar.tsx:1304-1326` plus the hint strip; `SearchBar.quicklook.test.tsx:117-171` (both acceptance cases, empty query, `quicklook_space_always`, the hint) |
| KB-10 | IMPLEMENTED | `src/views/Overlay.escape.test.tsx:95 peels exactly one layer per press and hides only on the sixth` — one session, all six layers (actions menu, mode, preview, add-mode, query, empty field), each press fired at `document.activeElement`, `hidden` asserted not-called after each of the first five and `toHaveBeenCalledTimes(1)` on the sixth |
| KB-11 | IMPLEMENTED | `ConfirmDialog.tsx:63` focuses Cancel (test :44), :114 reflexive Enter is cancel; `SearchBar.tsx:1016/1047` with `SearchBar.clipboard.test.tsx:486/547`; `pages.test.tsx:496/672` |
| KB-12 | IMPLEMENTED | `src/lib/keys.json` is the shared fixture; rendered by `src/components/settings/About.tsx` and asserted by `src/components/settings/About.keys.test.tsx:22/35/50` (every key, the Enter matrix, the six Esc layers). The fixture-diff gate is behavioural rather than a constant comparison: `SearchBar.keys.test.tsx:159/163` compare the fixture's owned chords against `SEARCH_BAR_CHORDS`/`CLIP_MODE_CHORDS` exported from `SearchBar.tsx`, then :293/:312 press each chord and assert an oracle, with a negative control at :303 |
| KB-13 | IMPLEMENTED | `docs/a11y/transcript-kb13.md` is generated, not hand-captured: `src/lib/a11y/transcript.ts:capture`/`transcriptMarkdown`/`transcriptDrift`, driven by `src/components/SearchBar.transcript.test.tsx:116 reads the field, then the rows, then the preview and back`; written only under `FLUX_WRITE_A11Y_DOCS=1` by `scripts/gen-a11y-docs.mjs`, and drift fails CI step "Accessibility docs are current" |
| KB-14 | IMPLEMENTED | `SearchBar.tsx:1312` region present before it has text; mode announcement and aria-label at :1003-1011; `SearchBar.clipboard.test.tsx:195/505` |
| KB-15 | IMPLEMENTED | `docs/a11y/transcript-kb15.md`, one row per outcome class, generated by `src/components/SearchBar.transcript.test.tsx:198 says what happened, once, politely` through `src/lib/a11y/transcript.ts`; it now carries the previously-absent "Copied." (KB-6 binds Ctrl+C), and the "Pasted into <app>." wording is asserted in `SearchBar.clipboard.test.tsx` with the reason recorded in the document |

## Rows that changed status versus the committed baseline

All movement is MISSING to closed. No regressions in either direction.

| id | baseline | now |
| --- | --- | --- |
| ST-3 | MISSING | IMPLEMENTED |
| ST-13 | MISSING | IMPLEMENTED |
| ST-18 | MISSING | IMPLEMENTED |
| PR-1 | MISSING | IMPLEMENTED |
| PR-4 | MISSING | DEVIATION-RECORDED |
| PR-7 | MISSING | IMPLEMENTED |
| PR-8 | MISSING | DEVIATION-RECORDED |
| PR-9 | MISSING | DEVIATION-RECORDED |
| AX-1 | MISSING | IMPLEMENTED |
| AX-2 | MISSING | IMPLEMENTED |
| AX-3 | MISSING | IMPLEMENTED |
| AX-4 | MISSING | IMPLEMENTED |
| AX-5 | MISSING | IMPLEMENTED |
| AX-8 | MISSING | IMPLEMENTED |
| AX-9 | MISSING | DEVIATION-RECORDED |
| AX-10 | MISSING | IMPLEMENTED |
| KB-5 | MISSING | IMPLEMENTED |
| KB-6 | MISSING | IMPLEMENTED |
| KB-8 | MISSING | DEVIATION-RECORDED |
| KB-10 | MISSING | IMPLEMENTED |
| KB-12 | MISSING | IMPLEMENTED |
| KB-13 | MISSING | IMPLEMENTED |
| KB-15 | MISSING | IMPLEMENTED |

Evidence-path drift only, no status change: ST-2, KB-1 and KB-2 moved from `src-tauri/src/lib.rs` to `src-tauri/src/hotkeys.rs` in T14.

## Caveats

- PR-8's release gate has no artifact. The 24-hour scripted run under a network monitor is a per-release manual gate and nothing in the repo records one having been run. That, not the disclosure, is why PR-8 is DEVIATION-RECORDED rather than IMPLEMENTED.
- ST-18's spec entry is internally contradictory: 05:1195 says "Closed, 2026-09-05, T15 re-review. Both halves are now code", and the two "still open" bullets at 05:1198-1215 below it are the older finding left in place. The code matches the Closed note.
- AX-8's M-5 and AX-9's 24 px pass are items of the spec's own section 8 manual matrix (05:1861-1865), not rows of `docs/release/manual-matrix.md`, which is WS-60's separate 14-row list.
