# Known issues, 0.2.0

Every deviation from `docs/superpowers/specs/production/` this build ships with,
and every residual the specification records rather than hides. Sourced from the
specs' implementation notes and `RECONCILIATION.md`.

One entry per open item, grouped by what is standing in its way. Each names the
requirement, the issue in one sentence, its status, and what closes it. Items
waves 3 and 4 closed are not carried here as open; they are listed at the end
under "Closed in 0.2.0" so a reader who remembers one finds out what happened to
it.

Last reconciled 2026-09-05 against `feat/production-h1`.

## 1. Blocked on hardware, or on a person at a keyboard

Nothing in the code closes these. Each needs a machine, a device or a human that
neither CI nor an unattended release run has.

| Requirement | Issue | Status | What closes it |
| --- | --- | --- | --- |
| **FR-5, SI-94** | An elevated window cannot be produced on this desk: `PromptOnSecureDesktop=1`, and no automation can answer a prompt on the secure desktop. | Open. The unit half is tested; the manual half is WS-60 row 1, attempted 2026-09-05 and blocked. | A human giving one UAC consent, or a runner whose UAC policy is set for it. Turning UAC off to get around it is not an option a test run may take. |
| **PA-12** | The install half of the acceptance is unrun: a per-machine MSI install needs an elevation prompt, and `msiexec /quiet` still raises one for a package that is not deployed by policy. | Open. The package half was read out of the MSI's own tables on 2026-09-05 and passes; the install, upgrade and uninstall walk has never been run. | A human at the keyboard on a clean VM, or a deployment context that elevates without a prompt. It is row 15 of `docs/release/manual-matrix.md` (spec 05's own matrix numbers the same case M-12★), and PA-30's installed-footprint proxy depends on it too (§6.2). |
| **QT-2** | The night-light layout fixtures are synthetic, so its acceptance is unmet: they prove the unknown-layout path refuses, not that the layout constants are right. | Open, and safe by construction, because an unrecognised layout is never written to, and every write is read back and reverted on a mismatch. Night light and Focus Assist stay behind `quick_toggles_experimental` (default off). | Two genuine captures of `HKCU\…\CloudStore\…bluelightreductionstate\Data` from two *different* Windows releases. The first can be taken on any developer machine; the second needs a machine on another release. It is an acquisition, not a code change. |
| **AX-6** | The four Windows high-contrast themes were not applied: emulation resolves the system colour keywords against Chromium's default palette rather than each theme's. | Partially met. Both emulated paths were run 2026-09-05 and three defects were found and fixed; the OS-level pass is still owed. | Applying each of the four themes on a real desktop and re-walking the surfaces. |
| **WS-60 row 13** | The Intel display-driver `Ctrl+Alt+Arrow` conflict cannot be reproduced: no machine on hand has Intel graphics. | Recorded as BLOCKED in `docs/release/manual-matrix.md` rather than skipped. | A desk with an Intel GPU. |
| **WS-60 row 14** | The five WS-50 announcements have not been heard on NVDA or Narrator. | PARTIAL: only two of the five wordings have a verb in this build, and neither has been listened to. | A screen reader on a desktop, and Horizon 2 for the other three wordings. |
| **§8.2 soak** | Peak working set over 24 hours is unmeasured: it needs a machine left running with Flux on it for a day, which neither CI nor the release script has. | Unmeasured, recorded as unmeasured rather than as a pass (RL-1). | A soak machine. |
| **WS-30** | Layout restore after a display change is unmeasured: it needs monitors attached and detached under the running app. | Unmeasured. `flux-testwin` can make windows; it cannot make screens. | A desk with a monitor to unplug, once `layouts.rs` exists (Horizon 2). |

## 2. Blocked on the CI runner

These have code and a test; what they lack is a runner that can observe the
thing being asserted.

| Requirement | Issue | Status | What closes it |
| --- | --- | --- | --- |
| **WS-58** | The two rows that take the foreground are flaky on a desktop somebody else is using: whichever row asks for the foreground while another process holds the lock returns `TimedOut` or fails its `SwitchOutcome::Focused` assertion, and it is not always the same row. | Open, and not a regression: reproduced 2026-09-05 against an unmodified tree, on a machine running several concurrent builds. Run alone each row passes repeatedly. When the switch does land it measures 32 ms against WS-59's 450 ms, so this is `SetForegroundWindow` being refused rather than a slow chain, and the rows are not being loosened. | A session nothing else is driving. If the hosted runner shows it, the rows are run by hand with `cargo test -- --ignored --test-threads=1` on a quiet machine, not deleted. Self-hosted runners are not used: the repository is public. |
| **SI-94** | `an_elevated_window_is_kept_and_marked_rather_than_dropped` is permanently vacuous on a hosted runner: nothing there runs elevated, so it passes without asserting anything. | Open and visible rather than a silent green tick: the `integration` job greps its stdout for the skip line and raises a `::warning::` carrying this reason. | An elevated window on the runner, which a hosted runner cannot give. Until then WS-60 row 1, run by hand, is the evidence. |
| **AX-9** | The 24 px target-size sweep cannot be measured in CI: jsdom has no layout, so every box measures zero. | The automated half asserts what a headless DOM can answer, which is that every element with a click handler is focusable or names its keyboard equivalent (`lib/a11y/sweep.ts`). The measurement half was run by hand on 2026-09-05 and its defects are fixed. | A layout-capable runner, or a browser-driven sweep in CI. Until then a regression is caught by re-running the DevTools sweep `docs/release/verification-2026-09-05.md` describes, not by a test going red. |
| **PR-2** | The real-root data walk is vacuous on a clean machine: a data root that does not exist is not a failure, so on fresh CI it finds nothing. | Answered rather than open, in the other direction: a second test over a fixture asserts the walk can still find an unclaimed store. | Nothing; the pair is the design. |
| **PA-28, PA-29** | Two budgets need a built, installed app and a desktop session, which a GitHub runner cannot provide. | The `perf` job leaves those fields absent rather than writing a zero, and `scripts/perf-gate.mjs` fails on an absent field a named harness claims to produce, so a job that lost its environment cannot be green having measured nothing. | The release script on a desk (see §6). |
| **PA-48** (symbols) | It was recorded here, and in §4 beside signing, that a crash file from a shipped build carries addresses and not names because `debug = 0` leaves no `flux.pdb` to resolve them against. **Both halves of that were wrong.** Archiving a PDB needs no certificate, so it was never a signing item; and `debug = 0` turns off *rustc's* debug info while the MSVC linker still writes a PDB of public symbols. | Closed by measurement rather than by a decision: the first release build in this workspace, 0.2.0 on 2026-09-05, produced a 4,780,032-byte `flux.pdb`, and `flux.exe` carries an `RSDS` record naming it. `/Brepro` derives the PDB signature from content instead of minting a GUID per link, which is why the `reproducible` job has been green with a PDB beside it all along. The `bundle` job archives it as the `flux-pdb` artifact and fails if the link stops producing one. | Nothing for the archiving. What remains is the smaller question in §3: those are public symbols, so a frame resolves to a function name and not to a file and line. |
| **PA-31, SI-50** | `perf-gate.mjs --measured-by=verify-release` cannot pass in 0.2: `process_start_ms` names a harness the release script does not have, and `helper_working_set_bytes` and `index_size_bytes` are attributed to a helper and a file index this horizon does not ship. | Open. The gate exits 1 correctly, but the release harness's invocation is not usable as a pass/fail signal. | A field that can say "no build in this horizon produces me" and be excused, plus a cold-start harness for PA-31. |

