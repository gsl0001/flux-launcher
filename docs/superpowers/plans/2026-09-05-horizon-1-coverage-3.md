# Flux 0.2.0 — Horizon-1 coverage table, third pass

Reviewed at `feat/production-h1` HEAD **78d646a** (19 commits after 29a5e64).
Baselines: the committed first-pass table
`docs/superpowers/plans/2026-09-05-horizon-1-coverage.md` and the second-pass
`coverage-2.md`. Working tree verified clean before and after every step.

Universe unchanged: the 344 ids carried by the fourteen Horizon-1 prefixes
(PA, SI, WS, CL, SN, QL, QT, AU, ST, OB, PR, AX, KB, FR), plus section 04's
SA-* rows, emitted for completeness and all Horizon 3.

| Section | IMPLEMENTED | DEVIATION-RECORDED | MISSING | OUT-OF-SCOPE-BY-SPEC | rows |
| --- | ---: | ---: | ---: | ---: | ---: |
| 01 PA | 24 | 12 | 0 | 26 | 62 |
| 02 SI | 55 | 12 | 0 | 28 | 95 |
| 03 WS | 32 | 4 | 0 | 24 | 60 |
| 04 CL/SN/QL/QT/AU/FR/SA | 43 | 18 | 0 | 13 | 74 |
| 05 ST/OB/PR/AX/KB | 47 | 8 | 0 | 9 | 64 |
| **Total** | **201** | **54** | **0** | **100** | **355** |

Horizon-1 in-scope rows are 355 − 100 = 255. **All 255 are IMPLEMENTED or
DEVIATION-RECORDED. Zero MISSING.**

Progression: pass 1 was 177 / 25 / 56 / 97; pass 2 was 207 / 49 / 2 / 97;
this pass is 201 / 54 / 0 / 100.

## Two bookkeeping notes on the totals

**The in-scope denominator moved, 258 → 255.** Section 03 reclassified three
rows from Horizon-1 to OUT-OF-SCOPE-BY-SPEC on a closer reading of the spec's
placement boundary. No code changed and no requirement was dropped; the rows
are Horizon-2 placement work that earlier passes had counted as in scope. Worth
a sanity check by the owner, since it is the one number in this table that moved
for a reason other than work landing.

**Fifteen rows moved IMPLEMENTED → DEVIATION-RECORDED, and none is a
regression.** Every one is a stricter application of this pass's rule that an
acceptance is not met by an `#[ignore]`d test, a step that cannot fail, or a
narrowing the spec records in prose. The notable ones:

- **PA-30** — both size gates exist but take their `exit 0` "inert" branch on
  every run, because the `build` job compiles the debug profile and no MSI or
  release bundle is ever produced. Recorded at `docs/KNOWN-ISSUES.md:181`.
  Pass 2 read this as IMPLEMENTED ("arms itself the moment a bundle appears");
  both readings are defensible.
- **SN-5** — the hook-procedure bench that backs the 0.05 ms p99 clause is
  `#[ignore]`d, so only the CI grep is automated. Spec 04:770-773.
- **SI-94** — the live row asserts `identity_key` where the requirement says
  `app_key`. The substitution the second pass flagged as unrecorded is now
  recorded verbatim at 02:925 (T18, `b29248b`).
- **SI-95** and **WS-59** — the two rows that were MISSING. Both closed, both
  with a narrowing the spec now states. See below.

## The two formerly-MISSING rows

**SI-95 — MISSING → DEVIATION-RECORDED.** The mechanism is real and I verified
it end to end, read-only: `regressions()` (`src/lib/perf/report.ts:408`)
implements the 2x rule through `rose()` (`:381`) with `REGRESSION_FACTOR = 2`,
`REGRESSION_FLOOR_MS = 0.5`, byte fields exempt from the floor and a zero
baseline never a regression; it is *called* by `scripts/perf-gate.mjs:116` and
drives `process.exit(1)` at `:166`; `scripts/perf-promote.mjs:40` runs the same
comparison against the file it is about to overwrite. CI is not circular — the
step "Keep the promoted report as the regression baseline (SI-95)" copies
`perf-report.json` to `perf-baseline.json` *before* the promote step, and the
gate is passed `--baseline perf-baseline.json`. Verified live: a synthetic 2.1x
rise in the `app` source produces
`SI-84: the app source's p99 is 1.82 ms, 2.1x the promoted 0.87 ms`; an explicit
`--baseline` with no path exits 1; an explicit `--baseline` naming a missing
file exits 1; no flag at all degrades and exits 0.
It is not IMPLEMENTED because the 0.5 ms floor makes "any source" false: against
the committed report only `app` (0.868 ms) and `clip` (1.490 ms) sit above the
floor, so `setting` 0.471, `snippet` 0.396, `window` 0.357, `action` 0.069 and
`tool` 0.0097 could each double and pass. The spec records the narrowing at
02:930-934.

**WS-59 — MISSING → DEVIATION-RECORDED.** (a) enumeration p99 is measured and
gated. (b) the switch is now a real two-window switch:
`window_focus.rs:974 switch_focuses_a_harness_window_inside_the_budget` creates
`hwnd` and a distinct `away` window, switches to `away` before each timed
attempt, and asserts against `SWITCH_BUDGET_MS = 450` — the same constant the
chain enforces. It runs in the `integration` job and the CI floor `expected=13`
matches the 13 rows that exist, so the assertion is reachable. Measured locally
at 30/30/30 ms. It is not IMPLEMENTED because `min` of three samples is a lower
bound, not the p99 the requirement names: two of three switches could exceed
450 ms and the row still passes, so it detects only a chain that is *always*
over budget. (c) 20-window layout restore and (d) idle CPU remain unmeasured,
itemised as residuals at 03:1139-1144 and `docs/KNOWN-ISSUES.md:174`/`:183`.

## Note on the section-04 file below

`cov3-04.md` contains one malformed duplicate `SN-5` line (line 90) that is a
status-change note formatted as a table row. The authoritative SN-5 row is
line 41. Section 04's true totals are 43 / 18 / 0 / 13 = 74.


---

﻿# Third-pass Horizon-1 coverage - section 01 Platform & Architecture (PA-1...PA-62)

Branch feat/production-h1, HEAD 78d646a. Read-only audit.

Totals: 24 IMPLEMENTED / 12 DEVIATION-RECORDED / 0 MISSING / 26 OUT-OF-SCOPE-BY-SPEC.

