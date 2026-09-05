# Known issues, 0.2.0

Every deviation from `docs/superpowers/specs/production/` this build ships
with, and every residual the specification records rather than hides. Sourced
from the specs' implementation notes and `RECONCILIATION.md`. Each entry names
the requirement, the issue in one sentence, and the status or workaround in
one.

## Deviations from the specification

**FR-4, AU-5, PA-49 — no tray balloon.** Three requirements ask for a tray
balloon (a paste that failed after the overlay went down, the audio device a
cycle switched to, and the webview giving up after repeated crashes) and none
of them fires one. Instead the message goes into the tray icon's tooltip and is
emitted as a `flux://notice` event that the overlay's red strip shows on the
next showing: Tauri 2.11.5's `TrayIcon` exposes no notification API, and the
Win32 `Shell_NotifyIconW`/`NIF_INFO` route needs a `NOTIFYICONDATA` the
`tray-icon` crate keeps private, so a balloon would mean a second tray icon
flickering in and out on every message. Installing `tauri-plugin-notification`
is the recorded upgrade path and closes all three at once.

**PA-55 — an asset grant is never withdrawn.** Quick Look grants each previewed
file to the asset protocol at preview time, and the grant lasts until Flux
exits, because `tauri` 2.11.5's `forbid_file` is permanent and takes precedence
over any later `allow_file`, so using it as a revocation primitive made every
file un-previewable after the first hide. The residual is stated rather than
closed: grants are allow-only, uncapped, and the ledger is never cleared. It is
not the load-bearing control, because a renderer that can call `preview_file`
can re-obtain any grant regardless; the narrow static scope (the icon cache
only) is what keeps a never-previewed file unservable, and a preview → hide →
preview regression test guards it.

**PA-24 — the yellow capture border cannot be removed.** Windows.Graphics.Capture
draws a yellow border around a captured window unless the process has package
identity and the `graphicsCaptureWithoutBorder` capability, which direct MSI
distribution cannot obtain. Live window previews are therefore off by default
and Flux takes on-demand stills instead, with the border wording in the
Settings switch that turns them on.

**PA-12 — one installer, and no portable build.** The release produces an MSI
and nothing else: the NSIS target was removed in 0.2.0 because it is an
antivirus false-positive magnet and its per-user `%LocalAppData%\<product>`
default is the same folder as Flux's local data root, which would also break
the `uiAccess` install location Horizon 2 needs. A machine that had 0.1
still carries `flux.exe` and `uninstall.exe` at `%LocalAppData%\Flux\`, and
PR-2's data-root walk names both in `not_a_store` as pre-0.2 NSIS leftovers, so
such a machine passes the walk rather than failing it. Tolerating them is not
endorsing them: uninstall 0.1 before running the MSI, or the old per-user
install stays on disk beside the new per-machine one.

**PA-19 — two low-level hooks, not one.** The requirement sanctions one
`WH_KEYBOARD_LL` hook for snippet expansion; the build installs a second,
click-only `WH_MOUSE_LL` whose procedure sets one atomic and calls
`CallNextHookEx`, which is SN-6's mouse reset. It reads no coordinates, no
window and no button identity, it is installed and removed with the keyboard
hook by the same SN-8 gate, and both carry the `// av-exempt:` marker CI greps
for.

**SN-6 — the foreground reset is a poll, not a hook.** Resetting the trigger
buffer on a foreground change uses a `GetForegroundWindow` poll on the worker
rather than a third global hook (`SetWinEventHook`), because both produce the
reset and a third hook is a third thing to justify under PA-19 for no
behaviour the poll does not give.

**SN-5 §3.4 — a 4 ms fallback poll.** The hook worker normally waits on a
semaphore signalled by the hook procedure; if `CreateSemaphoreW` fails it falls
back to a 4 ms sleep loop, which costs latency and nothing else and sits inside
§3.4's budget. The semaphore wait itself also carries a 4 ms timeout, which is
a ceiling on how stale the foreground check and the watchdog clock may get, not
a poll.

**SN-8 — the expansion gate is the flag and a usable snippet.** The hook is
installed only when `snippets_expand_enabled` is on **and** at least one
enabled snippet carries a trigger. The second half is not in the requirement's
letter; it is there because a global keyboard hook that cannot possibly fire is
exactly what PA-19 asks Flux not to install.

**SN-9 — the named-fill prompt ships deliberately plain.** A snippet holding
`{name}` opens one labelled single-line field above the results, with `Enter`
for the next fill and `Esc` to cancel, and nothing else: no card, no styling of
its own beyond the overlay's text tokens. T11 owns the overlay's visual
language and will restyle it; that restyle has not landed. What the field must
not do before then is not exist, because without it the shipped overlay would
refuse every snippet with a named fill and refer the user to a Settings editor
that does not exist.

**SN-11 — an empty allow-list means nowhere.** With
`snippets_exclude_is_allowlist` on and no entries, nothing expands anywhere.
The other reading turns the strictest setting into the loosest one by deleting
a row, which is the wrong direction for a rule whose job is keeping snippets
out of password managers. A config that cannot be read is treated the same way.

**SN-12 — save-for-restore covers text only.** The long-body clipboard paste
strategy saves and restores `CF_UNICODETEXT` and no other clipboard class. A
clipboard holding something it cannot save reports so and the strategy
downgrades to typing, which touches no clipboard at all, so the user's
clipboard is never destroyed and only the fast path is given up.

**SN-3 — no `chrono`, no `uuid`.** `{date}` and `{time}` are a hand-written
`strftime` subset over `GetLocalTime`, and `{uuid}` is a v4 laid over `sha2`,
which was already in the tree for CL-13's dedupe key. An unrecognised directive
is left literal, the same rule as an unrecognised placeholder.

**SI-16 — the trigger collapse rides on `exact?`.** A trigger typed in full
reaches SI-70's single-result collapse through a row-declared `exact?: string[]`
rather than through the search fields; it cannot make a row score better,
only let an exact hit stand alone, and two rows claiming one string still do
not collapse.

**SI-17 — no "edit in Flux Settings" on a snippet row.** `Shift+Enter` on a
snippet row is absent rather than stubbed, and the trigger is shown in the row
subtitle after the body preview rather than in a monospace badge. An alternate
verb that does nothing is worse than none.

**QL-6, QL-7 — both preview budgets were raised to the measurement.** The
highlighter budget went from 120 KiB raw to 132 KiB (measured 128.5 KiB raw /
43.0 KiB gzipped) and the Markdown budget from 40 KiB gzipped to 47 KiB
(measured 45.6 KiB), because every route under the old numbers meant dropping
listed languages or dropping `linkify`/`markdown-it`. QL-7 was also corrected
to measure its own chunk rather than the highlighter's.

**PA-53 — the CSP admits the asset origin for frames and media.** `frame-src`
is `http://asset.localhost` rather than `'none'`, and a `media-src` was added,
so QL-5's PDF path and QL-4's video and audio can render at all. The
compensating control is that the PDF iframe carries `sandbox="allow-same-origin"`
and nothing else, and the host is one fixed local origin; removing the sandbox
attribute reverts the row to `'none'` and takes the PDF path with it.