## 3. Blocked on an owner decision

`RECONCILIATION.md` §2's remaining questions. These are decisions, not defects,
and each gates work that has not started.

| Question | Why it is not ours to settle | Needed by |
| --- | --- | --- |
| **Does the release profile keep `debug = 0`, or take `debug = 1` for file and line in a backtrace?** (PA-48, PA-62) | Smaller than it looked, because a PDB is produced either way. What `debug = 0` costs is rustc's line tables: a resolved frame reads as a function name with no file and no line number. `debug = 1` would supply both, at a cost to PA-62's byte-identical links that nobody has measured, and `split-debuginfo` is the shape a compromise would take. Whether function names alone are enough to act on a crash report is a product judgement, not an engineering one. | Whenever a crash report arrives that a function name is not enough to place. |
| **The code-signing certificate's legal entity name** (PA-16, 01 OQ 1) | It is the permanent publisher identity in the UAC and SmartScreen dialogs and cannot be changed later without resetting reputation. No recommendation on record. | The first signed build. |
| **The update origin** (01 OQ 2, 05 Q2) | It is compiled in and pinned, so it has to be a domain still under the project's control in five years; the answer also decides GitHub Releases versus object storage. 05 recommends GitHub Releases so that Flux operates no server at all. | 0.2. |
| **Whether the MSI registers `FluxIndexer` unconditionally or the helper is offered** (01 OQ 4, 05 OB-3) | 01 §1.6 registers and starts the service during install in the one UAC prompt the product ever shows; 05's OB-3 requests it on first use with declining a first-class outcome. Both are coherent and the fallback ladder makes either workable. | Horizon 2. Whichever is chosen, 01 §1.6 and 05 OB-3 must be amended in the same change. |
| **Sealed blob versus SQLite/WAL for the clipboard store** (§3.3) | PA-43 specifies one DPAPI-sealed blob rewritten atomically; CL-10 specifies a WAL database plus per-item blobs, and a live WAL database cannot be a single sealed blob. The privacy invariant holds either way. | Before the store's format is frozen. The answer is recorded in PA-43. |
| **The declined-copy tombstone** (§3.1, low stakes) | CL-5 stores nothing for excluded content, so a user seeing a gap cannot tell "declined" from "failed". Adopting the masked row back means amending CL-5 to write a source-and-time-only row on the drop path. | No deadline. |

Also open and recorded in `RECONCILIATION.md` §2 rather than repeated here:
whether the `beta` channel is public at 1.0, which semantic-search model ships
and how, whether placement chords default on, whether `restore` un-maximizes a
window Flux never placed, whether layout restore ever defaults on, whether to
offer turning `Win+V` off, whether `selection_clipboard_fallback` is
discoverable, whether 1.0 ships a landing page, OV versus EV signing, and
whether winget/Scoop/Chocolatey packaging is official or community.

## 4. Out of scope by specification (Horizon 2 and 3)

Absent because the specification puts them in a later horizon, not because they
failed.

| Requirement | What is absent | What closes it |
| --- | --- | --- |
| **SI-53, SI-58–63** | There is no Flux file index. File search uses the Windows Search index and the recent-files list, and Settings → Search → Index health says so in as many words. | Horizon 2's elevated helper. Helper tiers, the helper log path and the machine index row are in the code and the data inventory as commitments, and nothing in 0.2 depends on them. |
| **WS-9, PA-13, PA-15** | Elevated windows are enumerated, ranked and badged `Elevated`, but the switch attempts four steps of the chain and returns `Refused { Elevated }` with a named message. UIPI is the reason. | The signed `uiAccess` build installed to `%ProgramFiles%`, which is Horizon 2 / v0.3. |
| **FR-5** | Snippets cannot be typed into an elevated window either; the integrity-level mismatch is detected first and named rather than surfacing a generic `SendInput` error. | The same build, the same horizon. |
| **WS-58** | Six of its twelve rows have nothing to test yet: place, min-size window, hung window, monitor move, layout round-trip, and layout with a gone window all exercise `placement.rs` or `layouts.rs`. | Horizon 2. The harness half is ready, because every flag those rows need has an integration row of its own about the harness, `--hang-after` included since 2026-09-05, so those six are tests to write, not a harness to build. A build that ships placement with fewer than twelve rows passing has broken WS-58. |
| **WS-59 (c)** | A 20-window layout restore under 2 s is unmeasured: `layouts.rs` does not exist, so there is nothing to time. | Horizon 2. |
| **KB-8** | The `window` row's `Ctrl+Enter` is the one empty cell in the Enter matrix; `lib/keys.json` and the in-app help (KB-12) both show it as empty, so the page and the product agree. | WS-29's placement menu, Horizon 2. It is open because the verb has not been built, not because the binding was declined. |
| **05 §7.2** | Six inventory rows describe stores this build does not write: layout profiles, Quick Look previews, the Windows Search fallback cache, semantic vectors, the machine file index and the helper's logs. | Each store existing. The shipped Privacy page carries a row the moment the store does and not before, because a row measuring a path nothing writes to reports zero for ever and reads as a broken measurement. |
| **PA-62** | `src-tauri/Cargo.toml` carries no `repository`, `homepage` or `license`. There is no canonical URL for this project anywhere in the tree, so writing one would be inventing it. | A published home, alongside signing and packaging. `description`, which is the field a Windows installer and a crate listing both show, is present. |

## 5. Accepted deviations, with the reason

The build differs from the requirement's letter, deliberately, and the
requirement's owner has the reason.

