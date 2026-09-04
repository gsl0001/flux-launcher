# Flux 0.2.0 — Horizon-1 coverage table

Reviewed at `feat/production-h1` 7681b17 (tree moved to 35227a1 during the
review; the only changes were CHANGELOG/README/KNOWN-ISSUES/spec prose plus a
one-line comment in `datastore.rs`, so nothing below is affected).

Universe: the 344 requirement ids carried by the fourteen Horizon-1 prefixes
(PA, SI, WS, CL, SN, QL, QT, AU, ST, OB, PR, AX, KB, FR) plus the SA rows from
section 04, which are emitted for completeness and are all Horizon 3.

| Section | IMPLEMENTED | DEVIATION-RECORDED | MISSING | OUT-OF-SCOPE-BY-SPEC | rows |
| --- | ---: | ---: | ---: | ---: | ---: |
| 01 PA | 21 | 2 | 13 | 26 | 62 |
| 02 SI | 51 | 6 | 10 | 28 | 95 |
| 03 WS | 31 | 0 | 8 | 21 | 60 |
| 04 CL/SN/QL/QT/AU/FR/SA | 45 | 14 | 2 | 13 | 74 |
| 05 ST/OB/PR/AX/KB | 29 | 3 | 23 | 9 | 64 |
| **Total** | **177** | **25** | **56** | **97** | **355** |

Horizon-1 in-scope rows are 355 − 97 = 258. Of those, 202 (78%) are
IMPLEMENTED or DEVIATION-RECORDED and 56 (22%) are MISSING.

Correction to one row below: SI-19 is marked MISSING on the grounds that the
action source reaches COM on the keystroke path. That is right about the call
site (`src/lib/sources/actions.ts:171`) but the underlying commands are cached —
`toggles.rs:1285 TOGGLE_CACHE_TTL` is 2 s and `audio_devices.rs:747
ENDPOINT_CACHE_TTL` is 5 s — so the cost is bounded to roughly one keystroke per
showing rather than every keystroke. The requirement is still unmet (there is no
enumerate-on-show and no instrumented assertion) but the severity is lower than
the row's wording implies.


---

# Section 01 — PA-1…PA-62

Totals: IMPLEMENTED 21 · DEVIATION-RECORDED 2 · MISSING 13 · OUT-OF-SCOPE-BY-SPEC 26 (62 rows)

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
| PA-10 | OUT-OF-SCOPE-BY-SPEC | Degradation-ladder tier naming — Horizon 2; placeholder at `diagnostics.rs:377 degradation_tier` |
| PA-11 | OUT-OF-SCOPE-BY-SPEC | Everything IPC accelerator — Horizon 2 |
| PA-12 | IMPLEMENTED | `src-tauri/tauri.conf.json:36` `"targets": ["msi"]`; spec's closed note at 01:419; `datastore.rs:543 not_a_store` |
| PA-13 | OUT-OF-SCOPE-BY-SPEC | Authenticode signing — Horizon 2 |
| PA-14 | OUT-OF-SCOPE-BY-SPEC | `uiaccess` build-profile switch — Horizon 2 |
| PA-15 | OUT-OF-SCOPE-BY-SPEC | Focus over elevated windows — Horizon 2 |
| PA-16 | OUT-OF-SCOPE-BY-SPEC | SmartScreen publisher identity — Horizon 2 |
| PA-17 | OUT-OF-SCOPE-BY-SPEC | VirusTotal release gate — Horizon 2 |
| PA-18 | OUT-OF-SCOPE-BY-SPEC | AV false-positive submission process — Horizon 2 |
| PA-19 | DEVIATION-RECORDED | 01:559 accepted deviation — two low-level hooks (`WH_KEYBOARD_LL` + click-only `WH_MOUSE_LL`), both carrying `av-exempt:`. CI step "Behavioural justification (PA-19)" is live and passes |
| PA-20 | OUT-OF-SCOPE-BY-SPEC | Auto-update signature enforcement — Horizon 2 |
| PA-21 | OUT-OF-SCOPE-BY-SPEC | Updates-off zero-traffic — Horizon 2 |
| PA-22 | IMPLEMENTED | CI step "Version agreement"; `config.rs:the_three_manifests_agree_on_the_version`; all three at 0.2.0 |
| PA-23 | IMPLEMENTED | `thumbs.rs` `wgc_supported`/`create_gpu`/`run_ladder`, per-thread device; `wgc_wins_and_nothing_below_it_is_asked`, `only_device_loss_rebuilds_the_device`, `#[ignore] captures_a_real_window_through_wgc` |
| PA-24 | IMPLEMENTED | `thumbs.rs SessionGuard` + open-session count; `sessions_close_on_every_way_out_of_a_capture`, `no_capture_session_outlives_a_walk_of_the_ladder`; `src/lib/useShotSweep.ts`; default-off "Live window previews" in `settings/Windows.tsx` (`pages.test.tsx:271`) |
| PA-25 | IMPLEMENTED | `thumbs.rs:is_blank`; `is_blank_compares_pixels_not_bytes`, `a_blank_wgc_frame_falls_through_the_whole_ladder`, `a_cached_still_is_not_re_validated` |
| PA-26 | IMPLEMENTED | `thumbs.rs:capture_window`; `a_bogus_handle_is_an_error_not_an_empty_thumbnail` |
| PA-27 | MISSING | Instrumentation exists and is unit-tested (`src/lib/perf.ts` Ring/keystroke/painted, `perf.test.ts`) but the acceptance's scripted run — 12 chars at 40 ms against 250,000 files, p99 ≤ 32 ms — exists in neither `scripts/` nor CI |
| PA-28 | MISSING | Timer implemented (`src-tauri/src/perf.rs mark_invoke`/`take_invoke`, `src/lib/perf.ts handshake`/`invoked`) but `scripts/verify-release.ps1` has no cold-invoke measured step and nothing runs 50 scripted invocations asserting p99 ≤ 120 ms |
| PA-29 | MISSING | Reading implemented and tested (`perf.rs sum_tree`/`process_stats`, `the_webview_children_are_counted`) but the acceptance's CI job on a fixed runner does not exist — CI has only `build`, `supply-chain`, `bundle-size` |
| PA-30 | IMPLEMENTED | CI steps "Weigh the MSI, if there is one (PA-30)", "Weigh the installed footprint (PA-30)", `bundle-size` → "Report dist size" |
| PA-31 | MISSING | Panel exists (`settings/Diagnostics.tsx` Performance card, `pages.test.tsx:566`) but no test asserts the panel's percentile function is the one a CI harness calls, no such harness exists, and the panel renders neither process-start time nor build SHA |
| PA-32 | IMPLEMENTED | `scripts/verify-first-keystroke.ps1` (20 runs, one drop fails); `src/lib/preboot.ts`; index loaded before shortcut registration in `lib.rs`/`apps.rs` |
| PA-33 | IMPLEMENTED | `src-tauri/src/search_gen.rs` + debug-only `search_in_flight`, `the_in_flight_counter_follows_the_guards`; `src/lib/generation.ts`, `buildResults.ts` and tests |
| PA-34 | IMPLEMENTED | `src/lib/resultList.ts`; `resultList.test.ts` "PA-34, the committed prefix" 1–4 + integration `SearchBar.test.tsx:692` |
| PA-35 | MISSING | No `Invalid`/`Taken`/`Reserved` classification. `lib.rs:494 get_hotkey_status` returns a bare `bool`; `set_hotkey` never reports `ERROR_HOTKEY_ALREADY_REGISTERED` distinctly; no reserved list. None of the three acceptance tests exist |
| PA-36 | MISSING | No re-registration retry loop — no 30 s timer, no 40-attempt cap, no test releasing a combination and asserting Flux takes it within 35 s |
| PA-37 | MISSING | Only the negative half (`lib.rs:1665 no_registered_default_shares_a_combo_or_uses_win`). No reserved list, no pre-commit warning, no `Reserved` classification. Blocked on PA-35 |
| PA-38 | MISSING | No fullscreen-exclusive guard on the show path. `SHQueryUserNotificationState` appears only in `toggles.rs:1265` for Focus Assist; `QUNS_RUNNING_D3D_FULL_SCREEN`/`QUNS_PRESENTATION_MODE` appear nowhere; no "Show over full-screen games" setting |
| PA-39 | MISSING | Behaviour holds (registration failure non-fatal, tray keeps Open/Settings) but `scripts/verify-tray.ps1` has no hotkey-holding harness and never mentions the hotkey |
| PA-40 | IMPLEMENTED | `config.rs` `schema_of`/`migrate`/`migrate_1_to_2`/`back_up_schema`; `the_v1_fixture_migrates_and_round_trips`, `a_file_without_a_schema_key_is_version_one`, newer-schema refusal at :651 |
| PA-41 | OUT-OF-SCOPE-BY-SPEC | ACL on `%ProgramData%\Flux\index` — Horizon 2 |
| PA-42 | MISSING | Icon-cache move has not happened; `datastore.rs:97-102` records the row as `Root::Roaming, rel: "icons"` and says so. No copy-then-delete first-run migration, neither acceptance case tested, and the spec carries no note descoping it |
| PA-43 | IMPLEMENTED | `clipboard_store.rs` DPAPI seal/unseal (user scope, `CRYPTPROTECT_UI_FORBIDDEN`, fixed entropy); `the_sentinel_is_not_readable_in_the_file`, `sealing_round_trips`, `a_blob_is_sealed_on_disk_too`, `a_corrupt_index_is_kept_aside_and_the_store_still_opens`. Snippets exemption is the spec's own 2026-09-04 decision (01:1169) |
| PA-44 | IMPLEMENTED | `clipboard.rs:57-59` markers + skip-before-enumerate; `an_excluded_source_is_dropped_before_anything_is_enumerated` |
| PA-45 | OUT-OF-SCOPE-BY-SPEC | MSI uninstall sequence — needs the service, `%ProgramData%` tree and firewall rule; Horizon 2 |
| PA-46 | IMPLEMENTED | `diag.rs:560 init` (tracing + JSONL + daily/size rotation, `reload::Handle`); `writing_past_the_ceiling_rolls_the_file`, `no_more_than_five_files_survive`; the `eprintln!` ban is `netpolicy.rs:521 no_shipping_rust_writes_to_a_console_nobody_has` |
| PA-47 | IMPLEMENTED | `diag.rs:162 redact`/`scrub_profile`/`extension_only`; `info_level_paths_keep_only_the_extension`, `debug_level_keeps_the_path_but_never_the_username`, `the_profile_directory_is_scrubbed_at_every_level` |
| PA-48 | MISSING | Mechanism implemented (`diag.rs:604 install_panic_hook`, `write_crash_file`, `prune_crashes`) but the acceptance's artifacts are absent: no debug-only command that panics a worker, and no test asserting a crash file with a resolvable backtrace |
| PA-49 | DEVIATION-RECORDED | 01:1307 "Implementation note — v1 does not fire a balloon, for AU-5's reason." Rest implemented and tested: `diagnostics.rs three_crashes_are_recreated_and_the_fourth_is_not`, `giving_up_is_not_a_one_off`, `a_widget_burning_its_budget_leaves_the_main_window_untouched` |
| PA-50 | IMPLEMENTED | `diagnostics.rs:105 crash_notice` + `acknowledge_crash`; `settings/Diagnostics.tsx:165`; `pages.test.tsx:606/616` |
| PA-51 | IMPLEMENTED | `diagnostics.rs copy_diagnostics`/`save_diagnostics_bundle`/`open_log_folder`; `the_bundle_is_a_valid_zip_holding_only_declared_members`, `the_redacted_config_carries_only_basenames`, `every_declared_machine_fact_answers`; `pages.test.tsx:631`, :716 |
| PA-52 | IMPLEMENTED | CI step "No HTTP client on the Windows target"; `netpolicy.rs no_source_file_names_a_host_outside_the_allow_list`, `no_http_client_is_in_the_dependency_tree`, `no_analytics_package_is_in_the_npm_tree`. The `pktmon` idle capture is a release-checklist step by the spec's own wording |
| PA-53 | IMPLEMENTED | `tauri.conf.json:26` carries the policy verbatim; `netpolicy.rs:301 the_content_security_policy_is_set_and_has_no_script_concession`, :418; QL-15 sandbox assertion at `QuickLook.test.tsx:157` |
| PA-54 | MISSING | No enforcement: CI has no step referencing `src-tauri/capabilities/`, no checked-in snapshot to diff, no approval-label gate |
| PA-55 | IMPLEMENTED | `tauri.conf.json:30` scope is the icon cache alone; `preview.rs` per-file `allow_file` ledger with no `forbid_file`; `the_configured_scope_is_the_icon_cache_alone`, `a_grant_is_issued_once_per_path_and_lasts_the_process`, ledger dedup at :1673 |
| PA-56 | OUT-OF-SCOPE-BY-SPEC | Pipe frame validation / `cargo-fuzz` over `flux-ipc` — Horizon 2 |
| PA-57 | OUT-OF-SCOPE-BY-SPEC | `flux-indexer.exe` process mitigations — Horizon 2 |
| PA-58 | OUT-OF-SCOPE-BY-SPEC | Helper firewall block rule — Horizon 2 |
| PA-59 | OUT-OF-SCOPE-BY-SPEC | Helper returns no file contents — Horizon 2 |
| PA-60 | OUT-OF-SCOPE-BY-SPEC | Code-signing key custody / `docs/release/signing.md` — Horizon 2 |
| PA-61 | IMPLEMENTED | CI `supply-chain` job: "cargo deny", "cargo audit", "npm audit"; `cargo build --locked`, `npm ci`; `rust-toolchain.toml` 1.98.0, `.nvmrc` 22, `src-tauri/deny.toml`; asserted from inside the tree by `netpolicy.rs:463 ci_uses_the_pinned_toolchain`, :503 `ci_reads_the_node_version_from_nvmrc`. SLSA provenance and the new-dependency approval label are Horizon 2 |
| PA-62 | MISSING | No reproducibility gate: no double-build job, no SHA-256 comparison; `SOURCE_DATE_EPOCH` and `--remap-path-prefix` appear nowhere |