**QT-2 — the night light fixtures are synthetic, so its acceptance is not
met.** `night_light_off_35.synthetic.bin` and `night_light_on_41.synthetic.bin`
are constructed to the layout `toggles::layout` declares, not captured from a
running machine, so they prove the unknown-layout path refuses rather than
guesses but cannot prove the layout constants are right. Genuine captures of
`HKCU\…\CloudStore\…bluelightreductionstate\Data` from two Windows builds are
outstanding, and until they exist night light and Focus Assist stay behind
`quick_toggles_experimental` (default off).

*Why it stays outstanding, stated rather than left as a to-do (T18).* The
obligation is two captures from two *different* Windows builds. A hosted runner
writes no night-light state, so there is nothing there to capture. The first of
the two captures can be taken on any developer machine and should be; the second
needs a machine on a different Windows release, which is why this stays open.
Nothing in the code can close this: it is an acquisition, and it closes when
somebody runs the capture on two machines. The build is safe without it by
construction, which is why this is a residual rather than a blocker: an
unrecognised layout is never written to at all, and every write is read back
and reverted on a mismatch.

**§3.4 — 2,000 snippets is pagination, not a limit.** The editor paginates at
2,000; the store's real ceiling is 01 §6.2's 5 MB, enforced in bytes at save
time, and a 2,001st snippet is saved normally. An oversized store is refused
with a typed error rather than trimmed, leaving what is on disk untouched.

**FR-2, KB-7, KB-9, KB-8, SI-38, PS-7 and the rest of `RECONCILIATION.md` §1.**
Forty-six cross-section contradictions were resolved in favour of the owning
section and the losing text was corrected in place rather than deleted. They
are not open issues; they are recorded there so a reader who remembers the old
wording finds out what happened to it.