| Requirement | Deviation | Reason |
| --- | --- | --- |
| **SI-43** | A `cpl-file` row is never retired on an exit code. | Measured 2026-09-05 on Windows 11 26200: `control.exe` exits 1 for all forty `cpl-file` entries, including every one whose applet was demonstrably on the screen, and a bare `control.exe` exits 1 too. Shipping SI-43 as written would have retired all forty Control Panel rows the first time a user opened each. Only a launcher that never started (`ControlOutcome::Failed`) retires a row now. What is lost is the detection: a dead applet is as undetectable as an `ms-settings` page, which SI-43 already accepted for that type. |
| **PA-55** | An asset grant is never withdrawn: grants are allow-only, uncapped, and the ledger is never cleared. | `tauri` 2.11.5's `forbid_file` is permanent and takes precedence over any later `allow_file`, so using it as a revocation primitive made every file un-previewable after the first hide. It is not the load-bearing control — a renderer that can call `preview_file` can re-obtain any grant — and the narrow static scope (the icon cache only) is what keeps a never-previewed file unservable. A preview → hide → preview regression test guards it. |
| **PA-24** | The yellow capture border cannot be removed, so live window previews are off by default and Flux takes on-demand stills. | Windows.Graphics.Capture draws the border unless the process has package identity and the `graphicsCaptureWithoutBorder` capability, which direct MSI distribution cannot obtain. The Settings switch that turns previews on says so in its own description. |
| **PA-24** | Protected content captures as a flat frame. | DRM content and some exclusive-fullscreen games hand back a blank frame. Flux discards a capture that comes back one flat colour and falls back to the app's icon and title rather than showing a black rectangle; minimized windows are never captured and are badged `Minimized`. |
| **PA-12** | One installer, and no portable build. A machine that had 0.1 still carries `flux.exe` and `uninstall.exe` at `%LocalAppData%\Flux\`. | NSIS is an antivirus false-positive magnet and its per-user `%LocalAppData%\<product>` default is the same folder as Flux's local data root, which would also break the `uiAccess` install location Horizon 2 needs. PR-2's data-root walk names both leftovers in `not_a_store` as pre-0.2, so such a machine passes the walk. Tolerating them is not endorsing them: uninstall 0.1 before running the MSI. |
| **03 §9.2, PA-30** | `flux-testwin.exe` ships in the MSI, as the component `flux_testwin`, into `%ProgramFiles%\Flux\`. | 03 §9.2 said `externalBin` governed it; that is wrong, because `externalBin` governs sidecars and has no bearing on the crate's own `[[bin]]` targets, and Tauri's WiX template emits a component for every binary in the manifest. It could not be checked until the first MSI was built on 2026-09-05. The cost is a 290,816-byte window-creating binary on every installed machine, 1.6 % of the footprint and a thing an antivirus engine has an opinion about (PA-17). PA-30's footprint step was excluding those bytes by name on the strength of the same wrong sentence and now weighs the MSI's file table instead. The fix path is **moving the harness into a separate crate**: Tauri's WiX template emits a component for every binary in the bundled crate's manifest, so a binary that is not in that manifest cannot be bundled, and no bundler option reliably excludes one that is. That is a workspace change and was out of scope for the run that found this. Until then it ships. |
| **PA-19** | Two low-level hooks, not one: a second, click-only `WH_MOUSE_LL` beside the sanctioned `WH_KEYBOARD_LL`. | It is SN-6's mouse reset. Its procedure sets one atomic and calls `CallNextHookEx`; it reads no coordinates, no window and no button identity, it is installed and removed with the keyboard hook by the same SN-8 gate, and both carry the `// av-exempt:` marker CI greps for. |
| **SN-6** | The foreground reset is a `GetForegroundWindow` poll on the worker, not a third global hook. | Both produce the reset, and a third hook is a third thing to justify under PA-19 for no behaviour the poll does not give. |
| **SN-5 §3.4** | A 4 ms fallback poll. | The hook worker normally waits on a semaphore the hook procedure signals; if `CreateSemaphoreW` fails it falls back to a 4 ms sleep loop, which costs latency and nothing else and sits inside §3.4's 60 ms budget. The semaphore wait's own 4 ms timeout is a ceiling on how stale the foreground check and the watchdog clock may get, not a poll. |
| **SN-8** | The expansion gate is the flag **and** at least one enabled snippet carrying a trigger. | The second half is not in the requirement's letter. It is there because a global keyboard hook that cannot possibly fire is exactly what PA-19 asks Flux not to install. |
| **SN-9** | The named-fill prompt ships plain: one labelled single-line field above the results, `Enter` for the next fill, `Esc` to cancel, and no styling of its own beyond the overlay's text tokens. | T11 owns the overlay's visual language and will restyle it. What the field must not do before then is not exist, because without it the shipped overlay would refuse every snippet with a named fill. |
| **SN-11** | An empty allow-list means nowhere: with `snippets_exclude_is_allowlist` on and no entries, nothing expands anywhere. A config that cannot be read is treated the same way. | The other reading turns the strictest setting into the loosest one by deleting a row, which is the wrong direction for a rule whose job is keeping snippets out of password managers. |
| **SN-12** | Save-for-restore covers `CF_UNICODETEXT` and no other clipboard class. | A clipboard holding something it cannot save reports so and the strategy downgrades to typing, which touches no clipboard at all. The user's clipboard is never destroyed; only the fast path is given up. |
| **SN-3** | No `chrono` and no `uuid`: `{date}` and `{time}` are a hand-written `strftime` subset over `GetLocalTime`, and `{uuid}` is a v4 laid over `sha2`. | `sha2` was already in the tree for CL-13's dedupe key. An unrecognised directive is left literal, the same rule as an unrecognised placeholder. |
| **SI-16** | The trigger collapse rides on a row-declared `exact?: string[]` rather than on the search fields. | It cannot make a row score better, only let an exact hit stand alone, and two rows claiming one string still do not collapse. |
| **QL-6, QL-7** | Both preview budgets were raised to the measurement: the highlighter from 120 KiB raw to 132 KiB (measured 128.5 KiB raw / 43.0 KiB gzipped) and Markdown from 40 KiB gzipped to 47 KiB (measured 45.6 KiB). | Every route under the old numbers meant dropping listed languages or dropping `linkify`/`markdown-it`. QL-7 was also corrected to measure its own chunk rather than the highlighter's. |
| **PA-53** | The CSP admits the asset origin for frames and media: `frame-src` is `http://asset.localhost` rather than `'none'`, and a `media-src` was added. | QL-5's PDF path and QL-4's video and audio cannot render otherwise. The compensating control is that the PDF iframe carries `sandbox="allow-same-origin"` and nothing else, and the host is one fixed local origin; removing the sandbox attribute reverts the row to `'none'` and takes the PDF path with it. |
| **§3.4** | 2,000 snippets is pagination, not a limit: a 2,001st snippet is saved normally. | The store's real ceiling is 01 §6.2's 5 MB, enforced in bytes at save time. An oversized store is refused with a typed error rather than trimmed, leaving what is on disk untouched. |
| **PA-29** | The cost of *taking* the memory reading is gated by nothing. | It used to assert against 250 ms, and that number was invented at the keyboard: no clause budgets it, and a ceiling nobody wrote down fails a release on a number the spec never agreed to. It is reported instead, in `perf-report.json` and the Diagnostics panel, where a regression in it is visible. A ceiling belongs in the spec first. |
| **PR-9** | There are no update checks to turn off, so Settings carries no update section and no update toggle. | 0.2 ships no updater, so the acceptance is met by the absence: with the network blocked there is no error strip, no retry storm and no startup delay. Adding a control before there is something to check would be a control that does nothing. What Settings does carry is the sentence — the About card says under the Version row that Flux 0.2 does not check for updates and how to look. `docs/release/manual-matrix.md` records the negative as a release step, and the updater's origin is already on PA-52's allow-list (`netpolicy::UPDATER_ORIGIN`). |
| **KB-3** | Hotkey contention is visible, not solved: a default another process already holds simply does not fire. | Whoever registers a combination first wins, and Windows offers no way to take one back. Settings says so under the row rather than leaving the field looking healthy, rebinding takes effect with no restart, and the tray icon is always a way in. |
| **SI-19** | A window can be labelled with the wrong app: a File Explorer window reads `This PC - File Explorer, window, Windows Software Development Kit`. | Found running WS-60 row 14 on 2026-09-05. The window's app name is resolved by matching the owning executable against the app index, and the Windows SDK ships Start Menu shortcuts pointing at `explorer.exe`, so the match lands on the SDK. Repro: install the Windows SDK, open File Explorer, type `explorer`. The window is still listed, ranked and switchable; only the name beside it is wrong, which is why it ships. The fix is that a shortcut whose target is a shell folder should not claim the executable that opens it. |
| **AX-10** | The greyscale pass is a review rather than a test. | Colour-only meaning cannot be measured the way contrast can. The states to check, the question each must answer without hue, and what this build changed for it are in `docs/a11y/greyscale-review.md`. |
| **RECONCILIATION §1** | Forty-six cross-section contradictions were resolved in favour of the owning section and the losing text was corrected in place rather than deleted (FR-2, KB-7, KB-8, KB-9, SI-38, PS-7 and the rest). | They are not open issues. They are recorded there so a reader who remembers the old wording finds out what happened to it. |

