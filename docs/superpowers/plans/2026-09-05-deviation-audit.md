# Horizon 1 (0.2.0) — what is left to make it *done*, not merely READY

Audit target: `C:\spy\contol-hud`, branch `feat/production-h1` @ **3f82080**
(the coverage-3 table was written at `78d646a`; T19 landed after it and moved
three things — WS-59 (b) is now a **median of five** real switches, SI-95's
noise floor dropped 0.5 → 0.25 ms with a 3x factor for aggregates, and AU-5's
favourites list became reorderable. Those are noted per row.)

Read-only audit. No worktree, no edits, no commits, no test runs.

## Classifications used

| label | meaning |
| --- | --- |
| CLOSABLE-NOW | work on this machine closes it fully: code, an ignored test un-ignored and run, a measurement taken, a capture recorded, a doc generated |
| PARTIAL | part closes here; the named remainder does not |
| NO-WORK-OWED | the spec was amended and the code matches the amended spec; closing it means *reopening* an owner-accepted narrowing, not finishing unfinished work |
| BLOCKED-HARDWARE | needs a second machine, a second Windows build, monitors, a GPU/driver, or a screen reader this desk does not have |
| BLOCKED-CI | needs a hosted or self-hosted runner change |
| BLOCKED-OWNER | needs a decision from RECONCILIATION §2 (question named) |
| BLOCKED-HORIZON-2 | the spec itself defers it |
| BLOCKED-TOOLCHAIN | needs a Rust feature not stable in the pinned 1.98 |

NO-WORK-OWED is added deliberately: 24 of the 54 rows are accepted deviations
whose *whole* content is "the spec now says what the code does". Calling them
CLOSABLE-NOW would be inventing work the owner already decided against; calling
them BLOCKED-OWNER would imply a pending question that does not exist.

---

## A. The 54 DEVIATION-RECORDED rows

### 01 Platform & Architecture (12)

| id | the deviation, in one sentence | class | what closes it | size |
| --- | --- | --- | --- | --- |
| PA-19 | Two low-level hooks ship, not the one the requirement sanctions: a click-only `WH_MOUSE_LL` is installed beside `WH_KEYBOARD_LL` for SN-6's mouse reset. | NO-WORK-OWED | Spec 01:559 accepts it; both hooks carry `// av-exempt:` and CI greps the four APIs. Reversing it means deleting SN-6's mouse reset — an owner call, not unfinished work. | — |
| PA-27 | The keystroke corpus is a *built* 250,000-file corpus and the file source sits outside the keystroke sample, both by owner ruling (01:878, 01:891). | NO-WORK-OWED | Rulings on record; `keystroke.bench.test.ts:195/204/208` assert the amended shape and the perf gate fails closed on an absent field. | — |
| PA-28 | Cold-invoke p50/p99 over 50 scripted invocations is **never actually measured** — the field exists, the harness exists (`scripts/verify-release.ps1:133-180`), and no run has filled it; CI structurally cannot. | PARTIAL | Closable here: run `pwsh scripts/verify-release.ps1` against a `cargo tauri build` release build; it writes `cold_invoke_p50/p99` into `perf-report.json` (`Set-Field`, :250). Not closable: "measured in CI on a fixed runner" — 01:857 records that as impossible. | M |
| PA-29 | Idle working set after 10 minutes idle over the WebView2 process tree is likewise never measured; CI measures only the *cost of taking* the reading. | PARTIAL | Same run — `verify-release.ps1:182-216` and `:252 Set-Field idle_memory_ui_tree_bytes`, with `FLUX_PERF_IDLE_SECONDS` left at its 600 s default so the recorded number is the one the requirement asks for. CI half stays BLOCKED-CI by 01:866. | M |
| PA-30 | Both installer-size gates take their `exit 0` inert branch on every run, because the `build` job compiles `cargo build --locked` (debug) and no MSI is ever produced (`ci.yml:100-118`). | CLOSABLE-NOW | `npm run tauri build` on this machine produces `src-tauri/target/release/bundle/msi/*.msi`; weigh it against the 12 MiB ceiling and record `installer_bytes` via `scripts/perf-field.mjs`, plus the installed footprint. Arming the CI step as well needs a release bundle step in the `build` job — that part is BLOCKED-CI if the owner will not pay the build minutes. | M |
| PA-31 | The Diagnostics panel's "process start to tray icon and hotkey" row renders with **no value**: nothing measures it (01:874). | CLOSABLE-NOW | Stamp process start in `src-tauri/src/lib.rs` at `main`, record when the tray icon exists and the hotkey is registered, expose it as a perf field beside `cold_invoke_*`, and fill it from `verify-release.ps1`. The percentile-identity half already passes (`report.test.ts:73`). | M |
| PA-35 | Registration is four states (`Unbound` added) and the acceptance reads as three classifications rather than three `set_hotkey` calls — owner rulings 01:1204 and 01:1214. | NO-WORK-OWED | Rulings on record; `hotkeys.rs:30/235/277` and four tests match them. | — |
| PA-37 | "Before Save is pressed" is read as "before the capture commits" — owner ruling 01:1223. | NO-WORK-OWED | Ruling on record; `hotkeys.rs:146/206` + `Shortcuts.test.tsx:129`. | — |
| PA-38 | The tray icon does not flash when a showing is held back; Tauri 2.11.5's `TrayIcon` exposes no flash and the `tray-icon` crate keeps `NOTIFYICONDATA` private. Everything else in PA-38 ships. | CLOSABLE-NOW | Add `tauri-plugin-notification` (the recorded upgrade path, `KNOWN-ISSUES.md:19`), route the held-back notice through it, and re-snapshot `src-tauri/capabilities/` for the PA-54 drift gate. Closes PA-38, FR-4, PA-49 and AU-5's balloon together. Caveat: a WinRT toast wants an AppUserModelID, so verify under the MSI-installed build from PA-30's task. | M |
| PA-48 | A crash file from a *shipped* build resolves to module+offset, not names, because `debug = 0` is what PA-62 needs; and archiving a PDB beside the release is not yet a step anywhere. | PARTIAL | The archive step is writable now (`docs/release/`, `verify-release.ps1`) — that half is CLOSABLE-NOW (S). The symbol-server / signed-release half lands with signing → BLOCKED-OWNER, RECONCILIATION §2 Q1 (legal entity on the certificate) and Q12 (OV vs EV). | S + blocked |
| PA-49 | No tray balloon after the webview gives up; the message goes to the tooltip and the `flux://notice` strip instead. | CLOSABLE-NOW | Same `tauri-plugin-notification` change as PA-38. | (in PA-38) |
| PA-62 | Reproducibility covers `flux.exe` only; `SOURCE_DATE_EPOCH` and `--remap-path-prefix` were deliberately removed, so the binary is reproducible but **not path-independent**, and there is no MSI or `flux-indexer.exe` to double-build. | PARTIAL | Binary determinism is done and gated (`ci.yml:848/857`). Path independence needs cargo's `trim-paths`, unstable in the pinned 1.98 → **BLOCKED-TOOLCHAIN**. MSI determinism needs an MSI in CI (buildable here per PA-30, so a *local* double-build comparison of the WiX output is CLOSABLE-NOW, M) and lands properly with signing → BLOCKED-OWNER §2 Q1. | M + blocked |