**03 §9.2, PA-30 — WS-57's test harness is installed onto users' machines.**
`flux-testwin.exe` is in the MSI, as the component `flux_testwin`, and installs
into `%ProgramFiles%\Flux\` beside `flux.exe`. 03 §9.2 said it could not:
"`tauri.conf.json` declares no `externalBin`, so the MSI carries the main binary
and nothing else and the harness never reaches an installed machine". That
reasoning was wrong and could not be checked until 2026-09-05, when the first
MSI was built. `externalBin` governs sidecars and has no bearing on the crate's
own `[[bin]]` targets; Tauri's WiX template emits a component for every binary
in the manifest.

The consequences are a 290,816-byte window-creating binary on every installed
machine, which is 1.6 % of the installed footprint and a thing an antivirus
engine has an opinion about (PA-17), and a PA-30 step that was excluding those
bytes by name on the strength of the same wrong sentence. The step is fixed and
now weighs the MSI's file table. Keeping the harness out of the bundle needs it
moved to a separate crate, or behind a mechanism Tauri's bundler respects, which
is a manifest change and was out of scope for the run that found this. Until
then it ships.

## Residuals this build ships with

**RL-1, §8.2 — which performance budgets are measured, and where.** The harness
measures what a headless CI runner can, and no number that is not in
`perf-report.json` may be published anywhere (QA-3). What is measured where:

| Budget | Measured by | Where |
| --- | --- | --- |
| PA-27 keystroke to paint, p50 and p99 | `src/lib/perf/keystroke.bench.test.ts` | CI `perf` job, every pull request |
| SI-84 per-source p99 | `src/lib/perf/sources.bench.test.ts` | CI `perf` job |
| SI-85 synchronous total p99 | the same file | CI `perf` job |
| WS-20 window enumeration on 400 windows | `src-tauri/src/perf/bench.rs` | CI `perf` job |
| WS-59 switch chain, modelled waiting | the same file, as a model rather than a field | CI `perf` job |
| WS-59 switch against 450 ms, on a real desktop | `switch_focuses_a_harness_window_inside_the_budget` in `src-tauri/src/window_focus.rs`, best of three | CI `integration` job |
| WS-59 20-window layout restore under 2 s | not measured | `layouts.rs` is Horizon 2 |
| PA-29 cost of taking a memory reading | the same file | CI `perf` job |
| §8.2 overlay entrance, end to end | `src/lib/motion.test.ts` | CI `perf` job |
| PA-28 cold invoke, p50 and p99 | `scripts/verify-release.ps1` | release only, on a desk; 0 of 50 samples on 2026-09-05, see below |
| PA-29 idle working set, UI process tree | the same script | release only, on a desk |
| PA-31 process start to tray icon and hotkey | nothing; the field names the release script, which does not measure it | not measured |
| SI-50 helper working set and index size | the same script | there is no helper and no index in 0.2 |
| Installer size and installed footprint (PA-30) | the `build` job's two weigh-in steps | measured 2026-09-05, first MSI ever built |
| Peak working set over 24 h (§8.2 soak) | not measured | — |
| Idle CPU with hooks installed (§8.2, WS-59) | `scripts/verify-release.ps1`, as `idle_cpu_percent` | release only, on a quiet desk |
| Layout restore after a display change (WS-30) | not measured | — |

PA-28, PA-29 and PA-31 need a built, installed app and a desktop session, so a
GitHub runner cannot produce them: the `perf` job leaves those fields absent
rather than writing a zero, and the release script fills them. The gate is what
makes that mechanical rather than a promise. `scripts/perf-gate.mjs` is given
the harnesses a job actually ran (`--measured-by=vitest-bench,rust-bench` in the
`perf` job), takes every field those harnesses produce out of `PERF_FIELDS`, and
**fails on an absent one**; the Rust benchmark panics rather than passing when
`FLUX_BENCH_REQUIRED=1` and `FLUX_BENCH` is not set. A job that lost its
environment can no longer be green having measured nothing. SI-88's per-source
rows are owed on the same rule: a report whose `sources` array is empty, or
whose rows carry no samples, fails the gate rather than passing with every
SI-84 budget unmeasured.

**`perf-report.json` is committed; `docs/perf-report.md` is generated from it.**
It was the other way round, which is the wrong way round: the markdown is
derived, so a tracked rendering beside an untracked source was a set of numbers
nobody could review and a generator nobody could check for drift. Both are still
attached to the release (QA-2). Every field carries the runner, the commit and
the moment it was written, because the file has four authors that do not run
together and one top-level timestamp claimed every number in it was as new as
the newest. A report generated on a desk says `"runner": "local"` on its face,
and RL-1 already forbids publishing what a fixed runner did not measure.

The last three rows have no harness at all, and each is here for its own reason
rather than for one shared shrug:

- **Peak working set over 24 hours** needs a soak, which needs a machine left
  running with Flux on it for a day. Neither CI nor the release script has one.
- **Idle CPU with hooks installed** now has one, added 2026-09-05. The reason
  it did not was that 0.5 % of one core measured while anything else is running
  is a measurement of that other thing, so a developer machine's figure would be
  worse than the blank because it would be quoted. That is answered by where the
  number is written rather than by not taking it: `runner` names the machine on
  the report's face and RL-1 already forbids publishing what a fixed runner did
  not measure. The blank was being quoted too, as "no idle CPU problem" rather
  than as "nobody looked". It is sampled per second over sixty seconds across
  the whole `flux.exe` tree, inside the idle window PA-29 has already waited
  out, and the caveat travels with it in the report's `not_measured`.
- **Layout restore after a display change** needs monitors attached and detached
  under the running app, which is a physical act. `flux-testwin` can make
  windows; it cannot make screens.

**WS-59's switch number is a model, and is no longer written down as a
measurement.** The benchmark drives the chain against a fake desktop whose
`sleep_ms` advances a fake clock, so what is reported is the waiting the chain
*would* do: 120 ms, two verifying steps at three polls thirty milliseconds
apart. Before T15 the fake's clock stood still and the number was tens of
nanoseconds against a 450 ms ceiling, which no change could move.

At T15's review it was still wrong in a second way. Every run of the fake
produces the same 120 ms, so a `switch_chain_p99` field in `perf-report.json`
with 500 samples behind it claimed a spread that does not exist, and a 450 ms
budget over a 120 ms constant was a gate nothing could trip. The field is gone.
What replaces it is `switch_chain_modelled_ms`, asserted where it lives:
`the_switch_chain_bench_matches_its_two_constants` in `src-tauri/src/perf/
bench.rs` pins it to `VERIFY_POLLS` and `VERIFY_INTERVAL_MS`, so growing the
chain a step or lengthening a poll fails a test rather than moving a number
nobody reads. It is still not a switch: a real one is dominated by the target
process deciding to paint.

*T18: the real switch is now gated where a desktop exists.* The `integration`
job runs on an interactive desktop, so WS-59's 450 ms is asserted there, by
`switch_focuses_a_harness_window_inside_the_budget` in `window_focus.rs`,
against real switches to a `flux-testwin` window. It takes the best of three
attempts and prints all three: a shared runner can make one switch slow for
reasons that are not the chain, and a chain that really waits out its polls
waits them out every time. The modelled figure stays what it is, a model, and
stays out of the budget table.

**PA-29's reading has no ceiling, deliberately.** The cost of *taking* the
memory reading is measured on every `perf` run and gated by nothing. It used to
assert against 250 ms, and that number was invented at the keyboard: no clause
budgets it, and a ceiling nobody wrote down fails a release on a number the spec
never agreed to. It is reported instead — in `perf-report.json` and in the
Diagnostics panel — where a regression in it is visible. A ceiling belongs in
the spec first.

**SI-84, SI-85 — the sources are inside their budgets, and no reading of them
is from a fixed runner.** Both halves matter, and the second is the one to keep
in mind. Readings of the same harness, p99 in milliseconds over 500 epochs of
the corpus SI-85 names:

| Reading | app | settings | snippets | windows | clips | actions | SI-85 total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| T15, developer machine A | 6.82 | 4.59 | 3.80 | — | — | — | **13.1** |
| T15 review, developer machine B | 19.54 | 10.50 | 6.68 | 5.61 | 17.36 | — | **43.51** |
| After the fix, machine B, loaded | 5.80 | 1.95 | 1.67 | 1.41 | 4.21 | — | **12.36** |
| After the fix, machine B, quiet | 0.91 | 0.58 | 0.43 | 0.52 | 1.82 | — | **3.03** |
| T15 review fixes, machine C, all seven sources | 0.87 | 0.47 | 0.40 | 0.36 | 1.49 | 0.07 | **3.37** |
| Budget | 4 | 4 | 2 | 4 | 6 | 2 | 16 |

The last row is the first to measure the pool the app actually registers. The
first four measured six sources, because the action source sat in
`defaultSources` and outside the benchmark's own pool: SI-84 budgeted it at
2 ms and nothing had ever held it to that. The benchmark's list of kinds is now
derived from the pool it runs, so a source added to one is asserted by the
other. The tool source is in every reading and is left out of the table for
space; it has never exceeded 0.02 ms.

The recents ledger is the seventh in-process source and is still not in the
benchmark: SI-89 commits no recents corpus, and a row measured over an empty
array would be a zero wearing a budget. It is now marked `synchronous`, so it
counts towards SI-85's frame in the shipped app and is held to 4 ms rather than
to the file index's 25 (see `sourceBudgetMs`).

The first two rows are the same code and disagree by three times, so neither is
a measurement in RL-1's sense and the first one's "SI-85 is met at 13.1 ms" was
never safe to rely on. Both are kept rather than one being dropped, because the
disagreement is the finding: **no fixed-runner reading of this harness exists
yet**, and the fixed CI runner remains the arbiter.

The last two rows are after the fix the T15 ruling asked for. The pool used to
build a complete row for every corpus item — `toResult` with its verbs, its
closures, its `dirname` and its formatted tooltip — and only then ask whether
the item had matched, then score the surviving lead field a second time; at
5,000 apps that is 5,000 rows a keystroke to keep fifty. Sources now say what an
item matches on without building its row, a corpus is lower-cased and tokenised
once rather than once a keystroke, and a query that extends the previous one
re-scores only the previous keystroke's survivors.

The two post-fix rows are the same build minutes apart, and their spread is the
machine rather than the pool. Every source's per-query p50 on that corpus is
between 0.09 ms and 1.37 ms; a pure-CPU loop of 1.68 ms on the same box measures
p99 4.45 ms and max 6.91 ms, which is a jitter floor of roughly +3 ms on any
sample taken while something else is running. At that floor a 2 ms p99 for the
snippet source is below what a developer machine can resolve at all — which is
one more way of saying what the two disagreeing readings above already say. The
gate stays armed as SI-95 requires, and a red `perf` job should be read against
the fixed runner rather than reproduced on a laptop.

**PR-9 — there are no update checks to turn off.** 0.2 ships no updater, so
the requirement's acceptance is met by the absence rather than by a setting:
with the network blocked there is no error strip, no retry storm and no
startup delay, because nothing is asked for. Checking for a new version is
manual — open the releases page for the repository and compare it with
Settings → About → Version. Settings therefore carries no update section and
no update toggle; adding one before there is something to check would be a
control that does nothing. What it does carry is the sentence: the About card
says under the Version row that Flux 0.2 does not check for updates and how to
look, because "says how to check for updates manually" is a thing the product
has to say and not only a thing this file records. `docs/release/manual-matrix.md` records the
negative as a release step, and the updater's origin is already on PA-52's
allow-list (`netpolicy::UPDATER_ORIGIN`) so the network gate is ready for it.

**RL-1 — what a real release build measured, 2026-09-05.** The first end-to-end
exercise of the release path: the first MSI this project has produced, the two
PA-30 steps run against it, and `scripts/verify-release.ps1` driven against the
release binary. Machine `DESKTOP-FI74M0N`, Windows 11 26200, 12 cores, build
139b6b3, version 0.2.0. A desk, not a fixed runner, so by RL-1 none of these may
be published as the project's numbers; they are recorded here, and
`perf-report.json` was deliberately not promoted.

| Budget | Requirement | Ceiling | Measured | Verdict |
| --- | --- | ---: | ---: | --- |
| Installer size | PA-30 | 12 MB | 6,283,264 B (5.99 MB) | inside, 50 % of ceiling |
| Installed footprint | PA-30 | 40 MB | 17,802,721 B (16.98 MB) | inside, 42 % of ceiling |
| Idle working set, UI tree | PA-29 | 150 MB p99, hard fail 200 MB | 838,393,856 B (799.6 MB) over 16 processes — superseded, see the addendum below | withdrawn: wrong unit, unknown profile |
| Idle CPU, hooks installed | WS-59 | 0.5 % of one core | 0.4749 % over 60 one-second samples | inside, 95 % of budget |
| Cold invoke p50 / p99 | PA-28 | 60 / 120 ms | not measured, 0 of 50 invocations | unmeasured |
| Process start to tray icon | PA-31 | 2 s | not measured, no harness exists | unmeasured |
| MSI reproducibility | PA-62 | byte-identical | fresh WiX GUID per build; two MSIs differ in 5,788,497 of 6,283,264 B, one commit apart | breach, by construction |
| `flux.exe` reproducibility | PA-62 | byte-identical | 1 binary from 8 clean links, `codegen-units = 1` | met |

Four of these need their reading explained rather than just quoted.

**PA-29 is the serious one, and it is a release blocker under 8.2.** 799.6 MB is
not a marginal overshoot of a 150 MB budget, it is four times the 200 MB hard
fail, and it was confirmed by a second reading taken independently of the script
(789 MB, the drift being ten minutes of clock between them). The tree is one
`flux.exe` at 152 MB and **fifteen** `msedgewebview2.exe` children, the largest
147 MB and the rest between 3 and 56 MB. PA-29 says widget windows count, and
the machine had a widget layout persisted from earlier sessions, so the number
is profile-dependent and a clean profile will read lower; how much lower is not
known and guessing is not allowed to stand in for measuring. What the reading
does establish is that the per-widget webview cost is real and unbudgeted, and
that no reading of this budget had ever been taken on a release build before
today. It needs a clean-profile measurement and a decision about widget webview
count before 0.2 can claim this row.

**RL-1 addendum — PA-29 measured per configuration, 2026-09-04.** The
clean-profile measurement the row above asked for, on the same desk
(`DESKTOP-FI74M0N`, Windows 11 26200, 12 cores), against a release build of
`feat/production-h1` at `adebb59`. Three configurations, each launched into a
profile pinned by the harness rather than whatever the desk had persisted, each
sampled 45 s after launch with the overlay never shown. Two figures per
configuration, because the requirement names two different things: private
commit (`PrivateUsage`, which its acceptance names, and which the first reading
quoted) and resident private bytes (`WorkingSetPrivate`, which its prose and its
budget table — "idle resident memory" — are written in).

| Scenario | Windows | Processes | Resident (before → after) | Commit (before → after) |
| --- | ---: | ---: | ---: | ---: |
| (a) clean profile, widget layer off | 1 | 7 | 106.5 MB → 106.5 MB | 217.5 MB → 217.5 MB |
| (b) shipped defaults, clock + system | 3 | 9 | **137.4 MB → 137.4 MB** | 269.8 MB → 269.8 MB |
| (c) all nine cards on | 10 | 16 | 240.1 MB → 240.1 MB | 500.9 MB → 500.9 MB |

**The numbers do not move, and that is the finding.** Nothing in this task
changed the app's memory; what changed is that the budget is now measured
against a known configuration, in the unit the budget is written in, and gated.
Both halves of the original reading were wrong in the same direction. The 799.6
MB was private commit, not resident, on a desk whose profile had every card
switched on: scenario (c)'s commit figure, 500.9 MB here, plus a shown overlay
and ten minutes of use. Against the ceiling the budget actually states, the
shipped default configuration reads **137.4 MB of 150 MB** and is inside it. A
second reading through the release script's own new step, taken separately, came
back at 134.7 MB over the same nine processes.

**Where the memory is, per process, in scenario (b).** GPU process 18.1 MB
resident against 104.1 MB committed; `flux.exe` itself 45.7 MB resident (not the
152 MB the first reading attributed to it — that was a WebView2 child); the
WebView2 browser process 30.1 MB; three renderers at 14.2, 11.4 and 11.4 MB; two
utility processes at 7.6 and 3.4 MB; crashpad 2.1 MB. The GPU process is the
whole of the gap between the two units, and it is why quoting commit against
this ceiling reads as a fourfold breach when the machine is holding a fifth of
that in RAM.

**The widget layer costs one WebView2 renderer per card**, about 11.4 MB
resident and 21 MB committed each, plus roughly 1 MB in the host. That is the
whole per-card cost and it is linear: seven extra cards take scenario (b) to
scenario (c), 137.4 MB to 240.1 MB. Nine cards on is over the 200 MB hard fail
by **40.1 MB** and over the 150 MB ceiling by 90.1 MB, and this task does not
fix that; see the PA-29 note in spec 01 for what would and why it was not done.

**Browser arguments are not a lever, measured rather than assumed.** Seven
`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` sets were run against the same builds:
`--renderer-process-limit=1`, `--process-per-site`,
`--disable-features=SpareRendererForSitePerProcess,ProcessPerSiteUpToMainFrameThreshold`,
`--disable-gpu`, `--disable-gpu-compositing --disable-software-rasterizer`,
`--use-angle=swiftshader --disable-gpu-program-cache
--disable-accelerated-2d-canvas`, and `--enable-low-end-device-mode
--js-flags=--max-old-space-size=48`. The arguments demonstrably reach the
browser process — a marker switch was found on its command line — and **not one
of them changed the process count or moved the total by more than measurement
noise**. WebView2 gives every `ICoreWebView2Controller` its own renderer and
does not honour the switches that would merge them. So no browser-argument
change was landed: a flag that does nothing is worse than no flag, because the
next reader believes it.

**The idle CPU figure is inside its budget by five per cent of it**, which is
close enough that the caveat matters more than the number. It is the whole
`flux.exe` tree's share of one core over sixty one-second samples on a desk that
was not otherwise quiet: another agent's work and this session's own tooling
were running. That biases the reading upward, so 0.4749 % is an upper bound
rather than a best case, and the row is a pass with a wide error bar rather than
comfortable headroom.

**PA-28 measured nothing, and the reason is a harness defect rather than a slow
app.** All fifty scripted invocations timed out at three seconds with the
overlay never becoming visible, as did the script's own single Ctrl+Space step
before them. Flux was running and healthy throughout: its log shows the shortcut
registered (via the 1.5 s fallback, the app index still building) and its
desktop widget was rendering on screen in the captured screenshots. So the
global hotkey is registered and `[System.Windows.Forms.SendKeys]::SendWait('^ ')`
does not fire it on this machine. Every script in `scripts/` that needs the
chord uses that same call, including `verify-first-keystroke.ps1`, which means
PA-32's twenty-run acceptance is likely to be affected the same way. Whether
the cause is SendKeys' injection method or something the hotkey path filters is
not established. Until it is, **PA-28 has never been measured on any build**,
and the script now records that rather than writing a zero.

**PA-31's field claims a harness it does not have.** `process_start_ms` is
declared in `PERF_FIELDS` as `measuredBy: "verify-release"` with the note "needs
a cold start; scripts/verify-release.ps1 measures it". The script does not
measure it and never has. `perf-gate.mjs` therefore owes the field whenever the
release harness is named, and cannot be satisfied.

**`perf-gate.mjs --measured-by=verify-release` cannot pass in 0.2, for a second
reason as well.** `helper_working_set_bytes` and `index_size_bytes` are attributed
to the same harness, and 0.2 ships neither a helper nor a file index, so the
gate owes two fields nothing in this horizon can produce. Their `absent` strings
already say "no helper" and "no file index"; the gate does not read them. The
run reported: one budget breach (PA-29), and five fields owed of which two are
structurally unobtainable and one has no harness. The gate exits 1, correctly,
but the release harness's invocation is not usable as a pass/fail signal until
a field can say "no build in this horizon produces me" and be excused.

**PA-62 — `flux.exe` is reproducible; it was the codegen units.** *Closed
2026-09-05 at adebb59. The open entry it replaces is kept below, because the
measurement in it is what made the cause findable.*

The release default is sixteen codegen units. rustc splits this crate — 42k
lines — across all of them and codegens them in parallel, and the object files
it hands the linker were not the same twice. Everything the open entry had
eliminated stays eliminated; what it had not looked at was the compiler's own
output, because `flux-testwin.exe` being identical every time reads as "the
toolchain is deterministic" and is really "the toolchain is deterministic on 622
lines, which fit in one unit".

Two links that did not clean the package were always identical for the same
reason: the object files survived and only `link.exe` ran again, which `/Brepro`
already makes deterministic given identical inputs. The inputs varied, not the
link.

Measured with `scripts/repro-check.ps1`, which links as many times as asked
rather than twice, because two passes agreeing was the old gate's whole problem:

| profile | clean links | distinct binaries | bytes differing |
| --- | --- | --- | --- |
| default (16 units) | 8 | 3, split 5/2/1 | 4,478 and 11,700, image size unchanged |
| `codegen-units = 1` | 8 | 1 | — |

`[profile.release]` now carries `codegen-units = 1` and `incremental = false`,
the latter already implied by release and written down for the reason `debug = 0`
is. The frontend was re-checked in passing and is not implicated: two `npm run
build` runs produce a byte-identical `dist/` tree of 22 files.

The trade is recorded rather than buried. A steady-state clean link goes from
about 95s to about 210s, and the CI job's timeout went from 60 minutes to 90 for
it. The binary shrinks by 1,809,920 B, from 17,201,152 to 15,391,232, which
gives PA-30's footprint row back more than the change costs anywhere else. LTO
was tried by neither `fat` nor `thin`: one unit was sufficient, and enabling a
second setting for no measured gain would have cost more build time and made the
next person guess which one was load-bearing.

**Two residuals are unchanged.** The binary is reproducible without being
path-independent: `--remap-path-prefix` is what would provide that, it cannot be
written in `.cargo/config.toml` (there is no `$PWD` there), and `trim-paths`,
which can, is still unstable in the pinned 1.98 cargo. Both builds run in the
same workspace and embed the same absolute path, so this does not affect the
comparison; it comes back when `trim-paths` stabilises. And the MSI is still
reproducible in nothing, for the reason the entry below it gives.

---

**PA-62 — `flux.exe` is not reliably reproducible, and the gate passes by luck
when it passes.** *Closed by the entry above; kept for its measurement.*
Measured on `DESKTOP-FI74M0N` on 2026-09-05 at 139b6b3, on the
pinned 1.98 toolchain: five clean links of one commit produced **three distinct
binaries**, three sharing one hash and one each of two others. Every pass ran
`cargo clean --release -p flux` then `cargo build --release --locked --bin
flux`, with no `RUSTFLAGS`, which is exactly what the job runs.

Four candidate causes were eliminated by measurement rather than by argument.
It is not the embedded build SHA: every pass was at one commit, and a pass at a
*different* commit differs in exactly the 78 bytes that SHA and the PE content
hash account for. It is not `build.rs`: every file in `OUT_DIR`, including the
tauri codegen, the capability manifests, `resource.rc` and the `resource.lib`
that `rc.exe` and `lib.exe` produce, is byte-identical across passes that differ.
It is not the frontend bundle, which is byte-identical. It is not `/Brepro`
failing: the four bytes that move in the PE header are the content hash
following the content, and two links that do **not** clean the package are
reliably identical.

What moves is the placement of a data object: the differing bytes are
RIP-relative displacements shifted by eight, roughly ten thousand of them, with
the image size unchanged. `flux-testwin.exe`, linked from the same crate on the
same passes, is byte-identical every time, so the toolchain can be deterministic
and something specific to this binary's inputs is not.

**PA-62's acceptance is therefore not met**, and a green `reproducible` run is
not evidence that the build is reproducible. The job is deliberately left in
place: a flaky gate that sometimes catches a real regression is worth more than
a deleted one, and it is the thing that will confirm a fix. The root cause is
open. *(It was the codegen units, and leaving the gate in place is what
confirmed the fix. See the entry above.)*

**PA-62 — the gate covers the binary, not the installer, and the MSI is
reproducible in nothing.** Two `npm run tauri build` runs were compared for the
first time on 2026-09-05, and the two MSIs differ in 5,788,497 of their 6,283,264
bytes.

That figure is an upper bound rather than a clean measurement, and the reason is
recorded so nobody quotes it as one: the two builds were one commit apart, and
`build.rs` embeds the short commit SHA, so part of the difference is the payload
legitimately differing. What the comparison does establish does not depend on
that. **WiX mints a fresh GUID per build**, visible in the package as the
component key `PathFile_Id<32 hex>`, which was `d90b8080b1645d28f5df37f425f3780`
on one run and `750c386425044f5a5415bea6ecb4ccf` on the other. That alone makes
two MSIs of one commit differ by construction. And the payload is a compressed
cabinet whose largest member is the `flux.exe` above, which is itself
unreproducible at a *fixed* commit, so the installer inherits that instability
and re-compresses it wholesale.

The cabinet is not adding noise of its own: `flux-testwin.exe` and
`settings-index.json` are byte-identical inside both MSIs. So the MSI is
unreproducible for exactly two reasons, the GUID and the binary, and fixing the
binary would leave the GUID. This is the residual PA-62 predicted would land
with signing, now with a mechanism named rather than as a forecast.

CI's `reproducible` job builds `flux.exe` twice from the same commit and
compares SHA-256. It used to export `SOURCE_DATE_EPOCH` as well; nothing in
the toolchain reads it, and an export that looks like the reason two builds
match is an invitation to delete the setting that is. `flux-testwin.exe` was compared
too and is not any more: WS-57's harness is never bundled, so its bytes are
not an artefact anyone receives, and gating them made the job slower without
making a shipped file safer. Two of PA-62's three artefacts are outside the
gate for a harder reason: there is no `flux-indexer.exe` in 0.2 (the helper is
Horizon 2), and there is no MSI to double-build for the same reason, so the
WiX output's own determinism is untested and lands with signing.

Two settings are required and were found by measuring, and both now live with
the build rather than with the job, so that `cargo tauri build` links the
binary the gate hashes: `-Clink-arg=/Brepro` in `src-tauri/.cargo/config.toml`,
because the MSVC linker otherwise writes a wall-clock timestamp into the PE
header, and `debug = 0` in `[profile.release]`, because the PDB signature is a
fresh GUID per link. The release profile carried no debug info anyway, so the
second is belt and braces. The job's old `--remap-path-prefix=$PWD=/flux` is
gone with them: a `RUSTFLAGS` in the environment *replaces* the configured
flags rather than adding to them, so keeping it would have dropped `/Brepro`
from the very build being compared. It made no difference to the comparison —
both builds run in the same workspace and embed the same absolute path — and
cargo's own `trim-paths`, which would put it back without an environment
variable, is unstable in the pinned 1.98 toolchain. So the binary is
reproducible and not yet path-independent, and that is the residual.

Both builds are now preceded by `cargo clean --release -p flux`, not just the
second. `actions/checkout` gives a fresh tree, but a cached or restored
`target/` would let the first build be a copy of an earlier link that no step
in the job produced, and the gate would then be comparing one build against a
stranger with nowhere to attribute a difference. Two links from the same known
state is the whole test.

**The crate's publisher metadata is incomplete.** `src-tauri/Cargo.toml`
carries `name`, `version`, `description` and `authors`, and no `repository`,
`homepage` or `license`. `description` is the one a Windows installer and a
crate listing both show, and it is there. The other two are URLs, and there is
no canonical URL for this project anywhere in the repository: no `repository`
field in `package.json`, no project link in `README.md`, and the only
`github.com` strings in the tree belong to dependencies and to clipboard test
fixtures. Writing one here would be inventing it. They land when the project
has a published home, alongside PA-62's signing and packaging residuals.

**PA-48 — a crash file from a shipped build carries addresses, not names.**
The panic hook captures a backtrace with `Backtrace::force_capture` and writes
it into `crash-<ms>.json`, and PA-48's acceptance asks for a *resolvable*
backtrace. It is resolvable in a debug build, which is where
`a_worker_panic_is_captured_and_the_process_survives` asserts it. It is not in
the binary a user runs: `debug = 0` in `[profile.release]` is what PA-62's
reproducibility gate needs — the PDB signature is a fresh GUID per link, so
debug info makes two builds of one commit differ — and without it there is no
PDB for the frames to be resolved against. The shipped crash file therefore
names the module and the offset in it and stops there.

The two requirements pull against each other and the profile is not being
changed to settle it: reproducible bytes are checkable by anyone who receives
them, and symbols are recoverable afterwards from a PDB kept beside the
release. What is missing is that keeping one is not yet a step anywhere, which
is why this is written down rather than quietly relied on. It lands with
signing, when there is a release process to hang it on: build once, archive
`flux.pdb` with the same hash the gate printed, and a crash file's addresses
become names again. Until then a crash report from a user is a module and an
offset, and a developer reproducing the panic locally is what turns it into a
line.

**WS-58 — the integration rows run on GitHub-hosted runners, for now.** The
`integration` job needs an interactive desktop and runs on `windows-latest`,
which provides one; the existing `#[ignore]`d live-desktop tests are the
evidence. If it turns out to be flaky there, the recorded fallback is
`runs-on: [self-hosted, windows, interactive]` rather than deleting rows, and
the rows themselves are gated on `FLUX_INTEGRATION=1` so they never run by
accident in the ordinary test job.