## 6. Residual measurements

RL-1's rule, and the reason this section exists: **a budget with no measurement
is recorded as unmeasured, never as a pass and never as a published number.**
`scripts/perf-gate.mjs` is given the harnesses a job actually ran, takes every
field those harnesses produce out of `PERF_FIELDS`, and fails on an absent one;
the Rust benchmark panics rather than passing when `FLUX_BENCH_REQUIRED=1` and
`FLUX_BENCH` is unset.

`perf-report.json` is committed and `docs/perf-report.md` is generated from it.
It was the other way round, which is the wrong way round: the markdown is
derived, so a tracked rendering beside an untracked source was a set of numbers
nobody could review. Both are attached to the release (QA-2). Every field
carries the runner, the commit and the moment it was written, because the file
has four authors that do not run together.

**PA-31 is here and not in §2.** It sat in the CI-runner group beside PA-28 and
PA-29, whose own entry said in the same sentence that PA-31 "has no harness at
all". Those are two different states: PA-28 and PA-29 have a harness a hosted
runner cannot host, and a run by hand on an interactive desktop closes them, while
PA-31 has nothing to run anywhere. No runner change closes it, so grouping it
under "blocked on the CI runner" named the wrong obstacle. It is a residual
measurement with **no harness**: nothing in the tree stamps process start and
watches for the tray icon and the registered hotkey. **What closes it:** writing
that harness, at which point it becomes `verify-release.ps1`'s and joins the two
rows above.

### 6.1 Where each budget is measured

| Budget | Measured by | Where |
| --- | --- | --- |
| PA-27 keystroke to paint, p50 and p99 | `src/lib/perf/keystroke.bench.test.ts` | CI `perf` job, every pull request |
| SI-84 per-source p99 | `src/lib/perf/sources.bench.test.ts` | CI `perf` job |
| SI-85 synchronous total p99 | the same file | CI `perf` job |
| WS-20 window enumeration on 400 windows | `src-tauri/src/perf/bench.rs` | CI `perf` job |
| WS-59 switch chain, modelled waiting | the same file, as a model rather than a field | CI `perf` job |
| WS-59 switch against 450 ms, on a real desktop | `switch_focuses_a_harness_window_inside_the_budget` in `src-tauri/src/window_focus.rs`, **median of five** | CI `integration` job |
| WS-59 20-window layout restore under 2 s | not measured | `layouts.rs` is Horizon 2 |
| PA-29 cost of taking a memory reading | `src-tauri/src/perf/bench.rs` | CI `perf` job |
| §8.2 overlay entrance, end to end | `src/lib/motion.test.ts` | CI `perf` job |
| PA-28 cold invoke, p50 and p99 | `scripts/verify-release.ps1` | release only, on a desk; **50 of 50 samples** since the chord went through `SendInput`, see §6.4 |
| PA-29 idle working set, UI process tree | the same script | release only, on a desk; see §6.3 |
| PA-31 process start to tray icon and hotkey | nothing; the field names the release script, which does not measure it | not measured |
| SI-50 helper working set and index size | the same script | there is no helper and no index in 0.2 |
| Installer size and installed footprint (PA-30) | the `bundle` job's two weigh-in steps | CI `bundle` job from this commit on; the 2026-09-05 numbers are a desk measurement, and no hosted run has produced one yet |
| Peak working set over 24 h (§8.2 soak) | not measured | needs a soak machine (§1) |
| Idle CPU with hooks installed (§8.2, WS-59) | `scripts/verify-release.ps1`, as `idle_cpu_percent` | release only, on a quiet desk |
| Layout restore after a display change (WS-30) | not measured | needs monitors to unplug (§1) |

The median-of-five rule on the switch row is deliberate and was corrected from a
best-of-three: a minimum passes whenever any one attempt gets a clean run, so a
chain that had become slow for most users would still be green off its one lucky
attempt. A median of five needs three of the five inside the budget, which is a
claim about the typical switch, and it still tolerates two attempts landing while
something else on a shared runner is compiling.