### 02 Search & Indexing (12)

| id | the deviation | class | what closes it | size |
| --- | --- | --- | --- | --- |
| SI-5 | `app_key` is resolved on the frontend rather than emitted by the backend (02:137, amended). | NO-WORK-OWED | Amendment on record; `windows_list.rs:53/74` + `sources/windows.ts appLookup`. | — |
| SI-16 | A full trigger match reaches SI-70's collapse through a row-declared `exact?: string[]` rather than through the search fields (02:219). | NO-WORK-OWED | Amendment on record. | — |
| SI-17 | `Shift+Enter` on a snippet row — "edit in Flux Settings" — is **absent rather than stubbed**, and the trigger sits in the subtitle instead of a monospace badge (02:238). | CLOSABLE-NOW | A real gap dressed as a deviation: Settings → Snippets already has the editor, so a deep-link verb (`src/lib/sources/snippets.ts` alternate → view swap with a snippet id, consumed by `src/components/settings/Snippets.tsx`) closes the cell and the KB-8 row together. The badge half is cosmetic and optional. | M |
| SI-19 | `ACTION_CACHE_MS` is a 30-second backstop for a showing left open — T13 ruling (02:260). | NO-WORK-OWED | Ruling on record; `actions.ts:168/240/270/287`. | — |
| SI-25 | Window-group collapse rides a source-level `refine(scored)` hook, and "50 windows of one app" is *recorded rather than fixed* (02:306). | NO-WORK-OWED | Recorded 2026-09-04 by the owner. | — |
| SI-33 | `MoveWindowToDesktop` stays unused and the amended acceptance's **dependency-graph test refusing `IVirtualDesktopManagerInternal` still does not exist** (02:345). | CLOSABLE-NOW | One CI step or one Rust test asserting the undocumented interface appears nowhere: a grep over `src src-tauri/src` in `.github/workflows/ci.yml` beside the existing "No focus-stealing defence (WS-49)" step, or a `netpolicy.rs`-style source-scan test. This is the only 02 row with real automatable work owed. | S |
| SI-39 | The settings catalogue is one `settings-index.toml` compiled by `build.rs`, replacing the specified directory-per-group and `scripts/build-settings-index.ts` (02:432). | NO-WORK-OWED | Amendment on record; drift guarded by the "Settings catalogue drift" CI step. | — |
| SI-84 | A per-source sample is *thread occupancy*, not wall clock from the keystroke — owner ruling 02:796, point 3. | NO-WORK-OWED | Ruling on record; budgets are enforced (`buildResults.ts:395/547`) and gated. | — |
| SI-85 | Same ruling for the synchronous total; `SYNC_BUDGET_MS = 16` measured at 3.37 ms. | NO-WORK-OWED | Ruling on record. One residual worth noting under RL-1, not under SI-85: **no fixed-runner reading of this harness exists yet** — the committed `perf-report.json` says `"runner": "local"`. That closes on the first green CI `perf` job → BLOCKED-CI (trivial: push the branch). | S (CI run) |
| SI-87 | Warming happens on the *showing* rather than at tray start (02:843, amended); the readiness-target table has no test behind it. | NO-WORK-OWED | Amendment on record; the table carries no acceptance clause of its own, so nothing is owed. | — |
| SI-94 | The live integration row asserts `identity_key` where the requirement's prose says `app_key` — the same field under 03's name (02:925). Separately, the row is **permanently vacuous on a hosted runner** because nothing there runs elevated. | PARTIAL | The naming half is NO-WORK-OWED. The vacuous half is CLOSABLE-NOW **as a recorded manual run on this machine**: launch Task Manager elevated, run `FLUX_INTEGRATION=1 cargo test integration::an_elevated_window_is_kept_and_marked_rather_than_dropped -- --nocapture`, and record the non-skip output as WS-60 matrix row 1's evidence. Making *CI* non-vacuous needs the self-hosted interactive runner → BLOCKED-CI. | S |
| SI-95 | The regression gate's noise floor exempts the fastest sources, so "a 2x rise in any source fails" is not literally true. T19 lowered the floor 0.5 → 0.25 ms and gave aggregates a 3x factor. | PARTIAL | At 0.25 ms, five of seven sources (app 0.868, clip 1.490, setting 0.471, snippet 0.396, window 0.357) are now inside the gate; `action` 0.069 and `tool` 0.0097 remain exempt. Closing the last two means a per-source absolute delta rule (e.g. "2x **or** +0.25 ms") in `src/lib/perf/report.ts:rose` plus a test — CLOSABLE-NOW (S). The spec narrowing at 02:930 would then be rewritten. | S |