*Observed 2026-09-05: the switching rows are flaky on a desktop somebody is
using.* Run as a suite on an interactive session with real windows open, one of
the two rows that takes the foreground fails per run and it is not always the
same one: `switch_focuses_a_harness_window_inside_the_budget` on one run,
`switching_a_minimized_window_restores_it` on the next. Both fail on the
`SwitchOutcome::Focused` assertion rather than on a budget: when the switch does
land it is measured at 32 ms against WS-59's 450 ms, so this is
`SetForegroundWindow` being refused, not a slow chain. Run on its own each row
passes repeatedly (4 of 4). This was checked against the unmodified tree before
any of this session's changes and reproduces there, so it is a property of the
rows and the desktop rather than a regression. It is recorded rather than fixed
because the fix is the foreground-lock handling itself; on a hosted runner,
where nothing else is competing for the foreground, the job has not shown it.

**WS-58 — six of its twelve rows have nothing to test yet.** Place, min-size
window, hung window, monitor move, layout round-trip and layout with a gone
window all exercise `placement.rs` and `layouts.rs`, which are Horizon 2. The
harness already carries the flags they need (`--min-size`, `--at`, and the
`move` command), so those rows are a test to write and not a harness to build.

That claim is now checked rather than asserted. A flag no row drives is a flag
nobody has ever run, and two of these did not work: `--min-size` recorded the
minimum *after* `CreateWindowExW` had already asked the window for it, so the
window came up at whatever size it was given. So every remaining flag and
command has an integration row of its own about the harness — separate from
the deferred product row, and enough to say the harness half is ready. The
three that had neither a row nor a caller, `--hang-after`, `--no-taskbar` and
`list`, are deleted; `--hang-after` in particular was the only reason the
message pump could be stopped deliberately, and a hung window is WS-58's own
deferred row rather than a harness feature waiting for one.