---

# Coverage — 02 Search & Indexing (SI-1 … SI-95)

Branch `feat/production-h1`. Plan confirmed: `docs/superpowers/plans/2026-09-03-production-horizon-1.md:27` (T2 = SI-1…SI-6, SI-66…SI-75), `:36` (T3 = SI-5…SI-10, SI-20…SI-35, SI-75 hook), `:28` (T4 = SI-36…SI-45). No plan task owns SI-11…SI-19, SI-65, or SI-76…SI-95.

| ID | STATUS | evidence |
| --- | --- | --- |
| SI-1 | IMPLEMENTED | src/lib/kinds.ts:10 ResultKind (9 kinds, one pool); src/lib/ranking.fixture.test.ts:453 "a setting and an app compete on score alone (SI-1)" — asserts both directions |
| SI-2 | IMPLEMENTED | src/lib/kinds.ts:29 KEY_PREFIX / keyFor / commandKey; src/lib/kinds.test.ts:42 "gives every kind a namespace no other kind uses", :47 "cannot let two key builders collide on the same id" |
| SI-3 | IMPLEMENTED | src-tauri/src/usage.rs:41 KNOWN_PREFIXES (10, incl. win:/set:/clip:/snip:/act:/cmd:/sem:); usage.rs:319 known_prefixes_match_the_frontend (shared src/lib/keyPrefixes.json via include_str!), :359 known_prefixes_and_web_are_left_alone |
| SI-4 | IMPLEMENTED | src/lib/sources/types.ts:196 ResultSource; src/lib/buildResults.ts:435 buildResults(sources); ranking.fixture.test.ts:56-72 four anchors kept through the interface; buildResults.test.ts:616 "hands the signal to every source it asks", :461 "tells each source the candidate limit". warm/deadlineMs declared optional and unimplemented, which the spec note at 02:117 permits |
| SI-5 | DEVIATION-RECORDED | docs/superpowers/specs/production/02-search-and-indexing.md:130 — "app_key is resolved on the frontend (amended 2026-09-04)". Built: src-tauri/src/windows_list.rs:53 z_order, :74 aumid; src/lib/sources/windows.ts:72 appLookup, :100 resolveAppKey; windows.test.ts:51 "joins a win32 window to its shortcut and a packaged one to its aumid" |
| SI-6 | IMPLEMENTED | src-tauri/src/window_store.rs:56 COALESCE_MS=100, :724 hook range table (FOREGROUND, OBJECT_CREATE..HIDE, NAMECHANGE, DESTROY), :811 SetWinEventHook; tests a_burst_of_marks_coalesces_into_one_emission:867, a_name_change_emits_and_an_identical_re_read_does_not:1387, a_foreground_event_moves_a_window_to_z_order_zero:1023. src/lib/sources/windows.ts:301 load returns the pre-warmed array, so no enumeration sits on the keystroke path |
| SI-7 | IMPLEMENTED | src/lib/sources/windows.ts:55 windowKey; buildResults.ts:119 usageKeyOf; windows.test.ts:136 "records a launch under the app key, never under the window key" |
| SI-8 | IMPLEMENTED | src/lib/sources/windows.ts:118 displayTitle, :134 badges; windows.test.ts:78 "strips a trailing app-name suffix the subtitle already carries", :87 "names the monitor only when there is more than one" |
| SI-9 | IMPLEMENTED | src/lib/sources/windows.ts:319 primary via switchToWindow (WS-5 chain); src-tauri/src/window_focus.rs:561 a_minimized_window_is_restored_first; SearchBar.tsx:1177 ArrowRight/Left expand; SearchBar.tsx:1113 Space to Quick Look. Ctrl+Enter placement (WS-29) deliberately absent as Horizon 2 — windows.ts:327 |
| SI-10 | IMPLEMENTED | src/lib/sources/windows.ts:28 WINDOW_INHERIT=0.85, :31 windowMruBonus; buildResults.ts:123 rowBoost; windows.test.ts:125 "inherits the owning app's history at 0.85 and adds the z-order bonus", :142 "records nothing at all for a window with no app to record under" |
| SI-11 | IMPLEMENTED | src-tauri/src/settings_index.rs:95 row(); src/lib/sources/settings.ts; settings.test.ts:101 "carries a title, a subtitle and a drawn glyph for every row (SI-11)", :116 "names the owning surface in the subtitle"; settings_index.rs:983 every_shipped_entry_has_a_title_a_glyph_and_a_breadcrumb, :936 every_glyph_is_one_the_frontend_can_draw |
| SI-12 | MISSING | Only precedence 1 exists (src/lib/sources/recents.ts:13 recentSource). Absent on the Horizon-1 half: the KB-8 alternates the file row must carry — no Shift+Enter open-with, no Ctrl+Enter reveal-in-Explorer, no Ctrl+C copy-path anywhere (recents.ts declares no `alternates`; a repo grep for reveal/openWith/copyPath returns nothing). The recents-plus-index dedup acceptance is unreachable in H1 because the file index is section 4 / Horizon 2 |
| SI-13 | IMPLEMENTED | src/lib/sources/index.ts:122 on(kind) leaves a disabled source out of the array; switches.test.ts:35 "leaves a disabled source out of the array entirely (SI-13)"; SearchBar.tsx:559 and :693 keep both the clip source and the CL-16 row absent while capture is off; buildResults.test.ts:192 |
| SI-14 | IMPLEMENTED | src/lib/sources/clips.ts:186 row spec; src-tauri/src/clipboard_store.rs:441 content_hash, :727 dedup on hash; clipboard_store.rs:1568 copying_the_same_string_five_times_is_one_row; clips.test.ts:55, :86, :150. Unrecorded minor deviation: the clip: key is a ULID id with the sha256 used for dedup rather than as the key |
| SI-15 | IMPLEMENTED | src/lib/sources/clips.ts:35 CLIP_MIN_QUERY=3, :168 minQueryLength, :301 floor; clips.test.ts:238 "returns nothing below the three-character floor, and everything above it", :228 "lists the history by recency with pinned above it when nothing is typed"; SearchBar.tsx:1696 keep-typing hint |
| SI-16 | DEVIATION-RECORDED | docs/superpowers/specs/production/02-search-and-indexing.md:212 — "Implementation note (2026-09-04, accepted deviation): a full trigger match reaches SI-70's collapse through a row-declared exact?: string[] on ResultRowSpec". Built: src/lib/sources/types.ts:86 exact; buildResults.ts:361 matchesExactly; snippets.test.ts:110 "matches on name and trigger, both at full weight"; ranking.fixture.test.ts golden `sig` collapses to one row |
| SI-17 | DEVIATION-RECORDED | docs/superpowers/specs/production/02-search-and-indexing.md:231 — "Implementation note (2026-09-04, accepted deviation): Shift+Enter — edit in Flux Settings — is absent rather than stubbed, because the Settings snippet editor is T11's... The trigger is shown in the row's subtitle after the body preview rather than in a monospace badge". Built: src/lib/sources/snippets.ts; snippets.test.ts:191 "has no Shift+Enter verb until the editor exists", :137 "subtitles with the first line of the body and the trigger" |
| SI-18 | IMPLEMENTED | src/lib/sources/actions.ts:163 createActionSource (audio endpoints plus QT-1 toggles); actions.test.ts:98 "keys every row in the shared act: namespace, on ids rather than names", :125 "names output and input endpoints as imperative sentences", :316 "offers no toggle alternates, per SI-18"; ranking.fixture.test.ts golden `headphones`. The table's Displays and Power providers are not built; the stated acceptance covers audio only |
| SI-19 | MISSING | Contradicted by the code: src/lib/sources/actions.ts:171 load() calls listAudioDevices() and listToggles() on every epoch, i.e. on the keystroke path — both are COM round-trips behind the bridge, which the comment at :176 concedes. There is no enumerate-on-overlay-show cache and no instrumented "zero COM calls between a keystroke and its paint" assertion anywhere in src/ or src-tauri/ |
| SI-20 | IMPLEMENTED | src/lib/buildResults.ts:284 SWITCH_MARGIN=6, :301 suppressLaunchable; windows.test.ts:409 "returns one Chrome row, of kind window, when Chrome is open"; ranking.fixture.test.ts golden `chrome` (topKind window, at most one window row) |
| SI-21 | IMPLEMENTED | src/lib/buildResults.ts:310 per-app filter; windows.test.ts:423 "leaves an app with no open window at its ordinary rank"; ranking.fixture.test.ts golden `notepad` to app |
| SI-22 | IMPLEMENTED | src/lib/sources/windows.ts:107 appNameFor falls back to exe_name, :100 resolveAppKey returns null; windows.test.ts:69 "stands on its own executable when the app is not in the index" |
| SI-23 | IMPLEMENTED | src/lib/sources/windows.ts:46 FIELD_WEIGHTS=[1,0.95,0.85], :317 searchText; src/lib/buildResults.ts:140 bestFieldScore (max, never a sum); buildResults.test.ts:570 "takes the best field rather than the first", :583 "scales a field by its weight" |
| SI-24 | IMPLEMENTED | src/lib/sources/windows.ts:317 matches w.exe_name and never w.exe; src-tauri/src/windows_list.rs:1108 exe_base_name_drops_the_directory_and_the_extension; windows.test.ts:437 "never matches a window on a directory in its exe path" |
| SI-25 | DEVIATION-RECORDED | docs/superpowers/specs/production/02-search-and-indexing.md:297 — the source-level refine(scored) hook, and "Recorded rather than fixed: 50 matching windows of a single app is not a desktop anyone has... (Recorded 2026-09-04.)". Built and tested: src/lib/sources/windows.ts:216 collapseWindowGroups, sources/types.ts:234 refine; windows.test.ts:229 "collapses three windows to the frontmost, subtitled with the count", :237 "expands in place, in z-order, once the group is opened" |
| SI-26 | IMPLEMENTED | src/lib/sources/windows.ts:39 TITLE_PROMOTE_MARGIN=8, :266 promotion measured on leadFieldScore; windows.test.ts:247 "promotes a title-distinct window alongside the collapsed row", :275 "measures the margin against the head's title, not against its row score"; ranking.fixture.test.ts golden `gmail` |
| SI-27 | IMPLEMENTED | src/lib/sources/windows.ts:42 MAX_PROMOTED_WINDOWS=3, :164 groupKeyFor (app key, falling back to lowercased exe, never pid); windows.test.ts:288 "promotes at most three windows of one app", :297 "keeps two different apps in two different groups" |
| SI-28 | IMPLEMENTED | src/lib/sources/windows.ts:370 newInstance; windows.test.ts:352 "offers Shift+Enter as a new instance of the owning app, and no Ctrl+Enter", :363 "re-runs the executable when the owning app is not in the index", :377 "omits the modifier entirely when there is nothing to launch" |
| SI-29 | IMPLEMENTED | src/components/RowActions.tsx:48-60 builds the menu from row.alternates and displays each verb's chord ("Shift+Enter"); src/lib/sources/windows.ts:379 supplies the labelled "Launch a new <app> window" entry |
| SI-30 | IMPLEMENTED | src/lib/sources/windows.ts:137 Minimized badge; windows.test.ts:93 "badges minimized, elevated and another desktop"; src-tauri/src/window_focus.rs:561 a_minimized_window_is_restored_first (SW_RESTORE at window_focus.rs:291) |
| SI-31 | IMPLEMENTED | src-tauri/src/windows_list.rs keep_window; windows_list.rs:975 cloaked_on_this_desktop_is_a_ghost_and_on_another_is_a_window |
| SI-32 | IMPLEMENTED | src/lib/sources/windows.ts:146 monitor badge only when monitors > 1, :150 Off-screen; windows.test.ts:87 and :111 "labels a window the backend says intersects no monitor"; src-tauri/src/windows_list.rs:1071 off_screen_is_an_intersection_with_the_real_monitor_set |
| SI-33 | DEVIATION-RECORDED | docs/superpowers/specs/production/02-search-and-indexing.md:336 — "Superseded in part by WS-11 (owner: section 03), amended 2026-09-04... MoveWindowToDesktop remains unused. See RECONCILIATION.md §1, row 42." Built accordingly: src-tauri/src/windows_list.rs:19, :332, :338, :345 use only IVirtualDesktopManager's documented reads; windows.ts:143 "Another desktop" badge. The amended acceptance's dependency-graph test does not exist — no CI step or unit test greps for IVirtualDesktop-family symbols |
| SI-34 | IMPLEMENTED | src-tauri/src/windows_list.rs restricted path; windows_list.rs:1011 the_filter_does_not_depend_on_a_readable_exe; src/lib/sources/windows.ts:139 Elevated badge with windows.test.ts:93; refusal chain src-tauri/src/window_focus.rs:606 an_elevated_window_is_refused_after_step_four plus windows.ts:198 WS-9 wording. The signed-uiAccess half is Horizon 2 by the spec's own text |
| SI-35 | IMPLEMENTED | src-tauri/src/catalogue.rs type validation; catalogue.rs:430 accepts_every_documented_invocation_shape, :496 rejects_unknown_type_group_and_predicate |
| SI-36 | IMPLEMENTED | src-tauri/resources/settings-index.toml plus documented-ms-settings.txt; src-tauri/src/settings_index.rs:883 every_documented_ms_settings_uri_is_in_the_catalogue, :917 the_shipped_catalogue_meets_its_coverage_minimums |
| SI-37 | IMPLEMENTED | src-tauri/resources/settings-index.json (schema 1); src-tauri/src/catalogue.rs:566 compile_fills_the_defaults_in, :595 compile_refuses_an_unknown_schema_and_an_unknown_field |
| SI-38 | IMPLEMENTED | src/lib/fuzzy.ts:106 words and :133 wordAnchoredMatcher; buildResults.ts:140-145 mode selection; src/lib/sources/settings.ts weights 1.0/0.7; fuzzy.test.ts:146 "word-anchored matching (SI-38)" (six cases); settings.test.ts:87 "matches the title and aliases at full weight and keywords at 0.7"; ranking.fixture.test.ts:426 all four SI-89 anchors in the registry pool, :438 the setting goldens |
| SI-39 | DEVIATION-RECORDED | docs/superpowers/specs/production/02-search-and-indexing.md:423 — "As built: one file, src-tauri/resources/settings-index.toml, compiled to src-tauri/resources/settings-index.json by src-tauri/build.rs", replacing the spec's directory-per-group and scripts/build-settings-index.ts. Drift guard present: .github/workflows/ci.yml:192 "Settings catalogue drift" (git diff --exit-code); local compile check settings_index.rs:870 the_toml_compiles_to_what_the_loader_reads |
| SI-40 | IMPLEMENTED | src-tauri/src/settings_index.rs:821 a_schema_it_does_not_know_loads_nothing, :828 a_user_overlay_replaces_by_id_and_appends_new_ones, :841 a_bad_overlay_entry_is_dropped_and_the_rest_still_load, :349 overlay_path |
| SI-41 | IMPLEMENTED | src-tauri/src/settings_index.rs:254 has_battery, :269 has_bluetooth, :440 present_cpls; tests :730 build_gating_is_a_half_open_range, :755 a_predicate_hides_an_entry_until_the_hardware_is_there, :790 a_missing_cpl_removes_its_entry_and_nothing_else; catalogue.rs:496 an unknown predicate fails the build |
| SI-42 | IMPLEMENTED | src-tauri/src/settings_index.rs:1011 filtering_the_shipped_catalogue_by_build_moves_the_count — asserts 19045 excludes Windows-11-only entries and 26100 carries the 24H2 additions |
| SI-43 | IMPLEMENTED | src-tauri/src/settings_index.rs:456 session unavailable set; tests :1127 a_control_exe_that_will_not_start_retires_the_entry, :1153 a_non_zero_exit_within_the_watch_window_also_retires_the_entry, :1203 an_ms_settings_failure_is_reported_but_never_retires_the_page, :1230 a_retired_entry_is_dropped_from_the_offered_catalogue; settings.test.ts:131 rethrows onto the notify path |
| SI-44 | IMPLEMENTED | src-tauri/src/settings_index.rs:659 open_setting; catalogue.rs:448 rejects_shell_metacharacters_in_every_type, :463 rejects_malformed_cpl_names_and_tabs; settings_index.rs:1071 open_refuses_an_entry_that_failed_validation_before_touching_the_shell; settings.test.ts:123 "launches by id, never by invocation string (SI-44)" |
| SI-45 | OUT-OF-SCOPE-BY-SPEC | §4 File index — fixed NTFS volumes read by the elevated helper. Horizon 2 (00-overview, 05 §9.1). Placeholder recorded at src/lib/sources/index.ts:154 "T5 fileIndexSource — SI-12, SI-45…SI-59" |
| SI-46 | OUT-OF-SCOPE-BY-SPEC | §4.1 index-build exclusions — Horizon 2 file index |
| SI-47 | OUT-OF-SCOPE-BY-SPEC | §4.1 excluded entries are not stored — Horizon 2 file index |
| SI-48 | OUT-OF-SCOPE-BY-SPEC | §4.2 initial $MFT build — Horizon 2 elevated helper |
| SI-49 | OUT-OF-SCOPE-BY-SPEC | §4.2 USN change-journal tail — Horizon 2 elevated helper |
| SI-50 | OUT-OF-SCOPE-BY-SPEC | §4.2 index memory and latency budgets — Horizon 2 |
| SI-51 | OUT-OF-SCOPE-BY-SPEC | §4.2 persisted memory-mapped index at startup — Horizon 2 |
| SI-52 | OUT-OF-SCOPE-BY-SPEC | §4.3 .fxi on-disk format — Horizon 2 |
| SI-53 | OUT-OF-SCOPE-BY-SPEC | §4.3 query_files helper IPC — Horizon 2 named-pipe IPC |
| SI-54 | OUT-OF-SCOPE-BY-SPEC | §4.4 query grammar for the file index — Horizon 2. The pool already requires no prefix, but src/lib/query.ts and parseQuery do not exist |
| SI-55 | OUT-OF-SCOPE-BY-SPEC | §4.4 filter tokens (ext:, path:, in:, kind:, modified:, quoted phrase) — Horizon 2 file index. buildResults carries the fileFilter flag (buildResults.ts:386) but nothing parses tokens |
| SI-56 | OUT-OF-SCOPE-BY-SPEC | §4.4 an unrecognised word: token is matched literally — Horizon 2 file index |
| SI-57 | OUT-OF-SCOPE-BY-SPEC | §4.4 src/lib/query.ts and ParsedQuery to every source — Horizon 2 file index; the module is absent |
| SI-58 | OUT-OF-SCOPE-BY-SPEC | §4.5 Windows Search fallback when the helper is unavailable — Horizon 2 |
| SI-59 | OUT-OF-SCOPE-BY-SPEC | §4.5 Everything IPC accelerator — Horizon 2 |
| SI-60 | OUT-OF-SCOPE-BY-SPEC | §5.1 Windows Search content search over SystemIndex — Horizon 2 |
| SI-61 | OUT-OF-SCOPE-BY-SPEC | §5.1 CONTENT_MIN_QUERY and the 300 ms deadline — Horizon 2 |
| SI-62 | OUT-OF-SCOPE-BY-SPEC | §5.1 Content · Windows Search badge and the coverage hint row — Horizon 2 |
| SI-63 | OUT-OF-SCOPE-BY-SPEC | §5.1 Windows Search as the file-name fallback — Horizon 2 |
| SI-64 | OUT-OF-SCOPE-BY-SPEC | §5.2 ContentSearchProvider trait — the spec marks it "later phase, interface only" |
| SI-65 | IMPLEMENTED | src/lib/buildResults.ts:269 rank() = score + rowBoost + kindPrior; src/lib/frecency.ts:42 BOOST_CAP=14; buildResults.test.ts:800 "orders by match + boost + kindPrior and by nothing else", :808 "names the three terms for each row, so the sum is inspectable" |
| SI-66 | IMPLEMENTED | src/lib/kinds.ts:155 KIND_PRIOR (window +2, semantic -Infinity, everything else 0); kinds.test.ts:77 "has exactly two non-zero arms"; buildResults.test.ts:369 "lets an open window beat an equally-matching app", :382 "is small enough that a materially better match still wins" |
| SI-67 | IMPLEMENTED | src/lib/kinds.ts:133 KIND_TIEBREAK; kinds.test.ts:87 "orders window, app, setting, action, tool, snippet, file"; buildResults.test.ts:394 "orders a genuine tie by kind and ignores input order" |
| SI-68 | IMPLEMENTED | src/lib/kinds.ts:178 MAX_PER_KIND = { file: 3 }; buildResults.ts:326 applyQuota; buildResults.test.ts:424, :434, :445, :452 (cap, lift on a file filter, lift when only files matched, apps uncapped); ranking.fixture.test.ts golden `report` at most three file rows |
| SI-69 | IMPLEMENTED | src/lib/buildResults.ts:79 LIMITS.total = 8, :87 POOL_CANDIDATES = 50, :475 the limit is passed into load(); buildResults.test.ts:461 "tells each source the candidate limit, and still renders eight" |
| SI-70 | IMPLEMENTED | src/lib/buildResults.ts:350 collapseExact and :369 the collapsedOf footer count; SearchBar.tsx:348 expanded-query state, :1591 the footer, :1177 the arrow key; buildResults.test.ts:505, :513, :546, :562; SearchBar.test.tsx:559 "the collapsed row and its footer (SI-70)" |
| SI-71 | IMPLEMENTED | src/lib/buildResults.ts:365 refuses to collapse unless exactly one row matches; buildResults.test.ts:532 "does not collapse when two rows claim the same exact string", :553 "does not collapse when two candidates share the exact name", :546 "expands to the ordinary list once → has been pressed"; ranking.fixture.test.ts golden `teams` with rowCount 1 |
| SI-72 | IMPLEMENTED | src/lib/resultList.ts epoch guard; resultList.test.ts:81 "discards rows stamped with a superseded epoch without rendering them"; buildResults.ts:419 QueryAborted; buildResults.test.ts:601 "refuses to answer once the epoch has been superseded" |
| SI-73 | IMPLEMENTED | src/lib/resultList.ts fluid/frozen model; resultList.test.ts:88 "re-sorts while fluid — a late source with the user idle", :94 "appends once the settle has frozen it, with no key pressed", :117 "commits each batch as it is painted, so the next one goes below it" |
| SI-74 | IMPLEMENTED | src/lib/resultList.ts SETTLE_MS and the freeze; SearchBar.tsx:793 and :828 settle timers, :1138 commitment on a selection move; resultList.test.ts:102 "treats a pointer hover as a commitment"; SearchBar.test.tsx:226 "the settle, on a fake clock (SI-91, SI-74)", :286 "Tab and → are commitments", :331 "a drag does not restart the search" |
| SI-75 | IMPLEMENTED | src/lib/resultList.ts markStale; buildResults.ts:56 stale flag; resultList.test.ts:134 "dims a vanished row and moves nothing"; SearchBar.test.tsx:464 "stale rows in the rendered list (SI-75)" over an eight-row desk |
| SI-76 | IMPLEMENTED | src/lib/buildResults.ts:411 signal, :507 abort throw; sources/settings.ts and sources/actions.ts both honour it; buildResults.test.ts:684 "scores exactly one epoch when eight keystrokes arrive in a row", :616 "hands the signal to every source it asks", :927 "does not log a source that rejected only because its epoch was superseded"; settings.test.ts:275, actions.test.ts:205 |
| SI-77 | OUT-OF-SCOPE-BY-SPEC | §7 semantic search — the section heading is "Horizon 3, and 1.1 at the earliest" (RL-7) |
| SI-78 | OUT-OF-SCOPE-BY-SPEC | §7 no Phi Silica / Windows AI APIs — Horizon 3 |
| SI-79 | OUT-OF-SCOPE-BY-SPEC | §7 semantic model budgets — Horizon 3 |
| SI-80 | OUT-OF-SCOPE-BY-SPEC | §7 what is embedded — Horizon 3 |
| SI-81 | OUT-OF-SCOPE-BY-SPEC | §7 semantic.sqlite vector storage — Horizon 3 |
| SI-82 | OUT-OF-SCOPE-BY-SPEC | §7 semantic labelling and ranking — Horizon 3. The -Infinity prior is pre-wired at src/lib/kinds.ts:157 but the kind ships no source |
| SI-83 | OUT-OF-SCOPE-BY-SPEC | §7 phase gate, disabled by default — Horizon 3 |
| SI-84 | MISSING | No per-source latency budget is asserted anywhere. .github/workflows/ci.yml has no benchmark job at all (typecheck, vitest, cargo test, clippy/fmt, MSI and footprint weighing, catalogue drift, cargo-deny/audit). ResultSource.deadlineMs exists but is declared "honoured by no caller yet" at src/lib/sources/types.ts:253 — the pool waits for every source it asked. Judged on the Horizon-1 rows only (apps/tools/commands, windows, settings, snippets, actions, clipboard) |
| SI-85 | MISSING | SYNC_BUDGET_MS is not defined anywhere in the tree, and no benchmark runs the synchronous sources against the stated corpus (5k apps, 700 settings, 200 windows, 2000 clips, 500 snippets) or asserts a total p99 under 16 ms. Only prose references exist — src/lib/sources/types.ts:206, src/components/SearchBar.tsx:382 |
| SI-86 | IMPLEMENTED | Acceptance is "covered by the test in SI-76": src/lib/buildResults.test.ts:684 "scores exactly one epoch when eight keystrokes arrive in a row" and :616 "hands the signal to every source it asks" |
| SI-87 | MISSING | warm() is declared but invoked by nobody — src/lib/sources/types.ts:245 says so in terms ("Optional and honoured by no caller yet"), and the spec records the same gap at 02-search-and-indexing.md:117 while keeping it a requirement. There is no readiness event, no readiness-target enforcement, and no integration test that starts the tray process, waits for ready, invokes the hotkey, types one character and asserts no hint row is rendered |
| SI-88 | MISSING | No per-source latency ring buffer exists. src/lib/perf.ts:21 is PA-27's single 500-entry keystroke / cold-invoke ring, and src/components/settings/Diagnostics.tsx:205-207 renders only "Keystroke to paint, p99" and "Cold invoke, p99". Nothing measures or displays p50/p99 per source, and no test asserts the values are read from a ring rather than from constants |
| SI-89 | MISSING | Of the six named fixtures only src/lib/__fixtures__/apps.json and usage.json exist (plus a window.ts factory). windows.json, files.json and clips.json are absent from src/lib/__fixtures__/, so "every fixture listed exists in the repository and is loaded by at least one test" fails. settings.json is satisfied in substance — ranking.fixture.test.ts:17 imports the shipped settings-index.json directly. The four pinned anchors are preserved at ranking.fixture.test.ts:56-72 |
| SI-90 | MISSING | The table and its coverage assertion exist (src/lib/ranking.fixture.test.ts:190 GOLDEN, :386 "covers every kind whose source is registered"), but four of the spec's fifteen rows are not encoded: `notepad` (running) → window, `change account type` → User Accounts, and two left as it.todo at ranking.fixture.test.ts:408-409 — `ext:pdf invoice` (Horizon 2) and `a` (clipboard mode), the latter a Horizon-1 row for SI-15 |
| SI-91 | IMPLEMENTED | All five cases against fake clocks: src/lib/resultList.test.ts:88 (fluid re-sort), src/components/SearchBar.test.tsx:226 "the settle, on a fake clock" (200 ms re-sorts, 300 ms appends), resultList.test.ts:41 "appends a late winner last after one ArrowDown", :134 "dims a vanished row and moves nothing", buildResults.test.ts:684 (eight keystrokes, one epoch). vi.useFakeTimers throughout |
| SI-92 | OUT-OF-SCOPE-BY-SPEC | Synthetic NTFS volume / VHDX index-correctness job — it tests the Horizon-2 file index |
| SI-93 | IMPLEMENTED | src-tauri/src/settings_index.rs:1041 every_shipped_invoke_survives_its_own_validation; catalogue.rs:539 rejects_duplicate_ids_and_cross_group_aliases; settings_index.rs:1011 build-gated counts at pinned builds; settings_index.rs:1253 every_cpl_file_entry_exits_zero_on_this_machine, which is the #[ignore]d live applet test |
| SI-94 | MISSING | The keep_window elevated case exists (src-tauri/src/windows_list.rs:1011 the_filter_does_not_depend_on_a_readable_exe) and the live test is still #[ignore]d (windows_list.rs:1115 lists_the_real_desktop). Absent: (a) the active_windows case asserting that two windows of one process yield two entries with distinct HWNDs and the same app_key — no such test in windows_list.rs or src/lib/sources/windows.test.ts; (b) the live desktop test's two added assertions — windows_list.rs:1128-1138 asserts only title, hwnd, class_name, identity_key and exe, never that z is strictly increasing nor that app_key resolves for at least one window |
| SI-95 | MISSING | No performance benchmarks run in CI. .github/workflows/ci.yml contains no bench step for SI-50, SI-84, SI-85 or SI-87, so a deliberately introduced 2x latency regression cannot fail a pull request. SI-50's half is Horizon 2; this row is marked on the Horizon-1 half, SI-84/85/87 |