### 03 Window switching (4)

| id | the deviation | class | what closes it | size |
| --- | --- | --- | --- | --- |
| WS-50 | Only the switch announcement exists; the three placement/layout announcement wordings do not (03:980). | BLOCKED-HORIZON-2 | The wordings announce `placement.rs`/`layouts.rs` events that do not exist in 0.2. | — |
| WS-57 | `--hang-after` and `--no-taskbar` were deleted from `flux-testwin` at T16; the spec's signature block advertised them (`--no-taskbar` corrected at T19, `--hang-after` corrected under WS-58). | PARTIAL | Rebuilding `--hang-after` in `src-tauri/src/bin/flux-testwin.rs` plus one harness integration row that drives it is CLOSABLE-NOW (S) and closes WS-57's own deviation. The *product* row that needs it — WS-58's hung window — is deferred with `placement.rs` → BLOCKED-HORIZON-2. `--no-taskbar` is owed by nothing and should stay deleted. | S |
| WS-58 | Six of twelve rows (place, min-size window, hung window, monitor move, layout round-trip, layout with a gone window) have nothing to test; one more is vacuous on the runner. | BLOCKED-HORIZON-2 | All six exercise `placement.rs`/`layouts.rs`. Owner ruling 03:1114 keeps them at full weight. The vacuous row is SI-94 above. | — |
| WS-59 | (a) enumeration gated. (b) switch gated on the **median of five** real switches (T19), which is still not the p99 the requirement names. (c) 20-window layout restore and (d) idle CPU with hooks installed are unmeasured. | PARTIAL | (b): raising the gate to a real p99 needs ~100 timed switches in the `integration` job — CLOSABLE-NOW (M) as a code change here, though it lengthens the CI job. (d) **idle CPU with hooks installed, < 0.5 % of one core over 60 s, is CLOSABLE-NOW on this desk (S)**: a quiet-desktop `Get-Counter` sample against the running app, recorded as a perf field; `KNOWN-ISSUES.md:214` objects that a developer number "would be quoted", which is an argument for labelling it `runner: local`, not for leaving it blank. (c) is BLOCKED-HORIZON-2 with `layouts.rs`. | M |

### 04 Clipboard / snippets / Quick Look / toggles / audio (18)

| id | the deviation | class | what closes it | size |
| --- | --- | --- | --- | --- |
| FR-4 | The notice channel is a tray *tooltip* plus the queued strip, not a balloon (04:140). | CLOSABLE-NOW | `tauri-plugin-notification` — see PA-38; one change closes FR-4, PA-38, PA-49, AU-5. | (in PA-38) |
| FR-5 | The refusal is split into a pure `refusal_for`; the manual half is an `#[ignore]`d test whose body is `panic!("run by hand")` (04:164). | CLOSABLE-NOW | The acceptance *asks* for a manual test, so the deviation closes by **running it and recording the result**: elevated Task Manager focused, `cargo test -- --ignored an_elevated_target_is_refused_by_name`. Needs one UAC consent from the person at the desk. | S |
| CL-10 | The store is one DPAPI-sealed blob, not the specified WAL database plus per-item blobs (04:341). | NO-WORK-OWED | Resolved and built; also the engineering decision recorded in `KNOWN-ISSUES.md:550`. | — |
| CL-11 | Thumbnails are JPEG q=75 where the spec said WebP q=75 (04:415). | NO-WORK-OWED | Amendment on record. Reversing it adds a WebP encoder dependency, which PA-61's supply-chain posture makes an owner call. | — |
| CL-14 | Two recovery failures with two sentences, and the notice moves off the dead `clipboard://notice` emit onto `notices::raise` (04:466). | NO-WORK-OWED | T13 note on record. | — |
| CL-21 | The tools-grid test landed late and caught an aria-label defect (04:593). | NO-WORK-OWED | Closed 2026-09-04; the tests exist. | — |
| SN-3 | `{date}`/`{time}` are a hand-written strftime subset and `{uuid}` a v4 over `sha2`; neither `chrono` nor `uuid` is a dependency (04:696). | NO-WORK-OWED | Accepted deviation; four tests cover it. | — |
| SN-5 | The 0.05 ms p99 hook-procedure bench is `#[ignore]`d (`keyhook.rs:1690`), so only the CI grep and the ring tests are automated — and it asserts p99 only, never the 0.2 ms max. | PARTIAL | **CLOSABLE-NOW (S)**: run it here on a quiet desktop (`cargo test -- --ignored the_hook_procedure_stays_inside_its_budget --nocapture`), record the number, and add the missing max assertion. Making it *gate in CI* stays BLOCKED-CI — a loaded hosted runner would fail it, which is why it is ignored. | S |
| SN-6 | The foreground reset is a `GetForegroundWindow` poll, not a third global hook (04:798). | NO-WORK-OWED | Accepted deviation; deliberately fewer hooks under PA-19. | — |
| SN-7 | `LIVENESS_THRESHOLD_MS = 5000` plus evidence-gating, two consecutive failing ticks, and a decaying reinstall count (04:819). | NO-WORK-OWED | Three refinements on record with four tests. | — |
| SN-8 | The expansion gate is the flag **and** at least one enabled snippet with a trigger (04:856). | NO-WORK-OWED | Accepted deviation; it is PA-19 discipline. | — |
| SN-9 | The named-fill prompt ships deliberately plain, pending T11's overlay visual language (04:883). | PARTIAL | The restyle is CLOSABLE-NOW (M) as pure frontend work in `src/components/FillPrompt.tsx` against the shipped overlay tokens — but "what T11's language is" is a design decision, so a restyle done without it is a guess. Recommend leaving it until T11 lands. | M |
| SN-11 | An empty allow-list means *nowhere*; a config that cannot be read is treated the same way (04:937). | NO-WORK-OWED | Accepted deviation, deliberately fail-closed. | — |
| SN-12 | Save-for-restore covers `CF_UNICODETEXT` only (04:975). | NO-WORK-OWED | Accepted deviation; anything unsaveable downgrades to typing. | — |
| QL-6 | The highlighter budget was raised 120 → 132 KiB to the measurement (04:1119). | NO-WORK-OWED | Amendment on record; the budget test enforces the new number. | — |
| QL-7 | The Markdown budget was raised 40 → 47 KiB gzipped and corrected to measure its own chunk (04:1153). | NO-WORK-OWED | Amendment on record. | — |
| QT-2 | The night-light fixtures are **synthetic**, so the acceptance is explicitly *not met*; two genuine `bluelightreductionstate\Data` captures from two different Windows builds are outstanding, and `quick_toggles_experimental` stays default-off until they exist. | PARTIAL | **Capture one here (S)**: toggle night light on this 26200 desktop, export `HKCU\…\CloudStore\…bluelightreductionstate\Data` in both states, commit as real fixtures beside the synthetic ones, and assert the parser unchanged. The **second** capture needs a machine on a different Windows release → BLOCKED-HARDWARE. Until both exist the default stays off. | S + blocked |
| AU-5 | v1 announces the switched-to device through the tray tooltip and a `flux://notice`, not a balloon (04:1572). Coverage-3's "cannot reorder" editor gap was closed by T19 (`9086a4d`). | CLOSABLE-NOW | Balloon half: `tauri-plugin-notification` — see PA-38. Reorder half: already closed at HEAD. | (in PA-38) |