**The `#[ignore]`d live-desktop suite was run in full on 2026-09-05.** All 29
rows, one at a time, on a Windows 11 build 26200 desktop. **26 pass**; the
remaining 3 are the manual checklist entries below, which cannot pass because
their bodies are `panic!("run by hand: …")`. They exist so `cargo test --
--ignored` lists the steps, not to be run.

Three rows failed on the first pass and all three are now fixed and re-run
green. One was a real defect and has its own note in section 02 under SI-43:
`control.exe` exits 1 on this build whether or not the applet opened, so
Flux would have retired all forty Control Panel rows the first time each was
used. The other two were wrong tests. `switches_to_a_real_notepad_window`
matched the window against the pid it spawned, but Windows 11's
`System32\notepad.exe` is a stub that hands off to the packaged Notepad and
exits, so the window belongs to a different process (measured: stub 19668,
window 32128) and nothing ever matched. `live_verbs_open_something` opened a
temp file it never created, and `open_with_owned` checks for the file first, so
it failed with "is no longer there" every time.

Four rows were also changed because of what running them showed, none of it a
product defect. `expands_into_notepad` types through `SendInput`, which goes to
whatever holds the foreground, and asserted only that Windows accepted the
events, so run with anything else focused it typed "flux snippet test" into
the tester's own window and still passed; it now refuses unless Notepad really
is in front. `every_cpl_file_entry_launches_on_this_machine` and
`live_verbs_open_something` left their windows on the desktop; both now close
what they opened, through a shared `live_windows` helper in
`window_store::tests`. And SN-5's hook bench reported its numbers through
`tracing::warn!`, which a test binary has no subscriber for, so the figures the
bench exists to produce went nowhere; it prints them now
(median 0.0001 ms, p99 0.0001 ms, max 0.6622 ms over 100,000 events, against
the 0.05 ms p99 budget).