| id | status | evidence |
| --- | --- | --- |
| PA-1 | OUT-OF-SCOPE-BY-SPEC | Two-process model / non-elevated UI manifest - Horizon 2 |
| PA-2 | OUT-OF-SCOPE-BY-SPEC | Helper Request enum - Horizon 2 |
| PA-3 | OUT-OF-SCOPE-BY-SPEC | Helper-absent degradation - Horizon 2 |
| PA-4 | OUT-OF-SCOPE-BY-SPEC | flux-ipc crate - Horizon 2 |
| PA-5 | OUT-OF-SCOPE-BY-SPEC | Pipe server authenticates client - Horizon 2 |
| PA-6 | OUT-OF-SCOPE-BY-SPEC | Per-caller ACL filtering - Horizon 2 |
| PA-7 | OUT-OF-SCOPE-BY-SPEC | Client authenticates server - Horizon 2 |
| PA-8 | OUT-OF-SCOPE-BY-SPEC | PROTOCOL_VERSION gate - Horizon 2 |
| PA-9 | OUT-OF-SCOPE-BY-SPEC | IPC deadlines - Horizon 2 |
| PA-10 | OUT-OF-SCOPE-BY-SPEC | Degradation tier naming - Horizon 2; placeholder src-tauri/src/diagnostics.rs:degradation_tier |
| PA-11 | OUT-OF-SCOPE-BY-SPEC | Everything IPC accelerator - Horizon 2 |
| PA-12 | IMPLEMENTED | src-tauri/tauri.conf.json:36 targets ["msi"]; spec closed note 01:419; src-tauri/src/datastore.rs:not_a_store |
| PA-13 | OUT-OF-SCOPE-BY-SPEC | Authenticode signing - Horizon 2 |
| PA-14 | OUT-OF-SCOPE-BY-SPEC | uiaccess build-profile switch - Horizon 2 |
| PA-15 | OUT-OF-SCOPE-BY-SPEC | Focus over elevated windows - Horizon 2 |
| PA-16 | OUT-OF-SCOPE-BY-SPEC | SmartScreen publisher identity - Horizon 2 |
| PA-17 | OUT-OF-SCOPE-BY-SPEC | VirusTotal release gate - Horizon 2 |
| PA-18 | OUT-OF-SCOPE-BY-SPEC | AV false-positive submission process - Horizon 2 |
| PA-19 | DEVIATION-RECORDED | Spec 01:559 accepted deviation - two low-level hooks (WH_KEYBOARD_LL SN-5 + click-only WH_MOUSE_LL SN-6), both carrying av-exempt:. .github/workflows/ci.yml step "Behavioural justification (PA-19)" greps the four APIs and exits 1; docs/KNOWN-ISSUES.md:51 |
| PA-20 | OUT-OF-SCOPE-BY-SPEC | Auto-update signature enforcement - Horizon 2 |
| PA-21 | OUT-OF-SCOPE-BY-SPEC | Updates-off zero-traffic - Horizon 2 |
| PA-22 | IMPLEMENTED | .github/workflows/ci.yml step "Version agreement" (exits 1 on disagreement); src-tauri/src/config.rs:the_three_manifests_agree_on_the_version; all three at 0.2.0. Residue outside PA-22 acceptance: src-tauri/Cargo.toml:1-6 has description and no license/repository/homepage, recorded at docs/KNOWN-ISSUES.md:358 |
| PA-23 | IMPLEMENTED | src-tauri/src/thumbs.rs:wgc_wins_and_nothing_below_it_is_asked, thumbs.rs:only_device_loss_rebuilds_the_device; per-thread device per the 01:664 amendment |
| PA-24 | IMPLEMENTED | src-tauri/src/thumbs.rs:sessions_close_on_every_way_out_of_a_capture, thumbs.rs:no_capture_session_outlives_a_walk_of_the_ladder (the spec ordinary half; the #[ignore]d desktop test is the spec own second half); default-off switch src/components/settings/Windows.tsx:27, src/components/settings/pages.test.tsx:713 |
| PA-25 | IMPLEMENTED | src-tauri/src/thumbs.rs:is_blank_compares_pixels_not_bytes, thumbs.rs:a_blank_wgc_frame_falls_through_the_whole_ladder, thumbs.rs:a_cached_still_is_not_re_validated |
| PA-26 | IMPLEMENTED | src-tauri/src/thumbs.rs:a_bogus_handle_is_an_error_not_an_empty_thumbnail |
| PA-27 | DEVIATION-RECORDED | Spec owner rulings 01:878 (built corpus) and 01:891 (file source outside the keystroke sample). src/lib/perf/keystroke.bench.test.ts:195 "the corpus is PA-27 250,000 files" (asserts 250_000 and FILE_SCALE===50), :204 p50, :208 "p99 is inside PA-27 32 ms" asserted against perfField("keystroke_p99").budget rather than a literal. CI step "Frontend benchmarks (PA-27, SI-84, SI-85)" with FLUX_BENCH=1; fail-closed by step "Fail on a budget breach, a regression or an absent measurement (SI-95, RL-1)" via scripts/perf-gate.mjs:124 owed |
| PA-28 | DEVIATION-RECORDED | Spec 01:857 - not measured in CI and cannot be. scripts/verify-release.ps1:133 (50 invocations), :178-180 p50/p99, :250-251 Set-Field cold_invoke_p50/p99; 120 ms ceiling src/lib/perf/report.ts:158-166 enforced by scripts/perf-gate.mjs breaches() |
| PA-29 | DEVIATION-RECORDED | Spec 01:866 - the memory figure is the release script, scripts/verify-release.ps1:182-216, :252 Set-Field idle_memory_ui_tree_bytes. CI measures only the cost of the reading: src-tauri/src/perf/bench.rs under CI step "Rust benchmark (WS-20, WS-59, PA-29)", fail-closed by FLUX_BENCH_REQUIRED=1 |
| PA-30 | DEVIATION-RECORDED | Both gates exist but are inert on this branch, recorded at docs/KNOWN-ISSUES.md:181 ("inert until an MSI exists"). CI steps "Weigh the MSI, if there is one (PA-30)" and "Weigh the installed footprint (PA-30)" both exit 0 when no release bundle is present, and the build job runs cargo build --locked (debug), so neither can fail today. bundle-size step "Report dist size" is a report by the requirement own wording |
| PA-31 | DEVIATION-RECORDED | The acceptance identity test exists: src/lib/perf/report.test.ts:73 "the panel and the harness share one percentile function" (expect(panel.percentile).toBe(percentile)). Build SHA at src/components/settings/Diagnostics.tsx. Process-start time renders as a row with no value - recorded unmeasured at spec 01:874 and docs/KNOWN-ISSUES.md:179 |
| PA-32 | IMPLEMENTED | scripts/verify-first-keystroke.ps1 (20 runs, one drop fails); src/lib/preboot.ts; app index loaded before shortcut registration in src-tauri/src/lib.rs and apps.rs |
| PA-33 | IMPLEMENTED | src-tauri/src/search_gen.rs:the_in_flight_counter_follows_the_guards; src/lib/generation.ts, src/lib/buildResults.ts |
| PA-34 | IMPLEMENTED | src/lib/resultList.test.ts "PA-34, the committed prefix" 1-4; integration src/components/SearchBar.test.tsx:692 |
| PA-35 | DEVIATION-RECORDED | Spec owner rulings 01:1204 (Unbound as a fourth state) and 01:1214 (acceptance reads as three classifications, not three set_hotkey calls). src-tauri/src/hotkeys.rs:30 enum Registration, :235 classify, :277 refusal; hotkeys.rs:a_malformed_chord_is_invalid, hotkeys.rs:a_refused_registration_is_taken, hotkeys.rs:win_space_is_reserved, hotkeys.rs:the_states_serialise_as_the_frontend_union |
| PA-36 | IMPLEMENTED | src-tauri/src/hotkeys.rs:the_retry_makes_forty_attempts_thirty_seconds_apart_and_stops, hotkeys.rs:a_registration_that_succeeds_ends_the_schedule_early, hotkeys.rs:the_retry_slot_is_keyed_to_the_chord_it_is_chasing; hotkeys.rs:290 RETRY_INTERVAL 30 s. Live acceptance scripts/verify-tray.ps1:252-262 with scripts/hold-hotkey.ps1. The #[ignore]d hotkeys.rs:hotkey_is_reclaimed_within_the_acceptance_window pins the budget only and does not on its own close the row |
| PA-37 | DEVIATION-RECORDED | Spec owner ruling 01:1223 ("before Save is pressed" reads as "before the capture commits"). src-tauri/src/hotkeys.rs:146 RESERVED_CHORDS + :206 is_reserved, mirrored by src/lib/commands.ts:isReservedChord, one-list proof hotkeys.rs:the_reserved_list_is_the_shared_fixture; warning before commit src/components/settings/General.tsx guard={reservedGuard}, asserted by src/components/settings/Shortcuts.test.tsx:129 |
| PA-38 | DEVIATION-RECORDED | Deviation is the tray flash alone (spec 01:1119; docs/KNOWN-ISSUES.md:451). Guard on the show path src-tauri/src/lib.rs:406 in request_view_staged, before show_overlay and before FR-1 record; lib.rs:448 show_verdict, :485 hold_for_fullscreen, :497 hold_for_state. Hotkey path reaches only VIEW_OVERLAY (lib.rs:1135) and VIEW_CLIPBOARD (lib.rs:1129), both still guarded; only view == VIEW_SETTINGS is exempt (lib.rs:507). Tests: lib.rs:only_exclusive_fullscreen_and_presentation_mode_hold_the_overlay_back, lib.rs:the_setting_shows_over_the_two_states_the_guard_holds_for, lib.rs:the_guard_holds_the_overlay_but_never_settings, lib.rs:the_fullscreen_notice_is_said_once_per_session, lib.rs:a_query_that_failed_shows. Setting src-tauri/src/config.rs:221 show_over_fullscreen default false (config.rs:861), UI src/components/settings/General.tsx:673, src/components/settings/pages.test.tsx:554 |
| PA-39 | IMPLEMENTED | scripts/verify-tray.ps1:200-207 (Open and Settings offered with the chord held) and :216-241 (clicks Open, waits for the "overlay shown" log line, fails on "TRAY MENU HAS NO Open ITEM WHILE THE HOTKEY IS HELD"). The superseded 01:1230 ruling is now followed by the T17 "Met, 2026-09-04 (T17)" paragraph at 01:1237. Settings exemption src-tauri/src/lib.rs:507 keeps the tray Settings item live during a game |
| PA-40 | IMPLEMENTED | src-tauri/src/config.rs:the_v1_fixture_migrates_and_round_trips, config.rs:a_file_without_a_schema_key_is_version_one, newer-schema refusal config.rs:651 |
| PA-41 | OUT-OF-SCOPE-BY-SPEC | ACL on ProgramData\Flux\index - Horizon 2 |
| PA-42 | IMPLEMENTED | src-tauri/src/datastore.rs:213 and :234 migrate_icon_cache (copy-then-delete); datastore.rs:the_icon_cache_moves_and_the_old_directory_goes, datastore.rs:an_old_cache_that_cannot_be_removed_is_copied_and_left_alone, datastore.rs:an_existing_new_cache_is_never_overwritten |
| PA-43 | IMPLEMENTED | src-tauri/src/clipboard_store.rs:the_sentinel_is_not_readable_in_the_file, sealing_round_trips, a_corrupt_index_is_kept_aside_and_the_store_still_opens. Snippets exemption is the spec own 2026-09-04 decision at 01:1372 |
| PA-44 | IMPLEMENTED | src-tauri/src/clipboard.rs:an_excluded_source_is_dropped_before_anything_is_enumerated |
| PA-45 | OUT-OF-SCOPE-BY-SPEC | MSI uninstall sequence - Horizon 2 |
| PA-46 | IMPLEMENTED | src-tauri/src/diag.rs:writing_past_the_ceiling_rolls_the_file, diag.rs:no_more_than_five_files_survive; eprintln ban src-tauri/src/netpolicy.rs:652 no_shipping_rust_writes_to_a_console_nobody_has |
| PA-47 | IMPLEMENTED | src-tauri/src/diag.rs:info_level_paths_keep_only_the_extension, diag.rs:debug_level_keeps_the_path_but_never_the_username, diag.rs:the_profile_directory_is_scrubbed_at_every_level |
| PA-48 | DEVIATION-RECORDED | Spec owner ruling 01:1499 narrowing "must not allocate", plus docs/KNOWN-ISSUES.md:368 (a shipped-build backtrace resolves to module+offset because debug = 0 is what PA-62 needs). src-tauri/src/diag.rs:719 debug_panic_worker (#[cfg(debug_assertions)], registered src-tauri/src/lib.rs:1221), diag.rs:1305 a_worker_panic_is_captured_and_the_process_survives |
| PA-49 | DEVIATION-RECORDED | Spec 01:1524 "Implementation note - v1 does not fire a balloon, for AU-5 reason"; docs/KNOWN-ISSUES.md:11. src-tauri/src/diagnostics.rs:three_crashes_are_recreated_and_the_fourth_is_not, diagnostics.rs:giving_up_is_not_a_one_off, diagnostics.rs:a_widget_burning_its_budget_leaves_the_main_window_untouched |
| PA-50 | IMPLEMENTED | src-tauri/src/diagnostics.rs:105 crash_notice + acknowledge_crash; src/components/settings/pages.test.tsx:606 and :616 |
| PA-51 | IMPLEMENTED | src-tauri/src/diagnostics.rs:the_bundle_is_a_valid_zip_holding_only_declared_members, diagnostics.rs:the_redacted_config_carries_only_basenames, diagnostics.rs:every_declared_machine_fact_answers |
| PA-52 | IMPLEMENTED | CI step "No HTTP client on the Windows target" (exits 1 on a hit); src-tauri/src/netpolicy.rs:257 no_source_file_names_a_host_outside_the_allow_list, :297 no_http_client_is_in_the_dependency_tree, :328 no_analytics_package_is_in_the_npm_tree. The pktmon capture is a release-checklist step by the requirement own wording |
| PA-53 | IMPLEMENTED | src-tauri/tauri.conf.json:26 carries the amended policy verbatim; src-tauri/src/netpolicy.rs:407 the_content_security_policy_is_set_and_has_no_script_concession; QL-15 sandbox assertion src/components/QuickLook.test.tsx:157 |
| PA-54 | IMPLEMENTED | CI step "Capability drift (PA-54)": recursive hash of every file under src-tauri/capabilities/ against src-tauri/capabilities.snapshot.json, exit 1 on add/remove without the capabilities-reviewed label and exit 2 on a stale hash even with it. Snapshot re-verified at HEAD: default.json a0f96f8a..., widgets.json 327500c4..., both match. Spec note 01:1667 |
| PA-55 | IMPLEMENTED | src-tauri/tauri.conf.json:30 scope is LOCALDATA/Flux/icons/* and /** alone; src-tauri/src/preview.rs:the_configured_scope_is_the_icon_cache_alone, preview.rs:a_grant_is_issued_once_per_path_and_lasts_the_process. The no-revocation residual is the spec own 2026-09-04 ruling at 01:1725 and docs/KNOWN-ISSUES.md:22 |
| PA-56 | OUT-OF-SCOPE-BY-SPEC | Pipe frame validation / cargo-fuzz over flux-ipc - Horizon 2 |
| PA-57 | OUT-OF-SCOPE-BY-SPEC | flux-indexer.exe process mitigations - Horizon 2 |
| PA-58 | OUT-OF-SCOPE-BY-SPEC | Helper firewall block rule - Horizon 2 |
| PA-59 | OUT-OF-SCOPE-BY-SPEC | Helper returns no file contents - Horizon 2 |
| PA-60 | OUT-OF-SCOPE-BY-SPEC | Code-signing key custody / docs/release/signing.md - Horizon 2 |
| PA-61 | IMPLEMENTED | CI supply-chain job steps "cargo deny", "cargo audit", "npm audit"; cargo build --locked and npm ci; src-tauri/src/netpolicy.rs:569 ci_uses_the_pinned_toolchain, :609 ci_reads_the_node_version_from_nvmrc. SLSA provenance and the new-dependency label are Horizon 2 |
| PA-62 | DEVIATION-RECORDED | Spec implementation note 01:1883; docs/KNOWN-ISSUES.md:324. CI job reproducible, step "Build twice and compare (PA-62)": refuses to run when RUSTFLAGS is set, cargo clean --release -p flux before BOTH builds (ci.yml:848 and :857), two cargo build --release --locked --bin flux, SHA-256 compared, exit 1 on a difference. Settings live with the build: src-tauri/.cargo/config.toml -Clink-arg=/Brepro and src-tauri/Cargo.toml debug = 0. Deviations: SOURCE_DATE_EPOCH and --remap-path-prefix deliberately gone; only flux.exe is compared |

---

# Third-pass coverage — 02 Search & Indexing (SI-1 … SI-95)

Branch `feat/production-h1`, HEAD `78d646a`. Read-only audit: no bench, promote or fixture
command was run. The only executions were `npx vitest run src/lib/perf/report.test.ts`
(27 passed) and two read-only invocations of `scripts/perf-gate.mjs`.

Totals: **55 IMPLEMENTED · 12 DEVIATION-RECORDED · 0 MISSING · 28 OUT-OF-SCOPE-BY-SPEC**.

| SI-n | STATUS | evidence |
| --- | --- | --- |
| SI-1 | IMPLEMENTED | src/lib/kinds.ts:10 ResultKind (9 kinds, one pool); src/lib/buildResults.test.ts:"a setting and an app compete on score alone (SI-1)" |
| SI-2 | IMPLEMENTED | src/lib/kinds.ts:29 KEY_PREFIX/keyFor/commandKey; src/lib/kinds.test.ts:"gives every kind a namespace no other kind uses", :"cannot let two key builders collide on the same id" |
| SI-3 | IMPLEMENTED | src-tauri/src/usage.rs:41 KNOWN_PREFIXES; usage.rs:319 known_prefixes_match_the_frontend; usage.rs:359 known_prefixes_and_web_are_left_alone |
| SI-4 | IMPLEMENTED | src/lib/sources/types.ts ResultSource; src/lib/buildResults.ts:435 buildResults(sources); buildResults.test.ts:"hands the signal to every source it asks", :"tells each source the candidate limit". Spec 02:117-124 (amended 2026-09-04) says warm() and deadlineMs are honoured; both have callers, buildResults.ts:418 warmSources and :395 withDeadline |
| SI-5 | DEVIATION-RECORDED | docs/superpowers/specs/production/02-search-and-indexing.md:137 - "app_key is resolved on the frontend (amended 2026-09-04)". Built: src-tauri/src/windows_list.rs:53 z_order, :74 aumid; src/lib/sources/windows.ts appLookup/resolveAppKey; windows.test.ts:"joins a win32 window to its shortcut and a packaged one to its aumid" |
| SI-6 | IMPLEMENTED | src-tauri/src/window_store.rs COALESCE_MS=100 and the SetWinEventHook range table; a_burst_of_marks_coalesces_into_one_emission, a_name_change_emits_and_an_identical_re_read_does_not, a_foreground_event_moves_a_window_to_z_order_zero; src/lib/sources/windows.ts load() returns the pre-warmed array |
| SI-7 | IMPLEMENTED | src/lib/sources/windows.ts windowKey; src/lib/buildResults.ts:108 usageKeyOf; windows.test.ts:"records a launch under the app key, never under the window key" |
| SI-8 | IMPLEMENTED | src/lib/sources/windows.ts displayTitle/badges; windows.test.ts:"strips a trailing app-name suffix the subtitle already carries", :"names the monitor only when there is more than one" |
| SI-9 | IMPLEMENTED | src/lib/sources/windows.ts primary via switchToWindow (WS-5); src-tauri/src/window_focus.rs:561 a_minimized_window_is_restored_first; src/components/SearchBar.tsx ArrowRight/Left expand and Space to Quick Look. Ctrl+Enter placement is WS-29 / Horizon 2 |
| SI-10 | IMPLEMENTED | src/lib/sources/windows.ts:28 WINDOW_INHERIT=0.85 and windowMruBonus; buildResults.ts rowBoost; windows.test.ts:"inherits the owning app history at 0.85 and adds the z-order bonus", :"records nothing at all for a window with no app to record under" |
| SI-11 | IMPLEMENTED | src-tauri/src/settings_index.rs:95 row(); src/lib/sources/settings.test.ts:101 "carries a title, a subtitle and a drawn glyph for every row (SI-11)"; settings_index.rs:983 every_shipped_entry_has_a_title_a_glyph_and_a_breadcrumb; :936 every_glyph_is_one_the_frontend_can_draw |
| SI-12 | IMPLEMENTED | src/lib/sources/recents.ts:49 alternates and :67 fileAlternates - Shift+Enter open-with, Ctrl+Enter reveal, via src/lib/sources/shell.ts:48 revealInExplorer and :51 openWith; Ctrl+C copy-path in src/components/SearchBar.tsx via src/lib/resultName.ts canonicalText. Tests src/lib/sources/alternates.test.ts:70 "KB-8 / SI-12: a file row", :71, :82, :118. The recents-plus-index dedup acceptance is unreachable in Horizon 1 |
| SI-13 | IMPLEMENTED | src/lib/sources/index.ts:122 on(kind) omits a disabled source; src/lib/sources/switches.test.ts:35 "leaves a disabled source out of the array entirely (SI-13)" |
| SI-14 | IMPLEMENTED | src/lib/sources/clips.ts row spec; src-tauri/src/clipboard_store.rs content_hash and dedup; clipboard_store.rs copying_the_same_string_five_times_is_one_row; src/lib/sources/clips.test.ts |
| SI-15 | IMPLEMENTED | src/lib/sources/clips.ts:35 CLIP_MIN_QUERY=3 with minQueryLength and the floor; clips.test.ts:"returns nothing below the three-character floor, and everything above it", :"lists the history by recency with pinned above it when nothing is typed"; SearchBar.tsx keep-typing hint |
| SI-16 | DEVIATION-RECORDED | 02-search-and-indexing.md:219 - "Implementation note (2026-09-04, accepted deviation): a full trigger match reaches SI-70's collapse through a row-declared exact?: string[] on ResultRowSpec". Built: src/lib/sources/types.ts exact; buildResults.ts:322 matchesExactly; snippets.test.ts:"matches on name and trigger, both at full weight"; ranking.fixture.test.ts golden sig |
| SI-17 | DEVIATION-RECORDED | 02-search-and-indexing.md:238 - "Implementation note (2026-09-04, accepted deviation): Shift+Enter - edit in Flux Settings - is absent rather than stubbed ... The trigger is shown in the row's subtitle after the body preview rather than in a monospace badge". Built: src/lib/sources/snippets.ts; snippets.test.ts:"has no Shift+Enter verb until the editor exists", :"subtitles with the first line of the body and the trigger" |
| SI-18 | IMPLEMENTED | src/lib/sources/actions.ts createActionSource; actions.test.ts:"keys every row in the shared act: namespace, on ids rather than names", :"names output and input endpoints as imperative sentences", :"offers no toggle alternates, per SI-18"; ranking.fixture.test.ts golden headphones. Displays and Power providers are unbuilt; the stated acceptance covers audio only |
| SI-19 | DEVIATION-RECORDED | 02-search-and-indexing.md:260 - "Implementation note, 2026-09-04, T13 final review ... ACTION_CACHE_MS is a 30-second backstop for a showing left open". Built: src/lib/sources/actions.ts:168 ACTION_CACHE_MS, :240 warmActions (module-level snapshot), :270 warm, :287 load serves the snapshot without awaiting; actions.test.ts:351 "answers a cold keystroke with nothing and never awaits the bridge", :388 "populates the cache from warm, and the keystrokes after it cost nothing" |
| SI-20 | IMPLEMENTED | src/lib/buildResults.ts:245 SWITCH_MARGIN=6, :274 suppressLaunchable; windows.test.ts:"returns one Chrome row, of kind window, when Chrome is open"; ranking.fixture.test.ts goldens chrome and notepad (running) |
| SI-21 | IMPLEMENTED | src/lib/buildResults.ts per-app filter; windows.test.ts:"leaves an app with no open window at its ordinary rank"; ranking.fixture.test.ts:302 golden notepad (not running) to app |
| SI-22 | IMPLEMENTED | src/lib/sources/windows.ts appNameFor falls back to exe_name and resolveAppKey returns null; windows.test.ts:"stands on its own executable when the app is not in the index" |
| SI-23 | IMPLEMENTED | src/lib/sources/windows.ts:46 FIELD_WEIGHTS=[1,0.95,0.85]; src/lib/scorePool.ts bestFieldScore (max, never a sum); buildResults.test.ts:"takes the best field rather than the first", :"scales a field by its weight" |
| SI-24 | IMPLEMENTED | src/lib/sources/windows.ts matches w.exe_name and never w.exe; src-tauri/src/windows_list.rs:1131 exe_base_name_drops_the_directory_and_the_extension; windows.test.ts:"never matches a window on a directory in its exe path" |
| SI-25 | DEVIATION-RECORDED | 02-search-and-indexing.md:306 - the source-level refine(scored) hook and "Recorded rather than fixed: 50 matching windows of a single app is not a desktop anyone has ... (Recorded 2026-09-04.)". Built: src/lib/sources/windows.ts collapseWindowGroups; sources/types.ts refine; windows.test.ts:"collapses three windows to the frontmost, subtitled with the count", :"expands in place, in z-order, once the group is opened" |
| SI-26 | IMPLEMENTED | src/lib/sources/windows.ts:39 TITLE_PROMOTE_MARGIN=8, promotion measured on leadFieldScore; windows.test.ts:"promotes a title-distinct window alongside the collapsed row", :"measures the margin against the head title, not against its row score"; ranking.fixture.test.ts golden gmail |
| SI-27 | IMPLEMENTED | src/lib/sources/windows.ts:45 MAX_PROMOTED_WINDOWS=3 and groupKeyFor (app key, falling back to lowercased exe, never pid); windows.test.ts:"promotes at most three windows of one app", :"keeps two different apps in two different groups" |
| SI-28 | IMPLEMENTED | src/lib/sources/windows.ts newInstance; windows.test.ts:"offers Shift+Enter as a new instance of the owning app, and no Ctrl+Enter", :"re-runs the executable when the owning app is not in the index", :"omits the modifier entirely when there is nothing to launch"; alternates.test.ts:47 |
| SI-29 | IMPLEMENTED | src/components/RowActions.tsx builds the menu from row.alternates and shows each verb's chord; src/lib/sources/windows.ts supplies the labelled "Launch a new Chrome window" entry; alternates.test.ts labels every verb |
| SI-30 | IMPLEMENTED | src/lib/sources/windows.ts Minimized badge; windows.test.ts:"badges minimized, elevated and another desktop"; src-tauri/src/window_focus.rs:561 a_minimized_window_is_restored_first (SW_RESTORE) |
| SI-31 | IMPLEMENTED | src-tauri/src/windows_list.rs keep_window; windows_list.rs:998 cloaked_on_this_desktop_is_a_ghost_and_on_another_is_a_window; :983 drops_the_denylisted_shell_classes |
| SI-32 | IMPLEMENTED | src/lib/sources/windows.ts monitor badge only when monitors are more than one, plus Off-screen; windows.test.ts:"labels a window the backend says intersects no monitor"; src-tauri/src/windows_list.rs:1094 off_screen_is_an_intersection_with_the_real_monitor_set |
| SI-33 | DEVIATION-RECORDED | 02-search-and-indexing.md:345 - "Superseded in part by WS-11 (owner: section 03), amended 2026-09-04 ... MoveWindowToDesktop remains unused. See RECONCILIATION.md section 1, row 42." Built: src-tauri/src/windows_list.rs:332 virtual_desktop_manager, :338 on_current_desktop, :345 desktop_id - documented reads only; windows.ts "Another desktop" badge. The amended acceptance's dependency-graph test still does not exist: a tree-wide grep for IVirtualDesktop hits only src-tauri/src/windows_list.rs and src/lib/commands.ts, and no test or ci.yml step asserts the absence of IVirtualDesktopManagerInternal |
| SI-34 | IMPLEMENTED | src-tauri/src/windows_list.rs restricted path; :1034 the_filter_does_not_depend_on_a_readable_exe; windows.test.ts Elevated badge; src-tauri/src/window_focus.rs:606 an_elevated_window_is_refused_after_step_four. The signed-uiAccess half is Horizon 2 by the spec's own text |
| SI-35 | IMPLEMENTED | src-tauri/src/catalogue.rs:430 accepts_every_documented_invocation_shape; :496 rejects_unknown_type_group_and_predicate |
| SI-36 | IMPLEMENTED | src-tauri/resources/settings-index.toml plus documented-ms-settings.txt; src-tauri/src/settings_index.rs:883 every_documented_ms_settings_uri_is_in_the_catalogue; :917 the_shipped_catalogue_meets_its_coverage_minimums |
| SI-37 | IMPLEMENTED | src-tauri/resources/settings-index.json (schema 1); src-tauri/src/catalogue.rs:566 compile_fills_the_defaults_in; :595 compile_refuses_an_unknown_schema_and_an_unknown_field |
| SI-38 | IMPLEMENTED | src/lib/fuzzy.ts:201 wordAnchoredMatcher; src/lib/scorePool.ts mode selection; src/lib/sources/settings.ts weights 1.0/0.7; fuzzy.test.ts:"word-anchored matching (SI-38)"; settings.test.ts:"matches the title and aliases at full weight and keywords at 0.7"; ranking.fixture.test.ts:506 the four anchors against the shipped pool, :516 "keeps the settings rows the catalogue is there for" |
| SI-39 | DEVIATION-RECORDED | 02-search-and-indexing.md:432 - "As built: one file, src-tauri/resources/settings-index.toml, compiled to src-tauri/resources/settings-index.json by src-tauri/build.rs", replacing the directory-per-group and scripts/build-settings-index.ts. Drift guard: .github/workflows/ci.yml step "Settings catalogue drift"; local compile check settings_index.rs:870 the_toml_compiles_to_what_the_loader_reads |
| SI-40 | IMPLEMENTED | src-tauri/src/settings_index.rs:821 a_schema_it_does_not_know_loads_nothing; :828 a_user_overlay_replaces_by_id_and_appends_new_ones; :841 a_bad_overlay_entry_is_dropped_and_the_rest_still_load |
| SI-41 | IMPLEMENTED | src-tauri/src/settings_index.rs:730 build_gating_is_a_half_open_range; :755 a_predicate_hides_an_entry_until_the_hardware_is_there; :790 a_missing_cpl_removes_its_entry_and_nothing_else; catalogue.rs:496 an unknown predicate fails the build |
| SI-42 | IMPLEMENTED | src-tauri/src/settings_index.rs:1011 filtering_the_shipped_catalogue_by_build_moves_the_count (19045 excludes Windows-11-only entries, 26100 carries the 24H2 additions) |
| SI-43 | IMPLEMENTED | src-tauri/src/settings_index.rs:1127 a_control_exe_that_will_not_start_retires_the_entry; :1153 a_non_zero_exit_within_the_watch_window_also_retires_the_entry; :1203 an_ms_settings_failure_is_reported_but_never_retires_the_page; :1230 a_retired_entry_is_dropped_from_the_offered_catalogue |
| SI-44 | IMPLEMENTED | src-tauri/src/settings_index.rs:659 open_setting; catalogue.rs:448 rejects_shell_metacharacters_in_every_type; :463 rejects_malformed_cpl_names_and_tabs; settings_index.rs:1071 open_refuses_an_entry_that_failed_validation_before_touching_the_shell; settings.test.ts:"launches by id, never by invocation string (SI-44)" |
| SI-45 | OUT-OF-SCOPE-BY-SPEC | Section 4 file index, elevated helper - Horizon 2 (00-overview; 05 section 9.1). Placeholder at src/lib/sources/index.ts "T5 fileIndexSource" |
| SI-46 | OUT-OF-SCOPE-BY-SPEC | Section 4.1 index-build exclusions - Horizon 2 file index |
| SI-47 | OUT-OF-SCOPE-BY-SPEC | Section 4.1 excluded entries are not stored - Horizon 2 file index |
| SI-48 | OUT-OF-SCOPE-BY-SPEC | Section 4.2 initial MFT build - Horizon 2 elevated helper |
| SI-49 | OUT-OF-SCOPE-BY-SPEC | Section 4.2 USN change-journal tail - Horizon 2 elevated helper |
| SI-50 | OUT-OF-SCOPE-BY-SPEC | Section 4.2 index memory and latency budgets - Horizon 2. Its two fields are measuredBy "verify-release" at src/lib/perf/report.ts:188,197 and scripts/perf-gate.mjs reports them unmeasured rather than passed |
| SI-51 | OUT-OF-SCOPE-BY-SPEC | Section 4.2 persisted memory-mapped index at startup - Horizon 2 |
| SI-52 | OUT-OF-SCOPE-BY-SPEC | Section 4.3 fxi on-disk format - Horizon 2 |
| SI-53 | OUT-OF-SCOPE-BY-SPEC | Section 4.3 query_files helper IPC - Horizon 2 |
| SI-54 | OUT-OF-SCOPE-BY-SPEC | Section 4.4 query grammar - Horizon 2; src/lib/query.ts and parseQuery do not exist |
| SI-55 | OUT-OF-SCOPE-BY-SPEC | Section 4.4 filter tokens - Horizon 2. buildResults carries the fileFilter flag but nothing parses tokens; ranking.fixture.test.ts:323 keeps the ext:pdf invoice golden pending |
| SI-56 | OUT-OF-SCOPE-BY-SPEC | Section 4.4 an unrecognised word: token matched literally - Horizon 2 |
| SI-57 | OUT-OF-SCOPE-BY-SPEC | Section 4.4 src/lib/query.ts and ParsedQuery to every source - Horizon 2; the module is absent |
| SI-58 | OUT-OF-SCOPE-BY-SPEC | Section 4.5 Windows Search fallback when the helper is unavailable - Horizon 2 |
| SI-59 | OUT-OF-SCOPE-BY-SPEC | Section 4.5 Everything IPC accelerator - Horizon 2 |
| SI-60 | OUT-OF-SCOPE-BY-SPEC | Section 5.1 Windows Search content search over SystemIndex - Horizon 2 |
| SI-61 | OUT-OF-SCOPE-BY-SPEC | Section 5.1 CONTENT_MIN_QUERY and the 300 ms deadline - Horizon 2 |
| SI-62 | OUT-OF-SCOPE-BY-SPEC | Section 5.1 Content / Windows Search badge and the coverage hint row - Horizon 2 |
| SI-63 | OUT-OF-SCOPE-BY-SPEC | Section 5.1 Windows Search as the file-name fallback - Horizon 2 |
| SI-64 | OUT-OF-SCOPE-BY-SPEC | Section 5.2 ContentSearchProvider trait - the spec marks it "later phase, interface only" |
| SI-65 | IMPLEMENTED | src/lib/buildResults.ts rank() = score + rowBoost + kindPrior; src/lib/frecency.ts:42 BOOST_CAP=14; buildResults.test.ts:"orders by match + boost + kindPrior and by nothing else", :"names the three terms for each row, so the sum is inspectable" |
| SI-66 | IMPLEMENTED | src/lib/kinds.ts:155 KIND_PRIOR (window +2, semantic -Infinity, everything else 0); kinds.test.ts:"has exactly two non-zero arms"; buildResults.test.ts:"lets an open window beat an equally-matching app", :"is small enough that a materially better match still wins" |
| SI-67 | IMPLEMENTED | src/lib/kinds.ts KIND_TIEBREAK; kinds.test.ts:"orders window, app, setting, action, tool, snippet, file"; buildResults.test.ts:"orders a genuine tie by kind and ignores input order" |
| SI-68 | IMPLEMENTED | src/lib/kinds.ts:178 MAX_PER_KIND = file 3; src/lib/buildResults.ts:294 applyQuota; buildResults.test.ts cap, lift on a file filter, lift when only files matched, apps uncapped; ranking.fixture.test.ts golden report |
| SI-69 | IMPLEMENTED | src/lib/buildResults.ts LIMITS.total=8 and :507 source.load(signal, POOL_CANDIDATES); src/lib/scorePool.ts POOL_CANDIDATES=50; buildResults.test.ts:"tells each source the candidate limit, and still renders eight" |
| SI-70 | IMPLEMENTED | src/lib/buildResults.ts:311 collapseExact and the collapsedOf footer count; SearchBar.tsx expanded-query state, footer and arrow key; buildResults.test.ts collapse rows; SearchBar.test.tsx:"the collapsed row and its footer (SI-70)"; ranking.fixture.test.ts golden teams |
| SI-71 | IMPLEMENTED | src/lib/buildResults.ts refuses to collapse unless exactly one row matches; buildResults.test.ts:"does not collapse when two rows claim the same exact string", :"does not collapse when two candidates share the exact name", :"expands to the ordinary list once the right arrow has been pressed" |
| SI-72 | IMPLEMENTED | src/lib/resultList.ts epoch guard; resultList.test.ts:"discards rows stamped with a superseded epoch without rendering them"; src/lib/buildResults.ts:433 QueryAborted; buildResults.test.ts:"refuses to answer once the epoch has been superseded" |
| SI-73 | IMPLEMENTED | src/lib/resultList.ts fluid/frozen model; resultList.test.ts:"re-sorts while fluid - a late source with the user idle", :"appends once the settle has frozen it, with no key pressed", :"commits each batch as it is painted, so the next one goes below it" |
| SI-74 | IMPLEMENTED | src/lib/resultList.ts:28 SETTLE_MS=250 and the freeze; SearchBar.tsx settle timers and commitment on a selection move; resultList.test.ts:"treats a pointer hover as a commitment"; SearchBar.test.tsx:"the settle, on a fake clock (SI-91, SI-74)", :"Tab and the right arrow are commitments" |
| SI-75 | IMPLEMENTED | src/lib/resultList.ts:178 markStale; buildResults.ts stale flag; resultList.test.ts:"dims a vanished row and moves nothing"; SearchBar.test.tsx:"stale rows in the rendered list (SI-75)" |
| SI-76 | IMPLEMENTED | src/lib/buildResults.ts signal plus abort throw; sources/settings.ts and sources/actions.ts honour it; buildResults.test.ts:"scores exactly one epoch when eight keystrokes arrive in a row", :"hands the signal to every source it asks", :"does not log a source that rejected only because its epoch was superseded" |
| SI-77 | OUT-OF-SCOPE-BY-SPEC | Section 7 semantic search - the heading is "Horizon 3, and 1.1 at the earliest" (RL-7) |
| SI-78 | OUT-OF-SCOPE-BY-SPEC | Section 7 no Phi Silica or Windows AI APIs - Horizon 3 |
| SI-79 | OUT-OF-SCOPE-BY-SPEC | Section 7 semantic model budgets - Horizon 3 |
| SI-80 | OUT-OF-SCOPE-BY-SPEC | Section 7 what is embedded - Horizon 3 |
| SI-81 | OUT-OF-SCOPE-BY-SPEC | Section 7 semantic.sqlite vector storage - Horizon 3 |
| SI-82 | OUT-OF-SCOPE-BY-SPEC | Section 7 semantic labelling and ranking - Horizon 3. The negative-infinity prior is pre-wired at src/lib/kinds.ts:155 KIND_PRIOR but the kind ships no source |
| SI-83 | OUT-OF-SCOPE-BY-SPEC | Section 7 phase gate, disabled by default - Horizon 3 |
| SI-84 | DEVIATION-RECORDED | 02-search-and-indexing.md:796-838 - "Owner ruling, 2026-09-04, T15 review", point 3: "A per-source sample is thread occupancy, not wall clock from the keystroke." Built: src/lib/perf/sources.ts:34 SOURCE_BUDGET_MS, :63 SYNC_SOURCE_BUDGET_MS, :66 sourceBudgetMs; the deadline is enforced, not merely declared - src/lib/buildResults.ts:395 withDeadline and :547; buildResults.test.ts:1060 "paints without a source that missed its deadline (SI-84)", :1075 "waits for a source that answers inside its deadline", :1086 "waits for a source that declares no deadline at all". CI: .github/workflows/ci.yml step "Frontend benchmarks (PA-27, SI-84, SI-85)"; src/lib/perf/sources.bench.test.ts:150 "per-source budgets (SI-84, SI-85, SI-95)" asserts each measured p99 is at or under SOURCE_BUDGET_MS for its kind; scripts/perf-gate.mjs sourcesOwed and the empty-row check fail closed when the bench is skipped |
| SI-85 | DEVIATION-RECORDED | 02-search-and-indexing.md:782 "Implementation note, 2026-09-04, T15 - what a per-source sample is" and :796 the owner ruling. Built: src/lib/perf/sources.ts:24 SYNC_BUDGET_MS=16, recordSyncTotal, syncTotalReport; src/lib/perf/sources.bench.test.ts:197 "the synchronous sources together fit one frame (SI-85)" over the SI-89 corpus; src/lib/perf/report.ts:108 field sync_sources_p99 with budget SYNC_BUDGET_MS and requirement SI-85; perf-report.json sync_sources_p99 = 3.3726 ms over 500 samples; scripts/perf-gate.mjs fails on a breach and on an absent field when vitest-bench is named |
| SI-86 | IMPLEMENTED | Acceptance is "covered by the test in SI-76": src/lib/buildResults.test.ts:"scores exactly one epoch when eight keystrokes arrive in a row" and :"hands the signal to every source it asks" |
| SI-87 | DEVIATION-RECORDED | 02-search-and-indexing.md:843 - "Amended 2026-09-05, T13 review. This requirement said at tray start ... a warm on show takes them while the overlay is drawing, the same gap SI-19 already claims for enumeration." Built: src/lib/RefreshProvider.tsx:166 warmSources(defaultSources(WARM_DEPS)) on the showing announcement; src/lib/buildResults.ts:418 warmSources; src/lib/sources/actions.ts:270 warm; acceptance test src/lib/warmOnShow.test.tsx:130 "takes the round trips on the showing, and answers the first keystroke without a hint"; buildResults.test.ts:1097 "warms every source that declares one, and survives one that throws". The readiness-target table has no test or CI step behind it; it carries no acceptance clause of its own |
| SI-88 | IMPLEMENTED | src/lib/perf/sources.ts:103 recordSourceLatency (one 500-entry ring per ResultKind), :120 sourceReport; the pool records around each load at src/lib/buildResults.ts:544; rendered per source in src/components/settings/Diagnostics.tsx; src/lib/perf/sources.test.ts:69 "the numbers move with the samples", :84 "keeps one ring per kind, at the shared 500-entry capacity", :134 "the pool records around each load (SI-88)" |
| SI-89 | IMPLEMENTED | All six fixtures present under src/lib/__fixtures__/: apps.json, usage.json, windows.json, files.json, clips.json, plus the shipped catalogue via SETTINGS_FIXTURE_PATH; src/lib/__fixtures__/fixtures.test.ts:29 "SI-89 fixtures" with :32, :42, :50, :63. The four pinned anchors at ranking.fixture.test.ts:56-70. CI drift gate .github/workflows/ci.yml:57 step "Perf fixtures are deterministic (SI-89)" |
| SI-90 | IMPLEMENTED | src/lib/ranking.fixture.test.ts:223 GOLDEN encodes all fifteen spec rows (:302 notepad not running, :309 notepad running, :317 change account type, :323 ext:pdf invoice, :329 clipboard-mode a); the coverage assertion at :452 counts only non-pending rows; :485 "encodes every row of SI-90's table". Caveat: two rows are it.todo and assert nothing - ext:pdf invoice (blocked on SI-55, Horizon 2) and clipboard-mode a, which is asserted instead in src/lib/sources/clips.test.ts |
| SI-91 | IMPLEMENTED | src/lib/resultList.test.ts fluid re-sort, late append and stale dim; src/components/SearchBar.test.tsx:"the settle, on a fake clock"; src/lib/buildResults.test.ts eight keystrokes, one epoch. vi.useFakeTimers throughout; run by the CI "Frontend tests" step |
| SI-92 | OUT-OF-SCOPE-BY-SPEC | Synthetic NTFS volume / VHDX index-correctness job - it tests the Horizon-2 file index |
| SI-93 | IMPLEMENTED | src-tauri/src/settings_index.rs:1041 every_shipped_invoke_survives_its_own_validation; catalogue.rs:539 rejects_duplicate_ids_and_cross_group_aliases; settings_index.rs:1011 build-gated counts at pinned builds; :1253 every_cpl_file_entry_exits_zero_on_this_machine is the ignored live applet test this row itself requires to be ignored |
| SI-94 | DEVIATION-RECORDED | New note since the second pass, added in b29248b - 02-search-and-indexing.md:925: "Implementation note, 2026-09-04 (T18) - the live row asserts identity_key, not app_key. SI-94's text says two windows of one process produce two entries with distinct HWNDs and the same app_key; the integration row two_windows_of_one_process_are_two_entries_with_one_identity in src-tauri/src/windows_list.rs asserts identity_key. It is the same field under the name section 03 gave it (WS-41) ... There is no app_key on WindowInfo to assert. The requirement's meaning is unchanged and no second field was added; only the name is 03's." Built: src-tauri/src/windows_list.rs:1034 the_filter_does_not_depend_on_a_readable_exe, :1370 an_elevated_window_is_kept_and_marked_rather_than_dropped, :1225 two_windows_of_one_process_are_two_entries_with_one_identity (assert_ne on the two HWNDs, assert_eq on pid and identity_key), run by the CI step "WS-58 integration rows"; :1139 lists_the_real_desktop stays ignored as the row requires and asserts z_order strictly increasing at :1167-1174 |
| SI-95 | DEVIATION-RECORDED | 02-search-and-indexing.md:930-934, "Implementation note, 2026-09-04 (T18) - how the regression baseline is taken." Mechanism verified end to end. src/lib/perf/report.ts:367 REGRESSION_FACTOR=2, :379 REGRESSION_FLOOR_MS=0.5, :381 rose() (a baseline at or below zero is never a regression; a ms baseline under the floor is exempt; byte fields skip the floor), :408 regressions(). It is called by the gate, not merely exported: scripts/perf-gate.mjs:116 regressions(report, baseline) and :166 rose.length greater than zero exits 1; scripts/perf-promote.mjs:40 runs the same comparison against the tracked report it is about to overwrite and exits 1. CI is not circular: .github/workflows/ci.yml step "Keep the promoted report as the regression baseline (SI-95)" (cp perf-report.json perf-baseline.json) runs BEFORE the step "Promote this run's measurements (QA-2, QA-40)", and the step "Fail on a budget breach, a regression or an absent measurement (SI-95, RL-1)" passes --baseline perf-baseline.json. Self-compare guard at perf-gate.mjs:98 by resolved path. Tests, all passing (27/27 in src/lib/perf/report.test.ts): :164 "a field or a source that doubled against the baseline fails (SI-95)" (asserts two findings, one field and one source, and that the message names the factor), :195 "a doubling below the noise floor is not a regression (SI-95)", :237 "a byte field with a zero baseline is not a regression (SI-95)", :252 "a field the baseline does not carry is not a regression (SI-95)". Verified live and read-only: perf-gate.mjs --baseline nope.json prints "the SI-95 regression check did not run" and exits 1; the flagless run prints "no regression baseline: perf-report.json is both the candidate and the baseline" and exits 0. Why not IMPLEMENTED: the acceptance says "in any source", and the 0.5 ms floor makes that untrue of most of them - against the committed perf-report.json only app (0.868 ms) and clip (1.490 ms) sit above the floor, while setting 0.471, snippet 0.396, window 0.357, action 0.069 and tool 0.0097 could each double and still pass. The narrowing is recorded in the spec ("A rise is only counted where the baseline value is above a noise floor of 0.5 ms ... The floor sits above every source's observed run-to-run spread and far below every ceiling. Byte fields have no floor."), which is what makes this DEVIATION-RECORDED rather than MISSING |

## Notes carried out of the audit

- perf-report.json at HEAD is stamped "runner": "local", so the first CI perf run compares
  GitHub-runner numbers against developer-machine numbers. Not a spec breach - RL-1 already
  forbids publishing a local number - but the first CI baseline is noisy.
- The byte-field exemption from the noise floor is observable only through the zero-baseline
  case, which is the test that exists; no real byte field can sit under 0.5.
- The frontend bench is describe.skipIf(!BENCH) (sources.bench.test.ts:150,
  keystroke.bench.test.ts:134) with no FLUX_BENCH_REQUIRED equivalent; the gate's owed,
  sourcesOwed and empty-row checks are what keep the perf job fail-closed.
- SI-33's amended acceptance (a dependency-graph test refusing IVirtualDesktopManagerInternal)
  is still unwritten; unchanged from both prior passes.

---

# Third-pass coverage — Section 03 (WS-1…WS-60)

Branch `feat/production-h1` @ 78d646a. Read-only audit.

| Id | Status | Evidence |
| --- | --- | --- |
| WS-1 | IMPLEMENTED | `src-tauri/src/windows_list.rs:WindowInfo` / `list_windows` with the `get_active_apps` deprecated alias; `src-tauri/src/windows_list.rs:the_row_serializes_flat_rather_than_nested` (:845) |
| WS-2 | IMPLEMENTED | `src-tauri/src/window_store.rs:two_reads_with_no_activity_return_identical_timestamps` (:937); z_order derived at snapshot time in `window_store.rs:stamp_from_store` |
| WS-3 | IMPLEMENTED | `src/lib/sources/windows.ts:windowSource` primary + `newInstance`; `src/lib/sources/windows.test.ts:"offers Shift+Enter as a new instance of the owning app, and no Ctrl+Enter"` |
| WS-4 | IMPLEMENTED | `src-tauri/src/window_focus.rs:Live::activation_target` (:247) — GA_ROOTOWNER then GetLastActivePopup |
| WS-5 | IMPLEMENTED | `src-tauri/src/window_focus.rs:switch` steps 1-7; `src-tauri/src/window_focus.rs:the_chain_walks_attach_then_switch_then_minimize_restore` (:574) |
| WS-6 | IMPLEMENTED | `src-tauri/src/window_focus.rs:SWITCH_BUDGET_MS` (:49 = 450) checked at :139/:149/:159/:173/:179/:191; `src-tauri/src/window_focus.rs:verification_polls_rather_than_looking_once` (:832), `src-tauri/src/window_focus.rs:the_ceiling_is_checked_before_step_sevens_verification` (:668) |
| WS-7 | IMPLEMENTED | `src/components/ActiveApps.tsx:63` and `src/components/LiveWindows.tsx:274` — `hide()` after the awaited switch |
| WS-8 | IMPLEMENTED | `src-tauri/src/window_focus.rs:SwitchOutcome` (:22) with `TimedOut`; `src-tauri/src/window_focus.rs:an_elevated_window_is_refused_after_step_four` (:606) |
| WS-9 | IMPLEMENTED | `src-tauri/src/window_focus.rs:an_elevated_window_that_verifies_is_focused_not_refused` (:623); the uiAccess half is Horizon 2 by the wording of the requirement itself |
| WS-10 | IMPLEMENTED | `src-tauri/src/windows_list.rs:the_filter_does_not_depend_on_a_readable_exe`; integration row `src-tauri/src/windows_list.rs:an_elevated_window_is_kept_and_marked_rather_than_dropped` (vacuous on a hosted runner — CI emits `::warning::SI-94`) |
| WS-11 | IMPLEMENTED | `src-tauri/src/windows_list.rs:virtual_desktop_manager` / `on_current_desktop` / `desktop_id`; "Another desktop" badge in `src/lib/sources/windows.ts` |
| WS-12 | IMPLEMENTED | `src-tauri/src/windows_list.rs:keep_window` (:194 ff.); `src-tauri/src/windows_list.rs:cloaked_on_this_desktop_is_a_ghost_and_on_another_is_a_window` (:998) |
| WS-13 | IMPLEMENTED | `src-tauri/src/window_focus.rs:a_stale_handle_is_re_resolved_once_by_identity` (:704); integration rows `src-tauri/src/window_focus.rs:a_handle_killed_between_list_and_focus_reports_the_window_as_gone` and `src-tauri/src/window_focus.rs:a_window_recreated_with_the_same_identity_is_re_resolved_silently` |
| WS-14 | IMPLEMENTED | `src-tauri/src/windows_list.rs:drops_owned_satellite_windows_unless_they_ask_for_alt_tab` (:936); integration `src-tauri/src/windows_list.rs:an_owned_window_that_asks_for_the_taskbar_is_kept` |
| WS-15 | IMPLEMENTED | `src-tauri/src/windows_list.rs:MIN_WINDOW_PX` (:212); `src-tauri/src/windows_list.rs:drops_zero_and_near_zero_size_windows` (:955) |
| WS-16 | IMPLEMENTED | `src-tauri/src/windows_list.rs:CLASS_DENYLIST` (:157); `src-tauri/src/windows_list.rs:drops_the_denylisted_shell_classes` (:983) |
| WS-17 | IMPLEMENTED | `src-tauri/src/windows_list.rs:uwp_content_pid` (:415) + `window_aumid`; `src-tauri/src/windows_list.rs:a_suspended_uwp_frame_falls_back_to_the_store_then_the_aumid` (:1063) |
| WS-18 | IMPLEMENTED | Flat model in `src-tauri/src/windows_list.rs:active_windows`; integration `src-tauri/src/windows_list.rs:two_windows_of_one_process_are_two_entries_with_one_identity` |
| WS-19 | IMPLEMENTED | `src-tauri/src/windows_list.rs:drops_our_own_overlay_and_pidless_windows` (:921) |
| WS-20 | IMPLEMENTED | Ordering plus its comments in `src-tauri/src/windows_list.rs:window_facts`; `src-tauri/src/perf/bench.rs:flux_bench` asserts `enum_p99 < ENUMERATION_BUDGET_MS` (bench.rs:360, :419), CI step "Rust benchmark (WS-20, WS-59, PA-29)". Caveat unchanged from pass 2: `src-tauri/src/perf/bench.rs:enumeration_samples` excludes EnumWindows/GetWindowTextW/the cloak query, recorded in code only |
| WS-21 | IMPLEMENTED | `src-tauri/src/window_store.rs:start` / `spawn_hook_thread` / `apply_event`; `src-tauri/src/window_store.rs:the_store_keeps_order_and_answers_in_z_order` (:983) |
| WS-22 | IMPLEMENTED | `src-tauri/src/window_store.rs:five_seconds_of_dragging_stays_under_the_budget` (:898) and `src-tauri/src/window_store.rs:measures_what_a_five_second_drag_costs` (:1069, `#[ignore]`, reason recorded at spec 03:436-444) |
| WS-23 | IMPLEMENTED | `src-tauri/src/window_store.rs:hook_loss_is_recovered_by_the_sweep_within_six_seconds` (:1156, real body, env-gated); cadence unit test `src-tauri/src/window_store.rs:the_sweep_cadence_follows_the_overlay` (:1416) |
| WS-24 | IMPLEMENTED | `src-tauri/src/thumbs.rs:no_capture_session_outlives_a_walk_of_the_ladder` (:1442), `src-tauri/src/thumbs.rs:sessions_close_on_every_way_out_of_a_capture` (:1393) |
| WS-25 | IMPLEMENTED | `src-tauri/src/thumbs.rs:WGC_FIRST_FRAME_MS` (:85 = 250); `src-tauri/src/thumbs.rs:wgc_closes_every_session` (:1522) |
| WS-26 | IMPLEMENTED | `src/lib/useRowCapture.ts`; `src/lib/useRowCapture.test.tsx` |
| WS-27 | IMPLEMENTED | `src/components/LiveWindows.tsx` visible-tile capture scoping; `src/components/LiveWindows.test.tsx` |
| WS-28 | IMPLEMENTED | `src/lib/shotCache.ts` composite key; `src/lib/shotCache.test.ts:"does not return one window picture for another at the same handle"` |
| WS-29 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — keyboard placement command set |
| WS-30 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — placement cycle state machine |
| WS-31 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — placement chords |
| WS-32 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — command-id HotkeyState map for placement |
| WS-33 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — work-area placement math |
| WS-34 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — placement DPI conversion |
| WS-35 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — frame inset |
| WS-36 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — restore-before-place / pre-placement state |
| WS-37 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — SetWindowPos driver |
| WS-38 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — placement resistance classifier |
| WS-39 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — placement_gap |
| WS-40 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — next/prev monitor |
| WS-41 | IMPLEMENTED | H1 half: `src-tauri/src/windows_list.rs:identity_key` (:216); `src-tauri/src/windows_list.rs:identity_prefers_the_aumid_and_falls_back_to_the_lowercased_exe` (:1039) |
| WS-42 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — topology fingerprint; `TODO(WS-42)` at `src-tauri/src/windows_list.rs:monitor_facts`, interim recorded at spec 03:83-88 |
| WS-43 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — save_layout |
| WS-44 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — restore_layout |
| WS-45 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — layout conflict handling |
| WS-46 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — automatic restore |
| WS-47 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — restore toast with Undo |
| WS-48 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — layouts.json limits and storage |
| WS-49 | IMPLEMENTED | `.github/workflows/ci.yml` step "No focus-stealing defence (WS-49)" greps `SPI_SETFOREGROUNDLOCKTIMEOUT|0x2001` over `src src-tauri/src src-tauri/build.rs scripts`, strips comment lines, exits 1 on any hit. Residual soft spots: no positive control, and a decimal 8193 spelling would evade it |
| WS-50 | DEVIATION-RECORDED | Spec amendment 03:980-985. Switch half built at `src/components/SearchBar.tsx:announce`; `src/components/SearchBar.transcript.test.tsx`. The three placement/layout wordings do not exist |
| WS-51 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — placement zone outline |
| WS-52 | IMPLEMENTED | `src/lib/sources/windows.ts:switchMessage` routed to `src/lib/notify.tsx`; `src/lib/sources/windows.test.ts:"names every outcome and stays silent only on success"` |
| WS-53 | IMPLEMENTED | `src-tauri/src/window_store.rs` sweep `eprintln!` path; `src/lib/useWindowList.ts` and `src/lib/useRowCapture.ts` `console.error` paths |
| WS-54 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — placement fixture set |
| WS-55 | IMPLEMENTED | `src-tauri/src/windows_list.rs mod tests` — one test per new rule (:936, :955, :983, :998), the four pre-existing tests intact |
| WS-56 | IMPLEMENTED | H1 half: `src-tauri/src/windows_list.rs:identity_prefers_the_aumid_and_falls_back_to_the_lowercased_exe` (:1039). Topology-fingerprint half is Horizon 2 with WS-42 |
| WS-57 | DEVIATION-RECORDED | Spec amendment 03:1065-1076 (unconditional `[[bin]]`). `src-tauri/src/bin/flux-testwin.rs`; CI step "Build the window harness (WS-57)". Flags `--class --title --size --at --tool --owned-by --min-size --minimized --maximized` implemented at `src-tauri/src/bin/flux-testwin.rs:149-195`. `--hang-after` and `--no-taskbar` remain in the WS-57 signature block (03:1057-1060) and are not implemented (`src-tauri/src/bin/flux-testwin.rs:39-40` records their deletion). `--hang-after` is now corrected in the spec under WS-58 (03:1118-1124); `--no-taskbar` is still uncorrected in the signature block |
| WS-58 | DEVIATION-RECORDED | Amendments 03:1097-1110, 03:1112-1116, and the new correction 03:1118-1124. Built: `src-tauri/src/windows_list.rs:1183 mod integration` (8 rows), `src-tauri/src/window_focus.rs:939 mod integration` (4 rows), `src-tauri/src/window_store.rs:1139 mod integration` (1 row) = 13 rows, each opening `if !integration_gate() { return; }`. CI step "WS-58 integration rows" runs `cargo test --locked integration:: -- --test-threads=1 --nocapture` with `FLUX_INTEGRATION: "1"` and `expected=13`. Six of the twelve WS-58 table rows exist; the other six are deferred with `placement.rs`/`layouts.rs`. One row is vacuous on a non-elevated runner (SI-94 warning), so the non-vacuous floor is effectively 12 |
| WS-59 | DEVIATION-RECORDED | New amendment 03:1139-1144 itemises all four sub-numbers. (a) `src-tauri/src/perf/bench.rs:flux_bench` writes `window_enumeration_p99`, gated by `scripts/perf-gate.mjs`; CI step "Rust benchmark (WS-20, WS-59, PA-29)". (b) `src-tauri/src/window_focus.rs:switch_focuses_a_harness_window_inside_the_budget` (:974) creates two harness windows (`hwnd` :979, `away` :983), switches to `away` before each timed attempt (:996), times `switch_to_window(hwnd)` (:1004-1006), and asserts `best <= SWITCH_BUDGET_MS` (450, `src-tauri/src/window_focus.rs:49`) at :1018; it runs in the `integration` job and the floor 13 equals the 13 rows that exist, so the assertion is reachable. (c) and (d) are recorded as unmeasured in 0.2 in the amendment and at `docs/KNOWN-ISSUES.md:174` and `:183`, with reasons at `docs/KNOWN-ISSUES.md:212-220`. Best-of-three is a minimum, not the p99 the requirement names: it can pass with two of three real switches over budget, so it gates the floor of the distribution rather than the tail. Minor spec/code discrepancy: 03:1142 says the modelled figure is asserted against `VERIFY_POLLS`/`VERIFY_INTERVAL_MS` rather than gated against 450 ms, but `src-tauri/src/perf/bench.rs:423-426` still also asserts the 120 ms constant against `SWITCH_BUDGET_MS` |
| WS-60 | IMPLEMENTED | `docs/release/manual-matrix.md` carries all fourteen spec rows plus a 0.2 Run/N-A column; `scripts/verify-release.ps1` prints it as a numbered checklist and errors when the file is missing. Spec implementation note 03:1168-1173 |

## Totals

- IMPLEMENTED: 32
- DEVIATION-RECORDED: 4 (WS-50, WS-57, WS-58, WS-59)
- MISSING: 0
- OUT-OF-SCOPE-BY-SPEC: 24
- Total: 60

## Changed versus the second pass

- WS-59: MISSING to DEVIATION-RECORDED.

No regressions found: every symbol, test name and CI step the second pass cited is still present at HEAD 78d646a.

## Integration rows and the CI floor

13 integration test functions exist (windows_list 8, window_focus 4, window_store 1). The `integration` job step "WS-58 integration rows" asserts `expected=13`.

---

# Third-pass coverage — section 04 (Clipboard, Snippets, Quick Look, Selection Actions, Device Switching)

Branch `feat/production-h1`, HEAD `78d646a`. Spec: `docs/superpowers/specs/production/04-clipboard-snippets-preview-actions.md` (1877 lines, unchanged by T18).
Baselines: first pass `docs/superpowers/plans/2026-09-05-horizon-1-coverage.md`, second pass `docs/superpowers/plans/2026-09-05-horizon-1-coverage-2.md`.
T18 diff audited: `git diff 3c4578a..HEAD` — 17 files. On the Rust side it touched only `lib.rs` and `window_focus.rs`; `audio_devices.rs`, `toggles.rs`, `actions.rs`, `clipboard*.rs`, `keyhook.rs`, `inject.rs`, `expand.rs`, `paste.rs`, `preview.rs`, `notices.rs`, `snippets.rs`, `savedialog.rs` and `src/lib/sources/actions.ts` are untouched. Frontend: `settings/General.tsx`, `settings/controls.tsx`, `settings/pages.test.tsx`, `lib/perf/report.ts(.test)`.

Totals: **43 IMPLEMENTED / 18 DEVIATION-RECORDED / 0 MISSING / 13 OUT-OF-SCOPE-BY-SPEC** (74 ids).

| id | status | evidence |
| --- | --- | --- |
| FR-1 | IMPLEMENTED | src-tauri/src/inject.rs:190 record_prior; :245 debug_prior_window (cfg(debug_assertions)), registered at src-tauri/src/lib.rs:1217; src-tauri/src/inject.rs:the_prior_window_is_recorded_and_cleared; src-tauri/src/paste.rs:the_prior_window_is_reported_to_the_frontend |
| FR-2 | IMPLEMENTED | src-tauri/src/inject.rs:274 return_to_prior delegates to window_focus::switch_to_window (no AttachThreadInput of its own); src-tauri/src/window_focus.rs:49 SWITCH_BUDGET_MS = 450; window_focus.rs:650 the_chain_aborts_at_the_450ms_ceiling; :832 verification_polls_rather_than_looking_once; :888 the_verification_budget_fits_inside_the_ceiling. T18 rewrote parts of window_focus.rs; all three named tests and the 450 ms constant survive |
| FR-3 | IMPLEMENTED | src-tauri/src/inject.rs:a_partial_chord_releases_both_keys_and_errors; :a_whole_chord_releases_nothing_extra; manual src-tauri/src/paste.rs:275 pastes_into_notepad |
| FR-4 | DEVIATION-RECORDED | spec 04:140-151 "Implementation note - the channel is a tray *tooltip* plus the queued strip, not a balloon." Built: src-tauri/src/notices.rs:the_queue_holds_one_and_clears_when_taken; :the_age_is_coarse_and_reads_as_english; :the_idle_stamp_steps_around_an_owned_tooltip; src/lib/notify.test.tsx flux://notice cases; src/components/SearchBar.clipboard.test.tsx:"the notice channel (FR-4)" |
| FR-5 | DEVIATION-RECORDED | spec 04:164-173 "Implementation note, closed 2026-09-04, T13 final review." - refusal split into the pure refusal_for(exe, target, own); the manual half is an_elevated_target_is_refused_by_name; residual at docs/KNOWN-ISSUES.md:439. Built: src-tauri/src/paste.rs:113 refusal_for; :219 the_refusal_picks_its_sentence_and_names_the_exe_by_its_base (not ignored); :192 only_a_genuinely_elevated_target_gets_the_administrator_wording; src-tauri/src/inject.rs:injection_is_blocked_only_upwards; :the_elevated_message_names_the_exe. paste.rs:265 an_elevated_target_is_refused_by_name is #[ignore] with a panic!("run by hand") body - the acceptance itself asks for a manual ignored test, so it is the recorded deviation rather than automated coverage |
| CL-1 | IMPLEMENTED | src-tauri/src/clipboard.rs:three_copies_are_three_handler_entries; :toggling_capture_on_and_off_leaves_exactly_one_listener; :a_stop_during_startup_still_tears_the_listener_down |
| CL-2 | IMPLEMENTED | src-tauri/src/clipboard.rs:43-59 format ids and choose_formats; :dibv5_wins_over_dib_and_cf_bitmap_is_never_chosen; :html_wins_over_rtf; :a_dib_becomes_a_png; :an_hdrop_round_trips |
| CL-3 | IMPLEMENTED | src-tauri/src/clipboard.rs:thirty_advertised_formats_cost_at_most_six_fetches |
| CL-4 | IMPLEMENTED | src-tauri/src/clipboard.rs:62-65 HOLD_TARGET_MS/HOLD_CEILING_MS/OPEN_BACKOFF_MS; :2740 the_hold_is_measured_against_the_target_in_both_directions; :a_slow_provider_trips_the_deadline_and_the_item_is_still_stored; :a_contended_clipboard_is_retried_five_times_and_then_dropped_silently; :a_clipboard_that_frees_up_on_the_third_try_is_still_captured. Caveat carried from the first pass: the hold budget is asserted with a fake clock rather than the acceptance literal 40 MP bitmap over 100 runs - the named property is asserted, the harness shape is not |
| CL-5 | IMPLEMENTED | src-tauri/src/clipboard.rs:every_marker_drops_the_item_and_none_of_them_fetches_a_payload; :a_marker_that_is_not_exactly_one_excludes; :a_marker_of_any_length_but_four_is_a_read_failure; :the_all_clear_case_is_the_only_one_that_stores; manual (the acceptance asks for #[ignore]) :a_password_manager_copy_is_never_stored |
| CL-6 | IMPLEMENTED | src-tauri/src/clipboard.rs:flux_never_records_its_own_write; :a_self_write_that_bumps_the_sequence_more_than_once_is_still_recognised; :a_multi_class_write_is_dropped_at_any_number_inside_its_range |
| CL-7 | IMPLEMENTED | src-tauri/src/clipboard.rs:59 FMT_CAN_UPLOAD as a hard exclusion, covered by :every_marker_drops_the_item_and_none_of_them_fetches_a_payload; disclosure copy at src/components/settings/Clipboard.tsx:394 and src/components/settings/Privacy.tsx:48 |
| CL-8 | IMPLEMENTED | src-tauri/src/config.rs:default_clipboard_exclude; src-tauri/src/clipboard.rs:the_exclusion_matcher_is_a_base_name_not_a_substring; :an_unknown_owner_is_stored_rather_than_feared; :an_excluded_source_is_dropped_before_anything_is_enumerated |
| CL-9 | IMPLEMENTED | src-tauri/src/config.rs clipboard_enabled default false; src-tauri/src/clipboard.rs:toggling_capture_on_and_off_leaves_exactly_one_listener; src-tauri/src/clipboard_store.rs:turning_capture_off_with_the_checkbox_leaves_nothing; src/lib/clipboardNote.test.ts; src/views/Overlay.clipboardNote.test.tsx |
| CL-10 | DEVIATION-RECORDED | spec 04:341-356 "Resolved, and built. ... The choice taken is the sealed index: clip.db is one DPAPI-sealed blob ... with no SQLite and no journal." Built: src-tauri/src/clipboard_store.rs:the_store_round_trips_through_the_sealed_index; :the_sentinel_is_not_readable_in_the_file; :blob_names_say_nothing_about_what_is_in_them |
| CL-11 | DEVIATION-RECORDED | spec 04:415-420 "The thumbnail was specified as WebP q=75 and is JPEG q=75 as built." Built: src-tauri/src/clipboard_store.rs:a_nine_mib_string_is_kept_at_eight_and_badged; :an_oversized_image_is_kept_as_a_thumbnail_only; :a_file_list_is_capped_at_a_thousand_and_twenty_four; :the_deadline_badge_and_the_cap_badge_are_different_things |
| CL-12 | IMPLEMENTED | src-tauri/src/clipboard_store.rs:the_budget_evicts_the_oldest_and_leaves_the_pinned_alone; :eviction_leaves_headroom_rather_than_running_every_insert; :pinning_past_the_ceiling_is_refused_with_the_spec_wording; :age_pruning_spares_pinned_items; :a_stopped_pruner_wakes_out_of_its_interval_at_once; src-tauri/src/clipboard.rs:shutdown_waits_for_the_prune_thread_before_the_last_write |
| CL-13 | IMPLEMENTED | src-tauri/src/clipboard_store.rs:copying_the_same_string_five_times_is_one_row; :case_and_leading_space_are_different_content; :a_file_list_hashes_by_sorted_paths |
| CL-14 | DEVIATION-RECORDED | spec 04:466-482 "Implementation note, 2026-09-04, T13 final review - two failures, two sentences, and a channel that can deliver them." (Recovery::Unreadable vs Recovery::Undecryptable; the notice moves off the dead clipboard://notice emit onto notices::raise). Built: src-tauri/src/clipboard_store.rs:a_corrupt_index_is_kept_aside_and_the_store_still_opens; :an_index_that_decrypts_but_will_not_parse_is_the_other_recovery; :a_missing_blob_marks_one_item_rather_than_failing_the_query; :a_blob_that_vanished_while_the_app_was_off_is_noticed_at_open; src-tauri/src/clipboard.rs:the_recovery_notice_reaches_the_strip_rather_than_a_void |
| CL-15 | IMPLEMENTED | src/lib/customCommands.ts parseSlash; src/lib/customCommands.test.ts:"leaves the clipboard prefix alone", "returns the query behind the prefix", "only counts a leading prefix, so a path is not a mode"; src/lib/commands.ts:84 clipboard_hotkey; src/components/SearchBar.clipboard.test.tsx:"passes everything after the prefix down as the clipboard query", "does not treat / /foo as clipboard mode"; src-tauri/src/lib.rs:1905 the_config_defaults_are_the_kb1_rows |
| CL-16 | IMPLEMENTED | src/lib/sources/clips.ts clipFallbackRow; src/lib/sources/clips.test.ts:261 and src/lib/buildResults.test.ts:152 assert the "Search clipboard history for ... N matches" row; src/lib/sources/switches.test.ts:"offers the web row when nothing matched" |
| CL-17 | IMPLEMENTED | src/components/SearchBar.clipboard.test.tsx:"opens Quick Look on Space over a clip row (CL-17)", "deletes the selected row on Delete with no dialog", "pins and unpins on Ctrl+P", "confirms before clearing everything, and says pinned items go too", "peels the mode before the query on Esc", "leaves the view on Backspace at an empty query" |
| CL-18 | IMPLEMENTED | src/components/SearchBar.clipboard.test.tsx:"writes, hides, then pastes (CL-18)", "keeps the overlay up and names a failed write", "does not re-open the overlay when the paste itself fails"; src-tauri/src/clipboard.rs:a_successful_write_transfers_every_block_and_frees_none |
| CL-19 | IMPLEMENTED | src/components/SearchBar.clipboard.test.tsx:"pastes plain text on Ctrl+Enter and copies without pasting on Shift+Enter", "disables and explains the plain-text cell on a row with no text" |
| CL-20 | IMPLEMENTED | .github/workflows/ci.yml "Windows clipboard history is never written" (step unchanged by T18); the sole occurrence is the read at src-tauri/src/clipboard.rs:1385 |
| CL-21 | DEVIATION-RECORDED | spec 04:593-600 "Implementation note, closed 2026-09-04, T13 final review." - the tools-grid test landed late and caught an aria-label defect. Built: src/components/ToolsGrid.test.tsx:"swaps the view and invokes nothing", "still launches the tiles that launch something, and then gets out of the way", "names the view each swapping tile opens, rather than calling both Settings"; src-tauri/src/actions.rs:every_documented_id_resolves |
| SN-1 | IMPLEMENTED | src-tauri/src/snippets.rs:triggers_collide_case_insensitively; :two_case_sensitive_triggers_may_differ_only_in_case; :one_case_sensitive_side_is_not_enough; :a_snippet_does_not_collide_with_itself_or_with_an_empty_trigger |
| SN-2 | IMPLEMENTED | src-tauri/src/snippets.rs:a_one_character_trigger_is_refused; :a_trigger_with_a_space_is_refused; :a_thirty_three_character_trigger_is_refused; :an_empty_trigger_is_the_overlay_only_snippet; src/components/settings/pages.test.tsx:"refuses each way with its own message" |
| SN-3 | DEVIATION-RECORDED | spec 04:696-701 "Implementation note (2026-09-04, accepted deviation): {date} and {time} are a hand-written strftime subset over GetLocalTime (snippets::strftime), and {uuid} is a v4 laid out over sha2 ... Neither chrono nor uuid is a dependency." plus 04:703-707 (Resolved.warnings surfaced through the queued strip). Built: src-tauri/src/snippets.rs:every_placeholder_expands; :strftime_covers_the_documented_subset; :a_uuid_is_v4_shaped; :the_first_cursor_wins_and_a_second_is_literal |
| SN-4 | IMPLEMENTED | src-tauri/src/snippets.rs:export_round_trips_through_import; :the_espanso_fixture_imports_with_the_expected_mapping; :an_espanso_body_maps_the_variables_it_knows; :a_file_that_is_not_yaml_or_json_is_an_error_not_a_panic; src-tauri/src/savedialog.rs:148 pick_snippets_export_path |
| SN-5 | DEVIATION-RECORDED | Re-classified from IMPLEMENTED under this pass rule that an #[ignore]d test is not automated coverage - NOT a regression, no code changed. spec 04:770-773 "The bench is present as the_hook_procedure_stays_inside_its_budget, #[ignore]d because a loaded CI runner would fail it for being loaded; it times the procedure with QueryPerformanceCounter over 100,000 synthetic KBDLLHOOKSTRUCTs, including its CallNextHookEx, and asserts p99 <= 0.05 ms." src-tauri/src/keyhook.rs:1690 is real and asserts p99 but never runs in CI, and asserts p99 only, not the 0.2 ms max. The other two acceptance clauses are met unconditionally: .github/workflows/ci.yml "Hook procedure discipline (SN-5)"; keyhook.rs:the_ring_round_trips_in_order; :a_full_ring_drops_the_oldest_rather_than_blocking. See also spec 04:753-768 (the semaphore) and docs/KNOWN-ISSUES.md:65 (the 4 ms fallback poll) |
| SN-6 | DEVIATION-RECORDED | spec 04:798-806 "Implementation note (2026-09-04, accepted deviation): the foreground reset is a GetForegroundWindow poll on the worker rather than a third global hook ... Note also that a full buffer is not a reset." Built: src-tauri/src/keyhook.rs:every_reset_condition_empties_the_buffer; :typing_two_hundred_characters_leaves_a_sixty_four_unit_buffer; :a_trigger_typed_across_a_foreground_change_does_not_fire; :backspace_removes_one_unit_rather_than_resetting; :the_buffer_does_not_print_itself |
| SN-7 | DEVIATION-RECORDED | spec 04:819-844 (LIVENESS_THRESHOLD_MS = 5000 rather than "not older than the last known keystroke", plus three refinements: evidence-gating, two consecutive failing ticks, a decaying reinstall count). Built: src-tauri/src/keyhook.rs:the_watchdog_reinstalls_three_times_and_then_gives_up; :one_failing_tick_is_not_a_strike_and_a_clean_one_forgets_it; :input_uipi_hid_from_us_is_not_a_lost_hook; :a_removed_hook_is_reinstalled_and_reported |
| SN-8 | DEVIATION-RECORDED | spec 04:856-864 "Implementation note (2026-09-04, accepted deviation): the gate is the flag and at least one enabled snippet carrying a trigger." Built: src-tauri/src/keyhook.rs:with_the_flag_off_the_hook_is_never_installed; :with_the_flag_on_the_hook_is_installed_exactly_once; :expansion_on_with_no_triggers_installs_nothing; :the_hook_comes_down_when_the_last_trigger_goes_away |
| SN-9 | DEVIATION-RECORDED | spec 04:883-889 "Implementation note (2026-09-04, accepted deviation): the inline named-fill field ships as components/FillPrompt.tsx, deliberately plain ... because T11 owns the overlay visual language and will restyle it." Built: src/components/FillPrompt.tsx + FillPrompt.test.tsx; src/lib/sources/snippets.test.ts:"prompts for named fills in order of first appearance and calls again", "expands into the prior window on Enter and copies on Ctrl+Enter" |
| SN-10 | IMPLEMENTED | src-tauri/src/inject.rs:the_plan_is_erase_then_type_then_walk_back; :a_surrogate_pair_in_the_trigger_is_two_backspaces; :batches_are_at_most_twenty_events_and_keep_their_order; :a_surrogate_pair_is_never_split_across_two_send_input_calls; src-tauri/src/expand.rs:a_short_body_is_typed_and_the_trigger_is_erased_first; :a_cursor_marker_walks_the_caret_back_after_the_body |
| SN-11 | DEVIATION-RECORDED | spec 04:937-945 "Implementation note (2026-09-04, accepted deviation): an empty allow-list means nowhere ... focused_is_password is injectable into the gate (expand::gate_with) so the fail-closed behaviour on a UIA timeout is a test and not a claim." Built: src-tauri/src/inject.rs:the_deny_list_matches_base_names_case_insensitively; :the_allow_list_inverts_the_answer_and_an_empty_one_excludes_everything; :terminals_are_not_excluded_by_default_and_the_preset_is_exactly_seven; src-tauri/src/expand.rs:a_uia_timeout_blocks_expansion; :the_password_probe_is_checked_before_the_exe_lists |
| SN-12 | DEVIATION-RECORDED | spec 04:975-981 "Implementation note (2026-09-04, accepted deviation): save-for-restore covers CF_UNICODETEXT only, not all five clipboard classes." Built: src-tauri/src/inject.rs:the_strategy_boundary_is_exactly_512; :an_unsaveable_clipboard_downgrades_to_typing_however_long_the_body; src-tauri/src/expand.rs:a_long_body_with_no_saveable_clipboard_is_still_typed |
| QL-1 | IMPLEMENTED | src/lib/preview.test.ts:"types a space in the middle of a word", "previews once the query already ends in a space", "previews when the query is exactly the highlighted row", "previews unconditionally under quicklook_space_always"; src/components/SearchBar.quicklook.test.tsx:"shows the preview hint only when Space would preview", "gives every previewable row an eye labelled for the file"; src/components/settings/pages.test.tsx:"writes the Quick Look space opt-out" |
| QL-2 | IMPLEMENTED | src/components/SearchBar.quicklook.test.tsx:"closes on a second Space", "Esc closes the preview before it clears the query", "typing closes the preview", "repoints at the newly highlighted row, debounced" |
| QL-3 | IMPLEMENTED | src-tauri/src/preview.rs:twenty_moves_leave_one_completed_read; :twenty_moves_leave_one_thumbnail_extraction; src/components/QuickLook.test.tsx:"ignores an answer for a target it has moved off", "passes a rising generation to the command" |
| QL-4 | IMPLEMENTED | src-tauri/src/preview.rs:routing_prefers_the_extension_until_the_bytes_disagree; :language_hints_come_off_the_extension; :utf16_decodes_through_its_bom; :an_unknown_type_still_answers; :an_archive_is_the_metadata_card |
| QL-5 | IMPLEMENTED | src/components/QuickLook.tsx; src/components/QuickLook.test.tsx:"pdf: a sandboxed iframe on the asset URL", "pdf: falls back when the viewer never loads", "pdf: the fallback shows the shell thumbnail beside the offer" |
| QL-6 | DEVIATION-RECORDED | spec 04:1119-1130 "The raw ceiling was 120 KiB and is amended to 132 KiB, 2026-09-04." (measured 128.5 KiB raw / 43.0 KiB gzipped). Built: src/lib/previewHighlight.ts; src/lib/previewBundle.test.ts:"keeps the highlighter within its budget", "keeps both out of the entry bundle"; src/lib/preview.test.ts:"registers every language QL-6 names"; src/lib/previewRender.test.ts:"fetches each chunk on its first use, once, and never the other" |
| QL-7 | DEVIATION-RECORDED | spec 04:1153-1163 "Amended from 40 KiB and from the same chunk, 2026-09-04." (45.6 KiB gzipped; two chunks, not one). Built: src/lib/previewMarkdown.ts; src/lib/previewBundle.test.ts:"keeps the Markdown renderer within its budget"; src/lib/preview.test.ts:"renders Markdown with raw HTML disabled"; src/components/QuickLook.test.tsx:"markdown: renders the source before the chunk lands, and never as HTML" |
| QL-8 | IMPLEMENTED | src-tauri/src/preview.rs:a_shell_thumbnail_is_preferred_to_the_card; :a_slow_thumbnail_factory_times_out_into_the_card; src/components/QuickLook.test.tsx:"thumbnail: the shell" |
| QL-9 | IMPLEMENTED | src-tauri/src/preview.rs:folders_cap_at_two_hundred_and_state_the_total; :a_huge_folder_keeps_only_the_cap; :an_unreadable_folder_and_an_unreadable_file_answer_with_errors; src/components/QuickLook.test.tsx:"folder: lists its children and states the real total" |
| QL-10 | IMPLEMENTED | src-tauri/src/preview.rs:an_unknown_type_still_answers; :a_missing_file_is_unavailable_not_an_error; src/components/QuickLook.test.tsx:"metadata: the icon, the product rows, and a copy affordance", "unavailable: names the refusal and still shows the card" |
| QL-11 | IMPLEMENTED | src-tauri/src/preview.rs:74-78 TEXT_CAP/HEAD_CAP/TAIL_CAP; :a_large_file_reads_only_its_ends; :an_over_cap_utf16_file_decodes_both_slices_the_same_way; :an_over_cap_image_is_never_handed_to_the_webview; :over_cap_markdown_is_head_and_tail_like_text; src/components/QuickLook.test.tsx:"text: renders the body, and the head-and-tail divider over the cap". Caveat carried from the first pass: proved with small fixtures rather than a generated 2 GiB file, and with no webview-RSS assertion |
| QL-12 | IMPLEMENTED | No Acceptance line of its own; the skeleton rule is src/components/QuickLook.test.tsx:"shows a named skeleton for a slow read", "paints nothing for a read the backend abandoned" |
| QL-13 | IMPLEMENTED | src/components/SearchBar.quicklook.test.tsx:"repoints at the newly highlighted row, debounced"; the result list in src/components/SearchBar.tsx remains single-select, which is the required v1 state |
| QL-14 | IMPLEMENTED | src/components/QuickLook.test.tsx:"is a non-modal dialog named for the file", "never takes focus", "announces a summary through a live region", "points aria-describedby at the visually-hidden summary", the axe sweep; src/components/SearchBar.quicklook.test.tsx:"routes Ctrl+arrows to the panel only while it is open" (KB-7) |
| QL-15 | IMPLEMENTED | src/components/QuickLook.test.tsx:"pdf: a sandboxed iframe on the asset URL", "markdown: ... never as HTML", "opens only http, https and mailto links"; src/lib/preview.test.ts:"admits the three schemes a document links out with", "refuses anything that would reach the shell or the disk"; src-tauri/src/preview.rs:path_validation_refuses_what_a_result_row_never_holds; :the_configured_scope_is_the_icon_cache_alone |
| QT-1 | IMPLEMENTED | Backend (untouched by T18): src-tauri/src/toggles.rs:radio_states_map_to_readings; :a_radio_is_set_and_reads_back_changed; :a_denied_radio_is_disabled_with_a_reason_not_an_error; :a_hard_blocked_radio_cannot_be_turned_on; :dark_mode_writes_both_values_then_broadcasts_once; :apps_only_leaves_the_taskbar_alone; :a_failed_write_does_not_broadcast; :live_dark_mode_roundtrip; :power_rows_mark_exactly_the_active_scheme. UI state reflection: src/components/QuickActions.toggles.test.tsx:"picks up an external change on the next poll", "does not poll faster than the 2 s interval". NEW in T18 - the order picker at src/components/settings/General.tsx:457 QuickToggleOrder, tested by src/components/settings/pages.test.tsx:475 "writes the quick-toggle draw order" and :519 "keeps a toggle the build does not offer when the order is changed". The order-only claim checks out against the spec: 04:1764-1770 says the list "reorders and never filters: a toggle the list does not name still draws, after every toggle it does", and src-tauri/src/toggles.rs:86 in_draw_order is a stable sort that drops nothing. QT-1 itself asks for no on/off picker, so order-only is what the spec wants, not a shortfall |
| QT-2 | DEVIATION-RECORDED | spec 04:1674-1703 "Implementation note - the fixtures are synthetic, and this acceptance criterion is not yet met. ... Genuine captures of HKCU\...\CloudStore\...bluelightreductionstate\Data from two different Windows builds are outstanding, and until they exist and the parser passes against them unchanged, quick_toggles_experimental may not default to true ... Focus assist is read-only in v1." The fixtures are STILL src-tauri/tests/fixtures/night_light_off_35.synthetic.bin and night_light_on_41.synthetic.bin - not re-recorded; what T18 re-recorded is the residual wording at docs/KNOWN-ISSUES.md:138-147. Built: src-tauri/src/toggles.rs:the_checked_in_synthetic_fixtures_parse_to_the_states_their_names_claim; :an_unknown_layout_is_refused_rather_than_guessed_at; :a_write_that_does_not_take_is_reverted_disabled_and_recorded; :an_unrecognised_blob_is_never_written_to_and_its_length_is_recorded |
| QT-3 | OUT-OF-SCOPE-BY-SPEC | spec 04:1705-1708 declares airplane mode, hotspot, location and VPN not built; no such toggles exist in src-tauri/src/toggles.rs, which is the required state |
| QT-4 | IMPLEMENTED | src/components/QuickActions.toggles.test.tsx:"sets the toggle with no confirm dialog", "reports a refusal rather than leaving the tile looking changed", "puts the unavailable reason where both a pointer and a screen reader find it", "says the state is unknown rather than calling it off" |
| AU-1 | IMPLEMENTED | src-tauri/src/audio_devices.rs AudioEndpoint enumeration; :init_seeds_the_settings_the_commands_read; live #[ignore] (as the acceptance asks) :live_endpoint_listing |
| AU-2 | IMPLEMENTED | src-tauri/src/audio_devices.rs:the_capability_probe_believes_the_com_call_both_ways; :the_degraded_answer_points_at_windows_own_page; live :live_switch_and_restore; src/lib/sources/actions.test.ts:"leaves endpoints out of the pool when Windows will not let Flux switch"; src/components/settings/pages.test.tsx:"reports whether device switching is available" |
| AU-3 | IMPLEMENTED | src-tauri/src/audio_devices.rs:all_three_roles_are_set_in_order_by_default; :keeping_the_comms_device_sets_two; :a_partial_failure_names_which_roles_took_effect; :roles_are_applied_in_canonical_order_whatever_order_they_arrive_in; src/lib/sources/actions.ts:144 commsAlternate with src/lib/sources/actions.test.ts:304 "offers the communications family only when the user keeps one (AU-3)". NEW in T18 - the config field finally has a control: src/components/settings/General.tsx:634 the "Keep the communications device" switch, tested by src/components/settings/pages.test.tsx:305 "writes the communications-device setting", which asserts aria-checked false by default and update({ audio_keep_comms_device: true }) on click |
| AU-4 | IMPLEMENTED | src/lib/sources/actions.ts:55,70; src/lib/sources/actions.test.ts:"declares the query length AU-4 requires, and the action kind", "keys every row in the shared act: namespace, on ids rather than names", "matches switch to headphones through the real matcher (AU-4)", "weights the device name above the sentence around it" |
| AU-5 | DEVIATION-RECORDED | spec 04:1572-1593 "Implementation note - v1 does not fire a balloon. A successful cycle announces the new device two ways instead: it writes the name into the tray icon tooltip ... and emits a flux://notice event carrying the same text." Cycle rule built and untouched by T18: src-tauri/src/audio_devices.rs:298-310 next_render_id, whose doc reads "A favourite that is not in active is *skipped*, never pruned - the device may come back"; tests :the_cycle_wraps_through_enumeration_order; :the_cycle_skips_a_favourite_that_is_unplugged (asserts "the disconnected favourite is stepped over, not pruned"); :a_current_device_outside_the_favourites_enters_at_the_head; :a_single_device_machine_does_not_cycle; src-tauri/src/lib.rs:1966 the_audio_cycle_default_is_the_registry_row; src-tauri/src/config.rs:548 sanitize only de-duplicates audio_favourites and never prunes unknown ids. NEW in T18 - the editor at src/components/settings/General.tsx:383 AudioFavourites over src/components/settings/controls.tsx:383 EditableList (an options prop turns the field into a select fed by list_audio_devices, render endpoints only; Add appends, Remove filters, and both write through update({ audio_favourites })). Tests src/components/settings/pages.test.tsx:321 "offers only real output devices, and writes them as favourites"; :372 "shows a favourite by name and removes it"; :407 "says the devices are still being read, then what is left to add"; :446 "shows an unplugged favourite as not connected", which asserts the row reads Not connected (shortId), that the raw id is never on screen, and that the row is still removable - kept, not dropped. EDITOR GAP, not a spec breach: the list adds and removes but cannot reorder, and AU-5 cycles favourites in list order, so re-ordering means removing and re-adding at the end. 05 4.1 new row calls it a "list editor", not a reorderable one, and 04 AU-5 acceptance is the pure cycle test only, so no status change |
| AU-6 | OUT-OF-SCOPE-BY-SPEC | spec 04:1595-1599 declares per-app routing not built, not planned; no IAudioSessionManager2 routing exists in src-tauri/src, which is the required state |
| SA-1 | OUT-OF-SCOPE-BY-SPEC | Horizon 3 / 1.0 (selection actions). No src-tauri/src/selection.rs and no flux:selection capture path |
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

## Status changes versus the second pass

| id | 2nd pass | 3rd pass | why |
| --- | --- | --- | --- |
| SN-5 | IMPLEMENTED | DEVIATION-RECORDED | Re-classification under this pass stricter rule, NOT a regression. No code changed. The acceptance bench clause is met only by the #[ignore]d src-tauri/src/keyhook.rs:1690 the_hook_procedure_stays_inside_its_budget, which never runs in CI and asserts p99 only, not the 0.2 ms max. The spec records this at 04:770-773 |

No other row changed status. No regressions.

## New wording landed by T18

`docs/superpowers/specs/production/05-product-surface-quality-release.md`, after ST-3:

> *Implementation note, 2026-09-04 (T18) - three fields gained a control.*
> `audio_keep_comms_device` (AU-3), `audio_favourites` (AU-5) and `quick_toggles`
> (QT-1) were readable, migratable and honoured by the backend, and no surface in
> the product could write any of them: a user could only reach them by editing
> `flux.config.json` by hand. The three rows above are those controls. The first
> two sit in the Shortcuts card beside the audio-cycle row, because both are what
> that shortcut does when it is pressed; the third sits in the Quick toggles card
> beside `dark_mode_apps_only` and `quick_toggles_experimental`.

and three new rows in 05 4.1:

> | Keep the communications device | switch | off | AU-3's `audio_keep_comms_device`; drawn beside the audio-cycle shortcut, because it is what that shortcut does |
> | Audio favourites | list editor, devices picked from a select | empty | AU-5's `audio_favourites`; output devices only, offered from `list_audio_devices`, so a favourite can only be added if it is a device on this machine; one that is unplugged is kept and stepped over, and the row reads "Not connected" beside a shortened id. Empty means the shortcut cycles every output device |
> | Quick toggles order | reorderable list, Up and Down buttons | `wifi`, `bluetooth`, `dark_mode`, then everything else in the backend's order | QT-1's `quick_toggles`. Order only: `in_draw_order` drops nothing, so a toggle the list does not name still draws after the ones it does, which is what stops an older config from hiding a newer build's toggle. Buttons rather than a drag, per AX-8 |

`docs/KNOWN-ISSUES.md:138-147`, QT-2's residual, re-recorded by T18:

> *Why it stays outstanding, stated rather than left as a to-do (T18).* The
> obligation is two captures from two *different* Windows builds. A hosted runner
> writes no night-light state, so there is nothing there to capture. The first of
> the two captures can be taken on any developer machine and should be; the second
> needs a machine on a different Windows release, which is why this stays open.
> Nothing in the code can close this: it is an acquisition, and it closes when
> somebody runs the capture on two machines. The build is safe without it by
> construction, which is why this is a residual rather than a blocker: an
> unrecognised layout is never written to at all, and every write is read back
> and reverted on a mismatch.

The spec file 04 itself is byte-identical to its second-pass state; no new amendment paragraph was added to it by T18.

---

# Third-pass Horizon-1 coverage — spec 05 (ST/OB/PR/AX/KB), branch feat/production-h1 @ 78d646a

Totals: IMPLEMENTED 47 · DEVIATION-RECORDED 8 · MISSING 0 · OUT-OF-SCOPE-BY-SPEC 9 (64 ids)
Status changes vs the second pass: none. No regressions.

| id | STATUS | evidence |
| --- | --- | --- |
| ST-1 | DEVIATION-RECORDED | 05:891 "Amended 2026-09-04, T11 re-review" (ten pages, Commands kept, Advanced renamed Diagnostics). `src/views/Settings.tsx:53-64 SECTIONS` is still exactly ten in that order; `src/components/settings/pages.test.tsx:219 is ST-1's list, in ST-1's order`. T18 added no page: the three new controls sit in existing General cards (`src/components/settings/General.tsx:626` Shortcuts card, :706 Quick toggles card). The "no scrolling at 1366x768 at 125%" half remains unasserted, as the amendment's ~380 px arithmetic records |
| ST-2 | IMPLEMENTED | `src-tauri/src/hotkeys.rs:469 conflict_message`; `hotkeys.rs:a_slot_conflict_is_refused_by_name`, `the_launcher_row_sees_a_named_slot_holding_its_chord` |
| ST-3 | IMPLEMENTED | `src/components/settings/General.tsx:RegistrationNote`; `src/components/settings/Shortcuts.test.tsx:38 says nothing about a shortcut that is bound`, :42, :48 `says a shortcut the user cleared is switched off`, :54 `names the app-holds-it reason when registration failed`, :60, :66, :72 - the T14 four-state ruling. Unaffected by T18: `General.tsx:226 SHORTCUT_ROWS` and `ShortcutRow` unchanged, rendered at :610 |
| ST-4 | OUT-OF-SCOPE-BY-SPEC | 05 9.2 v0.3 - Everything acceleration |
| ST-5 | OUT-OF-SCOPE-BY-SPEC | RL-7 - semantic search is 1.1+ |
| ST-6 | OUT-OF-SCOPE-BY-SPEC | 05 9.2 v0.3 - layout profiles |
| ST-7 | OUT-OF-SCOPE-BY-SPEC | 05 9.2 v0.3 - placement + uiAccess |
| ST-8 | IMPLEMENTED | `src-tauri/src/clipboard_store.rs:prune_by_age`, hourly prune in `clipboard.rs`; `age_pruning_spares_pinned_items`, `the_budget_evicts_the_oldest_and_leaves_the_pinned_alone` |
| ST-9 | IMPLEMENTED | `src/components/settings/Snippets.tsx:previewBody` + two-pane editor; `pages.test.tsx:829 previews a date placeholder as today`, `src-tauri/src/snippets.rs:every_placeholder_expands` |
| ST-10 | IMPLEMENTED | `src/components/settings/Snippets.tsx:triggerCollision`; `pages.test.tsx:810/818/823`, `snippets.rs:triggers_collide_case_insensitively` |
| ST-11 | IMPLEMENTED | `src/components/settings/Snippets.tsx:269/290`; `pages.test.tsx:834/847`; `src-tauri/src/expand.rs:a_denied_exe_blocks_even_with_no_password_field` |
| ST-12 | IMPLEMENTED | `src-tauri/src/snippets.rs:import_espanso`/`import_any`/`snippets_export`; `pages.test.tsx:866/888/902` (05:1071 T13 export note); no Alfred or Raycast importer in the tree |
| ST-13 | IMPLEMENTED | `src/lib/appearance.ts:resolveOpacity` floors; `src/lib/a11y/contrastMatrix.ts:buildMatrix`; `src/lib/a11y/contrast.test.ts:100 records the corner ST-13's dim floor exists for`; figures in `docs/a11y/contrast-matrix.md` (05:1108 T16 amendment adds the `minimal` 0.80 floor) |
| ST-14 | IMPLEMENTED | `src/components/settings/Appearance.tsx:133`, `src/theme.css:313`, `src/App.tsx:applyHighContrast`; `pages.test.tsx:1354 writes high_contrast`, :1362 |
| ST-15 | IMPLEMENTED | `src/components/settings/Privacy.tsx:151/315/341/352`; `src-tauri/src/datastore.rs:INVENTORY`/`wipe`; `pages.test.tsx:961/977/986/992/1002` |
| ST-16 | DEVIATION-RECORDED | 05:1149 "Amended 2026-09-04, T11 re-review" - byte-identity against the archive's `diagnostics.md` member, not the written file - plus 05:1157 closed note; `src-tauri/src/diagnostics.rs:save_diagnostics_bundle` takes `(path, report)`; `pages.test.tsx:1268/1282` |
| ST-17 | DEVIATION-RECORDED | 05:1196 "Ruling, 2026-09-04, T11 re-review - what Reset does not touch"; `src-tauri/src/datastore.rs:reset_config` carries `onboarded` across; `pages.test.tsx:1215 resets every setting behind a confirm`, :1228 |
| ST-18 | IMPLEMENTED | 05:1194 "Closed, 2026-09-05, T15 re-review." `src/components/settings/Diagnostics.tsx:256` maps `PERF_FIELDS`/`panelReadings` from `src/lib/perf/report.ts`; `pages.test.tsx:1111 draws the Performance card from PERF_FIELDS`; whole-file README scan in `src/lib/perf/report.test.ts`; CI step "The tracked report and its markdown agree (QA-40)". Caveat unchanged from pass 2: the two "still open" bullets at 05:1198-1215 are stale prose under the newer Closed note |
| OB-1 | IMPLEMENTED | `src/views/Onboarding.tsx:64 STEPS`; `src/views/Onboarding.steps.test.tsx:85 has OB-1's seven steps in OB-1's order`, :97 |
| OB-2 | IMPLEMENTED | `Onboarding.steps.test.tsx:164 lets every new step be advanced without answering` |
| OB-3 | OUT-OF-SCOPE-BY-SPEC | 05 9.1 excludes the elevation moment; 9.2 v0.3 owns it |
| OB-4 | OUT-OF-SCOPE-BY-SPEC | 5.1 elevation moment; RL-3 |
| OB-5 | OUT-OF-SCOPE-BY-SPEC | Flux's own file index - 05 9.2 v0.3 |
| OB-6 | OUT-OF-SCOPE-BY-SPEC | Index health + Windows Search fallback - 05 9.2 v0.3 |
| OB-7 | IMPLEMENTED | `src/components/onboarding/steps.tsx:275-297`; `src-tauri/src/config.rs clipboard_enabled` default false; `Onboarding.steps.test.tsx:104/118/130/144/294` |
| OB-8 | IMPLEMENTED | 05:1328 amendment applied; `src/views/Overlay.tsx:320`/:622 render `ClipboardNote` in both layouts; `src/views/Overlay.clipboardNote.test.tsx:95/100/105` |
| OB-9 | IMPLEMENTED | `src/components/onboarding/steps.tsx:353-368`; `Onboarding.steps.test.tsx:185 offers a file picker on the last step` |
| OB-10 | IMPLEMENTED | `src-tauri/src/config.rs` migration; `the_v1_fixture_migrates_and_round_trips`, `a_config_from_every_past_schema_loads` |
| OB-11 | IMPLEMENTED | `src/components/onboarding/WhatsNew.tsx`, `src/views/Onboarding.tsx:93 WHATS_NEW_STEPS`; `Onboarding.steps.test.tsx:194/198/203/210/230` |
| PR-1 | IMPLEMENTED | `docs/PRIVACY-CLAUSES.md` + `src/components/settings/Privacy.clauses.test.ts:69 has a table row for every sentence Flux ships`, :75, :81, :88, asserted against `Privacy.tsx:43 PRIVACY_STATEMENT` |
| PR-2 | IMPLEMENTED | `src-tauri/src/datastore.rs:62 INVENTORY`; `every_path_on_disk_has_a_row`, `a_store_with_no_row_fails_the_walk` |
| PR-3 | IMPLEMENTED | `src-tauri/src/datastore.rs:342 wipe`; `pages.test.tsx:1002/1015/1038` |
| PR-4 | DEVIATION-RECORDED | 05:1702 "Implementation note (2026-09-05). Not generated, but checked, which is the enforceable form of the same guarantee." `docs/threat-model.md` ships the table; `src-tauri/src/netpolicy.rs:702 no_threat_row_is_lost_on_the_way_to_the_docs`. The acceptance's "generated from one source" is declined |
| PR-5 | IMPLEMENTED | `src-tauri/src/clipboard.rs:57-59`/:169; `every_marker_drops_the_item_and_none_of_them_fetches_a_payload`, `a_marker_that_is_not_exactly_one_excludes`, `the_all_clear_case_is_the_only_one_that_stores` |
| PR-6 | IMPLEMENTED | `src-tauri/src/clipboard.rs:467-497`; `thirty_advertised_formats_cost_at_most_six_fetches`, `a_slow_provider_trips_the_deadline_and_the_item_is_still_stored` |
| PR-7 | IMPLEMENTED | `src-tauri/src/diag.rs:1366` PR-7 fuzz test over `redact`/`redacted_config` with a deterministic PRNG at :1355; plus `diag.rs:844/855/872/986` |
| PR-8 | DEVIATION-RECORDED | 05:1750 "Amended 2026-09-04, T13 final review - the weather card was always there." plus 05:1766 "Owner ruling, 2026-09-05, where the third kind is disclosed." `src-tauri/src/netpolicy.rs:71 OUTBOUND` (three rows), `every_outbound_row_names_only_allowed_hosts`, `only_the_updater_is_not_user_initiated`. The General field hint survived T18 intact - `src/components/settings/General.tsx:850` "Flux asks Open-Meteo where that place is and what the weather there is; clearing this box stops both.", asserted by `pages.test.tsx:566 says what the weather place costs, at the field`. The 24-hour packet-capture run stays a per-release gate with no in-repo artifact |
| PR-9 | DEVIATION-RECORDED | 05:1774 "Implementation note (2026-09-04). 0.2 ships no updater, so there is nothing to turn off and the acceptance is met by the absence." No updater plugin in `src-tauri/tauri.conf.json`, no update field in `config.rs`; the manual-check sentence ships in `src/components/settings/About.tsx` and is tested by `src/components/settings/About.updates.test.tsx:34/39/45/50`; `docs/KNOWN-ISSUES.md:310`; `docs/release/manual-matrix.md:53`. PA-22 residue verified: `src-tauri/Cargo.toml:1-6` carries name, version, description, authors and no license/repository/homepage, recorded at `docs/KNOWN-ISSUES.md:358`, whose premise still holds (no `repository` in `package.json`, no URL in `README.md`) |
| AX-1 | IMPLEMENTED | `src/views/Overlay.tsx:447-459`; `src/views/Overlay.a11y.test.tsx:103 puts the caret in the input, in both layouts`, :112. Manual half is M-3 (05:1872) |
| AX-2 | IMPLEMENTED | `src/lib/a11y/focus.ts:81 useFocusTrap`, wired at `src/views/Overlay.tsx:444`; `Overlay.a11y.test.tsx:129 survives sixty presses and comes back to the input`, :146, :155; `src/lib/a11y/focus.test.ts:37/42/54`. T18's three controls are on Settings, which `src/App.tsx:503` renders instead of `Overlay` rather than inside it, so the overlay trap AX-2 describes and its stated cycle order are untouched |
| AX-3 | IMPLEMENTED | `src/components/SearchBar.tsx COUNT_MS = 250` and the polite region; `src/components/SearchBar.keys.test.tsx:413 says nothing until typing stops, then says the settled count`, :437 |
| AX-4 | IMPLEMENTED | `src/lib/a11y/contrast.ts:contrastRatio`/`composite`/`BARS`, `src/lib/a11y/contrastMatrix.ts:buildMatrix` (6,060 cells from `src/theme.css`); `src/lib/a11y/contrast.test.ts:72 enumerates every surface, dim, accent and wallpaper`, :89 `has no cell below its bar`, :116; `docs/a11y/contrast-matrix.md` gated by CI step "Accessibility docs are current" |
| AX-5 | IMPLEMENTED | `src/views/Overlay.motion.test.tsx:138 puts nothing in flight, on the loudest preset there is`, with `matchMedia` stubbed at :27 |
| AX-6 | IMPLEMENTED | `src/theme.css:313-345`, `src/lib/appearance.ts:resolveHighContrast`, `src/App.tsx:applyHighContrast`; `pages.test.tsx:1354`. Acceptance is manual M-8 |
| AX-7 | IMPLEMENTED | `src/lib/resultName.ts:31 accessibleName` per the 05:1466 ruling; `src/lib/resultName.test.ts:26/69/80/111/143` |
| AX-8 | IMPLEMENTED | `src/views/WidgetWindow.tsx:444-446`/:565; `src/views/WidgetWindow.keys.test.tsx:118/133/154/204/231/241`. T18's order picker honours this row explicitly - Up and Down buttons rather than a drag (`src/components/settings/General.tsx:QuickToggleOrder`), swept by `pages.test.tsx:1542 leaves nothing on General that only a pointer can reach`. The scripted keyboard-only run stays M-5 (05:1874) |
| AX-9 | DEVIATION-RECORDED | 05:1502 "Implemented 2026-09-04, T16, in halves." Reachability half `src/lib/a11y/sweep.ts:unreachableClickables`, swept at `Overlay.a11y.test.tsx:169/175/189/198/210/230` and now over the page T18 changed, `pages.test.tsx:1542`. The 24x24 px measurement is still not automated (jsdom has no layout) and stays a review item at `docs/KNOWN-ISSUES.md:516`. Note the class-recipe proxy `pages.test.tsx:1524 uses no sub-24px height utility on a settings control` renders only `Snippets`, so the three new General controls clear 24 px by construction (`controls.tsx:21 BUTTON_CLASS` h-8, `FIELD_CLASS` h-10, switch h-6 w-11) rather than by that test |
| AX-10 | IMPLEMENTED | `docs/a11y/greyscale-review.md`; the stale row carries the word `Gone` in `src/components/SearchBar.tsx`, asserted by `src/components/SearchBar.test.tsx:523-526` |
| AX-11 | IMPLEMENTED | `src/views/Overlay.tsx:568-570`/:610-620 scroll rather than clip; the `short:` viewport variant; `src/components/settings/Privacy.tsx:232` |
| KB-1 | IMPLEMENTED | `src-tauri/src/hotkeys.rs:491 KB1_ROWS` with the 05:611 amendment; `no_fallback_shadows_a_default_and_no_default_is_repeated`, `no_kb1_row_names_the_windows_key`, `the_config_defaults_are_the_kb1_rows`, `the_audio_cycle_default_is_the_registry_row` |
| KB-2 | IMPLEMENTED | `src-tauri/src/hotkeys.rs:491 KB1_ROWS` default `Ctrl+Space`; failure surfaced through `getHotkeyStatus` into `General.tsx RegistrationNote`; `Shortcuts.test.tsx:54`, `pages.test.tsx:265` |
| KB-3 | IMPLEMENTED | `src/components/settings/General.tsx useFallback` and its "Use X instead" button; `pages.test.tsx:265 offers the fallback when a shortcut is not registered`, `Shortcuts.test.tsx:175/198` |
| KB-4 | OUT-OF-SCOPE-BY-SPEC | uiAccess build - 05 9.2 / RL-4; manual M-9 |
| KB-5 | IMPLEMENTED | Ctrl+comma bound in `src/components/SearchBar.tsx`; `src/components/SearchBar.keys.test.tsx:336 calls the view swap and types no comma`, :348; the row is in `src/lib/keys.json` |
| KB-6 | IMPLEMENTED | Bare Ctrl+C in `src/components/SearchBar.tsx`; `SearchBar.keys.test.tsx:356 KB-6 / KB-15: Ctrl+C copies the row's canonical text` (:357/:366/:374/:386/:395) |
| KB-7 | IMPLEMENTED | `SearchBar.keys.test.tsx:293 binds %s in the search field` over `SEARCH_BAR_CHORDS`, negative control at :303; preview scroll keys in `src/components/QuickLook.tsx` |
| KB-8 | DEVIATION-RECORDED | 05:801 "Implemented 2026-09-04, T16, with three cells open." - the web row's Shift+Enter (private window), the not-running app row's Shift+Enter (launch elevated) and the window row's Ctrl+Enter (placement, WS-29, Horizon 2). `src/lib/sources/apps.ts`, `recents.ts:fileAlternates`, `shell.ts`; `src/lib/sources/alternates.test.ts:47/55/62/71/82/94/118` and :143 `closes no window, on any row - 03's non-goal 6`; `src/lib/keys.json` shows the open cells as em-dashes; `docs/KNOWN-ISSUES.md:509` |
| KB-9 | IMPLEMENTED | `src/components/SearchBar.tsx` space rule and hint strip; `src/components/SearchBar.quicklook.test.tsx:117-171` |
| KB-10 | IMPLEMENTED | `src/views/Overlay.escape.test.tsx:95 peels exactly one layer per press and hides only on the sixth` |
| KB-11 | IMPLEMENTED | `src/components/ConfirmDialog.tsx:63` focuses Cancel (test :44), :114; `src/components/SearchBar.clipboard.test.tsx:486/547`; `pages.test.tsx:799 confirms before clearing, naming the counts`, :1215 |
| KB-12 | IMPLEMENTED | `src/lib/keys.json` is the one list, rendered by `src/components/settings/About.tsx` and asserted by `src/components/settings/About.keys.test.tsx:22 shows every key, its label and what it does`, :35, :50; the chord side by `SearchBar.keys.test.tsx:159/163` against `SEARCH_BAR_CHORDS`/`CLIP_MODE_CHORDS` |
| KB-13 | IMPLEMENTED | `docs/a11y/transcript-kb13.md` generated by `src/lib/a11y/transcript.ts` through `src/components/SearchBar.transcript.test.tsx:116`, the Space and Esc pair driven in `src/views/Overlay.escape.test.tsx`; drift fails CI step "Accessibility docs are current" |
| KB-14 | IMPLEMENTED | `src/components/SearchBar.tsx` polite region present before it has text, mode aria-label at :1003-1011; `src/components/SearchBar.clipboard.test.tsx:195/505` |
| KB-15 | IMPLEMENTED | `docs/a11y/transcript-kb15.md` generated by `src/components/SearchBar.transcript.test.tsx:198 says what happened, once, politely`; failures stay assertive in `src/lib/notify.tsx` |

## T18 verification notes

1. §4.1 control table - both halves present. The three rows were added at
   05:924-926 and the controls exist: `AudioFavourites` (a `select` over
   `list_audio_devices`; `describe()` renders `Not connected (<shortId>)` for an
   unplugged favourite), the `audio_keep_comms_device` `SwitchRow`, and
   `QuickToggleOrder`. Tests: `pages.test.tsx:305/321/372/407/446/475/519`.
2. The rail is unchanged at ten entries; no page was added.
3. The backend already honoured all three - `src-tauri/src/audio_devices.rs:78
   roles_for`, :302 the favourites cycle, `src-tauri/src/toggles.rs:86
   in_draw_order` - so the only gap T18 closed was the writing surface.
4. `docs/KNOWN-ISSUES.md` carries no entry claiming these fields have no
   control, so nothing there went stale; the QT-2 entry rewritten at a2cbf55
   still matches the code (synthetic fixtures under `src-tauri/tests/fixtures/`,
   `quick_toggles_experimental` default off).