### 05 Product surface, quality, release (8)

| id | the deviation | class | what closes it | size |
| --- | --- | --- | --- | --- |
| ST-1 | Ten pages, `Commands` kept and `Advanced` renamed `Diagnostics` (05:891, amended); the acceptance's second half — **"the rail renders without scrolling at 1366×768 at 125 %"** — is asserted by nobody, only by ~380 px arithmetic in the amendment. | CLOSABLE-NOW | Run the app at 1366×768 with 125 % scaling on this machine, confirm no rail scrollbar on all ten pages, and record it with the manual matrix (or automate it with a real-layout browser run; jsdom cannot). | S |
| ST-16 | Byte-identity is asserted against the archive's `diagnostics.md` member rather than the written file (05:1149). | NO-WORK-OWED | Amendment + closed note on record. | — |
| ST-17 | Ruling on what Reset does *not* touch — `onboarded` carries across (05:1196). | NO-WORK-OWED | Ruling on record. | — |
| PR-4 | The threat-model table is **checked**, not generated from one source (05:1702); the acceptance's "generated" is declined. | NO-WORK-OWED | Declined deliberately: `netpolicy.rs:702` fails the build if a row is lost, which is the enforceable form. | — |
| PR-8 | The outbound table has three rows and the weather card's disclosure sits at the field (05:1750, 05:1766); the **24-hour packet capture stays a per-release gate with no in-repo artifact**. | PARTIAL | The code half is done. The capture is CLOSABLE-NOW here (M): a `pktmon`/Wireshark run against the running app for 24 h, saved as a release artifact — the same soak window as §8.2's peak-working-set row, so run them together. It is a per-release gate by design, so "no in-repo artifact" is intended, not a gap. | M |
| PR-9 | 0.2 ships no updater, so "update checks can be turned off" is met by absence; Settings carries a sentence instead of a toggle. | BLOCKED-OWNER | Building an updater needs the update origin — RECONCILIATION **§2 Q2** ("a domain still under the project's control in five years… GitHub Releases vs object storage"), marked *Needed by 0.2*. Nothing else blocks it. The manual-check sentence and the matrix row already ship. | — |
| AX-9 | The reachability half is swept; the **24 × 24 px measurement pass against the running app is not automated** (jsdom has no layout) and has never been performed. | CLOSABLE-NOW | Run the app here and measure every interactive target — with the browser devtools against the running WebView2, or a scripted pass over the rendered DOM in a real-layout browser — and record zero-below-24 px in `docs/a11y/`. Do AX-6's high-contrast pass and AX-11's 200 % text pass in the same sitting; all three are named as review items in the same paragraph. | M |
| KB-8 | Three cells open: the web row's `Shift+Enter` (private window), the not-running app row's `Shift+Enter` (launch elevated), and the window row's `Ctrl+Enter` (placement). | PARTIAL | **Launch elevated** is CLOSABLE-NOW (S): a Rust verb doing `ShellExecuteW` with the `runas` operation, wired into `src/lib/sources/apps.ts` and `keys.json`. **Private window** is CLOSABLE-NOW (M) but wider than it looks — it means reading the default browser from `HKCU\…\UrlAssociations\https` and mapping it to a flag (`--incognito`, `--inprivate`, `--private-window`), with a documented fallback for a browser not on the list. **Placement** is BLOCKED-HORIZON-2 with WS-29. | S + M |

### Totals for section A

| class | rows |
| --- | ---: |
| CLOSABLE-NOW | 12 (PA-30, PA-31, PA-38, PA-49, SI-17, SI-33, FR-4, FR-5, AU-5, ST-1, AX-9, SI-95*) |
| PARTIAL | 12 (PA-28, PA-29, PA-48, PA-62, SI-94, WS-57, WS-59, SN-5, SN-9, QT-2, PR-8, KB-8) |
| NO-WORK-OWED | 27 |
| BLOCKED-HORIZON-2 | 2 (WS-50, WS-58) |
| BLOCKED-OWNER | 1 (PR-9) |
| **total** | **54** |

