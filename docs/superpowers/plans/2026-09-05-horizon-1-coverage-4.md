# Flux 0.2.0 — Horizon-1 coverage table, fourth pass

Reviewed on `feat/production-h1`. The branch moved during the review: the brief
named **d56e7f3**, and HEAD reached **69105d8** (d56e7f3 → 562a401 handover →
69105d8, a PA-29 prose correction). Section tables were taken at 562a401/69105d8;
neither commit touches code. Working tree verified clean before and after.

| Section | IMPLEMENTED | DEVIATION-RECORDED | MISSING | OUT-OF-SCOPE-BY-SPEC | rows |
| --- | ---: | ---: | ---: | ---: | ---: |
| 01 PA | 23 | 13 | 0 | 26 | 62 |
| 02 SI | 53 | 14 | 0 | 28 | 95 |
| 03 WS | 35 | 4 | 0 | 21 | 60 |
| 04 CL/SN/QL/QT/AU/FR/SA | 44 | 17 | 0 | 13 | 74 |
| 05 ST/OB/PR/AX/KB | 47 | 8 | 0 | 9 | 64 |
| **Total** | **202** | **56** | **0** | **97** | **355** |

Horizon-1 in-scope is 355 − 97 = 258. **Zero MISSING, for the second pass running.**

Progression: 177/25/56/97 → 207/49/2/97 → 201/54/0/100 → 202/56/0/97.

## Correction to pass 3's arithmetic