The three that cannot be run, and why: `a_password_manager_copy_is_never_stored`
(CL-5) needs Bitwarden, 1Password, KeePassXC and Edge's password manager
installed and a human copying a password out of each;
`three_copies_are_three_handler_entries` (CL-1) needs Flux itself running with
capture on, which this run deliberately did not do, because a concurrent release
build owns launching it; and `an_elevated_target_is_refused_by_name` (FR-5) needs an
elevated window, blocked by the secure-desktop UAC prompt recorded below.

**One row moved from `#[ignore]` to the `FLUX_INTEGRATION` gate**, so CI runs it
rather than waiting for someone to remember it: `lists_the_real_desktop` is now
`windows_list::tests::integration::every_listed_window_is_well_formed_and_z_order_is_strict`.
It opens a harness window of its own first, which is what makes it safe to run
unattended, because its old "some window should be open while testing" was an
assumption about the machine. It is also the only row asserting SI-94's
strictly-increasing `z_order` clause, which no existing integration row covered.
The `integration` job's floor moves 13 → 14 to match.

The other candidates were left `#[ignore]`d, each for a measured reason. The two
keyhook desktop rows are deterministic and fast on their own but **interfere in
one process**: run together under `--test-threads=1`,
`the_hook_installs_and_comes_back_down` finds `KEY_HOOK` still 0 after
`start_hook_thread`, because the row before it left the hook-thread statics
saying a thread already exists. That is a real test-isolation defect and it is
recorded here rather than fixed, because the fix is in keyhook's start/stop
lifecycle rather than in the tests. `switches_to_a_real_notepad_window` would
add a *single-attempt* timing gate on the same budget that
`switch_focuses_a_harness_window_inside_the_budget` deliberately gates on a
median of five, and duplicates it. The `thumbs` rows assert `wgc_supported()`,
which a runner with no GPU does not satisfy. `measures_what_a_five_second_drag_costs`
is a measurement whose numbers are a property of the machine, which is the
reason it was ignored in the first place.