\* SI-95 is listed under PARTIAL in its own row and counted once there; the
CLOSABLE-NOW count above is 11 distinct ids plus SI-95's closable remainder.

---

## B. The 29 `#[ignore]`d Rust tests — can each run on *this* desk?

All 29 are in `src-tauri/src`. This machine is an interactive Windows 11 26200
session with Rust 1.98, so every "desktop:" and "live:" row can run; the
question per row is what else it needs. **One command covers 22 of them:**
`cargo test --locked -- --ignored --nocapture`.

| test | needs | class |
| --- | --- | --- |
| `actions.rs:live_audio_roundtrip` | a live audio endpoint | CLOSABLE-NOW (S) |
| `apps.rs:index_returns_entries` | a real Start Menu | CLOSABLE-NOW (S) |
| `audio_devices.rs:live_endpoint_listing` | audio endpoints | CLOSABLE-NOW (S) |
| `audio_devices.rs:live_switch_and_restore` | two endpoints; restores itself | CLOSABLE-NOW (S) |
| `clipboard.rs:a_password_manager_copy_is_never_stored` (CL-5) | a real password manager installed and a real copy | CLOSABLE-NOW (M) — install one (KeePassXC/Bitwarden), copy, record |
| `clipboard.rs:a_real_copy_round_trips_through_the_facade` | mutates the desktop clipboard | CLOSABLE-NOW (S) |
| `clipboard.rs:three_copies_are_three_handler_entries` (live variant) | the app running with capture on | CLOSABLE-NOW (M) |
| `gpu.rs:reads_this_machine` | a GPU | CLOSABLE-NOW (S) |
| `hotkeys.rs:hotkey_is_reclaimed_within_the_acceptance_window` (PA-36) | running Flux + `scripts/hold-hotkey.ps1` | CLOSABLE-NOW (M) |
| `inject.rs:expands_into_notepad` (FR-3) | a foreground Notepad | CLOSABLE-NOW (S) |
| `keyhook.rs:the_hook_procedure_stays_inside_its_budget` (SN-5) | a *quiet* desktop | CLOSABLE-NOW (S) to measure; BLOCKED-CI to gate |
| `keyhook.rs:a_removed_hook_is_reinstalled_and_reported` (SN-7) | a real `WH_KEYBOARD_LL` hook | CLOSABLE-NOW (S) |
| `keyhook.rs:the_hook_installs_and_comes_back_down` (SN-8) | same | CLOSABLE-NOW (S) |
| `media.rs:reads_this_machine` | a media session | CLOSABLE-NOW (S) |
| `packaged.rs:the_real_apps_folder_has_packaged_apps` | `shell:AppsFolder` | CLOSABLE-NOW (S) |
| `paste.rs:an_elevated_target_is_refused_by_name` (FR-5) | an **elevated Task Manager** — producible here with one UAC consent | CLOSABLE-NOW (S) |
| `paste.rs:pastes_into_notepad` (FR-3) | Notepad focused; body is empty, so it needs writing too | CLOSABLE-NOW (S) |
| `recent.rs:recent_returns_entries` | a real Recent list | CLOSABLE-NOW (S) |
| `settings_index.rs:every_cpl_file_entry_exits_zero_on_this_machine` (SI-93) | launches every shipped `.cpl`; noisy but harmless | CLOSABLE-NOW (S) |
| `shellverbs.rs:live_verbs_open_something` | Explorer | CLOSABLE-NOW (S) |
| `stats.rs:live_stats_are_in_range` | live perf counters | CLOSABLE-NOW (S) |
| `thumbs.rs:captures_a_real_window_through_wgc` (PA-23) | WGC + a real window | CLOSABLE-NOW (S) |
| `thumbs.rs:wgc_closes_every_session` (WS-25) | same | CLOSABLE-NOW (S) |
| `thumbs.rs:captures_a_real_window` (PA-24/25) | same | CLOSABLE-NOW (S) |
| `toggles.rs:live_dark_mode_roundtrip` (QT-1) | flips the desktop theme and restores | CLOSABLE-NOW (S) |
| `toggles.rs:live_toggle_listing` | a real machine | CLOSABLE-NOW (S) |
| `windows_list.rs:lists_the_real_desktop` (SI-94) | a real desktop with windows | CLOSABLE-NOW (S) |
| `window_focus.rs:switches_to_a_real_notepad_window` (WS-5) | Notepad open | CLOSABLE-NOW (S) |
| `window_store.rs:measures_what_a_five_second_drag_costs` (WS-22) | a real drag | CLOSABLE-NOW (S) |

**Every one of the 29 can run on this machine.** None is BLOCKED-HARDWARE. Two
carry conditions: SN-5's bench wants a quiet desktop, and FR-5's row wants a UAC
consent. Note the distinction the coverage table draws — several of these are
`#[ignore]`d *because the acceptance asks for a manual test* (CL-5, FR-5, AU-1,
AU-2, SI-93), so for those "closing" means **running them once and recording the
output**, not un-ignoring them.

---

## C. Manual matrix rows (WS-60, `docs/release/manual-matrix.md`)

The file has a `0.2` column of `Run` / `N/A` and **no results column** — no row
has ever been recorded as executed.