**WS-59's modelled switch number is a model, and is not written down as a
measurement.** The benchmark drives the chain against a fake desktop whose
`sleep_ms` advances a fake clock, so what it reports is the waiting the chain
*would* do: 120 ms, two verifying steps at three polls thirty milliseconds apart.
Every run produces the same number, so the old `switch_chain_p99` field claimed a
spread that does not exist and a 450 ms budget over a 120 ms constant was a gate
nothing could trip. The field is gone; `switch_chain_modelled_ms` is asserted
where it lives, by `the_switch_chain_bench_matches_its_two_constants` against
`VERIFY_POLLS` and `VERIFY_INTERVAL_MS`, so growing the chain a step fails a test
rather than moving a number nobody reads.

### 6.2 What a real release build measured, 2026-09-05

The first end-to-end exercise of the release path: the first MSI this project has
produced, the two PA-30 steps run against it, and `scripts/verify-release.ps1`
driven against the release binary. Measured on a development PC, Windows 11 26200,
12 cores; build `139b6b3` for the MSI rows and `adebb59` for the memory and
reproducibility rows; version 0.2.0. **A desk, not a fixed runner**, so by RL-1
none of these may be published as the project's numbers; `perf-report.json` was
deliberately not promoted.

| Budget | Requirement | Ceiling | Measured | Verdict |
| --- | --- | ---: | ---: | --- |
| Installer size | PA-30 | 12 MB | 6,283,264 B (5.99 MB) | inside, 50 % of ceiling |
| Installed footprint | PA-30 | 40 MB | 17,802,721 B (16.98 MB) | inside, 42 % of ceiling; a proxy, see below |
| Idle resident memory, shipped defaults | PA-29 | 150 MB p99, hard fail 200 MB | **137.4 MB** over 9 processes | inside, 92 % of ceiling |
| Idle resident memory, all nine cards | PA-29 | the same | **240.1 MB** over 16 processes | over the hard fail by 40.1 MB; capped at six cards, see §6.3 |
| PA-29 verdict | PA-29 | 150 MB p99, 200 MB hard fail | 137.4 MB shipped defaults; 240.1 MB at nine cards; **capped at six cards, about 183 MB** | ceiling met as shipped; hard fail unreachable once capped; ceiling still exceeded from the fourth card on |
| Idle CPU, hooks installed | WS-59 | 0.5 % of one core | 0.4749 % over 60 one-second samples | inside, 95 % of budget |
| Cold invoke p50 / p99 | PA-28 | 60 / 120 ms | 0 of 50 invocations on this date; **50 of 50 after the chord moved to `SendInput`**, at 16.39 / 33.91 ms on a debug build | inside both ceilings, and not a release reading: see §6.4 |
| Process start to tray icon | PA-31 | 2 s | not measured, no harness exists | unmeasured |
| `flux.exe` reproducibility | PA-62 | byte-identical | 1 binary from 8 clean links, `codegen-units = 1` | met, see §6.5 |
| MSI reproducibility | PA-62 | byte-identical | fresh WiX GUID per build; two MSIs differ in 5,788,497 of 6,283,264 B | breach by construction, see §6.5 |

**Six of these numbers are desk measurements held out of the tracked report, and
that is deliberate rather than an omission.** `perf-report.json` carries neither
PA-30's two sizes, nor PA-29's idle memory, nor WS-59's idle CPU, nor PA-28's two
cold-invoke percentiles, because RL-1 forbids promoting what a fixed runner did
not measure and a desk is not one. So that a budget somebody has measured is not
read as one nobody looked at, `PERF_FIELDS` carries a `deskMeasured` note for
those six and `docs/perf-report.md` prints each beside its absent row, with the
sentence that they are not the project's numbers. They become the report's the
first time a hosted run measures them.

The release script's PA-29 step reads resident private bytes per process from the performance counters and fails the run, rather than gating on a short number, if any live tree process had no resident sample (2026-09-05). Settings → Diagnostics shows private commit for the same tree as a separate, unbudgeted field.

**The idle CPU figure is inside its budget by five per cent of it**, which is
close enough that the caveat matters more than the number. It is the whole
`flux.exe` tree's share of one core on a desk that was not otherwise quiet:
another agent's work and this session's own tooling were running. That biases the
reading upward, so 0.4749 % is an upper bound rather than a best case, and the
row is a pass with a wide error bar rather than comfortable headroom.