**SI-94 — the elevated case cannot be produced by the harness.** `restricted`
comes from `OpenProcess` being refused, and an unelevated harness cannot be
refused by itself, so `--elevated-fake` says so on stdout rather than
pretending. The integration row asserts SI-34's invariant over whatever
elevated windows the machine happens to have and reports a skip with that
reason when there are none; the deliberate case is row 1 of WS-60's manual
matrix.

The row is `windows_list`'s
`an_elevated_window_is_kept_and_marked_rather_than_dropped`, and on a
GitHub-hosted runner it is **permanently** vacuous: nothing on that machine
runs elevated, so the row passes without asserting anything, every time. It
is named here rather than left as a green tick, and CI's `integration` job
greps its stdout for the skip line and raises a `::warning::` annotation
carrying this same reason. Closing it needs an elevated window on the runner,
which means the self-hosted fallback above; until then the manual matrix row
is the evidence.

*Row 1 attempted 2026-09-05 and still blocked.* Task Manager started from an
unelevated shell runs at medium integrity, so Flux read its path and correctly
reported `restricted: false`, and nothing else on that desktop was elevated
either. Producing the case needs a UAC consent on the secure desktop, which is
the same blocker the FR-5 entry below records. Every other runnable row of
WS-60's matrix was executed that day and the results are in its own
`2026-09-05` column, with the evidence in
`docs/release/verification-2026-09-05.md`.

**Elevated windows cannot be switched to.** They are enumerated, ranked and
badged `Elevated`, and the switch attempts the first four steps of the chain
and then returns `Refused { Elevated }` with a named message. UIPI is the
reason, and the fix is the signed `uiAccess` build installed to
`%ProgramFiles%` (PA-13, PA-15), which is Horizon 2 / v0.3.

**Snippets cannot be typed into an elevated window either.** FR-5 detects the
integrity-level mismatch first and says "Windows blocks Flux from typing into
&lt;exe&gt; because it runs as administrator" rather than returning a generic
`SendInput` error. Same fix, same horizon.

FR-5's acceptance asks for a manual check as well as the unit test, and that
half stays manual because it needs a real elevated window: run Task Manager as
administrator and focus it, summon Flux, type `//`, press Enter on any clip,
and read the strip. It is `paste.rs`'s `an_elevated_target_is_refused_by_name`,
an `#[ignore]` test that carries those steps, so `cargo test -- --ignored`
lists it rather than it living only here.

*Attempted 2026-09-05 on a Windows 11 26200 desktop; still open, for two
reasons.* The first is the test itself: its body is `panic!("run by hand: …")`,
so it carries the steps and asserts nothing. Running it can only fail, and
producing an elevated window would not change that: it is a checklist entry
that `--ignored` lists, not a check. The second is the blocker that stops the
elevated half being produced at all on this machine, which applies equally to
SI-94's row above: `EnableLUA=1` with `ConsentPromptBehaviorAdmin=5` and
**`PromptOnSecureDesktop=1`**, so every elevation asks for consent on the
secure desktop. No automation can answer that prompt, because the secure desktop
is precisely the surface `SendInput` and UI Automation cannot reach, and turning
UAC off to get around it is a change to the machine's security settings that no
test run should make. Closing this needs a human at the keyboard, or a runner
whose UAC policy is set for it; the manual matrix row stays the evidence.

**The tray icon does not flash when a showing is held back.** PA-38 asks for
one, and this is the same ceiling AU-5 and PA-49 already record: neither
Tauri's `TrayIcon` nor the `tray-icon` crate under it exposes a flash or a
balloon. The message goes to the two surfaces that exist instead: the tray
tooltip now, and the red strip on the next showing that succeeds. The rest of
PA-38 ships, including the "Show over full-screen games" setting on
Settings → General, and the guard exempts an explicit Settings request so that
setting stays reachable from the tray while a game is running (PA-39).

**There is no Flux file index.** File search uses the Windows Search index and
the recent-files list. Settings → Search → Index health says so in as many
words: the MFT-reading index needs the elevated helper and is not in this
build. Helper tiers, the helper's log path and the machine index row are
present in the code and the data inventory as the commitment they are, named
for Horizon 2, and nothing in 0.2 depends on them.

**Six inventory rows describe stores this build does not write.** Layout
profiles, Quick Look previews, the Windows Search fallback cache, semantic
vectors, the machine file index and the helper's logs stay in the
specification's table as commitments; the shipped Privacy page carries a row
the moment the store exists and not before, because a row measuring a path
nothing writes to reports zero for ever and reads as a broken measurement.

**PR-2's real-root walk is vacuous on a clean machine.** A data root that does
not exist is not a failure, so on fresh CI the walk finds nothing. The opposite
direction is a second test over a fixture, which asserts the walk can still
find an unclaimed store.