| row | case | class |
| --- | --- | --- |
| 1 | Elevated Task Manager, unelevated Flux | CLOSABLE-NOW (S) — one UAC consent; also closes SI-94's and FR-5's manual halves |
| 2 | Elevated Task Manager, `uiAccess` build | BLOCKED-OWNER §2 Q1/Q12 (needs a signed binary) + BLOCKED-HORIZON-2 |
| 3 | UWP: Settings, Calculator, Store | CLOSABLE-NOW (S) |
| 4 | Suspended UWP ghost | CLOSABLE-NOW (S) |
| 5 | Window on virtual desktop 2 | CLOSABLE-NOW (S) — `Win+Ctrl+D` makes the desktop |
| 6, 7 | Fullscreen / borderless game placement | BLOCKED-HORIZON-2 (placement) |
| 8 | Chromium/Electron preview | CLOSABLE-NOW (S) |
| 9 | WGC border | CLOSABLE-NOW (S) — the row is a *wording* check by its own note |
| 10, 11, 12 | Dock/undock, sleep/resume, multi-DPI drag | BLOCKED-HORIZON-2 (layouts) + BLOCKED-HARDWARE (a second monitor) |
| 13 | Intel driver conflict | BLOCKED-HARDWARE if this desk has no Intel graphics stack; otherwise CLOSABLE-NOW (S) |
| 14 | Screen readers: NVDA **and** Narrator read all five WS-50 announcements | PARTIAL — Narrator ships with Windows → CLOSABLE-NOW (M); NVDA needs installing (free, so arguably closable too). Note WS-50 only has *two* of five wordings built; the other three are Horizon 2 |

---

## D. Other KNOWN-ISSUES entries not already covered above

| entry | class | note |
| --- | --- | --- |
| PA-55 asset grant never withdrawn | NO-WORK-OWED | Owner ruling 01:1725; `forbid_file` is permanent in Tauri 2.11.5 |
| PA-24 yellow capture border | BLOCKED-HORIZON-2 | Needs package identity, which direct MSI distribution cannot obtain |
| PA-12 one installer, no portable build | NO-WORK-OWED | Deliberate; NSIS removed in 0.2.0 |
| SN-5 §3.4 4 ms fallback poll | NO-WORK-OWED | Inside §3.4's budget |
| PA-53 CSP admits the asset origin | NO-WORK-OWED | Compensated by the PDF iframe's `sandbox` |
| §3.4 2,000 snippets is pagination | NO-WORK-OWED | Clarification, not a defect |
| RECONCILIATION §1's 46 contradictions | NO-WORK-OWED | Resolved in place |
| RL-1 table: 24-hour soak, peak working set | CLOSABLE-NOW (L) | This desk can be left running for a day; run it with PR-8's packet capture |
| RL-1 table: idle CPU with hooks | CLOSABLE-NOW (S) | See WS-59 (d) |
| RL-1 table: layout restore after display change | BLOCKED-HARDWARE + BLOCKED-HORIZON-2 | Needs monitors attached/detached and `layouts.rs` |
| `perf-report.json` says `runner: local` | BLOCKED-CI (trivial) | Closes on the first green CI `perf` job |
| PA-29's reading has no ceiling | NO-WORK-OWED | Deliberate — a ceiling belongs in the spec first |
| Crate publisher metadata (`repository`, `homepage`, `license`) | BLOCKED-OWNER | **§2 Q11** (does 1.0 ship a landing page and a domain?) and §2 Q2. `license` alone is *not* blocked — it is a licence choice, not a URL, and could be set today (S) |
| WS-58 rows on hosted runners | NO-WORK-OWED | Working today; self-hosted is the recorded fallback |
| Elevated windows cannot be switched to | BLOCKED-HORIZON-2 | PA-13/PA-15 uiAccess, v0.3 |
| Snippets cannot be typed into an elevated window | BLOCKED-HORIZON-2 | Same |
| No Flux file index | BLOCKED-HORIZON-2 | Elevated helper |
| Six inventory rows describe unwritten stores | NO-WORK-OWED | Commitments, deliberately not shown until a store exists |
| PR-2's real-root walk is vacuous on a clean machine | CLOSABLE-NOW (S) | It is *not* vacuous here — this machine has a real data root; run it and record |
| Contrast corner short of AA | — | Already struck through: closed by ST-13's dim floors |
| A hung window can park a preview tile | CLOSABLE-NOW (M) | The fix is named in the entry: race each capture against a timeout in `src-tauri/src/thumbs.rs` |
| Protected content captures as a flat frame | NO-WORK-OWED | Handled by the blank-frame fallback |
| **Advertised shortcuts are missed** | CLOSABLE-NOW (M) | A real functional gap with a named fix: walk the ItemIDList in the `.lnk` reader (`src-tauri/src/apps.rs`). MSI advertised shortcuts are "the usual case", so this loses real apps from the index |
| Hotkey contention is visible, not solved | NO-WORK-OWED | Windows semantics |
| KB-8 private window | CLOSABLE-NOW (M) | See KB-8 above |
| AX-9 24 px by eye | CLOSABLE-NOW (M) | See AX-9 above |
| AX-10 greyscale pass is a review | NO-WORK-OWED | `docs/a11y/greyscale-review.md` exists and is the required form |
| Owner questions §2 Q1/Q2/Q4, sealed blob vs SQLite, declined-copy tombstone | BLOCKED-OWNER | Named questions, decisions not defects |

---

## E. Two rows the brief called out specifically

- **SI-90's two `it.todo` rows** (`src/lib/ranking.fixture.test.ts:481`).
  `ext:pdf invoice` needs SI-55's filter grammar, and **02 lists SI-54…SI-57 as
  Horizon 2** (`src/lib/query.ts` does not exist) → **BLOCKED-HORIZON-2**.
  `a` in clipboard mode is asserted today in `src/lib/sources/clips.test.ts`;
  making the golden table itself non-pending needs the fixture harness to drive
  `buildClipResults` → **CLOSABLE-NOW (S)**.
- **`--elevated-fake` / SI-94.** The harness genuinely cannot fabricate
  `restricted` (an unelevated process cannot be refused by itself), but *this
  desk can produce a real elevated window* — Task Manager or an elevated
  Notepad — so the integration row's assertion becomes live and recordable.
  **CLOSABLE-NOW as a recorded manual run**; only the *CI* half stays
  BLOCKED-CI.

---

## F. Implementer tasks, disjoint file ownership, ordered by value