## Totals

| Status | Count |
| --- | --- |
| IMPLEMENTED | 51 |
| DEVIATION-RECORDED | 6 |
| MISSING | 10 |
| OUT-OF-SCOPE-BY-SPEC | 28 |
| Total | 95 |

DEVIATION-RECORDED ids: SI-5, SI-16, SI-17, SI-25, SI-33, SI-39.
MISSING ids: SI-12, SI-19, SI-84, SI-85, SI-87, SI-88, SI-89, SI-90, SI-94, SI-95.

---

# Section 03 — WS-1…WS-60

Totals: IMPLEMENTED 31 · DEVIATION-RECORDED 0 · MISSING 8 · OUT-OF-SCOPE-BY-SPEC 21

| id | status | evidence |
| --- | --- | --- |
| WS-1 | IMPLEMENTED | `src-tauri/src/windows_list.rs:WindowInfo` + `Row` (22 wire fields), `list_windows`, deprecated alias `get_active_apps`; test `the_row_serializes_flat_rather_than_nested` |
| WS-2 | IMPLEMENTED | `src-tauri/src/window_store.rs:two_reads_with_no_activity_return_identical_timestamps`; `stamp`, `promote`, `z_order` in `active_windows` |
| WS-3 | IMPLEMENTED | `src/lib/sources/windows.ts:windowSource` primary + `newInstance`; `windows.test.ts:"offers Shift+Enter as a new instance of the owning app, and no Ctrl+Enter"` |
| WS-4 | IMPLEMENTED | `src-tauri/src/window_focus.rs:Live::activation_target` (`GA_ROOTOWNER`, `GetLastActivePopup`) |
| WS-5 | IMPLEMENTED | `src-tauri/src/window_focus.rs:switch` steps 1–7; `the_chain_walks_attach_then_switch_then_minimize_restore` |
| WS-6 | IMPLEMENTED | `src-tauri/src/window_focus.rs:verified`, `SWITCH_BUDGET_MS`/`VERIFY_POLLS`; `the_chain_aborts_at_the_450ms_ceiling`, `verification_polls_rather_than_looking_once` |
| WS-7 | IMPLEMENTED | `src/components/ActiveApps.tsx:63`, `src/components/LiveWindows.tsx:274` — `hide()` after `await switchToWindow` |
| WS-8 | IMPLEMENTED | `src-tauri/src/window_focus.rs:SwitchOutcome`/`RefusedReason` incl. `TimedOut`; `an_elevated_window_is_refused_after_step_four` |
| WS-9 | IMPLEMENTED | `src-tauri/src/window_focus.rs:switch` restricted branch; `an_elevated_window_that_verifies_is_focused_not_refused`. uiAccess half is H2 |
| WS-10 | IMPLEMENTED | `src-tauri/src/windows_list.rs:the_filter_does_not_depend_on_a_readable_exe`; `restricted` set in `window_for` |
| WS-11 | IMPLEMENTED | `src-tauri/src/windows_list.rs:virtual_desktop_manager`/`on_current_desktop`/`desktop_id`; badge in `src/lib/sources/windows.ts:badges` |
| WS-12 | IMPLEMENTED | `src-tauri/src/windows_list.rs:keep_window`; `cloaked_on_this_desktop_is_a_ghost_and_on_another_is_a_window` |
| WS-13 | IMPLEMENTED | `src-tauri/src/window_focus.rs:switch_resolving`; `a_stale_handle_is_re_resolved_once_by_identity` |
| WS-14 | IMPLEMENTED | `windows_list.rs:keep_window`; `drops_owned_satellite_windows_unless_they_ask_for_alt_tab` |
| WS-15 | IMPLEMENTED | `windows_list.rs:MIN_WINDOW_PX`; `drops_zero_and_near_zero_size_windows` |
| WS-16 | IMPLEMENTED | `windows_list.rs:CLASS_DENYLIST`; `drops_the_denylisted_shell_classes` |
| WS-17 | IMPLEMENTED | `windows_list.rs:uwp_content_pid`/`window_aumid`/`uwp_fallback_exe`; `a_suspended_uwp_frame_falls_back_to_the_store_then_the_aumid` |
| WS-18 | IMPLEMENTED | `windows_list.rs:active_windows` flat; grouping in `src/lib/sources/windows.ts:collapseWindowGroups` |
| WS-19 | IMPLEMENTED | `windows_list.rs:keep_window` pid rule; `drops_our_own_overlay_and_pidless_windows` |
| WS-20 | MISSING | Ordering implemented (`windows_list.rs:window_facts` 243–296) but the acceptance's benchmark is absent: nothing measures a 400-window enumeration and no p99 < 25 ms assertion exists |
| WS-21 | IMPLEMENTED | `window_store.rs:start`/`spawn_hook_thread`/`spawn_pump_thread`/`apply_event`; `the_store_keeps_order_and_answers_in_z_order` |
| WS-22 | IMPLEMENTED | `window_store.rs:five_seconds_of_dragging_stays_under_the_budget`, `measures_what_a_five_second_drag_costs` |
| WS-23 | MISSING | Sweep exists (`window_store.rs:sweep`, `sweep_due`) and cadence unit-tested, but the acceptance's integration test `hook_loss_is_recovered_by_the_sweep_within_six_seconds` (window_store.rs:1140) is `#[ignore]` with an `unimplemented!()` body, blocked on WS-57 |
| WS-24 | IMPLEMENTED | `src-tauri/src/thumbs.rs:no_capture_session_outlives_a_walk_of_the_ladder`, `sessions_close_on_every_way_out_of_a_capture` |
| WS-25 | IMPLEMENTED | `src-tauri/src/thumbs.rs:83` first-frame timeout; `wgc_closes_every_session` |
| WS-26 | IMPLEMENTED | `src/lib/useRowCapture.ts`; `useRowCapture.test.tsx` three named cases |
| WS-27 | IMPLEMENTED | `src/components/LiveWindows.tsx:211`; `LiveWindows.test.tsx` three named cases |
| WS-28 | IMPLEMENTED | `src/lib/shotCache.ts:19-57`; `shotCache.test.ts:"does not return one window's picture for another at the same handle"` |
| WS-29 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — keyboard window placement |
| WS-30 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — placement cycle state machine |
| WS-31 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — placement chords |
| WS-32 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — command-id map for placement chords |
| WS-33 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — work-area placement math |
| WS-34 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — placement DPI conversion |
| WS-35 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — frame inset |
| WS-36 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — restore-before-place |
| WS-37 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — `SetWindowPos` driver |
| WS-38 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — placement resistance classifier |
| WS-39 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — `placement_gap` |
| WS-40 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — next/prev monitor |
| WS-41 | IMPLEMENTED | H1 half: `windows_list.rs:identity_key` + `identity_prefers_the_aumid_and_falls_back_to_the_lowercased_exe` |
| WS-42 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — topology fingerprint (`TODO(WS-42)` at `windows_list.rs:465`) |
| WS-43 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — `save_layout` |
| WS-44 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — `restore_layout` |
| WS-45 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — layout conflict handling |
| WS-46 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — automatic restore |
| WS-47 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — restore toast with Undo |
| WS-48 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — `layouts.json` |
| WS-49 | MISSING | Behavioural half holds (`SPI_SETFOREGROUNDLOCKTIMEOUT` appears nowhere in source) but the acceptance's CI check does not exist in `.github/workflows/ci.yml` |
| WS-50 | MISSING | H1 half. `aria-live` region exists (`SearchBar.tsx:1312`, `announce()` at :604) but is fed only clipboard/pin/delete text; none of WS-50's "Switched to …" / "Restored and switched to …" sentences exist in `src/` |
| WS-51 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — placement zone outline |
| WS-52 | IMPLEMENTED | H1 half: `src/lib/sources/windows.ts:switchMessage` → notify; `windows.test.ts:"names every outcome and stays silent only on success"` |
| WS-53 | IMPLEMENTED | `window_store.rs:664`, `src/lib/useWindowList.ts:32`, `src/lib/useRowCapture.ts:91` |
| WS-54 | OUT-OF-SCOPE-BY-SPEC | Horizon 2 — placement fixture set |
| WS-55 | IMPLEMENTED | `windows_list.rs mod tests` — one test per new rule; four pre-existing tests intact |
| WS-56 | IMPLEMENTED | H1 half: `identity_prefers_the_aumid_and_falls_back_to_the_lowercased_exe`. Topology fingerprint half is H2 |
| WS-57 | MISSING | No `flux-testwin` binary: no `[[bin]]` in `src-tauri/Cargo.toml`, no `src-tauri/src/bin/`; "testwin" appears only as a comment at `window_store.rs:1135` |
| WS-58 | MISSING | No harness-backed integration suite. Only two ad-hoc `#[ignore]` desktop tests; four H1 rows uncovered; no interactive-session CI job |
| WS-59 | MISSING | No performance gate in CI for enumeration p99, switch p99, layout restore or idle CPU |
| WS-60 | MISSING | No manual matrix / release-checklist artifact under `docs/`; the matrix exists only as spec text at 03:1090–1105 |