**~~One contrast corner is short of AA.~~ Closed by ST-13's dim floors.** Glass
now stops at dim 0.60 and `minimal` at 0.80, and at those floors over a pure
white wallpaper the tertiary text tier measures 5.08:1 and 4.72:1 — AA with
room. The whole matrix is enumerated from `src/theme.css` by
`src/lib/a11y/contrastMatrix.ts` and recorded in `docs/a11y/contrast-matrix.md`;
`src/lib/a11y/contrast.test.ts` fails the build on a cell below its bar, so this
entry cannot come back without a test going red first.

**A hung window can park a preview tile.** Captures run a few at a time and the
capture call has no deadline, so a process that has stopped answering leaves
its worker waiting and a tile or two stays on its placeholder for the rest of
the showing. Racing each capture against a timeout is the fix.

**Protected content captures as a flat frame.** DRM content and some
exclusive-fullscreen games hand back a blank frame; Flux discards a capture
that comes back one flat colour and falls back to the app's icon and title
rather than showing a black rectangle. Minimized windows are never captured and
are badged `Minimized`.

**Advertised shortcuts are missed.** The Start Menu half of the app index reads
`.lnk` files itself, and a shortcut carrying its target only as a shell item
list rather than a path resolves to nothing and is skipped. MSI advertised
shortcuts are the usual case. Walking the ItemIDList is the fix; packaged and
Store apps come from `shell:AppsFolder` and are unaffected.

**A window can be labelled with the wrong app.** Found while running WS-60's
row 14 on 2026-09-05: a File Explorer window's row read `This PC - File
Explorer, window, Windows Software Development Kit · Minimized · 2 windows`.
The window's app name is resolved by matching the owning executable against
the app index, and the Windows SDK ships Start Menu shortcuts that point at
`explorer.exe`, so the match lands on the SDK rather than on Explorer. Repro:
install the Windows SDK, open File Explorer, open Flux, type `explorer`. The
window is still listed, ranked and switchable; only the app name beside it is
wrong. A shortcut whose target is a shell folder should not claim the
executable that opens it.

**Hotkey contention is visible, not solved.** Whoever registers a combination
first wins, so a default another process already holds simply does not fire.
Settings says so under the row rather than leaving the field looking healthy,
rebinding takes effect with no restart, and the tray icon is always a way in.

**KB-8's "search in a private window" is not bound.** Every other cell of the
Enter matrix is implemented; the web row's `Shift+Enter` is not, because opening
a private window means naming the user's browser and its own flag for one, and
Flux has no command that can. The cell is absent rather than wired to something
that would open an ordinary window, and `lib/keys.json` says so too — the help
page and the bindings agree that this one does nothing (KB-12).

**AX-9's 24 px target-size sweep cannot run in CI, and has now been run by
hand.** The automated sweep asserts the half that a headless DOM can answer,
that every element with a click handler is focusable or names its keyboard
equivalent (`lib/a11y/sweep.ts`), and jsdom has no layout, so every box
measures zero. The measurement half was run against the running app on
**2026-09-05** over the DevTools protocol, across the overlay, the seven
onboarding steps and all ten Settings pages: 475 interactive boxes, nine
distinct controls under 24 px. Six were real and are fixed; three are inline
or visually-hidden targets that WCAG 2.5.8 exempts, and they are named with
their reasons in `docs/a11y/target-sizes.md`. What stays open is the
automation, not the answer: a regression is caught by re-running that sweep,
which `docs/release/verification-2026-09-05.md` describes, and not by a test
going red.

**AX-6's high-contrast pass is done except for the four Windows themes.** Run
2026-09-05 against the running app, both paths: `forced-colors: active`
emulated in the webview, and `[data-high-contrast="always"]` from the config.
Three defects were found and fixed. The token block lost to the accent and
surface attribute selectors, so the accent and the glass blur both survived
high contrast; `--dim` is written inline by App and needed `!important` to be
overridden; and the rule painting every button `Canvas` was erasing every
selected state, so the Settings rail showed no current page. What is not
claimed is the OS-level pass: the four Windows high-contrast themes were not
applied, because emulation resolves the system colour keywords against
Chromium's default palette rather than each theme's. AX-6's acceptance names
the four, so that part is still owed.

**AX-11's 200 % text pass is done.** Run 2026-09-05 at 1366×768 with 200 %
text. The overlay passes: no clipped control, no horizontal scroll, and the
Recent card scrolls inside itself. Settings failed and is fixed: the rail's
last two entries sat below a page whose body does not scroll, reachable by Tab
and by nothing a mouse could do. Both overlay layouts were measured, with the
config's `layout` set explicitly to each in turn, and both pass.

**AX-10's greyscale pass is a review, and it is written down.** Colour-only
meaning cannot be measured by a test the way contrast can. The states to check,
the question each must answer without hue, and what this build changed for it
are in `docs/a11y/greyscale-review.md`.

## Open questions for the product owner (Horizon 2 and 3)

These are `RECONCILIATION.md` §2's remaining questions. They are decisions, not
defects, and each gates work that has not started.

**The code-signing certificate's legal entity name (PA-16, 01 OQ 1).** It is
the permanent publisher identity in the UAC and SmartScreen dialogs and cannot
be changed later without resetting reputation. No recommendation on record; it
gates the first signed build.

**The update origin (01 OQ 2, 05 Q2).** It is compiled in and pinned, so it has
to be a domain still under the project's control in five years, and the answer
also decides GitHub Releases versus object storage. 05 recommends GitHub
Releases so that Flux operates no server at all. Needed by 0.2.

**Whether the MSI registers `FluxIndexer` unconditionally or the helper is
offered (01 OQ 4, 05 OB-3).** 01 §1.6 has the MSI registering and starting the
service during install in the one UAC prompt the product ever shows; 05's OB-3
has it requested on first use of the Flux index with declining a first-class
outcome. Both are coherent, the fallback ladder makes either workable, and
whichever is chosen, 01 §1.6 and 05 OB-3 must be amended in the same change.

**Sealed blob versus SQLite/WAL for the clipboard store (§3.3, engineering).**
PA-43 specifies one DPAPI-sealed blob rewritten atomically; CL-10 specifies a
WAL database plus per-item blobs, and a live WAL database cannot be a single
sealed blob. The shared privacy invariant (DPAPI user scope, no plaintext
searchable index on disk) is preserved either way; the answer is recorded in
PA-43.

**The declined-copy tombstone (§3.1, product owner, low stakes).** CL-5 drops
excluded content before any payload is fetched and stores nothing, so a user
seeing a gap in their history cannot tell "declined" from "failed". The masked
tombstone row was removed from 05 on the ownership rule; adopting it back means
amending CL-5 to write a source-and-time-only row on the drop path.

Also open, and recorded there rather than repeated here: whether the `beta`
channel is public at 1.0, which semantic-search model ships and how, whether
placement chords default on, whether `restore` un-maximizes a window Flux never
placed, whether layout restore ever defaults on, whether to offer turning
`Win+V` off, whether `selection_clipboard_fallback` is discoverable, whether
1.0 ships a landing page, OV versus EV signing, and whether winget/Scoop/
Chocolatey packaging is official or community.