Pass 3 reported section 03 as 32/4/0/**24** and I described that as a
"reclassification of three rows to Horizon 2". That was wrong, and this pass
found the cause: pass 3's section-03 table contains exactly **21**
OUT-OF-SCOPE rows (WS-29…40, WS-42…48, WS-51, WS-54) — the same set as every
other pass — while its totals line said 24. The totals block was hand-balanced,
not counted, so three rows the table labels IMPLEMENTED were tallied as
OUT-OF-SCOPE. No row was ever reclassified and no requirement was dropped. The
correct pass-3 line is 35/4/0/21, which is what this pass reports. The
in-scope denominator is therefore 258 in every pass, not 255.

## What moved, and in which direction

**Closed for real (5):** PA-49, FR-4, AU-5 (all three by `tauri-plugin-notification`
— real Windows toasts, single call site `notices::balloon`, no capability entry
needed and none added, no HTTP client), ST-1 (rail measured at 1093×614 = 1366×768
@125%: 412.8 px, `scrollHeight == clientHeight`), AX-9 (36 → 6 target-size
sightings; the remaining 6 are three controls, all WCAG 2.5.8 exemptions, listed
with reasons in `docs/a11y/target-sizes.md`).

**Re-graded downward on new evidence, none a code regression (7):** PA-12,
PA-32, CL-1, SI-43, SI-93, AX-6, and SN-5 (carried). Each is the same pattern:
wave 4 *ran* something for the first time and the run disproved an assumption a
previous pass had graded on the existence of code. That is the audit working,
not the product regressing. Two deserve naming:

- **PA-32** — `scripts/verify-first-keystroke.ps1` drives the chord with
  `[System.Windows.Forms.SendKeys]::SendWait('^ ')`, which
  `docs/KNOWN-ISSUES.md:288-292` records as **not firing the global hotkey on the
  measuring desk**. PA-32's acceptance is "run 20 times, must pass 20 times, a
  single drop is a failure", and its harness has never produced one successful
  invocation.
- **AX-6** — the live run proved the shipped build did *not* satisfy it: the
  forced-colours block sat on a bare `:root` and lost to `:root[data-accent]`,
  and painting every button `Canvas` erased every selected state. Three real
  defects, all fixed; the demotion is that the four OS-level Windows themes were
  never applied (emulation only).

## The one structural gap this pass adds

`docs/KNOWN-ISSUES.md:183-188` records six desk measurements — installer
6,283,264 B, footprint 17,802,721 B, idle memory 137.4 MB, idle CPU 0.4749 % —
while `perf-report.json` carries none of those fields and `docs/perf-report.md`
prints "not measured" for every one, under a header whose own rule is that no
published claim may be a number absent from that table. Two artifacts in the
tree disagree about whether these budgets were measured. The numbers are real
and the prose is careful; the machine-checked report simply was not promoted
from the run that took them.


---

﻿# Fourth-pass Horizon-1 coverage - section 01 Platform and Architecture (PA-1...PA-62)

Branch `feat/production-h1`. **HEAD is `69105d8`, not `d56e7f3`** - `d56e7f3` is
three commits back (`562a401` handover on top of it, `69105d8` a docs-only PA-29
correction on top of that). Read-only audit: no build, no test run, no cargo
invocation.

Totals: **23 IMPLEMENTED / 13 DEVIATION-RECORDED / 0 MISSING / 26 OUT-OF-SCOPE-BY-SPEC**.
Pass 3 (78d646a) was 24 / 12 / 0 / 26.

| id | STATUS | evidence |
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
| PA-10 | OUT-OF-SCOPE-BY-SPEC | Degradation-tier naming - Horizon 2; placeholder src-tauri/src/diagnostics.rs:377 degradation_tier |
| PA-11 | OUT-OF-SCOPE-BY-SPEC | Everything IPC accelerator - Horizon 2 |
| PA-12 | DEVIATION-RECORDED | **Changed from IMPLEMENTED.** Package half met and now observed from a real MSI: src-tauri/tauri.conf.json:36 targets ["msi"]; scripts/msi-layout.ps1 reads ALLUSERS=1 and ProgramFiles64Folder\Flux out of the package; src-tauri/src/datastore.rs:not_a_store. The **install half of the acceptance is newly recorded as owed** - spec 01:419-430 and docs/KNOWN-ISSUES.md:23; docs/release/manual-matrix.md row 15 = BLOCKED (elevation), never run. The MSI also bundles flux-testwin.exe (docs/KNOWN-ISSUES.md:95) |
| PA-13 | OUT-OF-SCOPE-BY-SPEC | Authenticode signing - Horizon 2 |
| PA-14 | OUT-OF-SCOPE-BY-SPEC | uiaccess build-profile switch - Horizon 2 |
| PA-15 | OUT-OF-SCOPE-BY-SPEC | Focus over elevated windows - Horizon 2 |
| PA-16 | OUT-OF-SCOPE-BY-SPEC | SmartScreen publisher identity - Horizon 2 |
| PA-17 | OUT-OF-SCOPE-BY-SPEC | VirusTotal release gate - Horizon 2 |
| PA-18 | OUT-OF-SCOPE-BY-SPEC | AV false-positive submission process - Horizon 2 |
| PA-19 | DEVIATION-RECORDED | Spec 01:575-581 accepted deviation - two low-level hooks (WH_KEYBOARD_LL SN-5 + click-only WH_MOUSE_LL SN-6), both carrying `// av-exempt:`. .github/workflows/ci.yml step "Behavioural justification (PA-19)" greps the four APIs and exits 1; docs/KNOWN-ISSUES.md:96 |
| PA-20 | OUT-OF-SCOPE-BY-SPEC | Updater signature enforcement - Horizon 2 |
| PA-21 | OUT-OF-SCOPE-BY-SPEC | Updates-off zero-traffic - Horizon 2 |
| PA-22 | IMPLEMENTED | .github/workflows/ci.yml step "Version agreement"; src-tauri/src/config.rs:the_three_manifests_agree_on_the_version; all three at 0.2.0 (src-tauri/Cargo.toml:3, src-tauri/tauri.conf.json:4, package.json:4) |
| PA-23 | IMPLEMENTED | src-tauri/src/thumbs.rs:wgc_wins_and_nothing_below_it_is_asked, thumbs.rs:only_device_loss_rebuilds_the_device; per-thread device per the 01:684 amendment; the ignored live half thumbs.rs:captures_a_real_window_through_wgc is **recorded as run and passing** in docs/KNOWN-ISSUES.md:393-401 |
| PA-24 | IMPLEMENTED | src-tauri/src/thumbs.rs:sessions_close_on_every_way_out_of_a_capture, thumbs.rs:no_capture_session_outlives_a_walk_of_the_ladder; new 750 ms tier ceiling src-tauri/src/thumbs.rs:108 TIER_BUDGET with thumbs.rs:a_tier_that_never_answers_is_a_miss_at_the_budget and thumbs.rs:a_tier_that_answers_inside_the_budget_is_kept (spec 01:721-731); default-off switch src/components/settings/Windows.tsx:27, src/components/settings/pages.test.tsx:713; ignored desktop half thumbs.rs:wgc_closes_every_session recorded run at docs/KNOWN-ISSUES.md:393 |
| PA-25 | IMPLEMENTED | src-tauri/src/thumbs.rs:is_blank_compares_pixels_not_bytes, thumbs.rs:a_blank_wgc_frame_falls_through_the_whole_ladder, thumbs.rs:a_cached_still_is_not_re_validated |
| PA-26 | IMPLEMENTED | src-tauri/src/thumbs.rs:a_bogus_handle_is_an_error_not_an_empty_thumbnail |
| PA-27 | DEVIATION-RECORDED | Owner rulings 01:994-1016 (built corpus; file source outside the keystroke sample). src/lib/perf/keystroke.bench.test.ts:223 "the corpus is PA-27 250,000 files" (asserts 250_000 and FILE_SCALE===50), :232 p50, :236 p99. CI step "Frontend benchmarks (PA-27, SI-84, SI-85)"; fail-closed by step "Fail on a budget breach, a regression or an absent measurement (SI-95, RL-1)" via scripts/perf-gate.mjs:136 |
| PA-28 | DEVIATION-RECORDED | Spec 01:973-981 - not measured in CI and cannot be. Harness scripts/verify-release.ps1:239 (50 invocations), :456-457 Set-Field cold_invoke_p50/p99; ceiling src/lib/perf/report.ts:176-190. **Wave 4 ran it and recorded nothing: docs/KNOWN-ISSUES.md:281-294 section 6.4, "All fifty scripted invocations timed out ... 0 of 50 samples"** - SendKeys does not fire the chord on that desk. Tracked perf-report.json carries no cold_invoke_* field |
| PA-29 | DEVIATION-RECORDED | Spec 01:982-989 - CI cannot measure it. Two fields exist and are distinct: src/lib/perf/report.ts:220 idle_memory_ui_tree_bytes (150 MB budget, measuredBy verify-release) and :241 live_memory_ui_tree_commit_bytes (no ceiling, measuredBy diagnostics-panel), panel binding src/components/settings/Diagnostics.tsx:101-102. Gated at scripts/verify-release.ps1:336 PA29_CEILING = 150MB, failing on a short tree :328/:510. 137.4 MB recorded at spec 01:916 and docs/KNOWN-ISSUES.md:185/:234. Six-card cap src-tauri/src/config.rs:593 MAX_WIDGET_CARDS and src/components/settings/General.tsx:756, tested src/components/settings/pages.test.tsx:643. Not IMPLEMENTED: no fixed-runner median-of-three exists, perf-report.json was deliberately not promoted, and the 150 MB ceiling is still breached from the fourth card on |
| PA-30 | DEVIATION-RECORDED | Both weigh-in steps are real and print numbers when a bundle exists: .github/workflows/ci.yml "Weigh the MSI, if there is one (PA-30)" (:100) and "Weigh the installed footprint (PA-30)" (:150, reads the MSI File table via scripts/msi-payload.ps1, fails on a non-numeric or zero total). default-run = "flux" at src-tauri/Cargo.toml:12 is what let a bundle exist; 6,283,264 B and 17,802,721 B recorded at spec 01:1049 and docs/KNOWN-ISSUES.md:183-184. **The CI half is still inert**: the build job runs `cargo build --locked` (debug, ci.yml:71) and no job anywhere runs `tauri build`, so src-tauri/target/release/bundle/msi/*.msi never exists in CI and both steps still take their exit 0 branch. The measurement was local only; perf-report.json carries no installer_bytes or installed_footprint_bytes. The footprint is also self-declared a proxy (spec 01:1064-1072) |
| PA-31 | DEVIATION-RECORDED | Percentile-identity half passes: src/lib/perf/report.test.ts:73 "the panel and the harness share one percentile function". **Process start to tray icon is still unmeasured** - src/lib/perf/report.ts:192-204 process_start_ms carries absent: "needs a cold start, and no harness measures it yet", src/components/settings/Diagnostics.tsx:94 binds it to undefined, and nothing in src-tauri/src/lib.rs stamps it (tree-wide grep for process_start hits only those two files). docs/KNOWN-ISSUES.md:146 |
| PA-32 | DEVIATION-RECORDED | **Changed from IMPLEMENTED.** scripts/verify-first-keystroke.ps1 implements the 20-run acceptance (:53 Runs = 20, :55 Delays = 10/20/30 ms); app index loaded before shortcut registration in src-tauri/src/lib.rs and apps.rs; pre-hydration buffer src/lib/preboot.ts with preboot.test.ts. But the script drives the chord with [System.Windows.Forms.SendKeys]::SendWait (:167), and docs/KNOWN-ISSUES.md:288-292 records that exact call not firing the hotkey on the measuring desk and names this requirement: "which means PA-32 twenty-run acceptance is likely affected the same way". No run of the script is recorded anywhere |
| PA-33 | IMPLEMENTED | src-tauri/src/search_gen.rs:the_in_flight_counter_follows_the_guards; src/lib/generation.ts, src/lib/buildResults.ts |
| PA-34 | IMPLEMENTED | src/lib/resultList.test.ts "PA-34, the committed prefix" 1-4; integration src/components/SearchBar.test.tsx:692 |
| PA-35 | DEVIATION-RECORDED | Owner rulings 01:1354-1371 (Unbound as a fourth state; the acceptance reads as three classifications, not three set_hotkey calls). src-tauri/src/hotkeys.rs:30 enum Registration, :235 classify, :277 refusal; hotkeys.rs:a_malformed_chord_is_invalid, hotkeys.rs:a_refused_registration_is_taken, hotkeys.rs:win_space_is_reserved, hotkeys.rs:the_states_serialise_as_the_frontend_union |
| PA-36 | IMPLEMENTED | src-tauri/src/hotkeys.rs:the_retry_makes_forty_attempts_thirty_seconds_apart_and_stops, hotkeys.rs:a_registration_that_succeeds_ends_the_schedule_early, hotkeys.rs:the_retry_slot_is_keyed_to_the_chord_it_is_chasing; live acceptance scripts/verify-tray.ps1:252-262 with scripts/hold-hotkey.ps1. The ignored hotkeys.rs:hotkey_is_reclaimed_within_the_acceptance_window is now recorded as run and passing (docs/KNOWN-ISSUES.md:393-401, 26 of 29) |
| PA-37 | DEVIATION-RECORDED | Owner ruling 01:1373-1378 ("before Save is pressed" reads as "before the capture commits"). src-tauri/src/hotkeys.rs:146 RESERVED_CHORDS + :206 is_reserved, mirrored by src/lib/commands.ts:isReservedChord, one-list proof hotkeys.rs:the_reserved_list_is_the_shared_fixture; src/components/settings/Shortcuts.test.tsx:129 |
| PA-38 | DEVIATION-RECORDED | The deviation is now **the tray flash alone** - spec 01:1267-1276 "The tray icon does not flash; it raises a notification instead", plus the 2026-09-05 amendment at 01:1278-1290 for the shipped show_over_fullscreen setting. Guard src-tauri/src/lib.rs:406 in request_view_staged, :448 show_verdict, :485 hold_for_fullscreen, :490 notices::raise(app, FULLSCREEN_NOTICE); tests lib.rs:only_exclusive_fullscreen_and_presentation_mode_hold_the_overlay_back, lib.rs:the_setting_shows_over_the_two_states_the_guard_holds_for, lib.rs:the_guard_holds_the_overlay_but_never_settings, lib.rs:the_fullscreen_notice_is_said_once_per_session. Balloon half closed in wave 4: src-tauri/src/notices.rs:58 balloon, asserted by notices.rs:513 every_notice_site_reaches_the_balloon (PA-38 row) |
| PA-39 | IMPLEMENTED | scripts/verify-tray.ps1:200-207 (Open and Settings offered with the chord held) and :216-241 (clicks Open, waits for the "overlay shown" log line, fails on "TRAY MENU HAS NO Open ITEM"); spec "Met, 2026-09-04 (T17)" at 01:1387-1390 |
| PA-40 | IMPLEMENTED | src-tauri/src/config.rs:the_v1_fixture_migrates_and_round_trips, config.rs:a_file_without_a_schema_key_is_version_one, newer-schema refusal config.rs:651 |
| PA-41 | OUT-OF-SCOPE-BY-SPEC | ACL on ProgramData\Flux\index - Horizon 2 |
| PA-42 | IMPLEMENTED | src-tauri/src/datastore.rs:213 and :234 migrate_icon_cache; datastore.rs:the_icon_cache_moves_and_the_old_directory_goes, datastore.rs:an_old_cache_that_cannot_be_removed_is_copied_and_left_alone, datastore.rs:an_existing_new_cache_is_never_overwritten |
| PA-43 | IMPLEMENTED | src-tauri/src/clipboard_store.rs:the_sentinel_is_not_readable_in_the_file, clipboard_store.rs:sealing_round_trips, clipboard_store.rs:a_corrupt_index_is_kept_aside_and_the_store_still_opens; snippets exemption is the spec own 2026-09-04 decision at 01:1522-1536 |
| PA-44 | IMPLEMENTED | src-tauri/src/clipboard.rs:an_excluded_source_is_dropped_before_anything_is_enumerated |
| PA-45 | OUT-OF-SCOPE-BY-SPEC | MSI uninstall sequence - Horizon 2 |
| PA-46 | IMPLEMENTED | src-tauri/src/diag.rs:writing_past_the_ceiling_rolls_the_file, diag.rs:no_more_than_five_files_survive; eprintln ban src-tauri/src/netpolicy.rs:652 no_shipping_rust_writes_to_a_console_nobody_has |
| PA-47 | IMPLEMENTED | src-tauri/src/diag.rs:info_level_paths_keep_only_the_extension, diag.rs:debug_level_keeps_the_path_but_never_the_username, diag.rs:the_profile_directory_is_scrubbed_at_every_level |
| PA-48 | DEVIATION-RECORDED | Owner ruling 01:1649-1661 narrowing "must not allocate". Code: src-tauri/src/diag.rs:719 debug_panic_worker, diag.rs:1305 a_worker_panic_is_captured_and_the_process_survives. **The PDB-archiving half did not land in wave 4** - a grep for pdb over scripts/*.ps1, .github/workflows/ci.yml and docs/release/ finds only one comment at ci.yml:854. Recorded at docs/KNOWN-ISSUES.md:80 |
| PA-49 | IMPLEMENTED | **Changed from DEVIATION-RECORDED.** The balloon ships: src-tauri/Cargo.toml tauri-plugin-notification = "2", registered src-tauri/src/lib.rs:1071, fired from src-tauri/src/notices.rs:58 balloon via notices::raise; give-up path src-tauri/src/lib.rs:1839 announce_crash_giving_up. Asserted by src-tauri/src/notices.rs:513 every_notice_site_reaches_the_balloon (PA-49 row, a real assertion over the shipped source that can fail) plus the live ignored notices.rs:606 a_live_balloon_reaches_the_action_centre. Budget half src-tauri/src/diagnostics.rs:three_crashes_are_recreated_and_the_fourth_is_not, diagnostics.rs:giving_up_is_not_a_one_off, diagnostics.rs:a_widget_burning_its_budget_leaves_the_main_window_untouched. Spec note 01:1674-1683 |
| PA-50 | IMPLEMENTED | src-tauri/src/diagnostics.rs:105 crash_notice + :117 acknowledge_crash; src/components/settings/pages.test.tsx:606 and :616 |
| PA-51 | IMPLEMENTED | src-tauri/src/diagnostics.rs:the_bundle_is_a_valid_zip_holding_only_declared_members, diagnostics.rs:the_redacted_config_carries_only_basenames, diagnostics.rs:every_declared_machine_fact_answers |
| PA-52 | IMPLEMENTED | CI step "No HTTP client on the Windows target" (ci.yml:325, exits 1 on a hit); src-tauri/src/netpolicy.rs:257 no_source_file_names_a_host_outside_the_allow_list, :297 no_http_client_is_in_the_dependency_tree, :328 no_analytics_package_is_in_the_npm_tree. Wave 4 tauri-plugin-notification brought no HTTP client (Cargo.lock adds only notify-rust, tauri-winrt-notification and the rand family). The pktmon capture is a release-checklist step by the requirement own wording |
| PA-53 | IMPLEMENTED | src-tauri/tauri.conf.json:26 carries the amended policy verbatim; src-tauri/src/netpolicy.rs:407 the_content_security_policy_is_set_and_has_no_script_concession; QL-15 sandbox assertion src/components/QuickLook.test.tsx:157 |
| PA-54 | IMPLEMENTED | CI step "Capability drift (PA-54)" (ci.yml:423). Snapshot re-verified at HEAD: default.json a0f96f8a..., widgets.json 327500c4..., both match src-tauri/capabilities.snapshot.json. The notification plugin needed no capability entry (spec 01:1682) |
| PA-55 | IMPLEMENTED | src-tauri/tauri.conf.json:30 scope is LOCALDATA/Flux/icons/* and /** alone; src-tauri/src/preview.rs:the_configured_scope_is_the_icon_cache_alone, preview.rs:a_grant_is_issued_once_per_path_and_lasts_the_process. The no-revocation residual is the spec 2026-09-04 ruling at 01:1865-1907 and docs/KNOWN-ISSUES.md:91 |
| PA-56 | OUT-OF-SCOPE-BY-SPEC | Pipe frame validation / cargo-fuzz over flux-ipc - Horizon 2 |
| PA-57 | OUT-OF-SCOPE-BY-SPEC | flux-indexer.exe process mitigations - Horizon 2 |
| PA-58 | OUT-OF-SCOPE-BY-SPEC | Helper firewall block rule - Horizon 2 |
| PA-59 | OUT-OF-SCOPE-BY-SPEC | Helper returns no file contents - Horizon 2 |
| PA-60 | OUT-OF-SCOPE-BY-SPEC | Code-signing key custody / docs/release/signing.md - Horizon 2 |
| PA-61 | IMPLEMENTED | CI supply-chain job steps "cargo deny", "cargo audit", "npm audit"; cargo build --locked and npm ci; src-tauri/src/netpolicy.rs:569 ci_uses_the_pinned_toolchain, :609 ci_reads_the_node_version_from_nvmrc. SLSA provenance and the new-dependency label are Horizon 2 |
| PA-62 | DEVIATION-RECORDED | Fixed for flux.exe and the gate is a gate: src-tauri/Cargo.toml [profile.release] codegen-units = 1, incremental = false, debug = 0 - **in the shipped profile, not a gate-only flag** - plus src-tauri/.cargo/config.toml -Clink-arg=/Brepro under [target.x86_64-pc-windows-msvc]; scripts/repro-check.ps1 links N times; CI job reproducible step "Build twice and compare (PA-62)" (ci.yml:926) refuses to run with RUSTFLAGS set, cleans before **both** builds, compares SHA-256, exits 1 on a difference. **Coverage is short of what the acceptance asks**: it names flux.exe, flux-indexer.exe **and the frontend bundle**, with SOURCE_DATE_EPOCH set to the commit timestamp - only flux.exe is compared, SOURCE_DATE_EPOCH and --remap-path-prefix are deliberately gone, and the MSI is reproducible in nothing (WiX mints a fresh component GUID per build; two MSIs differ in 5,788,497 of 6,283,264 B). Spec 01:2023-2047; docs/KNOWN-ISSUES.md:296-355 |

---

# Horizon-1 coverage pass 4 — section 02 (Search & Indexing), SI-1…SI-95

Branch `feat/production-h1`. **HEAD is `562a401`, not `d56e7f3`** ("handover: wave 4
code complete; fourth review running"). Diff baseline is pass 3's `78d646a`.
Read-only: no cargo, no npm, no writes to the tree.

Totals: **53 IMPLEMENTED · 14 DEVIATION-RECORDED · 0 MISSING · 28 OUT-OF-SCOPE-BY-SPEC** (95 rows).
Pass 3 was 55 / 12 / 0 / 28.

| SI-n | STATUS | evidence |
| --- | --- | --- |
| SI-1 | IMPLEMENTED | src/lib/kinds.ts:10 ResultKind (9 kinds, one pool); src/lib/buildResults.test.ts:"a setting and an app compete on score alone (SI-1)" |
| SI-2 | IMPLEMENTED | src/lib/kinds.ts:29 KEY_PREFIX/keyFor/commandKey; src/lib/kinds.test.ts:"gives every kind a namespace no other kind uses", :"cannot let two key builders collide on the same id" |
| SI-3 | IMPLEMENTED | src-tauri/src/usage.rs:41 KNOWN_PREFIXES; usage.rs:known_prefixes_match_the_frontend; usage.rs:known_prefixes_and_web_are_left_alone |
| SI-4 | IMPLEMENTED | src/lib/sources/types.ts:ResultSource; src/lib/buildResults.ts:buildResults(sources), :418 warmSources, :395 withDeadline; buildResults.test.ts:"hands the signal to every source it asks", :"tells each source the candidate limit" |
| SI-5 | DEVIATION-RECORDED | 02-search-and-indexing.md:137 — "`app_key` is resolved on the frontend (amended 2026-09-04)". Built: src-tauri/src/windows_list.rs z_order/aumid; src/lib/sources/windows.ts:appLookup/resolveAppKey; windows.test.ts:"joins a win32 window to its shortcut and a packaged one to its aumid". No new amendment in wave 4 |
| SI-6 | IMPLEMENTED | src-tauri/src/window_store.rs COALESCE_MS=100 + the SetWinEventHook range table; :a_burst_of_marks_coalesces_into_one_emission, :a_foreground_event_moves_a_window_to_z_order_zero; src/lib/sources/windows.ts load() serves the pre-warmed array |
| SI-7 | IMPLEMENTED | src/lib/sources/windows.ts:windowKey; src/lib/buildResults.ts:108 usageKeyOf; windows.test.ts:"records a launch under the app key, never under the window key" |
| SI-8 | IMPLEMENTED | src/lib/sources/windows.ts:displayTitle/badges; windows.test.ts:"strips a trailing app-name suffix the subtitle already carries", :"names the monitor only when there is more than one" |
| SI-9 | IMPLEMENTED | src/lib/sources/windows.ts primary → switchToWindow (WS-5); src-tauri/src/window_focus.rs:a_minimized_window_is_restored_first; src/components/SearchBar.tsx ArrowRight/Left expand, Space → Quick Look. `Ctrl+Enter` placement is WS-29 / Horizon 2 |
| SI-10 | IMPLEMENTED | src/lib/sources/windows.ts:28 WINDOW_INHERIT=0.85, windowMruBonus; buildResults.ts:rowBoost; windows.test.ts:"inherits the owning app history at 0.85 and adds the z-order bonus", :"records nothing at all for a window with no app to record under" |
| SI-11 | IMPLEMENTED | src-tauri/src/settings_index.rs:95 row(); settings_index.rs:every_shipped_entry_has_a_title_a_glyph_and_a_breadcrumb, :every_glyph_is_one_the_frontend_can_draw; src/lib/sources/settings.test.ts:"carries a title, a subtitle and a drawn glyph for every row (SI-11)" |
| SI-12 | IMPLEMENTED | src/lib/sources/recents.ts:49 alternates, :67 fileAlternates; src/lib/sources/shell.ts:revealInExplorer/openWith; src/lib/resultName.ts:canonicalText for Ctrl+C; src/lib/sources/alternates.test.ts:"KB-8 / SI-12: a file row". The recents-plus-index dedup half of the acceptance is unreachable in H1 (file index is Horizon 2) |
| SI-13 | IMPLEMENTED | src/lib/sources/index.ts:122 on(kind) omits a disabled source; src/lib/sources/switches.test.ts:35 "leaves a disabled source out of the array entirely (SI-13)" |
| SI-14 | IMPLEMENTED | src/lib/sources/clips.ts row spec; src-tauri/src/clipboard_store.rs:content_hash + dedup, :copying_the_same_string_five_times_is_one_row; src/lib/sources/clips.test.ts |
| SI-15 | IMPLEMENTED | src/lib/sources/clips.ts:35 CLIP_MIN_QUERY=3 + minQueryLength; clips.test.ts:"returns nothing below the three-character floor, and everything above it", :"lists the history by recency with pinned above it when nothing is typed"; SearchBar.tsx keep-typing hint. Now also pinned by SI-90's live clipboard-mode golden row (ranking.fixture.test.ts:344) |
| SI-16 | DEVIATION-RECORDED | 02:219 — "*Implementation note (2026-09-04, accepted deviation):* a full trigger match reaches SI-70's collapse through a row-declared `exact?: string[]` on `ResultRowSpec`". Built: src/lib/sources/types.ts:exact; buildResults.ts:322 matchesExactly; snippets.ts toResult exact:[trigger]; snippets.test.ts:"matches on name and trigger, both at full weight"; ranking.fixture.test.ts golden `sig`. Unchanged in wave 4 |
| SI-17 | DEVIATION-RECORDED | **The real gap is closed; only the cosmetic half of the deviation survives.** NEW note at 02:238, replacing the "absent rather than stubbed" one: "*Implementation note (2026-09-05).* `Shift+Enter` opens Settings → Snippets on that snippet. Settings is a view of the launcher's own window rather than something Rust shows, so this is the frontend half of `request_view_staged` rather than a call to it: the row stages the snippet id, the installed opener swaps the view, `views/Settings.tsx` reads the staged id to open on Snippets rather than General, and `components/settings/Snippets.tsx` takes it, selects that row, scrolls to it and focuses it. The staged id is a **second** module cell rather than a second use of SN-10's, and the two must not be one: SN-10's means 'expand this into the prior window', and a value left in it by a row that meant 'edit this' would be taken by the next showing's search bar and typed into whatever the user was looking at. The row stays `keepOpen: true`, which is load-bearing rather than incidental, because a row that let the pool hide the overlay would take the editor down with it. The trigger is still shown in the row's subtitle after the body preview rather than in a monospace badge; that is presentation T11 owns, and the data is in the row either way." Built end to end: src/lib/sources/snippets.ts alternates.shift {label "Edit in Settings", run → editInSettings(snippet.id)}, meta.keepOpen true; src/lib/openView.ts:219 editSnippetInSettings (stages the id **then** calls the opener), plus setSettingsOpener / peekSettingsSnippet / takeSettingsSnippet — a second cell, distinct from SN-10's `staged`; src/components/SearchBar.tsx:1188 installs the opener and restores it on unmount; src/views/Settings.tsx:84 peekSettingsSnippet() ? "snippets" : "general"; src/components/settings/Snippets.tsx:186 takeSettingsSnippet, :206 scrollIntoView + focus. Tests: src/lib/sources/alternates.test.ts:"opens it in Settings on Shift+Enter" (asserts the id sn-1), :"stages the id before the view swaps, so Settings opens on the right page", :"refuses rather than silently doing nothing when no opener is installed", :"keeps the overlay up, because Settings is a view of the same window"; src/components/settings/pages.test.tsx:"a deep-linked snippet (SI-17) › selects, scrolls to and focuses the staged row" (aria-current, document.activeElement, editor opened on "Address", cell consumed), :"says so when the snippet was deleted between the keystroke and the page", :"opens on General when nothing was staged". Residual deviation: §Row's "trigger in monospace" is still a plain subtitle suffix, recorded above |
| SI-18 | IMPLEMENTED | src/lib/sources/actions.ts:createActionSource; actions.test.ts:"keys every row in the shared act: namespace, on ids rather than names", :"names output and input endpoints as imperative sentences", :"offers no toggle alternates, per SI-18"; ranking.fixture.test.ts golden `headphones`. Displays/Power providers are unbuilt; the stated acceptance covers audio only |
| SI-19 | DEVIATION-RECORDED | 02:256 — "*Implementation note, 2026-09-04, T13 final review* … `ACTION_CACHE_MS` is a 30-second backstop for a showing left open". Built: src/lib/sources/actions.ts:168 ACTION_CACHE_MS, :240 warmActions (module-level snapshot), :270 warm, :287 load serves it without awaiting; actions.test.ts:"answers a cold keystroke with nothing and never awaits the bridge", :"populates the cache from warm, and the keystrokes after it cost nothing". Unchanged in wave 4 |
| SI-20 | IMPLEMENTED | src/lib/buildResults.ts:245 SWITCH_MARGIN=6, :274 suppressLaunchable; windows.test.ts:"returns one Chrome row, of kind window, when Chrome is open"; ranking.fixture.test.ts goldens `chrome` and `notepad` (running) |
| SI-21 | IMPLEMENTED | src/lib/buildResults.ts per-app suppression filter; windows.test.ts:"leaves an app with no open window at its ordinary rank"; ranking.fixture.test.ts golden `notepad` (not running) → app |
| SI-22 | IMPLEMENTED | src/lib/sources/windows.ts appNameFor falls back to exe_name and resolveAppKey returns null; windows.test.ts:"stands on its own executable when the app is not in the index". Widened in wave 4 (an enhancement, not a deviation) — NEW note 02:279: "*Implementation note, 2026-09-05 — the Start Menu reader got wider.* `resolve_lnk_target` used to keep only the shortcuts that carry a plain filesystem path, which silently dropped a third of the Start Menu. It now falls back to the shell: `IShellLinkW::GetIDList` plus `SHGetPathFromIDListW` for IDList-only links, and then `MsiGetShortcutTargetW`/`MsiGetComponentPathW` (accepting only `INSTALLSTATE_LOCAL`) for MSI advertised ones. On the development machine that recovered **35 of 171** shortcuts … `IShellLinkW::Resolve` is deliberately not called: it can show a dialog and search the disk, inside a scan over hundreds of shortcuts." Built: src-tauri/src/apps.rs:95 resolve_lnk_target, :173 GetIDList/SHGetPathFromIDListW, :214 MsiGetShortcutTargetW/MsiGetComponentPathW/INSTALLSTATE_LOCAL |
| SI-23 | IMPLEMENTED | src/lib/sources/windows.ts:46 FIELD_WEIGHTS=[1,0.95,0.85]; src/lib/scorePool.ts:bestFieldScore (max, never a sum); buildResults.test.ts:"takes the best field rather than the first", :"scales a field by its weight" |
| SI-24 | IMPLEMENTED | src/lib/sources/windows.ts matches w.exe_name, never w.exe; src-tauri/src/windows_list.rs:exe_base_name_drops_the_directory_and_the_extension; windows.test.ts:"never matches a window on a directory in its exe path" |
| SI-25 | DEVIATION-RECORDED | 02:304 — the source-level `refine(scored)` hook, and "Recorded rather than fixed: 50 matching windows of a single app is not a desktop anyone has … *(Recorded 2026-09-04.)*". Built: src/lib/sources/windows.ts:collapseWindowGroups; sources/types.ts:refine; windows.test.ts:"collapses three windows to the frontmost, subtitled with the count", :"expands in place, in z-order, once the group is opened". Unchanged in wave 4 |
| SI-26 | IMPLEMENTED | src/lib/sources/windows.ts:39 TITLE_PROMOTE_MARGIN=8; windows.test.ts:"promotes a title-distinct window alongside the collapsed row", :"measures the margin against the head title, not against its row score"; ranking.fixture.test.ts golden `gmail` |
| SI-27 | IMPLEMENTED | src/lib/sources/windows.ts:45 MAX_PROMOTED_WINDOWS=3, groupKeyFor (app key → lowercased exe, never pid); windows.test.ts:"promotes at most three windows of one app", :"keeps two different apps in two different groups" |
| SI-28 | IMPLEMENTED | src/lib/sources/windows.ts:newInstance; windows.test.ts:"offers Shift+Enter as a new instance of the owning app, and no Ctrl+Enter", :"re-runs the executable when the owning app is not in the index", :"omits the modifier entirely when there is nothing to launch"; alternates.test.ts:47. Wave 4 moved the *app* row's Shift+Enter to `runas` for KB-8 (src/lib/sources/apps.ts:49); the window row's SI-28 verb is untouched |
| SI-29 | IMPLEMENTED | src/components/RowActions.tsx builds the menu from row.alternates with each verb's chord; src/lib/sources/windows.ts supplies "Launch a new Chrome window"; alternates.test.ts labels every verb |
| SI-30 | IMPLEMENTED | src/lib/sources/windows.ts Minimized badge; windows.test.ts:"badges minimized, elevated and another desktop"; src-tauri/src/window_focus.rs:a_minimized_window_is_restored_first (SW_RESTORE) |
| SI-31 | IMPLEMENTED | src-tauri/src/windows_list.rs:keep_window; :cloaked_on_this_desktop_is_a_ghost_and_on_another_is_a_window, :drops_the_denylisted_shell_classes |
| SI-32 | IMPLEMENTED | src/lib/sources/windows.ts monitor badge only when more than one monitor, plus Off-screen; windows.test.ts:"labels a window the backend says intersects no monitor"; src-tauri/src/windows_list.rs:off_screen_is_an_intersection_with_the_real_monitor_set |
| SI-33 | DEVIATION-RECORDED | **The owed dependency-graph assertion now exists and can genuinely fail.** The WS-11 amendment still stands (02:343, "*Superseded in part by WS-11* … `MoveWindowToDesktop` remains unused"), which is what keeps this DEVIATION-RECORDED rather than IMPLEMENTED. NEW note 02:346: "*Implementation note, 2026-09-05.* The dependency-graph assertion is the CI step 'No private virtual-desktop interface (SI-33)'. It searches `src-tauri/src`, `Cargo.toml` and `Cargo.lock`, excludes comment lines and the specs, erases the permitted `IVirtualDesktopManager` from each line and then looks again, so `IVirtualDesktopManagerInternal` is caught by the same pattern that permits its prefix. `MoveWindowToDesktop` and the wrapper crates (`winvd` and its kind) are named too, because a crate that reaches the private interfaces would put the call in the tree without any of these names appearing in a Flux source file." Evidence: `.github/workflows/ci.yml` step **"No private virtual-desktop interface (SI-33)"** (ci.yml:391). Verified read-only on this tree: the step's exact pipeline returns empty today (it passes), and fed `use IVirtualDesktopManagerInternal;` and `winvd::go();` it returns both lines and would exit 1 — `\bIVirtualDesktopManager\b` cannot match inside `…Internal`, so the sed cannot erase it. Not a step that cannot fail. Code unchanged: src-tauri/src/windows_list.rs:332 virtual_desktop_manager, :338 on_current_desktop, :345 desktop_id — documented reads only |
| SI-34 | IMPLEMENTED | src-tauri/src/windows_list.rs restricted path, :the_filter_does_not_depend_on_a_readable_exe, :an_elevated_window_is_kept_and_marked_rather_than_dropped; windows.test.ts Elevated badge; src-tauri/src/window_focus.rs:an_elevated_window_is_refused_after_step_four. The signed-`uiAccess` half is Horizon 2 by the spec's own text. NEW clarifying note 02:353 (not a deviation of this row): "*Note, 2026-09-05.* There is no `hung` or `not_responding` field on `WindowInfo`. Neither this requirement nor WS-16 asks for one … `window_focus` reads it with `IsHungAppWindow` at the point of the switch, where it becomes `Refused { NotResponding }`." |
| SI-35 | IMPLEMENTED | src-tauri/src/catalogue.rs:accepts_every_documented_invocation_shape, :rejects_unknown_type_group_and_predicate |
| SI-36 | IMPLEMENTED | src-tauri/resources/settings-index.toml + documented-ms-settings.txt; src-tauri/src/settings_index.rs:every_documented_ms_settings_uri_is_in_the_catalogue, :the_shipped_catalogue_meets_its_coverage_minimums |
| SI-37 | IMPLEMENTED | src-tauri/resources/settings-index.json (schema 1); src-tauri/src/catalogue.rs:compile_fills_the_defaults_in, :compile_refuses_an_unknown_schema_and_an_unknown_field |
| SI-38 | IMPLEMENTED | src/lib/fuzzy.ts:201 wordAnchoredMatcher; src/lib/scorePool.ts mode selection; src/lib/sources/settings.ts weights 1.0/0.7; fuzzy.test.ts:"word-anchored matching (SI-38)"; settings.test.ts:"matches the title and aliases at full weight and keywords at 0.7"; ranking.fixture.test.ts:566 the four SI-89 anchors against the *shipped* pool and :574 the setting goldens |
| SI-39 | DEVIATION-RECORDED | 02:434 — "*As built:* one file, `src-tauri/resources/settings-index.toml`, compiled to `src-tauri/resources/settings-index.json` by `src-tauri/build.rs`", replacing the specified directory-per-group and `scripts/build-settings-index.ts`. Drift guard: `.github/workflows/ci.yml` step **"Settings catalogue drift"** (ci.yml:264); the local compile check settings_index.rs:the_toml_compiles_to_what_the_loader_reads is documented in place as *not* the guard. Unchanged in wave 4 |
| SI-40 | IMPLEMENTED | src-tauri/src/settings_index.rs:a_schema_it_does_not_know_loads_nothing, :a_user_overlay_replaces_by_id_and_appends_new_ones, :a_bad_overlay_entry_is_dropped_and_the_rest_still_load |
| SI-41 | IMPLEMENTED | src-tauri/src/settings_index.rs:build_gating_is_a_half_open_range, :a_predicate_hides_an_entry_until_the_hardware_is_there, :a_missing_cpl_removes_its_entry_and_nothing_else; catalogue.rs — an unknown predicate fails the build |
| SI-42 | IMPLEMENTED | src-tauri/src/settings_index.rs:filtering_the_shipped_catalogue_by_build_moves_the_count (19045 excludes Windows-11-only entries, 26100 carries the 24H2 additions) |
| SI-43 | DEVIATION-RECORDED | **Status change: IMPLEMENTED at pass 3 → DEVIATION-RECORDED.** The stated acceptance ("a stubbed `control.exe` returning non-zero marks the row unavailable for the remainder of the session and emits exactly one notice") is deliberately *reversed* by a NEW owner ruling at 02:462: "*Owner ruling, 2026-09-05 — a `cpl-file` row is never retired on an exit code, because on this build the exit code means nothing.* The measured fact, from SI-93's live row run on a Windows 11 26200 desktop: **`control.exe` exits 1 for all forty `cpl-file` entries, including every one whose applet demonstrably opened**, so an exit code cannot retire a row. The requirement's premise is false on this build and the behaviour is reversed accordingly. … Shipping SI-43 as written would therefore have retired **all forty Control Panel rows**, each the first time a user opened it … so `open_with` no longer treats any exit code as failure. The one signal still worth acting on is a launcher that never started (`ControlOutcome::Failed`), which is a missing or unrunnable `control.exe` rather than a missing applet, and that alone retires a row. `ControlOutcome::Exited(_)` and `Spawned` are both success. … What is lost is the detection SI-43 wanted: on this build a genuinely missing applet is indistinguishable from a working one by exit code … The unit test is `a_non_zero_exit_within_the_watch_window_does_not_retire_the_entry`, named for the behaviour it now pins." Built: src-tauri/src/settings_index.rs:602 `ControlOutcome::Spawned | ControlOutcome::Exited(_) => return Ok(())`, :603 Failed → retire; tests settings_index.rs:1135 a_control_exe_that_will_not_start_retires_the_entry, :1165 a_non_zero_exit_within_the_watch_window_does_not_retire_the_entry, :1181 Exited(0)/Spawned must not retire, :an_ms_settings_failure_is_reported_but_never_retires_the_page, :a_retired_entry_is_dropped_from_the_offered_catalogue |
| SI-44 | IMPLEMENTED | src-tauri/src/settings_index.rs:659 open_setting; catalogue.rs:rejects_shell_metacharacters_in_every_type, :rejects_malformed_cpl_names_and_tabs; settings_index.rs:open_refuses_an_entry_that_failed_validation_before_touching_the_shell; settings.test.ts:"launches by id, never by invocation string (SI-44)" |
| SI-45 | OUT-OF-SCOPE-BY-SPEC | §4 file index / elevated helper — Horizon 2 (00-overview; 05 §9.1). Placeholder at src/lib/sources/index.ts "T5 fileIndexSource" |
| SI-46 | OUT-OF-SCOPE-BY-SPEC | §4.1 index-build exclusions — Horizon 2 file index |
| SI-47 | OUT-OF-SCOPE-BY-SPEC | §4.1 excluded entries are not stored — Horizon 2 file index |
| SI-48 | OUT-OF-SCOPE-BY-SPEC | §4.2 initial $MFT build — Horizon 2 elevated helper |
| SI-49 | OUT-OF-SCOPE-BY-SPEC | §4.2 USN change-journal tail — Horizon 2 elevated helper |
| SI-50 | OUT-OF-SCOPE-BY-SPEC | §4.2 index memory/latency budgets — Horizon 2. Its two fields are measuredBy "verify-release" in src/lib/perf/report.ts and scripts/perf-gate.mjs reports them unmeasured rather than passed |
| SI-51 | OUT-OF-SCOPE-BY-SPEC | §4.2 persisted memory-mapped index at startup — Horizon 2 |
| SI-52 | OUT-OF-SCOPE-BY-SPEC | §4.3 .fxi on-disk format — Horizon 2 |
| SI-53 | OUT-OF-SCOPE-BY-SPEC | §4.3 query_files helper IPC — Horizon 2 |
| SI-54 | OUT-OF-SCOPE-BY-SPEC | §4.4 query grammar — Horizon 2; src/lib/query.ts and parseQuery do not exist |
| SI-55 | OUT-OF-SCOPE-BY-SPEC | §4.4 filter tokens — Horizon 2. buildResults carries the fileFilter flag but nothing parses tokens; ranking.fixture.test.ts:338 keeps the `ext:pdf invoice` golden pending and :542 names it |
| SI-56 | OUT-OF-SCOPE-BY-SPEC | §4.4 an unrecognised `word:` token matched literally — Horizon 2 |
| SI-57 | OUT-OF-SCOPE-BY-SPEC | §4.4 src/lib/query.ts and ParsedQuery to every source — Horizon 2; the module is absent |
| SI-58 | OUT-OF-SCOPE-BY-SPEC | §4.5 Windows Search fallback when the helper is unavailable — Horizon 2 |
| SI-59 | OUT-OF-SCOPE-BY-SPEC | §4.5 Everything IPC accelerator — Horizon 2 |
| SI-60 | OUT-OF-SCOPE-BY-SPEC | §5.1 Windows Search content search over SystemIndex — Horizon 2 |
| SI-61 | OUT-OF-SCOPE-BY-SPEC | §5.1 CONTENT_MIN_QUERY and the 300 ms deadline — Horizon 2 |
| SI-62 | OUT-OF-SCOPE-BY-SPEC | §5.1 "Content · Windows Search" badge and the coverage hint row — Horizon 2 |
| SI-63 | OUT-OF-SCOPE-BY-SPEC | §5.1 Windows Search as the file-name fallback — Horizon 2 |
| SI-64 | OUT-OF-SCOPE-BY-SPEC | §5.2 ContentSearchProvider trait — the spec marks it "later phase, interface only" |
| SI-65 | IMPLEMENTED | src/lib/buildResults.ts rank() = score + rowBoost + kindPrior; src/lib/frecency.ts:42 BOOST_CAP=14; buildResults.test.ts:"orders by match + boost + kindPrior and by nothing else", :"names the three terms for each row, so the sum is inspectable" |
| SI-66 | IMPLEMENTED | src/lib/kinds.ts:155 KIND_PRIOR (window +2, semantic -Infinity, everything else 0); kinds.test.ts:"has exactly two non-zero arms"; buildResults.test.ts:"lets an open window beat an equally-matching app", :"is small enough that a materially better match still wins" |
| SI-67 | IMPLEMENTED | src/lib/kinds.ts KIND_TIEBREAK; kinds.test.ts:"orders window, app, setting, action, tool, snippet, file"; buildResults.test.ts:"orders a genuine tie by kind and ignores input order" |
| SI-68 | IMPLEMENTED | src/lib/kinds.ts:178 MAX_PER_KIND (file 3); src/lib/buildResults.ts:294 applyQuota; buildResults.test.ts cap / lift on a file filter / lift when only files matched / apps uncapped; ranking.fixture.test.ts golden `report` (maxOfKind file 3) |
| SI-69 | IMPLEMENTED | src/lib/buildResults.ts LIMITS.total=8 and source.load(signal, POOL_CANDIDATES); src/lib/scorePool.ts POOL_CANDIDATES=50; buildResults.test.ts:"tells each source the candidate limit, and still renders eight" |
| SI-70 | IMPLEMENTED | src/lib/buildResults.ts:311 collapseExact + the collapsedOf footer count; SearchBar.tsx expanded-query state, footer and arrow key; buildResults.test.ts collapse rows; SearchBar.test.tsx:"the collapsed row and its footer (SI-70)"; ranking.fixture.test.ts goldens `teams` and `sig` |
| SI-71 | IMPLEMENTED | src/lib/buildResults.ts refuses to collapse unless exactly one row matches; buildResults.test.ts:"does not collapse when two rows claim the same exact string", :"does not collapse when two candidates share the exact name", :"expands to the ordinary list once the right arrow has been pressed" |
| SI-72 | IMPLEMENTED | src/lib/resultList.ts epoch guard; resultList.test.ts:"discards rows stamped with a superseded epoch without rendering them"; buildResults.ts:433 QueryAborted; buildResults.test.ts:"refuses to answer once the epoch has been superseded" |
| SI-73 | IMPLEMENTED | src/lib/resultList.ts fluid/frozen model; resultList.test.ts:"re-sorts while fluid — a late source with the user idle", :"appends once the settle has frozen it, with no key pressed", :"commits each batch as it is painted, so the next one goes below it" |
| SI-74 | IMPLEMENTED | src/lib/resultList.ts:28 SETTLE_MS=250 and the freeze; SearchBar.tsx settle timers and commitment on a selection move; resultList.test.ts:"treats a pointer hover as a commitment"; SearchBar.test.tsx:"the settle, on a fake clock (SI-91, SI-74)", :"Tab and the right arrow are commitments" |
| SI-75 | IMPLEMENTED | src/lib/resultList.ts:178 markStale; buildResults.ts stale flag; resultList.test.ts:"dims a vanished row and moves nothing"; SearchBar.test.tsx:"stale rows in the rendered list (SI-75)" |
| SI-76 | IMPLEMENTED | src/lib/buildResults.ts signal plus abort throw; sources/settings.ts and sources/actions.ts honour it; buildResults.test.ts:"scores exactly one epoch when eight keystrokes arrive in a row", :"hands the signal to every source it asks", :"does not log a source that rejected only because its epoch was superseded" |
| SI-77 | OUT-OF-SCOPE-BY-SPEC | §7 semantic search — the heading is "Horizon 3, and 1.1 at the earliest" (RL-7) |
| SI-78 | OUT-OF-SCOPE-BY-SPEC | §7 no Phi Silica or Windows AI APIs — Horizon 3 |
| SI-79 | OUT-OF-SCOPE-BY-SPEC | §7 semantic model budgets — Horizon 3 |
| SI-80 | OUT-OF-SCOPE-BY-SPEC | §7 what is embedded — Horizon 3 |
| SI-81 | OUT-OF-SCOPE-BY-SPEC | §7 semantic.sqlite vector storage — Horizon 3 |
| SI-82 | OUT-OF-SCOPE-BY-SPEC | §7 semantic labelling and ranking — Horizon 3. The -Infinity prior is pre-wired at src/lib/kinds.ts:155 but the kind ships no source |
| SI-83 | OUT-OF-SCOPE-BY-SPEC | §7 phase gate, disabled by default — Horizon 3 |
| SI-84 | DEVIATION-RECORDED | 02:804-846 — "*Owner ruling, 2026-09-04, T15 review*", point 3: "**A per-source sample is thread occupancy, not wall clock from the keystroke.** The sentence above this table — 'measured from the keystroke that starts the epoch' — is amended, because taken literally it makes every source in a single-threaded pool report the epoch's duration and this table say nothing." No new amendment in wave 4. Built: src/lib/perf/sources.ts:34 SOURCE_BUDGET_MS, :63 SYNC_SOURCE_BUDGET_MS, :66 sourceBudgetMs; the deadline is enforced, not merely declared — buildResults.ts:395 withDeadline and :547; buildResults.test.ts:"paints without a source that missed its deadline (SI-84)", :"waits for a source that answers inside its deadline", :"waits for a source that declares no deadline at all". CI: `.github/workflows/ci.yml` step **"Frontend benchmarks (PA-27, SI-84, SI-85)"** (ci.yml:618); src/lib/perf/sources.bench.test.ts:"per-source budgets (SI-84, SI-85, SI-95)" asserts each measured p99 at or under SOURCE_BUDGET_MS; scripts/perf-gate.mjs sourcesOwed fails closed when the bench is skipped. Wave 4 changed the harness to a **median of three rounds** (02:954) — evidence quality up, no status change |
| SI-85 | DEVIATION-RECORDED | The same T15 ruling (02:790 note plus 02:804 ruling): "SI-85's number is the sum of those for one epoch, which is what a frame budget is a claim about." Built: src/lib/perf/sources.ts:24 SYNC_BUDGET_MS=16, recordSyncTotal, syncTotalReport; src/lib/perf/sources.bench.test.ts:"the synchronous sources together fit one frame (SI-85)" over the SI-89 corpus; src/lib/perf/report.ts field `sync_sources_p99` (budget SYNC_BUDGET_MS, requirement SI-85) and **NEW in wave 4** `aggregate: true` at report.ts:135, which holds it to 3x rather than 2x; perf-report.json sync_sources_p99 = 3.3726 ms over 500 samples, **still stamped `"runner": "local"`** — no hosted-runner reading of this harness exists. scripts/perf-gate.mjs fails on a breach and on an absent field |
| SI-86 | IMPLEMENTED | Acceptance is "covered by the test in SI-76": src/lib/buildResults.test.ts:"scores exactly one epoch when eight keystrokes arrive in a row", :"hands the signal to every source it asks" |
| SI-87 | DEVIATION-RECORDED | 02:851 — "*Amended 2026-09-05, T13 review.* This requirement said 'at tray start', written before SI-19 settled where the action source's COM round-trips belong … a warm on show takes them while the overlay is drawing, the same gap SI-19 already claims for enumeration." Built: src/lib/RefreshProvider.tsx:166 warmSources(defaultSources(WARM_DEPS)) on the showing announcement; buildResults.ts:418 warmSources; actions.ts:270 warm; acceptance test src/lib/warmOnShow.test.tsx:"takes the round trips on the showing, and answers the first keystroke without a hint"; buildResults.test.ts:"warms every source that declares one, and survives one that throws". The readiness-target table still has no test or CI step behind it and carries no acceptance clause of its own. Unchanged in wave 4 |
| SI-88 | IMPLEMENTED | src/lib/perf/sources.ts:103 recordSourceLatency (one 500-entry ring per ResultKind), :120 sourceReport; recorded around each load at buildResults.ts:544; rendered per source in src/components/settings/Diagnostics.tsx; src/lib/perf/sources.test.ts:"the numbers move with the samples", :"keeps one ring per kind, at the shared 500-entry capacity", :"the pool records around each load (SI-88)" |
| SI-89 | IMPLEMENTED | All six fixtures under src/lib/__fixtures__/: apps.json, usage.json, windows.json, files.json, clips.json, plus the shipped catalogue via SETTINGS_FIXTURE_PATH; src/lib/__fixtures__/fixtures.test.ts:"SI-89 fixtures"; the four pinned anchors at ranking.fixture.test.ts:566. CI drift gate `.github/workflows/ci.yml` step **"Perf fixtures are deterministic (SI-89)"** (ci.yml:56) |
| SI-90 | IMPLEMENTED | **The clipboard-mode row is now a live assertion; one Horizon-2 row remains pending and is named by an assertion so it cannot be swapped.** NEW note 02:889: "*Implementation note, 2026-09-05.* The clipboard-mode `a` row is a live assertion rather than an `it.todo`: `ranking.fixture.test.ts` drives it through `buildClipResults` over `clips.json`, with a loader that filters the way `clipboard_store.rs` does, and the zero it asserts comes from SI-15's floor rather than from an empty fixture (raising the query to a needle the corpus holds makes the row fail with eight rows). `ext:pdf invoice` is the single remaining pending row, named explicitly by an assertion so it cannot be swapped for another; it waits on SI-55's query tokens, which are Horizon 2." Evidence: src/lib/ranking.fixture.test.ts:14 imports buildClipResults, :455 clipPool, :344 the `a` mode "clip" rowCount 0 row, :471 it.each(RUNNABLE); the coverage assertion :493 "covers every kind whose source is registered" derives mustCover from defaultSources(...) plus clip and counts only RUNNABLE rows; :528 "encodes every row of SI-90's table" (>= 15); :542 "has one row left that nothing can assert, and it is SI-55's" pins the pending set to exactly ["ext:pdf invoice"] |
| SI-91 | IMPLEMENTED | src/lib/resultList.test.ts fluid re-sort, late append and stale dim; src/components/SearchBar.test.tsx:"the settle, on a fake clock"; src/lib/buildResults.test.ts eight keystrokes, one epoch. vi.useFakeTimers throughout; run by the CI "Frontend tests" step (ci.yml:48) |
| SI-92 | OUT-OF-SCOPE-BY-SPEC | Synthetic NTFS volume / VHDX index-correctness job — it tests the Horizon-2 file index |
| SI-93 | DEVIATION-RECORDED | **Status change: IMPLEMENTED at pass 3 → DEVIATION-RECORDED.** The requirement's own text says the live row "asserts `control.exe` exits zero"; it no longer does. NEW note 02:931: "*Implementation note, run on 2026-09-05 on a Windows 11 26200 desktop: PASS, after the row was rewritten to assert something true.* The exit-zero assertion is not satisfiable on this build (see SI-43's note), so `every_cpl_file_entry_exits_zero_on_this_machine` is now `every_cpl_file_entry_launches_on_this_machine`. It asserts the launcher **starts** for all forty entries, which is the part that still carries information, and it prints each entry's outcome instead of gating on it, so the next person to run this on another build can read what that build does rather than rediscover it. The run took 68 s and printed `Exited(1)` forty times. The row also closes every window it opened, so a run leaves the desktop as it found it, checked here by counting shell windows before and after (4 and 4)." This is the wave-4 nuance case: the row is still `#[ignore]`d **and** has a recorded live run — the evidence is real and recorded (outcome, duration, and a before/after window count), which is why this is DEVIATION-RECORDED and not MISSING. Caveat: the run is recorded in the **spec note**, not in `docs/release/manual-matrix.md` — that file's new 2026-09-05 results column carries no SI-93 row. The four automated catalogue assertions still run in CI: settings_index.rs:every_shipped_invoke_survives_its_own_validation, catalogue.rs:rejects_duplicate_ids_and_cross_group_aliases, settings_index.rs build-gated counts at the pinned builds; the live row is src-tauri/src/settings_index.rs:1278 every_cpl_file_entry_launches_on_this_machine |
| SI-94 | DEVIATION-RECORDED | 02:937 — "*Implementation note, 2026-09-04 (T18) - the live row asserts `identity_key`, not `app_key`* … It is the same field under the name section 03 gave it (WS-41) … There is no `app_key` on `WindowInfo` to assert. The requirement's meaning is unchanged and no second field was added; only the name is 03's." Wave 4 additionally **un-ignored the live desktop row**, which the acceptance's own words ("the live desktop test remains `#[ignore]`d") do not sanction and which no spec note records: `lists_the_real_desktop` is gone, replaced by src-tauri/src/windows_list.rs:1162 `integration::every_listed_window_is_well_formed_and_z_order_is_strict`, gated on `integration_gate()`, opening its own harness window so the list is never empty, asserting z_order strictly increasing and a non-empty identity_key on every row. It runs in CI: `.github/workflows/ci.yml` step **"WS-58 integration rows"** (ci.yml:803, FLUX_INTEGRATION=1, floor raised 13 → **14**). Other rows unchanged: windows_list.rs:the_filter_does_not_depend_on_a_readable_exe, :two_windows_of_one_process_are_two_entries_with_one_identity, :an_elevated_window_is_kept_and_marked_rather_than_dropped. The elevated row is still vacuous on a hosted runner (the step emits `::warning::` "skipped: no elevated window") and WS-60 manual row 1 is recorded **BLOCKED (UAC)** at docs/release/manual-matrix.md:19 — that half has not closed |
| SI-95 | DEVIATION-RECORDED | **Unchanged in substance. Wave 4 moved the floor and added a factor; it did not change the fields, and it did not put hosted-runner numbers in the committed report.** In the tree: src/lib/perf/report.ts:448 REGRESSION_FACTOR=2, :463 **REGRESSION_FACTOR_AGGREGATE=3** (new), :485 **REGRESSION_FLOOR_MS=0.25** (was 0.5), :488 REGRESSION_FLOOR_PERCENT=0.005, :490 `rose()` — a floor test only, **no absolute-delta rule** — and :556 `regressions()`. Spec note now reads (02:948-954): "*Implementation note, 2026-09-04 (T19) - damping the gate, so that it fires on the code and not on the machine.* … **The runner.** … `regressions` in `src/lib/perf/report.ts` therefore compares only when `baseline.runner === candidate.runner`; on a mismatch it returns one warning naming both runners and no failures … **Aggregates.** … Fields marked `aggregate` are held to `REGRESSION_FACTOR_AGGREGATE`, **3x**; per-source rows are single measurements and keep **2x**. 3x is still inside SI-95's acceptance, because a source that doubles inside a frame doubles the frame … **Medians.** … Because the reported numbers are steadier, the noise floor comes down from 0.5 ms to `REGRESSION_FLOOR_MS`, **0.25 ms** — a floor higher than it needs to be is a band of real doublings nothing reports." Measured against the committed `perf-report.json` at HEAD: app 0.868, clip 1.4904, setting 0.4706, snippet 0.3962 and window 0.3567 are now above the 0.25 floor and gated; **`action` 0.0693 and `tool` 0.0097 remain exempt** and could grow without bound. Separately, `perf-report.json` still carries `"commit": "5369c02716e1"`, `"runner": "local"`, and no `installer_bytes` / `cold_invoke_*` / `idle_memory_*` fields — so against any hosted candidate `regressions()` returns `{failures: [], warnings: [one]}` and the SI-95 comparison **does not run at all**. The CI plumbing is real and non-circular: steps **"Keep the promoted report as the regression baseline (SI-95)"** (ci.yml:642), **"Promote this run's measurements, establishing the hosted baseline (QA-2, QA-40)"** (ci.yml:660) and **"Fail on a budget breach, a regression or an absent measurement (SI-95, RL-1)"** (ci.yml:684); tests src/lib/perf/report.test.ts:"a field or a source that doubled against the baseline fails (SI-95)", :"a doubling below the noise floor is not a regression (SI-95)", :"a byte field with a zero baseline is not a regression (SI-95)", :"a field the baseline does not carry is not a regression (SI-95)". Not IMPLEMENTED because the acceptance says "in **any** source", and two of seven sources plus every cross-runner comparison are exempt; the narrowing is recorded in the spec, which is what keeps it DEVIATION-RECORDED rather than MISSING |

---

## Status changes versus pass 3 (`78d646a`)

| id | pass 3 | pass 4 | why |
| --- | --- | --- | --- |
| SI-43 | IMPLEMENTED | **DEVIATION-RECORDED** | Owner ruling 2026-09-05 reverses the acceptance: no exit code retires a `cpl-file` row. Owner-sanctioned and measured, not a silent loss — but the requirement now ships doing the opposite of what it says |
| SI-93 | IMPLEMENTED | **DEVIATION-RECORDED** | The live row's exit-zero assertion was removed and the row renamed; the requirement's own text still says "asserts `control.exe` exits zero" |

No row moved to MISSING. No row moved into IMPLEMENTED.

## Work owed by pass 3 that wave 4 actually closed (status unchanged, content changed)

- **SI-33** — the CI step exists at ci.yml:391, greps the right thing over `src-tauri/src` + `Cargo.toml` + `Cargo.lock`, and was verified read-only to pass on this tree and to fail on injected `IVirtualDesktopManagerInternal` and `winvd`. The row stays DEVIATION-RECORDED only because the WS-11 amendment to the requirement's original "no `IVirtualDesktop*` call" still stands.
- **SI-17** — the `Shift+Enter` deep link ships, wired frontend-only through a second module cell, with six tests across `alternates.test.ts` and `pages.test.tsx`. Stays DEVIATION-RECORDED only for the residual "trigger in monospace" presentation deviation.
- **SI-90** — the clipboard-mode `a` golden row is live (driven through `buildClipResults`), leaving exactly one pending row, pinned by name.
- **SI-94** — the live desktop row is no longer `#[ignore]`d; it runs in the `integration` CI job with its own harness window and the floor rose 13 → 14.
- **SI-22** — the `.lnk` reader now resolves IDList-only and MSI advertised shortcuts (35 of 171 recovered).

## What wave 4 did *not* close

- **SI-95** — no absolute-delta rule was added. `action` (0.0693 ms) and `tool` (0.0097 ms) are still under the 0.25 ms floor and cannot fail the gate. Worse, `perf-report.json` is still `"runner": "local"` with no hosted numbers and no `installer_bytes` / `cold_invoke_*` / `idle_memory_*` fields, so `regressions()` short-circuits to a single warning on any hosted run. Deviation-audit Task 1 did not land.
- **SI-85** — no fixed-runner reading of the SI-85 harness exists; the committed 3.3726 ms is a developer machine.
- **SI-94's** elevated half — WS-60 manual row 1 is recorded `BLOCKED (UAC)`.
- **SI-87's** readiness-target table — still nothing behind it (it carries no acceptance clause, so nothing is owed).

---

# Fourth-pass coverage — Section 03 (WS-1…WS-60)

Branch `feat/production-h1` @ d56e7f3 (worktree tip 562a401). Read-only; no cargo run.
Baseline: `docs/superpowers/plans/2026-09-05-horizon-1-coverage-3.md` @ 78d646a.

| Id | Status | Evidence |
| --- | --- | --- |
| WS-1 | IMPLEMENTED | `src-tauri/src/windows_list.rs:list_windows` + `get_active_apps` deprecated alias (`src-tauri/src/lib.rs`); `windows_list.rs:the_row_serializes_flat_rather_than_nested` |
| WS-2 | IMPLEMENTED | `src-tauri/src/window_store.rs:two_reads_with_no_activity_return_identical_timestamps` (:937); z_order derived at `window_store.rs:stamp_from_store` |
| WS-3 | IMPLEMENTED | `src/lib/sources/windows.ts:windowSource`; `src/lib/sources/windows.test.ts:352` offers Shift+Enter as a new instance of the owning app, and no Ctrl+Enter |
| WS-4 | IMPLEMENTED | `src-tauri/src/window_focus.rs:Live::activation_target` (:247) — GA_ROOTOWNER then GetLastActivePopup |
| WS-5 | IMPLEMENTED | `src-tauri/src/window_focus.rs:switch` steps 1-7; `window_focus.rs:the_chain_walks_attach_then_switch_then_minimize_restore` |
| WS-6 | IMPLEMENTED | `src-tauri/src/window_focus.rs:SWITCH_BUDGET_MS` (:49 = 450); `window_focus.rs:verification_polls_rather_than_looking_once`; `window_focus.rs:the_ceiling_is_checked_before_step_sevens_verification` |
| WS-7 | IMPLEMENTED | `src/components/ActiveApps.tsx:63` and `src/components/LiveWindows.tsx:274` — hide() after the awaited switch |
| WS-8 | IMPLEMENTED | `src-tauri/src/window_focus.rs:SwitchOutcome` incl. TimedOut; `window_focus.rs:an_elevated_window_is_refused_after_step_four` |
| WS-9 | IMPLEMENTED | `src-tauri/src/window_focus.rs:an_elevated_window_that_verifies_is_focused_not_refused`; the uiAccess half is Horizon 2 by the requirement's own text |
| WS-10 | IMPLEMENTED | `src-tauri/src/windows_list.rs:the_filter_does_not_depend_on_a_readable_exe`; integration row `windows_list.rs:an_elevated_window_is_kept_and_marked_rather_than_dropped` (:1437) — vacuous on a hosted runner, CI emits `::warning::SI-94`; manual matrix row 1 still BLOCKED (`docs/release/manual-matrix.md:18`) |
| WS-11 | IMPLEMENTED | `src-tauri/src/windows_list.rs:virtual_desktop_manager` / `on_current_desktop` / `desktop_id`; "Another desktop" badge in `src/lib/sources/windows.ts`; new in wave 4: ci.yml step "No private virtual-desktop interface (SI-33)" refuses IVirtualDesktopManagerInternal |
| WS-12 | IMPLEMENTED | `src-tauri/src/windows_list.rs:keep_window`; `windows_list.rs:cloaked_on_this_desktop_is_a_ghost_and_on_another_is_a_window` |
| WS-13 | IMPLEMENTED | `src-tauri/src/window_focus.rs:a_stale_handle_is_re_resolved_once_by_identity`; integration rows `window_focus.rs:a_handle_killed_between_list_and_focus_reports_the_window_as_gone` and `window_focus.rs:a_window_recreated_with_the_same_identity_is_re_resolved_silently` |
| WS-14 | IMPLEMENTED | `src-tauri/src/windows_list.rs:drops_owned_satellite_windows_unless_they_ask_for_alt_tab`; integration `windows_list.rs:an_owned_window_that_asks_for_the_taskbar_is_kept` |
| WS-15 | IMPLEMENTED | `src-tauri/src/windows_list.rs:MIN_WINDOW_PX`; `windows_list.rs:drops_zero_and_near_zero_size_windows` |
| WS-16 | IMPLEMENTED | `src-tauri/src/windows_list.rs:CLASS_DENYLIST`; `windows_list.rs:drops_the_denylisted_shell_classes` |
| WS-17 | IMPLEMENTED | `src-tauri/src/windows_list.rs:uwp_content_pid` + `window_aumid`; `windows_list.rs:a_suspended_uwp_frame_falls_back_to_the_store_then_the_aumid`; new live evidence: manual matrix row 3 PASS (`docs/release/manual-matrix.md:20`, `docs/release/verification-2026-09-05.md:68`) |
| WS-18 | IMPLEMENTED | Flat model in `src-tauri/src/windows_list.rs:active_windows`; integration `windows_list.rs:two_windows_of_one_process_are_two_entries_with_one_identity` |
| WS-19 | IMPLEMENTED | `src-tauri/src/windows_list.rs:drops_our_own_overlay_and_pidless_windows` |
| WS-20 | IMPLEMENTED | `src-tauri/src/windows_list.rs:window_facts` ordering plus its comments; `src-tauri/src/perf/bench.rs:flux_bench` asserts enum_p99 < ENUMERATION_BUDGET_MS, CI step "Rust benchmark (WS-20, WS-59, PA-29)". Caveat unchanged: `bench.rs:enumeration_samples` excludes EnumWindows/GetWindowTextW/the cloak query |
| WS-21 | IMPLEMENTED | `src-tauri/src/window_store.rs:start` / `spawn_hook_thread` / `apply_event`; `window_store.rs:the_store_keeps_order_and_answers_in_z_order` |
| WS-22 | IMPLEMENTED | `src-tauri/src/window_store.rs:five_seconds_of_dragging_stays_under_the_budget` (:898); the ignored `window_store.rs:measures_what_a_five_second_drag_costs` (:1069) now has a recorded live run - spec 03:492-502 and `docs/KNOWN-ISSUES.md:395` (0.169 ms mean, 0.169 % of one core, debug profile) |
| WS-23 | IMPLEMENTED | integration row `src-tauri/src/window_store.rs:hook_loss_is_recovered_by_the_sweep_within_six_seconds` (:1156, real body, env-gated, runs in CI); unit `window_store.rs:the_sweep_cadence_follows_the_overlay` |
| WS-24 | IMPLEMENTED | `src-tauri/src/thumbs.rs:no_capture_session_outlives_a_walk_of_the_ladder`; `thumbs.rs:sessions_close_on_every_way_out_of_a_capture` (neither ignored) |
| WS-25 | IMPLEMENTED | `src-tauri/src/thumbs.rs:WGC_FIRST_FRAME_MS` (:85 = 250, PA-23); new wave-4 capture timeout `thumbs.rs:TIER_BUDGET` (:108 = 750 ms) with non-ignored `thumbs.rs:a_tier_that_never_answers_is_a_miss_at_the_budget` (:1317) and `thumbs.rs:a_tier_that_answers_inside_the_budget_is_kept` (:1347); the refcount row `thumbs.rs:wgc_closes_every_session` (:1675) is ignored but has a recorded live pass (`docs/KNOWN-ISSUES.md:395`); the border half is manual matrix row 9, PASS on wording, `docs/release/evidence/row9-previews-wording.png` |
| WS-26 | IMPLEMENTED | `src/lib/useRowCapture.ts`; `src/lib/useRowCapture.test.tsx` |
| WS-27 | IMPLEMENTED | `src/components/LiveWindows.tsx` visible-tile capture scoping; `src/components/LiveWindows.test.tsx` |
| WS-28 | IMPLEMENTED | `src/lib/shotCache.ts` composite key; `src/lib/shotCache.test.ts:103` prefers the identity key over the executable when a window carries one |
| WS-29 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 - keyboard placement command set |
| WS-30 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 - placement cycle state machine |
| WS-31 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 - placement chords |
| WS-32 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 - command-id HotkeyState map for placement |
| WS-33 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 - work-area placement math |
| WS-34 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 - placement DPI conversion |
| WS-35 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 - frame inset |
| WS-36 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 - restore-before-place and pre-placement state |
| WS-37 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 - SetWindowPos driver |
| WS-38 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 - placement resistance classifier |
| WS-39 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 - placement_gap |
| WS-40 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 - next/prev monitor |
| WS-41 | IMPLEMENTED | H1 half: `src-tauri/src/windows_list.rs:identity_key`; `windows_list.rs:identity_prefers_the_aumid_and_falls_back_to_the_lowercased_exe`. The layout-profile consumer is Horizon 2 |
| WS-42 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 - topology fingerprint; TODO(WS-42) at `src-tauri/src/windows_list.rs:monitor_facts`, interim recorded at spec 03:83-88 |
| WS-43 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 - save_layout |
| WS-44 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 - restore_layout |
| WS-45 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 - layout conflict handling |
| WS-46 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 - automatic restore |
| WS-47 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 - restore toast with Undo |
| WS-48 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 - layouts.json limits and storage |
| WS-49 | IMPLEMENTED | ci.yml step "No focus-stealing defence (WS-49)" (:354) greps SPI_SETFOREGROUNDLOCKTIMEOUT and 0x2001 and exits 1 on a hit. Residual soft spots unchanged: no positive control, and a decimal 8193 spelling would evade it |
| WS-50 | DEVIATION-RECORDED | Spec amendment 03:992-995. Switch half built at `src/components/SearchBar.tsx:669 announce`; `src/components/SearchBar.transcript.test.tsx`. The three placement/layout wordings still do not exist. Manual row 14 is PARTIAL and nobody has listened on NVDA or Narrator (`docs/release/manual-matrix.md:31`, `docs/release/verification-2026-09-05.md:148`) |
| WS-51 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 - placement zone outline |
| WS-52 | IMPLEMENTED | `src/lib/sources/windows.ts:switchMessage` routed to `src/lib/notify.tsx`; `src/lib/sources/windows.test.ts:339` names every outcome and stays silent only on success |
| WS-53 | IMPLEMENTED | `src-tauri/src/window_store.rs` sweep eprintln path; `src/lib/useWindowList.ts` and `src/lib/useRowCapture.ts` console.error paths |
| WS-54 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 - placement fixture set |
| WS-55 | IMPLEMENTED | `src-tauri/src/windows_list.rs mod tests` - one test per new rule; the four pre-existing filter tests intact |
| WS-56 | IMPLEMENTED | H1 half: `src-tauri/src/windows_list.rs:identity_prefers_the_aumid_and_falls_back_to_the_lowercased_exe`. Topology-fingerprint half is Horizon 2 with WS-42 |
| WS-57 | DEVIATION-RECORDED | Flag half CLOSED by wave 4: --hang-after rebuilt per-window at `src-tauri/src/bin/flux-testwin.rs:152/232/367-410`, driven by `src-tauri/src/windows_list.rs:a_hung_window_is_marked_hung_and_is_still_listed` (:1391); the WS-57 signature block (03:1069-1071) now lists exactly the implemented flags and --no-taskbar is gone from both. Remaining deviation: the unconditional bin target (03:1077-1101) and its 2026-09-05 correction - flux-testwin.exe ships in the MSI as component flux_testwin into %ProgramFiles%\Flux\, 290,816 B, recorded at `docs/KNOWN-ISSUES.md:95` |
| WS-58 | DEVIATION-RECORDED | Amendments 03:1122-1135, 03:1137-1141, 03:1151-1172, 03:1174-1180. Built: 15 integration rows - `src-tauri/src/windows_list.rs:1141 mod integration` (10), `src-tauri/src/window_focus.rs:986 mod integration` (4), `src-tauri/src/window_store.rs:1139 mod integration` (1); none ignored, each opening with an integration_gate early return. CI step "WS-58 integration rows" runs cargo test --locked integration:: under FLUX_INTEGRATION=1. FLOOR DEFECT: `.github/workflows/ci.yml:820` still reads expected=14 against 15 existing rows (raised 13 to 14 by 4aca253 and never raised again when f3ee4c5 added the second row); spec 03:1172 and `docs/KNOWN-ISSUES.md:404` repeat the stale 14. Six of the twelve spec rows stay deferred with placement.rs/layouts.rs; SI-94 row is vacuous on a hosted runner |
| WS-59 | DEVIATION-RECORDED | (a) gated: `src-tauri/src/perf/bench.rs:flux_bench` writes window_enumeration_p99, `scripts/perf-gate.mjs`, CI step "Rust benchmark (WS-20, WS-59, PA-29)". (b) `src-tauri/src/window_focus.rs:switch_focuses_a_harness_window_inside_the_budget` (:1027) gates the MEDIAN of ATTEMPTS = 5 real switches (:1014, :1069) against SWITCH_BUDGET_MS 450 - still not the p99 the requirement names. Pass 3 discrepancy CLOSED: bench.rs no longer asserts switch_chain_modelled_ms against 450; its only check is `bench.rs:the_switch_chain_bench_matches_its_two_constants` (:505). (c) 20-window layout restore still unmeasured (`docs/KNOWN-ISSUES.md:77`, Horizon 2). (d) MOVED in wave 4: idle CPU is measured - `scripts/verify-release.ps1:345-419` samples it and :465 Set-Field idle_cpu_percent; the reading is at `docs/KNOWN-ISSUES.md:188`, 0.4749 % of one core over 60 one-second samples against 0.5 %. Not gated and not promoted: perf-report.json carries no idle_cpu_percent, `docs/perf-report.md:32` still prints "not measured", and `docs/KNOWN-ISSUES.md:196` records the desk was not quiet, so the number is an upper bound with a wide error bar |
| WS-60 | IMPLEMENTED | `docs/release/manual-matrix.md` carries the fourteen spec rows plus a new row 15 (per-machine MSI install, PA-12/PA-45) and, new in wave 4, a dated result column: rows 3, 4, 5, 8, 9 PASS with screenshots or measurements under `docs/release/evidence/` and narrative in `docs/release/verification-2026-09-05.md`; rows 1, 13, 15 BLOCKED with named reasons; row 14 PARTIAL. `scripts/verify-release.ps1:474-503` prints it and errors when the file is missing |

## Totals

- IMPLEMENTED: 35
- DEVIATION-RECORDED: 4 (WS-50, WS-57, WS-58, WS-59)
- MISSING: 0
- OUT-OF-SCOPE-BY-SPEC: 21
- Total: 60

## Changed versus pass 3

No status changed in either direction. No regressions: every symbol, test name,
CI step and file pass 3 cited is present at d56e7f3.

## Integration rows and the CI floor

15 integration test functions exist (windows_list 10, window_focus 4,
window_store 1), none ignored. `.github/workflows/ci.yml:820` asserts
expected=14. The floor is one short of the rows that exist.

---

# Pass 4 — Section 04 coverage (Clipboard, Snippets, Quick Look, Selection, Audio, Toggles)

Branch `feat/production-h1`, HEAD `69105d8` (the brief named `d56e7f3`; three
commits have landed on top of it — `7dcf6f7`, `562a401`, `69105d8` — none of
which touch section 04 code).
Baseline: pass 3 at `78d646a` (43 IMPLEMENTED / 18 DEVIATION-RECORDED / 0 MISSING / 13 OUT-OF-SCOPE).

| id | STATUS | evidence |
| --- | --- | --- |
| FR-1 | IMPLEMENTED | src-tauri/src/inject.rs:190 record_prior; :245 debug_prior_window (`#[cfg(debug_assertions)]`); src-tauri/src/inject.rs:the_prior_window_is_recorded_and_cleared; src-tauri/src/paste.rs:the_prior_window_is_reported_to_the_frontend |
| FR-2 | IMPLEMENTED | src-tauri/src/inject.rs:274 return_to_prior (delegates to window_focus, no AttachThreadInput of its own); src-tauri/src/window_focus.rs:49 SWITCH_BUDGET_MS = 450; window_focus.rs:650 the_chain_aborts_at_the_450ms_ceiling; :832 verification_polls_rather_than_looking_once; :888 the_verification_budget_fits_inside_the_ceiling — all three survive wave 4's +97-line rewrite of window_focus.rs |
| FR-3 | IMPLEMENTED | src-tauri/src/inject.rs:a_partial_chord_releases_both_keys_and_errors; :a_whole_chord_releases_nothing_extra; src-tauri/src/paste.rs:80 send_paste_chord. Residual unchanged: src-tauri/src/paste.rs:275 pastes_into_notepad is `#[ignore]`d **with an empty body** |
| FR-4 | IMPLEMENTED | **CHANGED from DEVIATION-RECORDED — deviation closed.** src-tauri/Cargo.toml:56 tauri-plugin-notification = "2"; src-tauri/src/lib.rs:1071 .plugin(tauri_plugin_notification::init()); src-tauri/src/notices.rs:58 balloon reached from :138 raise (tooltip + balloon + queue); src-tauri/src/paste.rs:53 crate::notices::raise(&app, message.clone()); tests notices.rs:every_notice_site_reaches_the_balloon; :a_balloon_that_cannot_be_shown_is_logged_rather_than_raised; :the_queue_holds_one_and_clears_when_taken; :a_failed_delivery_puts_the_message_back; :the_age_is_coarse_and_reads_as_english; src/lib/notify.test.tsx flux://notice cases. No capability added: src-tauri/capabilities/default.json unchanged, capabilities.snapshot.json holds zero notification rows, .github/workflows/ci.yml:423 "Capability drift (PA-54)" and :325 "No HTTP client on the Windows target" both still gate |
| FR-5 | DEVIATION-RECORDED | spec 04:167-176 (unchanged) "*Implementation note, closed 2026-09-04, T13 final review.* … `refusal_for(exe, target, own)` is the whole rule … and it is pure. The manual half is `an_elevated_target_is_refused_by_name`, an `#[ignore]` test that says what to do by hand, and the residual is recorded in `docs/KNOWN-ISSUES.md`". Built: src-tauri/src/paste.rs:123 refusal_for; :219 the_refusal_picks_its_sentence_and_names_the_exe_by_its_base; :192 only_a_genuinely_elevated_target_gets_the_administrator_wording; src-tauri/src/inject.rs:injection_is_blocked_only_upwards; :the_elevated_message_names_the_exe. Wave 4 attempted the closure and failed: docs/KNOWN-ISSUES.md:393-401 §6.7 records the row as one of 3 not run, and docs/release/manual-matrix.md:18 row 1 = "BLOCKED (UAC)" |
| CL-1 | DEVIATION-RECORDED | **RE-CLASSIFIED from IMPLEMENTED — not a regression, no code changed.** The listener itself is right: src-tauri/src/clipboard.rs:1636 install_listener (AddClipboardFormatListener), :1645 remove_listener, no timer; automated src-tauri/src/clipboard.rs:toggling_capture_on_and_off_leaves_exactly_one_listener; :a_stop_during_startup_still_tears_the_listener_down. But the acceptance's *integration* clause ("exactly three WM_CLIPBOARDUPDATE handler entries; zero during 10 s") is met by nothing automated — clipboard.rs:3368 three_copies_are_three_handler_entries is `#[ignore]`d with the body panic!("run by hand: copy three times, then read clipboard_status().updates"), and wave 4 newly records it as NOT RUNNABLE: docs/KNOWN-ISSUES.md:396-401 "**26 pass.** The remaining 3 are manual checklist entries whose bodies are `panic!("run by hand: …")`; they exist so `cargo test -- --ignored` lists the steps, not to be run … `three_copies_are_three_handler_entries` (CL-1, needs Flux itself running with capture on)". The `UPDATES` counter exists (clipboard.rs:1755/1775) and is asserted by nobody |
| CL-2 | IMPLEMENTED | src-tauri/src/clipboard.rs:43-59 format ids, :217 choose_formats; :dibv5_wins_over_dib_and_cf_bitmap_is_never_chosen; :html_wins_over_rtf; :a_dib_becomes_a_png; :an_hdrop_round_trips |
| CL-3 | IMPLEMENTED | src-tauri/src/clipboard.rs:thirty_advertised_formats_cost_at_most_six_fetches |
| CL-4 | IMPLEMENTED | src-tauri/src/clipboard.rs:62-65 HOLD_TARGET_MS/HOLD_CEILING_MS/OPEN_BACKOFF_MS; :the_hold_is_measured_against_the_target_in_both_directions; :a_slow_provider_trips_the_deadline_and_the_item_is_still_stored; :a_contended_clipboard_is_retried_five_times_and_then_dropped_silently; :a_clipboard_that_frees_up_on_the_third_try_is_still_captured. Caveat carried from passes 1-3: a fake clock, not the acceptance's literal 40 MP bitmap over 100 runs |
| CL-5 | IMPLEMENTED | src-tauri/src/clipboard.rs:every_marker_drops_the_item_and_none_of_them_fetches_a_payload; :a_marker_that_is_not_exactly_one_excludes; :a_marker_of_any_length_but_four_is_a_read_failure; :the_all_clear_case_is_the_only_one_that_stores; :an_excluded_source_is_dropped_before_anything_is_enumerated. The third clause is a manual `#[ignore]` the acceptance itself asks for (clipboard.rs:3310 a_password_manager_copy_is_never_stored) — still unrun (docs/KNOWN-ISSUES.md:399) and still not a row in docs/release/manual-matrix.md |
| CL-6 | IMPLEMENTED | src-tauri/src/clipboard.rs:flux_never_records_its_own_write; :a_self_write_that_bumps_the_sequence_more_than_once_is_still_recognised; :a_multi_class_write_is_dropped_at_any_number_inside_its_range |
| CL-7 | IMPLEMENTED | src-tauri/src/clipboard.rs:59 FMT_CAN_UPLOAD, covered by :every_marker_drops_the_item_and_none_of_them_fetches_a_payload; disclosure copy src/components/settings/Clipboard.tsx:394, src/components/settings/Privacy.tsx:48 |
| CL-8 | IMPLEMENTED | src-tauri/src/config.rs default_clipboard_exclude; src-tauri/src/clipboard.rs:the_exclusion_matcher_is_a_base_name_not_a_substring; :an_unknown_owner_is_stored_rather_than_feared |
| CL-9 | IMPLEMENTED | src-tauri/src/config.rs clipboard_enabled default false; src-tauri/src/clipboard_store.rs:turning_capture_off_with_the_checkbox_leaves_nothing; src/lib/clipboardNote.test.ts; src/views/Overlay.clipboardNote.test.tsx |
| CL-10 | DEVIATION-RECORDED | spec 04:344-358 (unchanged) "**Resolved, and built.** … The choice taken is **the sealed index**: `clip.db` is one DPAPI-sealed blob, unsealed into memory on open and rewritten atomically on PA-43's 5-second debounce, with no SQLite and no journal." Built: src-tauri/src/clipboard_store.rs:the_store_round_trips_through_the_sealed_index; :the_sentinel_is_not_readable_in_the_file; :blob_names_say_nothing_about_what_is_in_them |
| CL-11 | DEVIATION-RECORDED | spec 04:418-423 (unchanged) "The thumbnail was specified as WebP q=75 and is **JPEG q=75** as built. The `image` crate already in the tree dropped its WebP *encoder* at 0.25". Built: src-tauri/src/clipboard_store.rs:70 THUMB_QUALITY = 75; :a_nine_mib_string_is_kept_at_eight_and_badged; :an_oversized_image_is_kept_as_a_thumbnail_only; :the_deadline_badge_and_the_cap_badge_are_different_things |
| CL-12 | IMPLEMENTED | src-tauri/src/clipboard_store.rs:the_budget_evicts_the_oldest_and_leaves_the_pinned_alone; :eviction_leaves_headroom_rather_than_running_every_insert; :pinning_past_the_ceiling_is_refused_with_the_spec_wording; :age_pruning_spares_pinned_items |
| CL-13 | IMPLEMENTED | src-tauri/src/clipboard_store.rs:copying_the_same_string_five_times_is_one_row; :case_and_leading_space_are_different_content; :a_file_list_hashes_by_sorted_paths |
| CL-14 | DEVIATION-RECORDED | spec 04:469-484 (unchanged) "*Implementation note, 2026-09-04, T13 final review — two failures, two sentences, and a channel that can deliver them.*" (Recovery::Unreadable vs Recovery::Undecryptable; the notice moved off the dead `clipboard://notice` emit onto `notices::raise`). Built: src-tauri/src/clipboard_store.rs:a_corrupt_index_is_kept_aside_and_the_store_still_opens; :an_index_that_decrypts_but_will_not_parse_is_the_other_recovery; :a_missing_blob_marks_one_item_rather_than_failing_the_query; src-tauri/src/clipboard.rs:the_recovery_notice_reaches_the_strip_rather_than_a_void |
| CL-15 | IMPLEMENTED | src/lib/customCommands.ts parseSlash + customCommands.test.ts:"leaves the clipboard prefix alone"/"only counts a leading prefix"; src/components/SearchBar.clipboard.test.tsx:"passes everything after the prefix down as the clipboard query"; src-tauri/src/lib.rs:the_config_defaults_are_the_kb1_rows |
| CL-16 | IMPLEMENTED | src/lib/sources/clips.ts clipFallbackRow; src/lib/sources/clips.test.ts:261; src/lib/buildResults.test.ts:152 |
| CL-17 | IMPLEMENTED | src/components/SearchBar.clipboard.test.tsx:"opens Quick Look on Space over a clip row (CL-17)", "deletes the selected row on Delete with no dialog", "pins and unpins on Ctrl+P", "confirms before clearing everything, and says pinned items go too", "leaves the view on Backspace at an empty query" (file untouched by wave 4) |
| CL-18 | IMPLEMENTED | src/components/SearchBar.clipboard.test.tsx:"writes, hides, then pastes (CL-18)", "keeps the overlay up and names a failed write", "does not re-open the overlay when the paste itself fails"; src-tauri/src/clipboard.rs:a_successful_write_transfers_every_block_and_frees_none |
| CL-19 | IMPLEMENTED | src/components/SearchBar.clipboard.test.tsx:"pastes plain text on Ctrl+Enter and copies without pasting on Shift+Enter", "disables and explains the plain-text cell on a row with no text" |
| CL-20 | IMPLEMENTED | .github/workflows/ci.yml:283 "Windows clipboard history is never written"; the sole occurrence is the read in src-tauri/src/clipboard.rs:1781 windows_history |
| CL-21 | DEVIATION-RECORDED | spec 04:596-603 (unchanged) "*Implementation note, closed 2026-09-04, T13 final review.* The backend half and the two tiles landed with T6; the tools-grid test did not … The Clipboard tile now names its own view." Built: src/components/ToolsGrid.test.tsx:"swaps the view and invokes nothing", "names the view each swapping tile opens, rather than calling both Settings"; src-tauri/src/actions.rs:every_documented_id_resolves |
| SN-1 | IMPLEMENTED | src-tauri/src/snippets.rs:triggers_collide_case_insensitively; :two_case_sensitive_triggers_may_differ_only_in_case; :one_case_sensitive_side_is_not_enough |
| SN-2 | IMPLEMENTED | src-tauri/src/snippets.rs:a_one_character_trigger_is_refused; :a_trigger_with_a_space_is_refused; :a_thirty_three_character_trigger_is_refused; src/components/settings/pages.test.tsx:"refuses each way with its own message" |
| SN-3 | DEVIATION-RECORDED | spec 04:699-710 (unchanged) "*Implementation note (2026-09-04, accepted deviation):* `{date}` and `{time}` are a hand-written `strftime` subset over `GetLocalTime` (`snippets::strftime`), and `{uuid}` is a v4 laid out over `sha2` … Neither `chrono` nor `uuid` is a dependency." Built: src-tauri/src/snippets.rs:every_placeholder_expands; :strftime_covers_the_documented_subset; :a_uuid_is_v4_shaped; :the_first_cursor_wins_and_a_second_is_literal |
| SN-4 | IMPLEMENTED | src-tauri/src/snippets.rs:export_round_trips_through_import; :the_espanso_fixture_imports_with_the_expected_mapping; :a_file_that_is_not_yaml_or_json_is_an_error_not_a_panic; src-tauri/src/savedialog.rs:148 pick_snippets_export_path |
| SN-5 | DEVIATION-RECORDED | **NEW amendment, spec 04:773-780:** "The bench asserts both clauses of the budget as of 2026-09-05: p99 ≤ 0.05 ms and max ≤ 0.2 ms. Only the p99 was asserted before, which left the ceiling measured, printed and unchecked — and the ceiling is the half `LowLevelHooksTimeout` enforces, on a single event rather than on a percentile, by removing the hook silently." The max clause landed (src-tauri/src/keyhook.rs:1755 assert!(max <= 0.2, …), commit cb11b95) and docs/KNOWN-ISSUES.md:469 records it closed. Still a deviation: keyhook.rs:1693 the_hook_procedure_stays_inside_its_budget is `#[ignore]`d and never gates in CI, and NO measured number is recorded anywhere — §6.7 says only that it was among the 26 that passed. Unconditional clauses met: .github/workflows/ci.yml:219 "Hook procedure discipline (SN-5)"; keyhook.rs:a_full_ring_drops_the_oldest_rather_than_blocking |
| SN-6 | DEVIATION-RECORDED | spec 04:805-813 (unchanged) "*Implementation note (2026-09-04, accepted deviation):* the foreground reset is a `GetForegroundWindow` poll on the worker rather than a third global hook … Note also that a *full* buffer is not a reset." Built: src-tauri/src/keyhook.rs:every_reset_condition_empties_the_buffer; :typing_two_hundred_characters_leaves_a_sixty_four_unit_buffer; :a_trigger_typed_across_a_foreground_change_does_not_fire; :backspace_removes_one_unit_rather_than_resetting |
| SN-7 | DEVIATION-RECORDED | spec 04:826-851 (unchanged) — LIVENESS_THRESHOLD_MS = 5000, evidence-gating, two consecutive failing ticks, a decaying reinstall count. Built: src-tauri/src/keyhook.rs:the_watchdog_reinstalls_three_times_and_then_gives_up; :one_failing_tick_is_not_a_strike_and_a_clean_one_forgets_it; :input_uipi_hid_from_us_is_not_a_lost_hook; live keyhook.rs:1768 a_removed_hook_is_reinstalled_and_reported, run green 2026-09-05 (docs/KNOWN-ISSUES.md:393) |
| SN-8 | DEVIATION-RECORDED | spec 04:863-871 (unchanged) "*Implementation note (2026-09-04, accepted deviation):* the gate is the flag **and** at least one enabled snippet carrying a trigger." Built: src-tauri/src/keyhook.rs:with_the_flag_off_the_hook_is_never_installed; :with_the_flag_on_the_hook_is_installed_exactly_once; :expansion_on_with_no_triggers_installs_nothing. NEW residual recorded by wave 4: docs/KNOWN-ISSUES.md:407-414 — the two keyhook desktop rows interfere in one process under `--test-threads=1` ("One open test-isolation defect") |
| SN-9 | DEVIATION-RECORDED | spec 04:890-896 (unchanged) "*Implementation note (2026-09-04, accepted deviation):* the inline named-fill field ships as `components/FillPrompt.tsx`, deliberately plain … because T11 owns the overlay's visual language and will restyle it." Built: src/components/FillPrompt.tsx + FillPrompt.test.tsx; src/lib/sources/snippets.test.ts:160 "expands into the prior window on Enter and copies on Ctrl+Enter"; :222 "prompts for named fills in order of first appearance and calls again" — both survive wave 4's `editInSettings` addition (src/lib/sources/snippets.ts:262) |
| SN-10 | IMPLEMENTED | src-tauri/src/inject.rs:the_plan_is_erase_then_type_then_walk_back; :a_surrogate_pair_in_the_trigger_is_two_backspaces; :batches_are_at_most_twenty_events_and_keep_their_order; :a_surrogate_pair_is_never_split_across_two_send_input_calls; src-tauri/src/expand.rs:a_short_body_is_typed_and_the_trigger_is_erased_first |
| SN-11 | DEVIATION-RECORDED | spec 04:944-952 (unchanged) "*Implementation note (2026-09-04, accepted deviation):* an **empty allow-list means nowhere** … `focused_is_password` is injectable into the gate (`expand::gate_with`) so the fail-closed behaviour on a UIA timeout is a test and not a claim." Built: src-tauri/src/inject.rs:the_allow_list_inverts_the_answer_and_an_empty_one_excludes_everything; :terminals_are_not_excluded_by_default_and_the_preset_is_exactly_seven; src-tauri/src/expand.rs:a_uia_timeout_blocks_expansion |
| SN-12 | DEVIATION-RECORDED | spec 04:982-988 (unchanged) "*Implementation note (2026-09-04, accepted deviation):* save-for-restore covers `CF_UNICODETEXT` only, not all five clipboard classes." Built: src-tauri/src/inject.rs:the_strategy_boundary_is_exactly_512; :an_unsaveable_clipboard_downgrades_to_typing_however_long_the_body; src-tauri/src/expand.rs:a_long_body_with_no_saveable_clipboard_is_still_typed |
| QL-1 | IMPLEMENTED | src/lib/preview.test.ts:"types a space in the middle of a word", "previews once the query already ends in a space", "previews when the query is exactly the highlighted row", "previews unconditionally under quicklook_space_always"; src/components/SearchBar.quicklook.test.tsx:"gives every previewable row an eye labelled for the file" |
| QL-2 | IMPLEMENTED | src/components/SearchBar.quicklook.test.tsx:"closes on a second Space", "Esc closes the preview before it clears the query", "typing closes the preview" |
| QL-3 | IMPLEMENTED | src-tauri/src/preview.rs:twenty_moves_leave_one_completed_read; :twenty_moves_leave_one_thumbnail_extraction; src/components/QuickLook.test.tsx:"ignores an answer for a target it has moved off" |
| QL-4 | IMPLEMENTED | src-tauri/src/preview.rs:routing_prefers_the_extension_until_the_bytes_disagree; :utf16_decodes_through_its_bom; :an_unknown_type_still_answers; :an_archive_is_the_metadata_card |
| QL-5 | IMPLEMENTED | src/components/QuickLook.tsx; QuickLook.test.tsx:"pdf: a sandboxed iframe on the asset URL", "pdf: falls back when the viewer never loads" |
| QL-6 | DEVIATION-RECORDED | spec 04:1126-1137 (unchanged) "*The raw ceiling was 120 KiB and is amended to 132 KiB, 2026-09-04.* … measures **128.5 KiB raw / 43.0 KiB gzipped** … **Adding a language means re-measuring and amending this line, not raising the constant in the test.**" Built: src/lib/previewHighlight.ts; src/lib/previewBundle.test.ts:"keeps the highlighter within its budget", "keeps both out of the entry bundle" |
| QL-7 | DEVIATION-RECORDED | spec 04:1160-1170 (unchanged) "*Amended from 40 KiB and from "the same chunk", 2026-09-04.* `markdown-it` 14 with `linkify: true` … measures **45.6 KiB gzipped** … **Two chunks, not one**". Built: src/lib/previewMarkdown.ts; src/lib/previewBundle.test.ts:"keeps the Markdown renderer within its budget"; src/lib/preview.test.ts:"renders Markdown with raw HTML disabled" |
| QL-8 | IMPLEMENTED | src-tauri/src/preview.rs:a_shell_thumbnail_is_preferred_to_the_card; :a_slow_thumbnail_factory_times_out_into_the_card |
| QL-9 | IMPLEMENTED | src-tauri/src/preview.rs:folders_cap_at_two_hundred_and_state_the_total; :an_unreadable_folder_and_an_unreadable_file_answer_with_errors |
| QL-10 | IMPLEMENTED | src-tauri/src/preview.rs:an_unknown_type_still_answers; :a_missing_file_is_unavailable_not_an_error; src/components/QuickLook.test.tsx:"metadata: the icon, the product rows, and a copy affordance" |
| QL-11 | IMPLEMENTED | src-tauri/src/preview.rs:74-78 TEXT_CAP/HEAD_CAP/TAIL_CAP; :a_large_file_reads_only_its_ends; :an_over_cap_image_is_never_handed_to_the_webview. Caveat carried from pass 1: small fixtures, not a generated 2 GiB file, and no webview-RSS assertion |
| QL-12 | IMPLEMENTED | No Acceptance line of its own; the skeleton rule is src/components/QuickLook.test.tsx:"shows a named skeleton for a slow read", "paints nothing for a read the backend abandoned" |
| QL-13 | IMPLEMENTED | src/components/SearchBar.quicklook.test.tsx:"repoints at the newly highlighted row, debounced"; the list in src/components/SearchBar.tsx is still single-select, which is the required v1 state |
| QL-14 | IMPLEMENTED | src/components/QuickLook.test.tsx:"is a non-modal dialog named for the file", "never takes focus", "announces a summary through a live region"; SearchBar.quicklook.test.tsx:"routes Ctrl+arrows to the panel only while it is open" (KB-7); the axe sweep |
| QL-15 | IMPLEMENTED | src/components/QuickLook.test.tsx:"pdf: a sandboxed iframe on the asset URL", "markdown: … never as HTML"; src/lib/preview.test.ts:"refuses anything that would reach the shell or the disk"; src-tauri/src/preview.rs:path_validation_refuses_what_a_result_row_never_holds |
| QT-1 | IMPLEMENTED | src-tauri/src/toggles.rs:radio_states_map_to_readings; :a_radio_is_set_and_reads_back_changed; :a_denied_radio_is_disabled_with_a_reason_not_an_error; :dark_mode_writes_both_values_then_broadcasts_once; :apps_only_leaves_the_taskbar_alone; :power_rows_mark_exactly_the_active_scheme; live toggles.rs:2098 live_dark_mode_roundtrip and :2113 live_toggle_listing, both run green 2026-09-05 (docs/KNOWN-ISSUES.md:393-397). UI: src/components/QuickActions.toggles.test.tsx:"picks up an external change on the next poll" |
| QT-2 | DEVIATION-RECORDED | spec 04:1673-1702 (unchanged) "**Implementation note — the fixtures are synthetic, and this acceptance criterion is not yet met.** … **Genuine captures of `HKCU\…\CloudStore\…bluelightreductionstate\Data` from two different Windows builds are outstanding**, and until they exist and the parser passes against them unchanged, `quick_toggles_experimental` may not default to `true` and Night light may not leave the experimental flag." WAVE 4 CAPTURED NEITHER: src-tauri/tests/fixtures/ still holds only night_light_off_35.synthetic.bin and night_light_on_41.synthetic.bin, both untouched since 2026-09-04. Built: src-tauri/src/toggles.rs:the_checked_in_synthetic_fixtures_parse_to_the_states_their_names_claim; :an_unknown_layout_is_refused_rather_than_guessed_at; :a_write_that_does_not_take_is_reverted_disabled_and_recorded |
| QT-3 | OUT-OF-SCOPE-BY-SPEC | spec 04:1704-1707 declares airplane mode, hotspot, location and VPN not built; no such toggle exists in src-tauri/src/toggles.rs |
| QT-4 | IMPLEMENTED | src/components/QuickActions.toggles.test.tsx:"sets the toggle with no confirm dialog", "reports a refusal rather than leaving the tile looking changed", "puts the unavailable reason where both a pointer and a screen reader find it" |
| AU-1 | IMPLEMENTED | src-tauri/src/audio_devices.rs AudioEndpoint enumeration; :init_seeds_the_settings_the_commands_read; live audio_devices.rs:1152 live_endpoint_listing (the `#[ignore]` the acceptance asks for), run green 2026-09-05 per docs/KNOWN-ISSUES.md:393 |
| AU-2 | IMPLEMENTED | src-tauri/src/audio_devices.rs:the_capability_probe_believes_the_com_call_both_ways; :the_degraded_answer_points_at_windows_own_page; live :1178 live_switch_and_restore, run green 2026-09-05; src/lib/sources/actions.test.ts:"leaves endpoints out of the pool when Windows will not let Flux switch" |
| AU-3 | IMPLEMENTED | src-tauri/src/audio_devices.rs:all_three_roles_are_set_in_order_by_default; :keeping_the_comms_device_sets_two; :a_partial_failure_names_which_roles_took_effect; src/components/settings/pages.test.tsx:"writes the communications-device setting" |
| AU-4 | IMPLEMENTED | src/lib/sources/actions.ts:55,70; actions.test.ts:"declares the query length AU-4 requires, and the action kind", "matches switch to headphones through the real matcher (AU-4)" (file untouched by wave 4) |
| AU-5 | IMPLEMENTED | **CHANGED from DEVIATION-RECORDED — both halves closed.** Balloon: src-tauri/src/audio_devices.rs:921 crate::notices::balloon(app, crate::notices::BALLOON_TITLE, &message), then :922 set_tooltip, then the flux://notice emit; asserted by src-tauri/src/notices.rs:every_notice_site_reaches_the_balloon (AU-5 row). Cycle rule: audio_devices.rs:298-310 next_render_id; :the_cycle_wraps_through_enumeration_order; :the_cycle_skips_a_favourite_that_is_unplugged; :a_single_device_machine_does_not_cycle; src-tauri/src/lib.rs:the_audio_cycle_default_is_the_registry_row. Pass-3's editor reorder gap is closed: src/components/settings/pages.test.tsx:"moves a favourite up the cycle order" |
| AU-6 | OUT-OF-SCOPE-BY-SPEC | spec 04:1594-1598 declares per-app routing not built, not planned; no IAudioSessionManager2 routing exists in src-tauri/src |
| SA-1 | OUT-OF-SCOPE-BY-SPEC | Horizon 3. No src-tauri/src/selection.rs, no flux:selection capture path |
| SA-2 | OUT-OF-SCOPE-BY-SPEC | Horizon 3. No UIA TextPattern capture in src-tauri/src |
| SA-3 | OUT-OF-SCOPE-BY-SPEC | Horizon 3. selection_clipboard_fallback is unimplemented |
| SA-4 | OUT-OF-SCOPE-BY-SPEC | Horizon 3. No IShellWindows enumeration |
| SA-5 | OUT-OF-SCOPE-BY-SPEC | Horizon 3. No src-tauri/src/ocr.rs |
| SA-6 | OUT-OF-SCOPE-BY-SPEC | Horizon 3. No text-selection action table |
| SA-7 | OUT-OF-SCOPE-BY-SPEC | Horizon 3. No IFileOperation file-action path |
| SA-8 | OUT-OF-SCOPE-BY-SPEC | Horizon 3. No src/components/SelectionChip.tsx |
| SA-9 | OUT-OF-SCOPE-BY-SPEC | Horizon 3 |
| SA-10 | OUT-OF-SCOPE-BY-SPEC | Horizon 3. No "With your selection" pinned group |
| SA-11 | OUT-OF-SCOPE-BY-SPEC | Horizon 3 |

## Totals

| status | rows |
| --- | ---: |
| IMPLEMENTED | 44 |
| DEVIATION-RECORDED | 17 |
| MISSING | 0 |
| OUT-OF-SCOPE-BY-SPEC | 13 |
| **total** | **74** |

## Status changes vs pass 3

| id | pass 3 | pass 4 | why |
| --- | --- | --- | --- |
| FR-4 | DEVIATION-RECORDED | IMPLEMENTED | The balloon ships; spec note rewritten to "the balloon ships (2026-09-05)" |
| AU-5 | DEVIATION-RECORDED | IMPLEMENTED | Same plugin; the reorderable favourites editor closed the other half |
| CL-1 | IMPLEMENTED | DEVIATION-RECORDED | Re-classification on new evidence (KNOWN-ISSUES §6.7), not a regression |

No regressions found. clipboard.rs, clipboard_store.rs, snippets.rs, expand.rs,
preview.rs, toggles.rs and paste.rs are byte-identical to pass 3's `78d646a`.

---

﻿# Coverage pass 4 - spec 05 (product surface, quality, release)

Tree: feat/production-h1, working tree at 69105d8 (two doc-only commits past the stated d56e7f3). Read-only; no cargo, no generators run.

| id | STATUS | evidence |
| --- | --- | --- |
| ST-1 | IMPLEMENTED | `src/components/settings/pages.test.tsx:246` "is ST-1's list, in ST-1's order"; rail at 1366x768@125% measured live in `docs/release/verification-2026-09-05.md` (412.8px, scrollHeight==clientHeight, st1-settings-1366x768-125.png) |
| ST-2 | IMPLEMENTED | `src-tauri/src/hotkeys.rs:877 a_slot_conflict_is_refused_by_name` |
| ST-3 | IMPLEMENTED | `src/components/settings/Shortcuts.test.tsx:32` "ST-3: the registration note" (four states per the T14 owner ruling) |
| ST-4 | OUT-OF-SCOPE-BY-SPEC | Everything integration, horizon classification |
| ST-5 | OUT-OF-SCOPE-BY-SPEC | semantic search, horizon classification |
| ST-6 | OUT-OF-SCOPE-BY-SPEC | layout profiles / layouts.rs, Horizon 2 |
| ST-7 | OUT-OF-SCOPE-BY-SPEC | placement / placement.rs, Horizon 2 |
| ST-8 | IMPLEMENTED | `src/components/settings/pages.test.tsx:859,873,909` |
| ST-9 | IMPLEMENTED | `src/components/settings/pages.test.tsx:957` (date-format preview) |
| ST-10 | IMPLEMENTED | `src/components/settings/pages.test.tsx:938,946` |
| ST-11 | IMPLEMENTED | `src/components/settings/pages.test.tsx:975` |
| ST-12 | IMPLEMENTED | `src/components/settings/pages.test.tsx:988` (picker + write_snippets_export, three tests) |
| ST-13 | IMPLEMENTED | `src/lib/a11y/contrast.test.ts:100,111`; floors in `src/lib/appearance.ts` |
| ST-14 | IMPLEMENTED | `src/components/settings/pages.test.tsx:1554,1562` |
| ST-15 | IMPLEMENTED | `src/components/settings/pages.test.tsx:1151,1165,1259` |
| ST-16 | DEVIATION-RECORDED | amended: byte-identity is against the archive's diagnostics.md member (05:1149); `src/components/settings/pages.test.tsx:1494` |
| ST-17 | DEVIATION-RECORDED | owner ruling: Reset carries `onboarded` across (05:1196); `src/components/settings/pages.test.tsx:1415`; `src-tauri/src/datastore.rs:reset_config` |
| ST-18 | IMPLEMENTED | `src/lib/perf/report.test.ts:413` published-claims whole-file figure scan; `src/components/settings/pages.test.tsx:1304` (panel renders from PERF_FIELDS) |
| OB-1 | IMPLEMENTED | `src/views/Onboarding.steps.test.tsx:85` "has OB-1's seven steps in OB-1's order" |
| OB-2 | IMPLEMENTED | `src/views/Onboarding.steps.test.tsx:163` "OB-2, no step blocks" |
| OB-3 | OUT-OF-SCOPE-BY-SPEC | elevated helper, Horizon 2 (RECONCILIATION 2 Q4) |
| OB-4 | OUT-OF-SCOPE-BY-SPEC | helper decline path, Horizon 2 |
| OB-5 | OUT-OF-SCOPE-BY-SPEC | Flux file index, Horizon 2 |
| OB-6 | OUT-OF-SCOPE-BY-SPEC | index-build progress, Horizon 2 |
| OB-7 | IMPLEMENTED | `src/views/Onboarding.steps.test.tsx:103`; `src/components/SearchBar.clipboard.test.tsx:230` |
| OB-8 | IMPLEMENTED | `src/lib/clipboardNote.test.ts:38,71`; both layouts in `src/views/Overlay.clipboardNote.test.tsx:95,100` |
| OB-9 | IMPLEMENTED | `src/views/Onboarding.steps.test.tsx:184` "OB-9, snippet import" |
| OB-10 | IMPLEMENTED | `src/views/Onboarding.steps.test.tsx:192,209` |
| OB-11 | IMPLEMENTED | `src/views/Onboarding.steps.test.tsx:193,202` |
| PR-1 | IMPLEMENTED | `src/components/settings/Privacy.clauses.test.ts:61`; `docs/PRIVACY-CLAUSES.md` |
| PR-2 | IMPLEMENTED | `src/components/settings/pages.test.tsx:1140,1151`; real-root walk plus fixture pair in `src-tauri/src/datastore.rs` |
| PR-3 | IMPLEMENTED | `src/components/settings/pages.test.tsx:1171,1181,1191` |
| PR-4 | DEVIATION-RECORDED | "Not generated, but checked" (05:1782); `src-tauri/src/netpolicy.rs:702 no_threat_row_is_lost_on_the_way_to_the_docs`; `docs/threat-model.md` |
| PR-5 | IMPLEMENTED | `src-tauri/src/clipboard.rs:2364 every_marker_drops_the_item_and_none_of_them_fetches_a_payload`, :2460, :2480, :2544. Caveat: the named password-manager scan is #[ignore]d (`:3308 a_password_manager_copy_is_never_stored`, body panic!) and recorded unrun in `docs/KNOWN-ISSUES.md` 6.7 |
| PR-6 | IMPLEMENTED | `src-tauri/src/clipboard.rs:63 HOLD_CEILING_MS = 50` (tighter than the 200 ms bound), fetch_unless_past, fake-clock test at :2707 |
| PR-7 | IMPLEMENTED | `src/components/settings/pages.test.tsx:1451,1494`; PA-47 redaction in `src-tauri/src/diagnostics.rs` |
| PR-8 | DEVIATION-RECORDED | code half done (`src-tauri/src/netpolicy.rs:71 OUTBOUND`; `src/components/settings/pages.test.tsx:693,1231`); the 24-hour packet capture is a per-release gate with no in-repo artifact (05:1750, 05:1766) |
| PR-9 | DEVIATION-RECORDED | 0.2 ships no updater, acceptance met by absence (05:1852); `src/components/settings/About.updates.test.tsx`; `docs/release/manual-matrix.md` "Update checks (PR-9)"; `docs/KNOWN-ISSUES.md` 5. Blocked on RECONCILIATION 2 Q2 |
| AX-1 | IMPLEMENTED | `src/views/Overlay.a11y.test.tsx:102` "AX-1: focus is in the search field the moment the overlay appears" |
| AX-2 | IMPLEMENTED | `src/lib/a11y/focus.test.ts:36`; Tab cycle in `src/views/Overlay.a11y.test.tsx` |
| AX-3 | IMPLEMENTED | `src/components/SearchBar.keys.test.tsx:222` (250 ms debounce; an outcome cancels a pending count) |
| AX-4 | IMPLEMENTED | `src/lib/a11y/contrast.test.ts:69` "AX-4: the full matrix clears AA"; `docs/a11y/contrast-matrix.md` regenerated by the CI step "Accessibility docs are current" (npm run a11y:docs -- --check) |
| AX-5 | IMPLEMENTED | `src/views/Overlay.motion.test.tsx` |
| AX-6 | DEVIATION-RECORDED | three real defects found and fixed by the 2026-09-05 live run (`src/theme.css:333` forced-colors block, :418 data-high-contrast=always, :413 Highlight/HighlightText on selected states); the acceptance's four Windows high-contrast themes were NOT applied at OS level - recorded at 05:1495 and `docs/KNOWN-ISSUES.md` 1 |
| AX-7 | IMPLEMENTED | `src/lib/resultName.ts:31 accessibleName` (suffix order per the T11 ruling); `src/components/SearchBar.actions.test.tsx:88,106` including the previewable suffix |
| AX-8 | IMPLEMENTED | `src/components/settings/pages.test.tsx:1778 unreachableClickables`; `src/views/Overlay.a11y.test.tsx:172-237`; `src/views/WidgetWindow.keys.test.tsx:132` "AX-8: arrow keys move the widget". Note: the spec's manual item M-5 has no row in `docs/release/manual-matrix.md` |
| AX-9 | IMPLEMENTED | reachability half automated (`src/lib/a11y/sweep.ts:50 unreachableClickables`, asserted at pages.test.tsx:1778 and in Overlay.a11y.test.tsx); the explicitly-manual measurement pass ran 2026-09-05 - 475 boxes, 36 down to 6 sightings, six controls fixed in 718fa76, the six remaining are three WCAG 2.5.8-exempt controls; `docs/a11y/target-sizes.md`, `docs/release/verification-2026-09-05.md` |
| AX-10 | IMPLEMENTED | acceptance is explicitly a manual greyscale review; `docs/a11y/greyscale-review.md`; the one failure is fixed and `src/components/SearchBar.test.tsx:523` asserts the Gone word |
| AX-11 | IMPLEMENTED | live run at 683x384 CSS at dsf 2 = 1366x768 at 200%, both layouts, `docs/release/verification-2026-09-05.md`; the Settings failure is fixed at `src/views/Settings.tsx:150` (max-h-full + overflow-y-auto) |
| KB-1 | IMPLEMENTED | `src-tauri/src/hotkeys.rs:895 no_two_kb1_rows_share_a_default_combination`, :916 no_kb1_row_names_the_windows_key, :938 no_fallback_shadows_a_default_and_no_default_is_repeated (allow-list deleted per the T11 amendment) |
| KB-2 | IMPLEMENTED | `src-tauri/src/hotkeys.rs` KB1_ROWS default Ctrl+Space; a failed registration surfaces KB-3 (`Shortcuts.test.tsx:32`) |
| KB-3 | IMPLEMENTED | `src/components/settings/Shortcuts.test.tsx:32` state snapshots with the fallback button; `scripts/hold-hotkey.ps1` for the live repro; design residual accepted in `docs/KNOWN-ISSUES.md` 5 |
| KB-4 | OUT-OF-SCOPE-BY-SPEC | uiAccess, v0.3 / RL-4 |
| KB-5 | IMPLEMENTED | `src/components/SearchBar.keys.test.tsx:335` |
| KB-6 | IMPLEMENTED | `src/components/SearchBar.actions.test.tsx:119`; `src/components/SearchBar.keys.test.tsx:356` |
| KB-7 | IMPLEMENTED | `src/components/SearchBar.quicklook.test.tsx:211` |
| KB-8 | DEVIATION-RECORDED | nine of ten rows closed - `src-tauri/src/shellverbs.rs:335 launch_elevated` (runas; test :620 an_elevated_launch_asks_for_the_runas_verb), :485 default_browser with :391 private_flag (tests :699, :719), frontend `src/lib/sources/alternates.test.ts:71,212,233,253,293`, `src/lib/keys.json:97-105`. The window row's Ctrl+Enter is the one open cell (WS-29 placement, Horizon 2), recorded at 05:768 and `docs/KNOWN-ISSUES.md` 4 |
| KB-9 | IMPLEMENTED | `src/components/SearchBar.quicklook.test.tsx` (both branches); `SearchBar.keys.test.tsx:210` |
| KB-10 | IMPLEMENTED | `src/views/Overlay.escape.test.tsx` (all six layers, one per press) |
| KB-11 | IMPLEMENTED | `src/components/SearchBar.clipboard.test.tsx:486,547`; destructive confirms focus Cancel (pages.test.tsx:1171,1415) |
| KB-12 | IMPLEMENTED | `src/components/SearchBar.keys.test.tsx:150` (fixture vs SEARCH_BAR_CHORDS/CLIP_MODE_CHORDS); `src/components/settings/About.keys.test.tsx`; `src/components/settings/About.tsx:46` renders lib/keys.json |
| KB-13 | IMPLEMENTED | `src/components/SearchBar.transcript.test.tsx:115`; `docs/a11y/transcript-kb13.md` regenerated under the CI step "Accessibility docs are current"; Space/Esc halves in `src/views/Overlay.escape.test.tsx` |
| KB-14 | IMPLEMENTED | `src/components/SearchBar.clipboard.test.tsx:195` "relabels the field and announces the mode (KB-14)" |
| KB-15 | IMPLEMENTED | `src/components/SearchBar.transcript.test.tsx`; `docs/a11y/transcript-kb15.md`; `src/components/SearchBar.keys.test.tsx:356` |

## Totals

IMPLEMENTED 47 | DEVIATION-RECORDED 8 | MISSING 0 | OUT-OF-SCOPE-BY-SPEC 9 | total 64