---

# Coverage audit — spec 04 (clipboard, snippets, Quick Look, selection actions, device switching)

Branch feat/production-h1. Spec: docs/superpowers/specs/production/04-clipboard-snippets-preview-actions.md (1841 lines).

Totals: IMPLEMENTED 45 · DEVIATION-RECORDED 14 · MISSING 2 · OUT-OF-SCOPE-BY-SPEC 13 (74 ids)

| id | STATUS | evidence |
| --- | --- | --- |
| FR-1 | IMPLEMENTED | src-tauri/src/inject.rs:190 record_prior / :245 debug_prior_window (cfg(debug_assertions), registered at src-tauri/src/lib.rs:1019); tests inject.rs the_prior_window_is_recorded_and_cleared, paste.rs the_prior_window_is_reported_to_the_frontend. Records HWND+title, not PID/exe — a ponytail note at inject.rs:182 explains the exe is re-derived at SN-11 time. |
| FR-2 | IMPLEMENTED | src-tauri/src/inject.rs:274 return_to_prior delegates to window_focus::switch_to_window; inject.rs has no AttachThreadInput call (only a doc comment at :264); window_focus.rs verification_polls_rather_than_looking_once, the_chain_aborts_at_the_450ms_ceiling, the_verification_budget_fits_inside_the_ceiling; SWITCH_BUDGET_MS = 450 at window_focus.rs:49. CLIPBOARD_FOCUS_HANDOVER_MS is gone (src/components/ToolsGrid.tsx:41 records the deletion). No CI grep asserts the absence, but the property holds in source. |
| FR-3 | IMPLEMENTED | src-tauri/src/inject.rs a_partial_chord_releases_both_keys_and_errors, a_whole_chord_releases_nothing_extra; live paste.rs pastes_into_notepad. |
| FR-4 | DEVIATION-RECORDED | spec 04:140-151 (Implementation note — the channel is a tray tooltip plus the queued strip, not a balloon). Built: src-tauri/src/notices.rs (the_queue_holds_one_and_clears_when_taken, the_age_is_coarse_and_reads_as_english), src/lib/notify.test.tsx flux://notice cases. |
| FR-5 | MISSING | Behaviour and the unit half exist — inject.rs injection_blocked / elevated_message, tests injection_is_blocked_only_upwards, the_elevated_message_names_the_exe, paste.rs only_a_genuinely_elevated_target_gets_the_administrator_wording. Absent: the acceptance's second clause, a manual #[ignore] test against an elevated Task Manager — the only ignored tests in inject.rs/paste.rs are the Notepad ones (inject.rs:1149, paste.rs:203); no elevated-target manual test exists anywhere in src-tauri/src. |
| CL-1 | IMPLEMENTED | src-tauri/src/clipboard.rs listener thread (AddClipboardFormatListener, WM_CLIPBOARDUPDATE); tests three_copies_are_three_handler_entries, toggling_capture_on_and_off_leaves_exactly_one_listener, a_stop_during_startup_still_tears_the_listener_down. |
| CL-2 | IMPLEMENTED | clipboard.rs:43-59 format ids, choose_formats at :217; tests dibv5_wins_over_dib_and_cf_bitmap_is_never_chosen, html_wins_over_rtf, a_dib_becomes_a_png, an_hdrop_round_trips. |
| CL-3 | IMPLEMENTED | clipboard.rs FetchPlan/choose_formats; test thirty_advertised_formats_cost_at_most_six_fetches. |
| CL-4 | IMPLEMENTED | clipboard.rs:62-65 HOLD_TARGET_MS/HOLD_CEILING_MS/OPEN_BACKOFF_MS; tests the_hold_is_measured_against_the_target_in_both_directions (clipboard.rs:2675), a_slow_provider_trips_the_deadline_and_the_item_is_still_stored, a_contended_clipboard_is_retried_five_times_and_then_dropped_silently, a_clipboard_that_frees_up_on_the_third_try_is_still_captured. The hold budget is proven with a fake clock rather than the literal 40 MP x 100-run benchmark. |
| CL-5 | IMPLEMENTED | clipboard.rs Decision/DropReason + marker order; tests every_marker_drops_the_item_and_none_of_them_fetches_a_payload, a_marker_that_is_not_exactly_one_excludes, a_marker_of_any_length_but_four_is_a_read_failure, the_all_clear_case_is_the_only_one_that_stores, and the manual clipboard.rs:3244 a_password_manager_copy_is_never_stored. |
| CL-6 | IMPLEMENTED | clipboard.rs flux_never_records_its_own_write, a_self_write_that_bumps_the_sequence_more_than_once_is_still_recognised, a_multi_class_write_is_dropped_at_any_number_inside_its_range. |
| CL-7 | IMPLEMENTED | FMT_CAN_UPLOAD treated as a hard exclusion (clipboard.rs:59, covered by every_marker_drops_the_item_and_none_of_them_fetches_a_payload); disclosure copy at src/components/settings/Clipboard.tsx:394 and Privacy.tsx:48 — worded as the markers apps set on a copied password; it does not name the cloud marker specifically. |
| CL-8 | IMPLEMENTED | src-tauri/src/config.rs default_clipboard_exclude; tests clipboard.rs the_exclusion_matcher_is_a_base_name_not_a_substring, an_unknown_owner_is_stored_rather_than_feared, an_excluded_source_is_dropped_before_anything_is_enumerated. |
| CL-9 | IMPLEMENTED | clipboard_enabled default false (config.rs); clipboard.rs toggling_capture_on_and_off_leaves_exactly_one_listener; clipboard_store.rs turning_capture_off_with_the_checkbox_leaves_nothing; src/lib/clipboardNote.test.ts + src/views/Overlay.clipboardNote.test.tsx for the OB-7 half. |
| CL-10 | DEVIATION-RECORDED | spec 04:330-344 (Resolved, and built. — the sealed index; clip.db is one DPAPI-sealed blob, no SQLite and no journal). Built at src-tauri/src/clipboard_store.rs — the_store_round_trips_through_the_sealed_index, the_sentinel_is_not_readable_in_the_file, blob_names_say_nothing_about_what_is_in_them. |
| CL-11 | DEVIATION-RECORDED | spec 04:410-413 (The thumbnail was specified as WebP q=75 and is JPEG q=75 as built). Caps built at clipboard_store.rs — a_nine_mib_string_is_kept_at_eight_and_badged, an_oversized_image_is_kept_as_a_thumbnail_only, a_file_list_is_capped_at_a_thousand_and_twenty_four, the_deadline_badge_and_the_cap_badge_are_different_things. |
| CL-12 | IMPLEMENTED | clipboard_store.rs the_budget_evicts_the_oldest_and_leaves_the_pinned_alone, eviction_leaves_headroom_rather_than_running_every_insert, pinning_past_the_ceiling_is_refused_with_the_spec_wording, age_pruning_spares_pinned_items. |
| CL-13 | IMPLEMENTED | clipboard_store.rs copying_the_same_string_five_times_is_one_row, case_and_leading_space_are_different_content, a_file_list_hashes_by_sorted_paths. |
| CL-14 | IMPLEMENTED | clipboard_store.rs a_corrupt_index_is_kept_aside_and_the_store_still_opens, a_missing_blob_marks_one_item_rather_than_failing_the_query, a_blob_that_vanished_while_the_app_was_off_is_noticed_at_open. |
| CL-15 | IMPLEMENTED | src/lib/customCommands.ts parseSlash + clipboard-prefix reader; customCommands.test.ts "leaves the clipboard prefix alone", "returns the query behind the prefix", "only counts a leading prefix, so a path is not a mode"; clipboard_hotkey default Ctrl+Alt+V (src/lib/commands.ts:82; src-tauri/src/lib.rs the_config_defaults_are_the_kb1_rows); SearchBar.clipboard.test.tsx "passes everything after the prefix down as the clipboard query". |
| CL-16 | IMPLEMENTED | src/lib/sources/clips.ts:324-335 the single fallback row; clips.test.ts:261 and buildResults.test.ts:151 assert the row text "Search clipboard history for ... — N matches"; switches.test.ts "offers the web row when nothing matched". |
| CL-17 | IMPLEMENTED | src/components/SearchBar.clipboard.test.tsx — Space/Quick Look, Enter, Ctrl+Enter, Shift+Enter, Ctrl+P pin, Delete with no dialog, "confirms before clearing everything, and says pinned items go too", "leaves the view on Backspace at an empty query". Esc is implemented as peel-the-mode-before-the-query (section 05 KB rule) rather than the spec row's bare close-the-overlay. |
| CL-18 | IMPLEMENTED | SearchBar.clipboard.test.tsx "writes, hides, then pastes (CL-18)", "keeps the overlay up and names a failed write", "does not re-open the overlay when the paste itself fails"; clipboard.rs write-batch tests a_successful_write_transfers_every_block_and_frees_none plus the four rollback cases. |
| CL-19 | IMPLEMENTED | SearchBar.clipboard.test.tsx "pastes plain text on Ctrl+Enter and copies without pasting on Shift+Enter", "disables and explains the plain-text cell on a row with no text". |
| CL-20 | IMPLEMENTED | .github/workflows/ci.yml:211-224 "Windows clipboard history is never written" (greps EnableClipboardHistory and any registry-write API in the clipboard files); the only occurrence is a read at clipboard.rs:1385. |
| CL-21 | MISSING | Half implemented: the retarget exists (src/components/ToolsGrid.tsx:97 onOpenClipboard(), QuickActions.tsx:279-285) and the resolver half passes (src-tauri/src/actions.rs:62,331; test every_documented_id_resolves asserts both windows_clipboard and clipboard yield WinChord(VK_V)). Absent: the named tools-grid test asserting that clicking Clipboard changes view rather than invoking a Tauri command — there is no ToolsGrid test file at all (src/components/ has no ToolsGrid.test.tsx; the only test reference is a vi.mock stub at src/views/Overlay.clipboardNote.test.tsx:40), and nothing exercises the QuickActions clipboard tile either. |
| SN-1 | IMPLEMENTED | src-tauri/src/snippets.rs triggers_collide_case_insensitively, two_case_sensitive_triggers_may_differ_only_in_case, one_case_sensitive_side_is_not_enough, a_snippet_does_not_collide_with_itself_or_with_an_empty_trigger. |
| SN-2 | IMPLEMENTED | snippets.rs a_one_character_trigger_is_refused, a_trigger_with_a_space_is_refused, a_thirty_three_character_trigger_is_refused, an_empty_trigger_is_the_overlay_only_snippet. |
| SN-3 | DEVIATION-RECORDED | spec 04:659-664 (accepted deviation: date/time are a hand-written strftime subset over GetLocalTime, uuid is a v4 over sha2; neither chrono nor uuid is a dependency) and 04:666-670 (warnings surfaced through the queued strip). Built: snippets.rs every_placeholder_expands, strftime_covers_the_documented_subset, a_uuid_is_v4_shaped, the_first_cursor_wins_and_a_second_is_literal. |
| SN-4 | IMPLEMENTED | snippets.rs export_round_trips_through_import, the_espanso_fixture_imports_with_the_expected_mapping, an_espanso_body_maps_the_variables_it_knows, a_file_that_is_not_yaml_or_json_is_an_error_not_a_panic. |
| SN-5 | IMPLEMENTED | src-tauri/src/keyhook.rs hook proc + SPSC ring; .github/workflows/ci.yml:147 "Hook procedure discipline (SN-5)"; tests the_ring_round_trips_in_order, a_full_ring_drops_the_oldest_rather_than_blocking, and the bench keyhook.rs:1689 the_hook_procedure_stays_inside_its_budget. |
| SN-6 | DEVIATION-RECORDED | spec 04:761-769 (accepted deviation: the foreground reset is a GetForegroundWindow poll on the worker rather than a third global hook; a full buffer drops the oldest unit rather than resetting). Built: keyhook.rs every_reset_condition_empties_the_buffer, typing_two_hundred_characters_leaves_a_sixty_four_unit_buffer, a_trigger_typed_across_a_foreground_change_does_not_fire, backspace_removes_one_unit_rather_than_resetting, the_buffer_does_not_print_itself. |
| SN-7 | DEVIATION-RECORDED | spec 04:782-807 (two notes: LIVENESS_THRESHOLD_MS = 5000 rather than "not older than the last known keystroke", plus three refinements — evidence-gating, two consecutive failing ticks, a decaying reinstall count). Built: keyhook.rs the_watchdog_reinstalls_three_times_and_then_gives_up, one_failing_tick_is_not_a_strike_and_a_clean_one_forgets_it, input_uipi_hid_from_us_is_not_a_lost_hook, a_removed_hook_is_reinstalled_and_reported. |
| SN-8 | DEVIATION-RECORDED | spec 04:819-827 (accepted deviation: the gate is the flag AND at least one enabled snippet carrying a trigger). Built: keyhook.rs with_the_flag_off_the_hook_is_never_installed, with_the_flag_on_the_hook_is_installed_exactly_once, expansion_on_with_no_triggers_installs_nothing, the_hook_comes_down_when_the_last_trigger_goes_away. |
| SN-9 | DEVIATION-RECORDED | spec 04:846-851 (accepted deviation: the inline named-fill field ships as components/FillPrompt.tsx, deliberately plain, pending T11's visual language). Built: src/components/FillPrompt.tsx + FillPrompt.test.tsx; src/lib/sources/snippets.test.ts "prompts for named fills in order of first appearance and calls again", "expands into the prior window on Enter and copies on Ctrl+Enter". |
| SN-10 | IMPLEMENTED | src-tauri/src/inject.rs the_plan_is_erase_then_type_then_walk_back, a_surrogate_pair_in_the_trigger_is_two_backspaces, batches_are_at_most_twenty_events_and_keep_their_order, a_surrogate_pair_is_never_split_across_two_send_input_calls; expand.rs a_short_body_is_typed_and_the_trigger_is_erased_first, a_cursor_marker_walks_the_caret_back_after_the_body. |
| SN-11 | DEVIATION-RECORDED | spec 04:900-908 (accepted deviation: an empty allow-list means nowhere; focused_is_password is injectable into expand::gate_with). Built: inject.rs the_deny_list_matches_base_names_case_insensitively, the_allow_list_inverts_the_answer_and_an_empty_one_excludes_everything, terminals_are_not_excluded_by_default_and_the_preset_is_exactly_seven; expand.rs a_uia_timeout_blocks_expansion, the_password_probe_is_checked_before_the_exe_lists. |
| SN-12 | DEVIATION-RECORDED | spec 04:938-944 (accepted deviation: save-for-restore covers CF_UNICODETEXT only, not all five classes). Built: inject.rs the_strategy_boundary_is_exactly_512, an_unsaveable_clipboard_downgrades_to_typing_however_long_the_body; expand.rs a_long_body_with_no_saveable_clipboard_is_still_typed. |
| QL-1 | IMPLEMENTED | src/lib/preview.ts + preview.test.ts "types a space in the middle of a word", "previews once the query already ends in a space", "previews when the query is exactly the highlighted row", "previews unconditionally under quicklook_space_always"; SearchBar.quicklook.test.tsx "shows the space-preview hint only when Space would preview", "gives every previewable row an eye labelled for the file". |
| QL-2 | IMPLEMENTED | SearchBar.quicklook.test.tsx "closes on a second Space", "Esc closes the preview before it clears the query", "typing closes the preview", "repoints at the newly highlighted row, debounced". |
| QL-3 | IMPLEMENTED | src-tauri/src/preview.rs twenty_moves_leave_one_completed_read, twenty_moves_leave_one_thumbnail_extraction; QuickLook.test.tsx "ignores an answer for a target it has moved off", "passes a rising generation to the command". |
| QL-4 | IMPLEMENTED | preview.rs routing_prefers_the_extension_until_the_bytes_disagree, language_hints_come_off_the_extension, utf16_decodes_through_its_bom, an_unknown_type_still_answers, an_archive_is_the_metadata_card. |
| QL-5 | IMPLEMENTED | src/components/QuickLook.tsx; QuickLook.test.tsx "pdf: a sandboxed iframe on the asset URL", "pdf: falls back when the viewer never loads", "pdf: the fallback shows the shell thumbnail beside the offer". |
| QL-6 | DEVIATION-RECORDED | spec 04:1082-1093 (the raw ceiling was 120 KiB and is amended to 132 KiB, 2026-09-04; measured 128.5 KiB raw / 43.0 KiB gzipped). Built: src/lib/previewHighlight.ts; previewBundle.test.ts "keeps the highlighter within its budget", "keeps both out of the entry bundle"; preview.test.ts "registers every language QL-6 names"; previewRender.test.ts "fetches each chunk on its first use, once, and never the other". |
| QL-7 | DEVIATION-RECORDED | spec 04:1116-1126 (amended from 40 KiB and from "the same chunk", 2026-09-04: 45.6 KiB gzipped, two chunks not one). Built: src/lib/previewMarkdown.ts; previewBundle.test.ts "keeps the Markdown renderer within its budget"; preview.test.ts "renders Markdown with raw HTML disabled"; QuickLook.test.tsx "markdown: renders the source before the chunk lands, and never as HTML". |
| QL-8 | IMPLEMENTED | preview.rs a_shell_thumbnail_is_preferred_to_the_card, a_slow_thumbnail_factory_times_out_into_the_card; QuickLook.test.tsx "thumbnail: the shell". |
| QL-9 | IMPLEMENTED | preview.rs folders_cap_at_two_hundred_and_state_the_total, a_huge_folder_keeps_only_the_cap, an_unreadable_folder_and_an_unreadable_file_answer_with_errors; QuickLook.test.tsx "folder: lists its children and states the real total". |
| QL-10 | IMPLEMENTED | preview.rs an_unknown_type_still_answers, a_missing_file_is_unavailable_not_an_error; QuickLook.test.tsx "metadata: the icon, the product rows, and a copy affordance", "unavailable: names the refusal and still shows the card". |
| QL-11 | IMPLEMENTED | preview.rs:74-78 TEXT_CAP/HEAD_CAP/TAIL_CAP; tests a_large_file_reads_only_its_ends, an_over_cap_utf16_file_decodes_both_slices_the_same_way, an_over_cap_image_is_never_handed_to_the_webview, over_cap_markdown_is_head_and_tail_like_text; QuickLook.test.tsx "text: renders the body, and the head-and-tail divider over the cap". Proved with small fixtures rather than a generated 2 GiB file, and with no webview-RSS assertion. |
| QL-12 | IMPLEMENTED | No Acceptance line of its own; the skeleton rule is covered by QuickLook.test.tsx "shows a named skeleton for a slow read" and "paints nothing for a read the backend abandoned". |
| QL-13 | IMPLEMENTED | The v1 obligation (preview follows the arrows, no multi-select) — SearchBar.quicklook.test.tsx "repoints at the newly highlighted row, debounced"; the result list remains single-select in SearchBar.tsx. |
| QL-14 | IMPLEMENTED | QuickLook.test.tsx "is a non-modal dialog named for the file", "never takes focus", "announces a summary through a live region", "points aria-describedby at the visually-hidden summary", "has no axe violations rendering ..."; SearchBar.quicklook.test.tsx "routes Ctrl+arrows to the panel only while it is open" (KB-7). |
| QL-15 | IMPLEMENTED | QuickLook.test.tsx "pdf: a sandboxed iframe on the asset URL", "markdown: ... never as HTML", "opens only http, https and mailto links"; preview.test.ts "admits the three schemes a document links out with", "refuses anything that would reach the shell or the disk"; preview.rs path_validation_refuses_what_a_result_row_never_holds, the_configured_scope_is_the_icon_cache_alone. |
| SA-1 | OUT-OF-SCOPE-BY-SPEC | Horizon 3 / 1.0 (selection actions). No src-tauri/src/selection.rs and no flux:selection capture path exist. |
| SA-2 | OUT-OF-SCOPE-BY-SPEC | Horizon 3 / 1.0. No UIA TextPattern capture in the tree. |
| SA-3 | OUT-OF-SCOPE-BY-SPEC | Horizon 3 / 1.0. selection_clipboard_fallback is unimplemented. |
| SA-4 | OUT-OF-SCOPE-BY-SPEC | Horizon 3 / 1.0. No IShellWindows enumeration. |
| SA-5 | OUT-OF-SCOPE-BY-SPEC | Horizon 3 / 1.0 (OCR). No src-tauri/src/ocr.rs. |
| SA-6 | OUT-OF-SCOPE-BY-SPEC | Horizon 3 / 1.0. No text-selection action table. |
| SA-7 | OUT-OF-SCOPE-BY-SPEC | Horizon 3 / 1.0. No IFileOperation file-action path. |
| SA-8 | OUT-OF-SCOPE-BY-SPEC | Horizon 3 / 1.0. No src/components/SelectionChip.tsx. |
| SA-9 | OUT-OF-SCOPE-BY-SPEC | Horizon 3 / 1.0. |
| SA-10 | OUT-OF-SCOPE-BY-SPEC | Horizon 3 / 1.0. No "With your selection" pinned group. |
| SA-11 | OUT-OF-SCOPE-BY-SPEC | Horizon 3 / 1.0. |
| AU-1 | IMPLEMENTED | src-tauri/src/audio_devices.rs AudioEndpoint enumeration; tests live_endpoint_listing (ignored, audio_devices.rs:1149), init_seeds_the_settings_the_commands_read. |
| AU-2 | IMPLEMENTED | audio_devices.rs the_capability_probe_believes_the_com_call_both_ways, the_degraded_answer_points_at_windows_own_page, live live_switch_and_restore; src/lib/sources/actions.test.ts "leaves endpoints out of the pool when Windows will not let Flux switch". |
| AU-3 | IMPLEMENTED | audio_devices.rs all_three_roles_are_set_in_order_by_default, keeping_the_comms_device_sets_two, a_partial_failure_names_which_roles_took_effect, roles_are_applied_in_canonical_order_whatever_order_they_arrive_in; sources/actions.test.ts "offers the communications family only when the user keeps one (AU-3)". |
| AU-4 | IMPLEMENTED | src/lib/sources/actions.ts:55,70; actions.test.ts "declares the query length AU-4 requires, and the action kind", "keys every row in the shared act: namespace, on ids rather than names", "weights the device name above the sentence around it". |
| AU-5 | DEVIATION-RECORDED | spec 04:1535-1556 (Implementation note — v1 does not fire a balloon; tray tooltip plus flux://notice instead, and T11 owns the flux://notice listener). Built: audio_devices.rs the_cycle_wraps_through_enumeration_order, the_cycle_skips_a_favourite_that_is_unplugged, a_single_device_machine_does_not_cycle; lib.rs the_audio_cycle_default_is_the_registry_row. |
| AU-6 | OUT-OF-SCOPE-BY-SPEC | spec 04:1558-1562 declares per-app routing not built, not planned; no IAudioSessionManager2 routing exists, which is the required state. |
| QT-1 | IMPLEMENTED | src-tauri/src/toggles.rs — radios (radio_states_map_to_readings, a_radio_is_set_and_reads_back_changed, a_denied_radio_is_disabled_with_a_reason_not_an_error, a_hard_blocked_radio_cannot_be_turned_on), dark mode (dark_mode_writes_both_values_then_broadcasts_once, apps_only_leaves_the_taskbar_alone, a_failed_write_does_not_broadcast, live live_dark_mode_roundtrip), power plans (power_rows_mark_exactly_the_active_scheme); UI: QuickActions.toggles.test.tsx "picks up an external change on the next poll", "does not poll faster than the 2 s interval". |
| QT-2 | DEVIATION-RECORDED | spec 04:1637-1666 (Implementation note — the fixtures are synthetic, and this acceptance criterion is not yet met; genuine captures from two Windows builds outstanding; and Focus assist is read-only in v1). Built: toggles.rs the_checked_in_synthetic_fixtures_parse_to_the_states_their_names_claim, an_unknown_layout_is_refused_rather_than_guessed_at, a_write_that_does_not_take_is_reverted_disabled_and_recorded, an_unrecognised_blob_is_never_written_to_and_its_length_is_recorded; fixtures src-tauri/tests/fixtures/night_light_off_35.synthetic.bin and night_light_on_41.synthetic.bin. |
| QT-3 | OUT-OF-SCOPE-BY-SPEC | spec 04:1668-1672 — airplane mode, hotspot, location and VPN are not built; no such toggles exist in toggles.rs, which is the required state. |
| QT-4 | IMPLEMENTED | QuickActions.toggles.test.tsx "sets the toggle with no confirm dialog", "reports a refusal rather than leaving the tile looking changed", "puts the unavailable reason where both a pointer and a screen reader find it", "says the state is unknown rather than calling it off". |

---

# Section 05 — ST / OB / PR / AX / KB

Totals: IMPLEMENTED 29 · DEVIATION-RECORDED 3 · MISSING 23 · OUT-OF-SCOPE-BY-SPEC 9 (64 rows)
Per prefix: ST 8/3/3/4 · OB 7/0/0/4 · PR 4/0/5/0 · AX 3/0/8/0 · KB 7/0/7/1

| id | status | evidence |
| --- | --- | --- |
| ST-1 | DEVIATION-RECORDED | 05:845 "Amended 2026-09-04, T11 re-review" — ten pages incl. Commands, Advanced renamed Diagnostics; `src/views/Settings.tsx:53` matches, asserted by `src/components/settings/pages.test.tsx:191` |
| ST-2 | IMPLEMENTED | `src-tauri/src/lib.rs:531 conflict_message`, :805-816; tests `a_slot_conflict_is_refused_by_name`, `the_launcher_row_sees_a_named_slot_holding_its_chord` |
| ST-3 | MISSING | Only two states modelled. `src/components/settings/General.tsx:159 RegistrationNote` emits one message on `registered === false`; nothing distinguishes "unbound because registration failed". No three-state snapshot test |
| ST-4 | OUT-OF-SCOPE-BY-SPEC | 05 §9.2 v0.3 — Everything acceleration |
| ST-5 | OUT-OF-SCOPE-BY-SPEC | RL-7 — semantic search is 1.1+ |
| ST-6 | OUT-OF-SCOPE-BY-SPEC | 05 §9.2 v0.3 — layout profiles |
| ST-7 | OUT-OF-SCOPE-BY-SPEC | 05 §9.2 v0.3 — placement + uiAccess |
| ST-8 | IMPLEMENTED | `clipboard_store.rs:1007 prune_by_age`, eviction :1027, hourly prune `clipboard.rs:1510`; `age_pruning_spares_pinned_items`, `the_budget_evicts_the_oldest_and_leaves_the_pinned_alone` |
| ST-9 | IMPLEMENTED | `src/components/settings/Snippets.tsx:107 previewBody` + two-pane editor :390-479; `pages.test.tsx:391`, `snippets.rs:1272 every_placeholder_expands` |
| ST-10 | IMPLEMENTED | `Snippets.tsx:90 triggerCollision`; `pages.test.tsx:372/380/385`, `snippets.rs:1241 triggers_collide_case_insensitively` |
| ST-11 | IMPLEMENTED | `Snippets.tsx:269` switch + :290 exclusions; `expand.rs:651 a_denied_exe_blocks_even_with_no_password_field`; `pages.test.tsx:409` |
| ST-12 | IMPLEMENTED | `snippets.rs:644 import_espanso`, :714 `import_any`, :1100 `snippets_export`; `the_espanso_fixture_imports_with_the_expected_mapping`, `export_round_trips_through_import`, `a_file_that_is_not_yaml_or_json_is_an_error_not_a_panic`; no Alfred/Raycast importer |
| ST-13 | MISSING | Read-side clamp exists (`src/lib/appearance.ts:136 glass: 0.6`, :150 `resolveOpacity`) but the acceptance's contrast fixture recording 3.08:1 does not exist; no test computes a contrast ratio; `docs/KNOWN-ISSUES.md:181` still records the corner open |
| ST-14 | IMPLEMENTED | `Appearance.tsx:133`, `src/theme.css:313`, `src/App.tsx:434 applyHighContrast`; `pages.test.tsx:811/819` |
| ST-15 | IMPLEMENTED | `Privacy.tsx:151/315/341/352`; `datastore.rs:62 INVENTORY`, :342 `wipe`; `pages.test.tsx:465/481/490/506/519`, `datastore.rs:641` |
| ST-16 | DEVIATION-RECORDED | 05:1055 amendment (byte-identity against the archive's `diagnostics.md` member) + 05:1063 closed note; `diagnostics.rs:470 save_diagnostics_bundle`, tests :780, :738 |
| ST-17 | DEVIATION-RECORDED | 05:1089 ruling "what Reset does not touch" — `datastore.rs:462` carries `onboarded` across; `pages.test.tsx:566-685` |
| ST-18 | MISSING | Live readout exists (`Diagnostics.tsx:204-207` ← `src/lib/perf.ts`) but the shared fixture does not: nothing emits or reads `perf-report.json`, no docs generator, no CI comparison against published claims |
| OB-1 | IMPLEMENTED | `src/views/Onboarding.tsx:64 STEPS` (7); `Onboarding.steps.test.tsx:85/97` |
| OB-2 | IMPLEMENTED | `Onboarding.steps.test.tsx:164` |
| OB-3 | OUT-OF-SCOPE-BY-SPEC | 05 §9.1 excludes the elevation moment; §9.2 v0.3 owns it |
| OB-4 | OUT-OF-SCOPE-BY-SPEC | §5.1 elevation moment; RL-3 |
| OB-5 | OUT-OF-SCOPE-BY-SPEC | Flux's own file index — 05 §9.2 v0.3 |
| OB-6 | OUT-OF-SCOPE-BY-SPEC | Index health + Windows Search fallback — 05 §9.2 v0.3 |
| OB-7 | IMPLEMENTED | `src/components/onboarding/steps.tsx:275-297`; `config.rs:315 clipboard_enabled` default false; `Onboarding.steps.test.tsx:104/118/130/144/294` |
| OB-8 | IMPLEMENTED | 05:1205 amendment applied; `Overlay.tsx:320`, :622 render `ClipboardNote`; `Overlay.clipboardNote.test.tsx:95/100/105` |
| OB-9 | IMPLEMENTED | `steps.tsx:353-368`; `Onboarding.steps.test.tsx:185` |
| OB-10 | IMPLEMENTED | `config.rs` migration; `the_v1_fixture_migrates_and_round_trips`, `a_config_from_every_past_schema_loads` |
| OB-11 | IMPLEMENTED | `src/components/onboarding/WhatsNew.tsx`, `Onboarding.tsx:93 WHATS_NEW_STEPS`; `Onboarding.steps.test.tsx:194/198/203/210/230` |
| PR-1 | MISSING | Statement ships verbatim (`Privacy.tsx:43 PRIVACY_STATEMENT`, `pages.test.tsx:457`) but the acceptance's checked-in clause→requirement table does not exist. See also the PR-8 contradiction below, which makes clause 3 untrue |
| PR-2 | IMPLEMENTED | `datastore.rs:62 INVENTORY`; `every_path_on_disk_has_a_row`, `a_store_with_no_row_fails_the_walk` |
| PR-3 | IMPLEMENTED | `datastore.rs:342 wipe`; `datastore.rs:641`, `pages.test.tsx:506/519` |
| PR-4 | MISSING | No published threat-model page and no shared generator; §7.3's table exists only in the spec |
| PR-5 | IMPLEMENTED | `clipboard.rs:57-59` markers, CL-5 order :169; `every_marker_drops_the_item_and_none_of_them_fetches_a_payload`, `a_marker_that_is_not_exactly_one_excludes`, `the_all_clear_case_is_the_only_one_that_stores` |
| PR-6 | IMPLEMENTED | `clipboard.rs:467-497`; `thirty_advertised_formats_cost_at_most_six_fetches`, `a_slow_provider_trips_the_deadline_and_the_item_is_still_stored` |
| PR-7 | MISSING | Redaction + schema exist (`diag.rs:162 redact`, tests :844/855/872/986) but the acceptance's second half — a fuzz test seeding distinctive paths/queries and asserting their absence from the export — does not exist |
| PR-8 | MISSING | Contradicted by shipped code: `src/components/WidgetCards.tsx:1754,1760` fetches `geocoding-api.open-meteo.com` and `api.open-meteo.com`. Allow-listed by 01's PA-52 (`netpolicy.rs:34`) but 05 carries no amendment, and the 24-hour packet-capture gate has no recorded artifact |
| PR-9 | MISSING | No updater and no update-check setting to turn off: `tauri.conf.json` declares no updater plugin, `config.rs` has no update field, nothing tells the user how to check manually. Only `UPDATER_ORIGIN` exists, for ST-15's line |
| AX-1 | MISSING | Focus-on-show exists (`SearchBar.tsx:371`) but no test asserts `document.activeElement` is the input after a show, and manual item M-3 has no checklist file |
| AX-2 | MISSING | No focus containment at all — no overlay-level Tab handler or focus trap; the only Tab handlers are `ConfirmDialog.tsx:116`, `RowActions.tsx:168`, `SearchBar.tsx:1164`. No 60-press test |
| AX-3 | MISSING | Both live regions exist (`SearchBar.tsx:1312` polite, `notify.tsx:244` assertive) but result counts are never announced and there is no 250 ms debounce or test |
| AX-4 | MISSING | No contrast matrix in any form — no fixture, test or CI step computes a contrast ratio; `KNOWN-ISSUES.md:181` carries the tertiary-on-glass corner as an open AA failure |
| AX-5 | MISSING | Reduced-motion is honoured by hand (`QuickLook.tsx:85,102-105`, `SearchBar.tsx:1773`) and the 500 ms entrance test exists, but no test stubs `matchMedia`/`prefers-reduced-motion` |
| AX-6 | IMPLEMENTED | `src/theme.css:313-345`, `src/lib/appearance.ts:10 resolveHighContrast`, `App.tsx:434`; `pages.test.tsx:811`. Acceptance is manual M-8 |
| AX-7 | IMPLEMENTED | `src/lib/resultName.ts:31 accessibleName` per the 05:1317 ruling; `resultName.test.ts:26/69/80/111/143`, `SearchBar.actions.test.tsx:88` |
| AX-8 | MISSING | Pin reorder, snippet body editing and clipboard Delete are reachable, but the named deliverable is absent: no arrow-key move/resize for desktop widgets in `WidgetCards.tsx` or `WidgetWindow.tsx`; no scripted keyboard-only run, no M-5 checklist |
| AX-9 | MISSING | Only a class-name heuristic on one page (`pages.test.tsx:981`); no rendered-DOM sweep measuring every element with a click handler; overlay, onboarding and widget layer uncovered |
| AX-10 | MISSING | Selection is carried by reticle + wash, but a stale row is dimmed only (`SearchBar.tsx:1486 opacity-50`); the word "stale" appears only in the accessible name and a post-Enter notify. No greyscale review artifact |
| AX-11 | IMPLEMENTED | `Overlay.tsx:568-570`, :610-620 scroll rather than clip; `short:` viewport variant :89/:164/:381; `Privacy.tsx:232` |
| KB-1 | IMPLEMENTED | `lib.rs:552-635 KB1_ROWS` with the 05:614 amendment; `no_fallback_shadows_a_default_and_no_default_is_repeated`, `no_kb1_row_names_the_windows_key`, `the_config_defaults_are_the_kb1_rows`, `the_audio_cycle_default_is_the_registry_row` |
| KB-2 | IMPLEMENTED | Default `Ctrl+Space` (`lib.rs:556`); failed registration surfaced via `getHotkeyStatus` → `General.tsx:159/272`; `pages.test.tsx:237` |
| KB-3 | IMPLEMENTED | `General.tsx:245-273 useFallback` + "Use X instead"; `pages.test.tsx:237` |
| KB-4 | OUT-OF-SCOPE-BY-SPEC | Turns on the signed uiAccess build — 05 §9.2 / RL-4; manual M-9 |
| KB-5 | MISSING | `Ctrl+,` ("opens Settings in place") is bound nowhere; Settings is reachable only through the rail button (`Overlay.tsx:641`). The rest of the empty-query table is present |
| KB-6 | MISSING | Bare `Ctrl+C` ("copy the row's canonical text") has no binding in `SearchBar.tsx`'s keydown handler; copying a setting's URI is reachable only through the row's Ctrl+Enter alternate |
| KB-7 | IMPLEMENTED | (typed-query row set present in `SearchBar.tsx` keydown handler) |
| KB-8 | MISSING | (a) Three kind rows carry no alternates: `app` (`sources/apps.ts:20`), `file`/recents (`sources/recents.ts`), `tool` (`sources/tools.ts`) — so Shift+Enter "new instance" and Ctrl+Enter "open install folder" do nothing. (b) Neither the per-cell integration suite nor the "no binding invokes a close-window verb" assertion exists |
| KB-9 | IMPLEMENTED | `SearchBar.tsx:1106-1120` + hint :1240; `SearchBar.quicklook.test.tsx:117-171` (both acceptance cases, empty query, `quicklook_space_always`, the hint) |
| KB-10 | MISSING | The six layers exist individually but the acceptance's single session driving all six — exactly one layer removed per press, overlay surviving the first five — does not exist; add-mode and the final hide are never exercised in one run |
| KB-11 | IMPLEMENTED | `ConfirmDialog.tsx:63` focuses Cancel (test :44), :114 reflexive Enter is cancel; `SearchBar.tsx:1016/1047` + `SearchBar.clipboard.test.tsx:486/547`; `pages.test.tsx:496/672` |
| KB-12 | MISSING | No in-app help: `settings/About.tsx` (78 lines) carries version, config path, update fields only — no "Keys and what they do" page, no key list, no fixture shared with the keyboard tests, so the fixture-diff build gate cannot exist |
| KB-13 | MISSING | The combobox contract is implemented (`SearchBar.tsx:1331/1339/1341/1342/1430/1445/1446`) but no NVDA/Narrator transcript artifact exists for the named sequence |
| KB-14 | IMPLEMENTED | `SearchBar.tsx:1312` region present before it has text; mode announcement + aria-label at :1003-1011; `SearchBar.clipboard.test.tsx:195/505` |
| KB-15 | MISSING | Announcements exist for three outcomes only ("Deleted.", "Pinned."/"Unpinned.", "Clipboard history cleared."). No "Copied." (KB-6 unbound) and no "Pasted into <app>."; no per-outcome screen-reader transcript |