`docs/KNOWN-ISSUES.md`, the spec files and the coverage table are owned by
**Task 6 alone**, so the first five tasks never touch them; each hands Task 6 a
list of what it changed.

### Task 1 — Take every measurement this desk can take
**Value:** turns six "never measured" rows into numbers, and arms PA-30's dead CI gate.
**Owns:** `scripts/verify-release.ps1`, `scripts/perf-field.mjs`, `scripts/perf-gate.mjs`, `src/lib/perf/report.ts`, `src/lib/perf/report.test.ts`, `perf-report.json`, `docs/perf-report.md`, `src-tauri/src/lib.rs` (process-start stamp), `src-tauri/src/perf/`.
**Does:** builds the MSI (`npm run tauri build`) and weighs it and the installed footprint (PA-30); runs `verify-release.ps1` end to end at the full 600 s idle (PA-28, PA-29); instruments and records process-start-to-tray (PA-31); samples idle CPU with hooks installed over 60 s (WS-59 (d)); starts the 24-hour soak for peak working set and PR-8's packet capture; tightens SI-95's floor with a "2x **or** +0.25 ms" rule so `action` and `tool` stop being exempt.
**Acceptance:** `perf-report.json` carries non-null `installer_bytes`, `installed_bytes`, `cold_invoke_p50/p99`, `idle_memory_ui_tree_bytes`, `process_start_to_tray_ms`, `idle_cpu_percent`, `peak_working_set_24h_bytes`, each with its sample count and `runner`; `node scripts/perf-gate.mjs` passes; a synthetic 1.5x rise in the `tool` source now fails the gate.
**Closes:** PA-28, PA-29, PA-30, PA-31, WS-59 (d), SI-95, plus the RL-1 table's soak and idle-CPU rows.

### Task 2 — Run and record every live-desktop test and every runnable manual row
**Value:** 29 ignored tests and 8 manual rows currently have zero recorded evidence; this is the largest block of acceptances "met" by something that has never executed.
**Owns:** `docs/release/manual-matrix.md` (adds a result column), a new `docs/release/0.2.0-verification.md`, a new `docs/a11y/target-size-review.md`.
**Does:** `cargo test --locked -- --ignored --nocapture` and records all 29 results; runs the five that need staging (elevated Task Manager for FR-5 and SI-94, running Flux for the hotkey-reclaim and clipboard-handler rows, a password manager for CL-5); executes manual rows 1, 3, 4, 5, 8, 9, 13, 14; does the AX-9 24 px pass, AX-6 high contrast and AX-11 200 % text against the running app; checks ST-1's rail at 1366×768 @ 125 %.
**Acceptance:** every one of the 29 tests has a recorded pass, skip-with-reason, or failure; every `Run` row of the matrix has a dated result; the target-size review records zero elements below 24 px in either axis or names each one.
**Closes:** ST-1, AX-9, FR-5, SI-94 (manual half), QT-2's first capture, PR-2's vacuous-walk residual, and the evidence half of PA-23/24/25, WS-5, WS-22, WS-25, SI-93, QT-1, AU-1, AU-2, CL-5, FR-3, PA-36.

### Task 3 — Close the automatable test and harness gaps
**Value:** three acceptances are currently met by nothing at all, and each is small.
**Owns:** `.github/workflows/ci.yml`, `src-tauri/src/bin/flux-testwin.rs`, `src-tauri/src/keyhook.rs`, `src-tauri/src/windows_list.rs` (integration module), `src/lib/ranking.fixture.test.ts`.
**Does:** adds SI-33's dependency-graph assertion refusing `IVirtualDesktopManagerInternal`; rebuilds `--hang-after` with a harness integration row that drives it (WS-57); adds SN-5's missing 0.2 ms max assertion beside its p99; makes SI-90's clipboard-mode golden row non-pending by driving `buildClipResults`.
**Acceptance:** a source introducing `IVirtualDesktopManagerInternal` fails CI; `cargo test integration::` count rises from 13 to 14 and the CI floor rises with it; the SI-90 coverage assertion counts one more non-pending row.
**Closes:** SI-33, WS-57, SN-5 (assertion half), SI-90's clipboard row.

### Task 4 — Build the missing verbs: KB-8's two open cells and SI-17's editor link
**Value:** the only rows where the product visibly does less than the keyboard contract says.
**Owns:** `src-tauri/src/shellverbs.rs`, `src/lib/sources/apps.ts`, `src/lib/sources/shell.ts`, `src/lib/sources/tools.ts`, `src/lib/sources/snippets.ts`, `src/lib/keys.json`, `src/lib/sources/alternates.test.ts`, `src/components/settings/Snippets.tsx`.
**Sequenced after Task 1**, which owns `src-tauri/src/lib.rs` where a new command registers.
**Does:** a `runas` verb for "launch elevated" on the not-running app row; default-browser detection plus a private-window flag map for the web row; a deep link from a snippet row's `Shift+Enter` into Settings → Snippets at that id.
**Acceptance:** `keys.json` carries no `—` except the `window` row's `Ctrl+Enter` (WS-29, Horizon 2); `alternates.test.ts` asserts each new verb; the KB-12 help page and the bindings still agree.
**Closes:** KB-8 (two of three cells), SI-17.