**The installed-footprint number is a proxy and has not been compared against a
real install.** PA-30's words are "the sum of file sizes under
`%ProgramFiles%\Flux\` after install"; what the step weighs is the MSI's own
`File` table, which is what the package declares it will write. The two agree
unless the installer writes something the table does not carry, and nobody has
checked, because no install of this package has been performed (§1, and row 15
of `docs/release/manual-matrix.md`). The table is still the right thing to gate
on, because it is what CI can weigh. **What closes it:** one install on a clean
VM and a directory sum taken against it.

### 6.3 PA-29 addendum: measured per configuration

An earlier reading of this budget quoted **799.6 MB** and was recorded as a
fourfold breach of the hard fail. Both halves of it were wrong. It was private
**commit** (`PrivateUsage`, mis-cited by one prose sentence) rather than resident,
taken on a desk whose profile happened to have every widget card switched on.
Where one sentence of the prose contradicts the rest, the term of art wins, because the ceilings
were written for it: the release script now takes both figures, reports both, and
**gates on the resident one** (`WorkingSetPrivate`, what Task Manager calls
"Memory (private working set)"). Diagnostics keeps showing the commit figure,
which is what the named API returns, and `perf.rs` says beside it that a reading
there is an upper bound on this budget rather than the budget's own number.

Three configurations on a development PC, against a release build of
`feat/production-h1` at `adebb59`, each launched into a profile pinned by the
harness rather than whatever the desk had persisted, each sampled 45 s after
launch with the overlay never shown.

| Scenario | Windows | Processes | Resident | Commit |
| --- | ---: | ---: | ---: | ---: |
| (a) clean profile, widget layer off | 1 | 7 | 106.5 MB | 217.5 MB |
| (b) shipped defaults, clock + system | 3 | 9 | **137.4 MB** | 269.8 MB |
| (c) all nine cards on | 10 | 16 | 240.1 MB | 500.9 MB |

**The numbers do not move between samples, and that is the finding.** Nothing
changed the app's memory; what changed is that the budget is measured against a
known configuration, in the unit the budget is written in, and gated. A second
reading through the release script's own step came back at 134.7 MB for scenario
(b) over the same nine processes.

**Where the memory is, in scenario (b).** GPU process 18.1 MB resident against
104.1 MB committed; `flux.exe` itself 45.7 MB resident (not the 152 MB the first
reading attributed to it — that was a WebView2 child); the WebView2 browser
process 30.1 MB; three renderers at 14.2, 11.4 and 11.4 MB; two utility processes
at 7.6 and 3.4 MB; crashpad 2.1 MB. The GPU process is the whole of the gap
between the two units, and it is why quoting commit against this ceiling reads as
a fourfold breach when the machine is holding a fifth of that in RAM.

**The residual: nine cards is 40.1 MB over the hard fail, and this build does not
fix it.** The widget layer costs one WebView2 renderer per card, about 11.4 MB
resident and 21 MB committed each plus roughly 1 MB in the host, and it is
linear. Two of the three available remedies were measured and rejected. Browser
arguments do nothing: seven switch sets including `--renderer-process-limit=1`,
`--process-per-site` and three GPU variants were verified to reach the browser
process — a marker switch was found on its command line — and not one changed the
process count or moved the total by more than noise, because WebView2 gives every
`ICoreWebView2Controller` its own renderer. Lazy creation has nothing to skip: a
card that is switched on is on a screen. That leaves one host window per monitor
drawing every card, which would collapse nine renderers into one and land
scenario (c) at roughly 150 MB — on the line, not under it. It is not done, and
the trade is recorded rather than taken: independent placement is what
`widgets.rs` chose one window per card for, and a single monitor-sized
always-on-bottom window has to earn its clicks back with a Win32 hit-test region
maintained as cards move, or it swallows every click on the desktop behind it.

**Owner ruling, 2026-09-05: the hard fail is put out of reach with a cap, and
the ceiling breach is left as a named deviation.** PA-29's ceilings are asserted
against the shipped default configuration, which reads 137.4 MB of 150 MB and is
met. Because the per-card cost is linear and now has its own budget row in 01
§4.1, the Settings picker allows **at most six cards enabled at once**, which
puts the reachable maximum at about **183 MB**, under the 200 MB hard fail; the
seventh and later cards draw greyed with the reason beside them. The 150 MB
ceiling is still exceeded from the fourth card on, and that is **an open
deviation against §8.2 for opt-in configurations** rather than a closed item: a
user who turns on four cards is asking for four renderers, and the honest answer
is to say what they cost. **What closes it:** the Horizon-2 one-host-window-per-
monitor change described above.

### 6.4 PA-28: the chord, and why fifty invocations measured nothing

**The cause was the injection method, and it is fixed.** On 2026-09-05 all fifty
scripted invocations timed out at three seconds with the overlay never becoming
visible, as did the script's own single `Ctrl+Space` step before them, while
Flux's log showed the shortcut registered and its widgets rendering. The
suspicion recorded then was `[System.Windows.Forms.SendKeys]::SendWait('^ ')`,
and it was right: SendKeys posts `WM_KEYDOWN`/`WM_KEYUP` into a thread's message
queue, and `RegisterHotKey` is not fed from there. The chord is matched against
the keyboard state by the raw input layer, which a posted message never reaches,
so the hotkey was never pressed at all.

`scripts/lib/hotkey-input.ps1` sends it with `SendInput` and scan codes
(`KEYEVENTF_SCANCODE`, `MapVirtualKey` for the two virtual keys), which enters at
the point a physical key does. `verify-release.ps1` and
`verify-first-keystroke.ps1` both dot-source it; the text and `{ESC}` sends stay
on SendKeys, which reaches the focused window correctly and always did. Posting
`WM_HOTKEY` was considered and refused: it bypasses the registration, so it would
prove Flux's handler runs when told to and say nothing about whether Windows
delivers the chord a user presses.

**Measured, T20, on a development PC.** A control test registered `Ctrl+F13`,
`Ctrl+Space` and `Alt+A` in a scratch process and had the helper press each five
times: `WM_HOTKEY` arrived 5 of 5 for all three. Then `verify-release.ps1`'s
PA-28 step, fifty invocations: **50 of 50 landed**, p50 **16.39 ms** and p99
**33.91 ms** against ceilings of 60 and 120 ms, and Flux's log carried fifty
`overlay shown` lines against one before the run.

**Those two numbers are not the release reading, and are not promoted.** They
were taken against the *debug* build (`FLUX_EXE` pointed at
`target/debug/flux.exe`) on a desk that was not quiet, and PA-28's budget is
written for the shipped binary on a fixed runner. What they establish is that the
chord now fires and that the measurement is possible, not what the shipped build
costs. **What closes it:** one run of `verify-release.ps1` against a release
build on a quiet desk, promoted under RL-1's rules.

**PA-32's twenty-run gate is still unverified**, and was never run rather than
run and failed. `verify-first-keystroke.ps1` had the same broken chord, so its
twenty runs would have asserted an empty field twenty times; it now sends the
working one, and it additionally needs a debug build with the WebView2
remote-debugging port open, which is a separate desk step. **What closes it:**
running that script for its twenty runs at the three delays.

### 6.5 PA-62: the binary is reproducible; the installer is not

**Fixed 2026-09-05 at `adebb59`: it was the codegen units.** The release default
is sixteen, and rustc splits this crate — 42k lines — across all of them and
codegens them in parallel, so the object files handed to the linker were not the
same twice. `flux-testwin`, 622 lines in the same package, fits in one unit,
which is why it was byte-identical on every pass and why the toolchain looked
capable of determinism: it was, on a small enough input. Two links that did not
clean the package were identical for the same reason — the object files survived,
and `/Brepro` already makes `link.exe` deterministic given identical inputs.

Measured with `scripts/repro-check.ps1`, which links as many times as asked
rather than twice, because two passes agreeing was the old gate's whole problem:

| Profile | Clean links | Distinct binaries | Bytes differing |
| --- | ---: | --- | --- |
| default (16 units) | 8 | 3, split 5/2/1 | 4,478 and 11,700, image size unchanged |
| `codegen-units = 1` | 8 | 1 | — |

`[profile.release]` carries `codegen-units = 1` and `incremental = false`, the
latter already implied by release and written down for the reason `debug = 0` is.
`-Clink-arg=/Brepro` lives in `src-tauri/.cargo/config.toml` and `debug = 0` in
the profile, so `cargo tauri build`, a developer's release build and CI all link
the same binary; the job sets no `RUSTFLAGS` and fails if it finds one, because
cargo replaces the configured flags with the environment variable rather than
merging them. Both builds are preceded by `cargo clean --release -p flux`, not
just the second, so the gate compares two links from one known state. The trade:
a clean link goes from about 95 s to about 210 s and the job's timeout from 60 to
90 minutes, while the binary shrinks by 1,809,920 B, which gives PA-30's
footprint row back more than the change costs. LTO was not enabled: one unit was
sufficient, and a second setting for no measured gain would make the next person
guess which one was load-bearing.

**Residual 1: the binary is reproducible without being path-independent.**
`--remap-path-prefix` is what would provide it, it cannot be written in
`.cargo/config.toml` (there is no `$PWD` there), and cargo's `trim-paths`, which
can, is unstable in the pinned 1.98 toolchain. Both builds run in the same
workspace and embed the same absolute path, so this does not affect the
comparison. **What closes it:** `trim-paths` stabilising.

**Residual 2: the MSI is reproducible in nothing.** Two `npm run tauri build`
runs were compared for the first time on 2026-09-05 and the two MSIs differ in
5,788,497 of their 6,283,264 bytes. That figure is an upper bound, not a clean
measurement, and the reason is recorded so nobody quotes it as one: the two
builds were one commit apart and `build.rs` embeds the short SHA, so part of the
difference is the payload legitimately differing. What the comparison does
establish does not depend on that. **WiX mints a fresh GUID per build**, visible
in the package as the component key `PathFile_Id<32 hex>` — `d90b8080…` on one
run and `750c3864…` on the other — which makes two MSIs of one commit differ by
construction. The cabinet adds no noise of its own: `flux-testwin.exe` and
`settings-index.json` are byte-identical inside both. **What closes it:** a
deterministic component-GUID scheme in the WiX template. This is the residual
PA-62 predicted would land with signing, now with a mechanism named rather than
as a forecast.

**Two artefacts are outside the gate** and stay recorded rather than quietly
dropped: there is no `flux-indexer.exe` in 0.2 and no MSI to double-build in CI,
so WiX's own determinism is untested and lands with signing. `flux-testwin.exe`
was compared and is not any more: it is never meant to be bundled, so gating its
bytes made the job slower without making a shipped file safer.

### 6.6 SI-84, SI-85: inside their budgets, and no reading is from a fixed runner

Both halves matter, and the second is the one to keep in mind. Readings of the
same harness, p99 in milliseconds over 500 epochs of the corpus SI-85 names:

| Reading | app | settings | snippets | windows | clips | actions | SI-85 total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| T15, developer machine A | 6.82 | 4.59 | 3.80 | — | — | — | **13.1** |
| T15 review, developer machine B | 19.54 | 10.50 | 6.68 | 5.61 | 17.36 | — | **43.51** |
| After the fix, machine B, loaded | 5.80 | 1.95 | 1.67 | 1.41 | 4.21 | — | **12.36** |
| After the fix, machine B, quiet | 0.91 | 0.58 | 0.43 | 0.52 | 1.82 | — | **3.03** |
| T15 review fixes, machine C, all seven sources | 0.87 | 0.47 | 0.40 | 0.36 | 1.49 | 0.07 | **3.37** |
| Budget | 4 | 4 | 2 | 4 | 6 | 2 | 16 |

The last row is the first to measure the pool the app actually registers; the
first four measured six sources, because the action source sat in
`defaultSources` and outside the benchmark's own pool. The benchmark's list of
kinds is now derived from the pool it runs, so a source added to one is asserted
by the other. The tool source is in every reading and left out for space; it has
never exceeded 0.02 ms.

**The recents ledger is the seventh in-process source and is still not in the
benchmark**: SI-89 commits no recents corpus, and a row measured over an empty
array would be a zero wearing a budget. It is marked `synchronous`, so it counts
towards SI-85's frame in the shipped app and is held to 4 ms rather than to the
file index's 25. **What closes it:** a committed recents corpus.

The first two rows are the same code disagreeing by three times, so neither is a
measurement in RL-1's sense. Both are kept because the disagreement is the
finding: **no fixed-runner reading of this harness exists yet**, and the fixed CI
runner remains the arbiter. A pure-CPU loop of 1.68 ms on machine B measures p99
4.45 ms and max 6.91 ms, a jitter floor of roughly +3 ms on any sample taken
while something else is running, so a 2 ms p99 for the snippet source is below
what a developer machine can resolve at all. A red `perf` job should be read
against the fixed runner rather than reproduced on a laptop.

### 6.7 The `#[ignore]`d live-desktop suite, run in full 2026-09-05

All 29 rows, one at a time, on a Windows 11 26200 desktop. **26 pass.** The
remaining 3 are manual checklist entries whose bodies are `panic!("run by
hand: …")`; they exist so `cargo test -- --ignored` lists the steps, not to be
run. They are `a_password_manager_copy_is_never_stored` (CL-5, needs four
password managers and a human), `three_copies_are_three_handler_entries` (CL-1,
needs Flux itself running with capture on) and `an_elevated_target_is_refused_by_name`
(FR-5, blocked by the secure-desktop UAC prompt in §1).

One row moved from `#[ignore]` to the `FLUX_INTEGRATION` gate so CI runs it:
`every_listed_window_is_well_formed_and_z_order_is_strict`, which opens a harness
window of its own first and is the only row asserting SI-94's strictly-increasing
`z_order` clause. With WS-57's hung-window row added the same week, the
`integration` job's floor is **15**: fifteen `#[test]` functions live inside a
`mod integration` block across `window_store.rs`, `window_focus.rs` and
`windows_list.rs`, and the floor stood at 14 while fifteen rows ran, so a row
could have been lost without the job noticing. The two cannot drift again:
`the_integration_floor_in_ci_matches_the_rows_that_exist` in `windows_list.rs`
counts those functions out of the three sources and asserts `ci.yml`'s
`expected=` equals the count.

**One open test-isolation defect.** The two keyhook desktop rows are
deterministic and fast on their own but interfere in one process: under
`--test-threads=1`, `the_hook_installs_and_comes_back_down` finds `KEY_HOOK`
still 0 after `start_hook_thread`, because the row before it left the hook-thread
statics saying a thread already exists. Recorded rather than fixed, because the
fix is in keyhook's start/stop lifecycle rather than in the tests. **What closes
it:** making `start_hook_thread`/`shutdown` idempotent across a process's
lifetime. The other ignored rows stay ignored for measured reasons: the `thumbs`
rows assert `wgc_supported()`, which a GPU-less runner does not satisfy;
`measures_what_a_five_second_drag_costs` is a property of the machine; and
`switches_to_a_real_notepad_window` would add a single-attempt timing gate on the
budget the integration row deliberately gates on a median of five.

### 6.8 SI-95: two sources are under the noise floor, and the regression half has no hosted baseline yet

Two things about the regression gate are true at once and neither is a defect;
both are here because a reader who assumes the gate covers everything would be
wrong about two sources and about the first hosted run.