### Task 5 — Real notifications, and the two functional defects worth fixing
**Value:** one dependency closes four requirements' shared deviation; the `.lnk` defect silently loses apps from the index.
**Owns:** `src-tauri/Cargo.toml`, `src-tauri/src/notices.rs`, `src-tauri/src/diagnostics.rs`, `src-tauri/src/audio_devices.rs`, `src-tauri/capabilities/`, `src-tauri/capabilities.snapshot.json`, `src-tauri/src/apps.rs`, `src-tauri/src/thumbs.rs`.
**Does:** adds `tauri-plugin-notification` and routes the four balloon messages through it, keeping the tooltip and strip as the fallback; walks the ItemIDList in the `.lnk` reader so advertised shortcuts resolve; races each capture against a timeout so a hung window cannot park a tile.
**Acceptance:** a held-back showing, a failed paste, a crash give-up and an audio cycle each raise a real notification under the MSI-installed build; the capability snapshot is regenerated and the PA-54 drift gate passes; an MSI advertised shortcut appears in the app index; a non-responding window's tile falls back inside the timeout.
**Closes:** FR-4, PA-38, PA-49, AU-5 (balloon half), plus the advertised-shortcut and parked-tile residuals.
**Caveat:** verify no HTTP client enters the dependency tree, or PA-52's CI step will fail.

### Task 6 — Reconcile the documents to what the first five landed
**Owns:** `docs/KNOWN-ISSUES.md`, `docs/superpowers/specs/production/*.md`, `docs/superpowers/plans/2026-09-05-horizon-1-coverage-4.md` (new), `CHANGELOG.md`.
**Acceptance:** every entry the other tasks closed is deleted or rewritten; a fourth coverage pass re-classifies the affected rows; the remaining KNOWN-ISSUES file contains only BLOCKED rows, each naming its blocker.

---

## G. KNOWN-ISSUES entries deleted or rewritten, per task

| task | deleted outright | rewritten |
| --- | --- | --- |
| 1 | RL-1's "Peak working set over 24 h — not measured" and "Idle CPU with hooks — not measured" rows; the "Installer size… inert until an MSI exists" row; two of the three bullets at `:212-220` | the RL-1 measurement table (`:162-197`) gains the real numbers and the runner each was taken on; SI-95's floor narrowing at 02:930 and the `perf-report.json` `runner: local` note (`:199-207`) |
| 2 | `:474` "PR-2's real-root walk is vacuous on a clean machine"; `:516` "AX-9's 24 px target-size sweep is measured by eye"; the SI-94 vacuity paragraph's *manual* half (`:415-431`) | QT-2's residual (`:129-147`) — first capture taken, second still owed; FR-5's manual paragraph (`:444-449`) now cites a dated run rather than instructions; ST-1's ~380 px arithmetic in 05 becomes a measurement |
| 3 | the `--hang-after` half of `:404-413` | WS-58's "six rows have nothing to test yet" becomes five; SN-5's spec note at 04:770 records the max assertion |
| 4 | `:509-514` "KB-8's search in a private window is not bound"; SI-17's entry at `:110-113` | KB-8's implementation note at 05:744-759 drops two of its three open cells; `keys.json`'s em-dashes |
| 5 | `:11-20` "FR-4, AU-5, PA-49 — no tray balloon"; `:451-458` "The tray icon does not flash"; `:487-490` "A hung window can park a preview tile"; `:498-502` "Advertised shortcuts are missed" | 04:140, 04:1572, 01:1524 and 01:1119 implementation notes |
| 6 | — | the whole file: what survives is the BLOCKED set below |

---

## H. What is still blocked when all six tasks land

| id / entry | class | reason |
| --- | --- | --- |
| QT-2 second night-light capture | BLOCKED-HARDWARE | Needs a machine on a *different* Windows release; a hosted runner writes no night-light state |
| Manual rows 10, 11, 12; RL-1's "layout restore after a display change" | BLOCKED-HARDWARE | Needs monitors physically attached and detached under the running app |
| Manual row 13 (Intel driver conflict) | BLOCKED-HARDWARE | Only if this desk has no Intel graphics stack |
| Manual row 14, NVDA half | BLOCKED-HARDWARE (soft) | Narrator covers the Windows half; NVDA is a free install, so this is closable if the owner accepts an unlicensed screen reader on the machine |
| SI-94's CI row; SN-5's bench as a gate; PA-28/29/31 in CI | BLOCKED-CI | An elevated window on the runner needs `runs-on: [self-hosted, windows, interactive]`; the bench needs a quiet machine; the three release measurements need a desktop with an installed app, recorded at 01:857 and 01:866 |
| `perf-report.json` `runner: local` | BLOCKED-CI (trivial) | Closes on the first green CI `perf` job on the pushed branch |
| PR-9 / updater | BLOCKED-OWNER | RECONCILIATION §2 **Q2** — the update origin, "needed by 0.2" |
| `repository` / `homepage` in `src-tauri/Cargo.toml` | BLOCKED-OWNER | §2 **Q11** (landing page and domain) and §2 Q2. `license` is separable and settable today |
| PA-48's PDB archive; PA-62's MSI determinism; manual row 2 | BLOCKED-OWNER | §2 **Q1** (legal entity on the certificate) and §2 **Q12** (OV vs EV) |
| MSI service registration for `FluxIndexer` | BLOCKED-OWNER | §2 **Q4** — unconditional vs offered; 01 §1.6 and 05 OB-3 must be amended together |
| Sealed blob vs SQLite/WAL; declined-copy tombstone; `Win+V` offer; `selection_clipboard_fallback` discoverability; placement-chord default; `restore` un-maximize; layout-restore default; beta channel; semantic model; winget/Scoop packaging | BLOCKED-OWNER | RECONCILIATION §2 and §3 — decisions, not defects |
| PA-62 path independence (`trim-paths`) | BLOCKED-TOOLCHAIN | Unstable in the pinned Rust 1.98 |
| WS-50 (three placement wordings), WS-58 (six rows), WS-59 (c), KB-8's window `Ctrl+Enter`, SI-90's `ext:pdf invoice`, PA-24's yellow border, elevated switching and elevated snippet injection, the Flux file index, the six unwritten inventory rows | BLOCKED-HORIZON-2 | `placement.rs`, `layouts.rs`, `src/lib/query.ts`, the elevated helper, package identity and the `uiAccess` build are all Horizon 2 by the specs' own text |