**Two sources sit under the floor.** `regressions` in `src/lib/perf/report.ts`
only counts a rise where the baseline is above `REGRESSION_FLOOR_MS`, 0.25 ms,
because a busier runner reads 0.03 ms as 0.07 ms and the second reading is the
timer's grain rather than twice the work. In the committed report `action` reads
**0.069 ms** and `tool` reads **0.0097 ms**, so both are under it: a doubling in
either is invisible to the gate. Their ceilings still apply, at 2 ms and 4 ms,
which is between 29 and 400 times the measured value, so the practical position
is that these two rows are reported and not gated. Lowering the floor is not the
answer, because at these magnitudes it would fire on the machine rather than on
the code. **What closes it:** more samples per round, or a floor expressed as a
multiple of the timer's resolution rather than one number for every source.

**The regression half cannot fire on the first hosted run.** The comparison is
skipped entirely when the two reports name different runners, and the committed
`perf-report.json` is stamped `"runner": "local"` because it was taken on a
developer machine. So until a `perf:promote` from `windows-latest` establishes
the hosted baseline, every hosted run warns about the mismatch and compares
nothing. That is the design and it is the right one - a latency from one machine
is not a baseline for another - but it means SI-95's acceptance, a deliberate 2x
regression failing the pull request, is enforced by ceilings alone until the
second hosted run. **What closes it:** the first `perf` job to reach its promote
step on a hosted runner.

## 7. Closed in 0.2.0

These were open entries in earlier revisions of this file. They are named here so
a reader who remembers one finds out what happened to it, and they are not open.

- **FR-4, PA-38, PA-49, AU-5: no tray balloon.** `tauri-plugin-notification` is
  installed; a failure after the hide, a webview that keeps crashing, a hotkey
  pressed under an exclusive full-screen game and the audio cycle all raise a
  real Windows notification. It needed no capability entry, because every
  notification is raised in Rust and the webview is granted nothing (PA-54).
- **SI-17: no "edit in Flux Settings" on a snippet row.** `Shift+Enter` opens
  Settings → Snippets on that snippet, selected, scrolled to and focused.
- **KB-8: "search in a private window" is not bound.** It is bound: Flux reads
  the default browser out of its `UserChoice` ProgId and uses that family's
  private-window switch, and a browser with no switch still searches and says
  which window it got.
- **KB-8: "launch elevated" needs a Rust `runas` verb.** It has one.
- **The app index misses advertised shortcuts.** It now reads a shortcut's
  IDList through the shell and an MSI advertised shortcut through the installer,
  which recovered 35 of 171 shortcuts on the development machine. Most of the
  loss was IDList-only links rather than advertised ones. Three remain
  unresolved, namely File Explorer, Control Panel and Run, because they name virtual
  shell folders rather than files, and dropping those is still right.
- **A hung window can park a preview tile.** Each live capture tier carries a
  750 ms ceiling (`thumbs::TIER_BUDGET`); a wedged `PrintWindow` is left to
  finish on its own thread while the ladder moves on, and the miss is counted.
- **PA-30: the bundle-size gate has never run.** It is armed from this commit on,
  by a `bundle` job that builds the MSI and weighs it. Two separate things were
  wrong and the earlier version of this bullet claimed both were fixed when only
  one was. The first was the crate naming no `default-run`, so `tauri build`
  failed before the bundler started; that is fixed, and it is what let the two
  weigh-in steps produce numbers on a desk. The second was that no CI job ran
  `tauri build` at all, so both steps matched an empty glob and exited 0 on every
  hosted run this repository has had, and the bullet credited the `build` job
  with a measurement taken at a keyboard. The `bundle` job is the fix: it builds the
  bundle, both steps fail rather than skip when there is no MSI, and the `perf`
  job depends on it so PA-30's two fields reach the promoted report. **The
  numbers in §6.2 (6,283,264 B and 17,802,721 B) remain a desk measurement**;
  they will be a CI measurement the first time this job runs on `windows-latest`,
  and until then RL-1 says they are not the project's published numbers.
- **PA-62: `flux.exe` is not reliably reproducible.** Fixed by
  `codegen-units = 1`; the gate is a gate rather than a coin. Two residuals
  remain and are in §6.5.
- **One contrast corner is short of AA.** Closed by ST-13's dim floors: Glass
  stops at dim 0.60 and `minimal` at 0.80, and at those floors over a pure white
  wallpaper the tertiary text tier measures 5.08:1 and 4.72:1. The matrix is
  enumerated from `src/theme.css` and `src/lib/a11y/contrast.test.ts` fails the
  build on a cell below its bar, so this cannot come back without a test going
  red first.
- **AX-11: the 200 % text pass.** Run 2026-09-05 at 1366×768. The overlay
  passes on both layouts; Settings failed and is fixed, because the rail's last two
  entries sat below a page whose body does not scroll, reachable by Tab and by
  nothing a mouse could do.
- **AX-9: six controls under 24 px.** Fixed. Three that remain under 24 px are
  inline or visually-hidden targets WCAG 2.5.8 exempts, named with their reasons
  in `docs/a11y/target-sizes.md`. The automation, not the answer, is what stays
  open (§2).
- **SN-5: only the p99 clause was asserted.** The bench asserts both p99 and the
  0.2 ms ceiling, which is the half `LowLevelHooksTimeout` enforces by removing
  the hook silently.
- **SI-33: no dependency-graph assertion.** CI's "No private virtual-desktop
  interface (SI-33)" step searches source, manifest and lockfile, erases the
  permitted `IVirtualDesktopManager` and looks again, so
  `IVirtualDesktopManagerInternal` is caught by the pattern that permits its
  prefix; `MoveWindowToDesktop` and the wrapper crates are named too.
- **WS-57: `--hang-after` was deleted with no way back.** It is built back as a
  per-window flag: the window it names is created on its own thread and that
  thread stops pumping at the deadline, so the harness keeps taking commands.
  `--no-taskbar` and `list` stay deleted, because no row of the twelve needs
  them.
- **SI-90: the clipboard-mode golden row was an `it.todo`.** It is a live
  assertion driven through `buildClipResults` over `clips.json`. `ext:pdf
  invoice` is the single remaining pending row, named explicitly by an assertion
  so it cannot be swapped for another; it waits on SI-55, which is Horizon 2.
- **Three live-desktop rows failed the first time they were run.** One was a real
  defect and is SI-43 above; the other two were wrong tests
  (`switches_to_a_real_notepad_window` matched a stub process's pid, and
  `live_verbs_open_something` opened a temp file it never created). All three are
  fixed and re-run green.
