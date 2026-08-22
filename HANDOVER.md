# HANDOVER — Flux launcher build

Resuming? Read the spec (`docs/superpowers/specs/2026-08-20-flux-launcher-design.md`)
and plan (`docs/superpowers/plans/2026-08-20-flux-launcher.md`), then continue from
the first unchecked task below using superpowers:subagent-driven-development
(Opus implementer subagents, spec review + quality review per task).

## Decisions locked

- App name: **Flux** (renamed from Gola). Repo: C:\spy\contol-hud (name typo kept deliberately).
- Stack: Tauri 2 + React 18 + Vite + Tailwind v4 + framer-motion.
- Design: orange full-overlay mockup as blueprint; right panel = purple mockup's Tools + System.
- Full scope v1: launcher, recents, stats, workspaces, quick actions, active apps, settings UI, onboarding, animations.
- Execution mode: subagent-driven, Opus workers, controller orchestrates. Working on master (greenfield repo).

## Environment note (2026-08-20)

Machine lacked Rust + MSVC C++ workload + Windows SDK (VS Build Tools was an
empty shell install). Fix in progress: winget VS Build Tools with VCTools
workload, then Rustlang.Rustup; verify `cargo -V` and that `link.exe` exists
under VC\Tools\MSVC before re-running Task 1. Prefer `cargo add windows`
(0.6x line) over the plan's 0.58 pin if versions clash with Tauri.

## Version reality (differs from plan doc — trust this)

React 19.1 + framer-motion 13.1 (not React 18). Rust crates resolved:
windows 0.62.2, sysinfo 0.39.6 (breaking changes vs 0.31 — check docs),
lnk 0.6.4, systemicons 0.9.13, dirs 6.0.0, tauri 2.11.5 (tray-icon feature),
global-shortcut plugin 2.3.2, autostart 2.5.1. Two `windows` crates in tree
(ours + Tauri's transitive) — pass HWNDs as raw isize across that boundary.
Subagent shells may not have cargo on PATH — prepend %USERPROFILE%\.cargo\bin.

## Task progress

- [x] 1 Scaffold (df2a365 + review fixes 1a93776; both reviews approved)
- [x] 2 config.rs (3df1d33 + a00a8bc; atomic save, load->Result. NOTE for Task 8: invoke("get_config") can reject — surface the error, do NOT fall back to defaults in UI or the overwrite risk returns)
- [x] 3 apps.rs (12b90f5 + cc5b30e; 119 apps indexed; launch_command_line rejects `"` and `%`)
- [x] 4 recent.rs (8e0896f + 38b8417; field is last_used_ms, bounded 100-probe scan)
- [x] 5 stats.rs (d8042d6 + 48d796a; Stats = {cpu_pct, ram_pct, disk_pct, wifi_ssid} — NO connected field, Task 11 derives from wifi_ssid null-ness = "wifi associated" not "online")
- [x] 6 actions.rs (19fc4b1 + db920a3; calculator: URI not calc:; Task 12 MUST hide overlay before run_action("clipboard"); audio = get_audio_state/set_volume/toggle_mic_mute)
- [x] 7 windows_list.rs (a91a13e + ff260cc; elevated-process windows skipped by design; focus_window errs on stale hwnd)
- [x] 8 frontend lib (37023ce + 7f9ab6c; update() returns Promise<boolean>, serialized write queue; fuzzy dual-pass — DP/fzf-for-js is the marked upgrade if ranking feels off)
- [x] 9 theme + overlay shell (9d0f9fa + ae566f0; data-flux-surface = click-away contract on Card/rail/footer; view resets on show via refreshKey; seeded dev config at %APPDATA%\com.flux.launcher (onboarded:true) — Task 14 must reset it; dev-verify tip: find window by title via EnumWindows not MainWindowHandle, capture via DPI-aware BitBlt)
- [x] 10 center panel (95777ae + 89e8e28; Alt+1-9 launches pins; asset protocol enabled scoped to $APPDATA/icons; NOTE: ChatGPT desktop also binds Ctrl+Space on this machine — default hotkey contended, mention in onboarding/Task 13)
- [x] 11 right panel (124fb3e + c1c89c7; flux:visibility event architecture — Rust emits on show/hide, hide.ts DOM event for frontend hides, useVisibility()/useVisiblePoll(fn,ms) are the ONLY correct show/hide signals; onFocusChanged is unreliable under WebView2, never reintroduce it)
- [x] 12 bottom row (1e2183c + 3d1a24c; Wi-Fi tile dropped by design; ConfirmDialog = one at a time, Enter activates focused button)
- [x] 13 settings view (a961345 + 4bfe0eb; live hotkey rebind w/ Rust retry path; onboarded latched at show time; BOM fix in config load; tray-Settings→Settings-view routing still a ponytail note in lib.rs)
- [x] 14 onboarding (eabc1ab + 457a766 + inline minors; 4 steps, ONE update on Finish, onFinished re-snapshots App's onboarded latch so the overlay takes over in place; HotkeyCapture reused and still writes its own config by design; autostart truth-first via isEnabled(); AppGrid is a wizard-local tile picker, Settings' AppPicker stays the row-list; App's `error` split — full-screen ConfigError only when config is null, dismissible strip for failed saves; wizard state survives hide/show because the branch does not remount)
- [x] 15 animation polish (731fabd + inline minors; motion vocabulary in src/lib/motion.ts; MotionConfig reducedMotion="user"; --popover opaque surfaces; .flux-scroll recipe)
- [x] 16 final assembly (icon, tests, release build, README)

## BUILD COMPLETE (2026-08-21)

All 16 tasks done. Flux v0.1.0 builds, installs and runs.

Release artifacts (regenerate with `npm run tauri build`):

- `src-tauri\target\release\flux.exe`
- `src-tauri\target\release\bundle\msi\Flux_0.1.0_x64_en-US.msi`
- `src-tauri\target\release\bundle\nsis\Flux_0.1.0_x64-setup.exe`

Live verification of the release exe: tray icon present (orange "F", parked in
the hidden-icons flyout), Ctrl+Space shows the overlay, search returns app and
file hits with icons, the first Esc clears the query and the second dismisses,
Settings opens via the "Flux Settings" search command, tray → Quit Flux exits
cleanly. The user's config at %APPDATA%\com.flux.launcher\flux.config.json was
byte-identical before and after.

Test state at the final commit: `cargo test` 31 passed / 5 ignored, `npm test`
33 passed, `npm run build` clean.

Icon: `scripts/make-icon.ps1` draws the 512px source with System.Drawing (no
image tooling needed) into `src-tauri/icons/flux-source.png`; `npm run tauri
icon` generates the set. The mobile icon output it also writes was deleted —
Windows-only app.

## Mission Control (2026-08-21)

Second feature, planned in `docs/superpowers/plans/2026-08-21-mission-control.md`
against `docs/superpowers/specs/2026-08-21-mission-control-design.md`. Seven
tasks, all done. A second global shortcut (`Ctrl+Alt+Space` by default,
rebindable) opens a full-screen grid of every open window, each captured as a
JPEG thumbnail; type to filter, arrows to move, Enter or click to focus and
dismiss.

Test state at the documentation commit: `cargo test` 48 passed / 6 ignored,
`cargo clippy --all-targets -- -D warnings` clean, `npm test` 54 passed,
`npm run build` clean.

Decisions worth not relearning:

- **Two hotkey slots, and the plugin handler routes by which combo fired.**
  `Hotkeys { launcher, mission }` in `lib.rs` holds `Option<Shortcut>` per slot,
  not strings: the plugin keys its registry on the chord (`Shortcut::id()`), so
  "Ctrl+Space" and "Control+Space" are one registration and a string comparison
  would let one slot release the other's key. `None` means the slot owns no
  registration — lost to another app, or refused as a duplicate of the other
  slot — so it can never match a fired chord and must never be unregistered; a
  later rebind of that slot is a first registration, not a swap. The old handler
  toggled the overlay on *any* registered shortcut, which was only correct while
  exactly one existed; it now looks the fired chord up with `slot_for` and
  ignores anything neither slot holds. `get_hotkey_status` exposes which slots
  are live, because `get_config` reports intent and Settings needs reality.
- **`flux:open-view` is what lets a hotkey open a specific view.** Rust emits
  the view name (`overlay` / `mission` / `settings`) immediately *before* it
  shows the window, so the frontend has it in hand by the time the visibility
  bump asks it to draw. Rust keeps no copy of the current view — the frontend
  owns it, and only it can tell "switch to Mission Control" from "Mission
  Control is already up, put it away", which is the half of each hotkey that
  makes it a toggle (`resolveViewRequest` in `src/lib/openView.ts`, pure and
  tested). `request_view` runs inside the global-shortcut plugin's handler, so
  its body must only emit and show: calling `global_shortcut()` there deadlocks
  on the plugin's registry lock, deterministically. This also retired the
  tray-Settings ponytail note from Task 13 — tray → Settings opens Settings now,
  and the marker is gone rather than left stale.
- **Thumbnails are snapshots, not live.** One capture per window per showing,
  `PrintWindow` with `PW_RENDERFULLCONTENT` into a GDI bitmap, `StretchBlt`
  (HALFTONE) down to 400px *before* the readback, then JPEG q70 as a data URL.
  Downscaling in GDI is the point: a 4K window is 33 MB of BGRA to read back
  otherwise, and the grid runs four captures at once. Live previews would need
  `Windows.Graphics.Capture` (WinRT, per-window capture sessions, a frame pool
  per tile) — that is the upgrade path if live ever matters, and it is a
  substantially bigger machine than this one. Blank frames (protected content,
  exclusive fullscreen) are `Ok(None)` and the tile keeps its icon; that is an
  ordinary outcome, not an error.
- **The grid needs `gridAutoRows: max-content`.** Not `auto`, and above all not
  a `minmax()` floor. The grid has a definite height, and a `minmax(min, max)`
  track only grows from its base by taking a share of the container's *leftover*
  free space — once the rows fill the viewport there is none, so every row stays
  pinned at its base and the tiles crop: a 9rem floor produced 3.4:1 letterboxed
  slivers with the titles pushed out of the tile entirely. Plain `auto` is
  worse, because its base is the content-based minimum and `overflow-hidden`
  drops that to nearly zero, collapsing the thumbnails into a grid of bare
  labels. A single keyword sets base and growth limit alike, so a row is simply
  its natural height and the grid overflows and scrolls.

### Standing debt (both app-wide, both unfixed on purpose)

- **Every `eprintln!` in the Rust side is invisible in a release build.**
  `main.rs` sets `windows_subsystem = "windows"` and no console is attached, so
  nothing that is written to stderr goes anywhere. Several of those lines are
  the only record of a hotkey registration silently diverging from what the
  config claims, so in a shipped build the honest answer to "does every failure
  path leave a trace" is no. `tauri-plugin-log` writing to the app-data
  directory is the fix, and it wants doing before the next feature adds more of
  them. (Found in Task 2's review; app-wide rather than Mission Control's, which
  is why it was not fixed there.)
- **There is no component-test setup at all.** Every frontend test lives in
  `src/lib` and covers a pure function; nothing renders a component. That was a
  deliberate early call — jsdom plus testing-library is roughly fifty packages —
  but the untested surface now includes logic whose correctness arguments are
  subtle enough to need one, notably `HotkeyCapture`'s `finally`-placed
  `onSettled` (a success-only guard there is exactly the bug Task 6 fixed, and
  nothing would catch its return) and Mission Control's keyboard handler. Worth
  pricing the jsdom setup before the next feature, rather than after another
  round of manual-only verification. (Raised in Task 6's review.)

## Search improvements (2026-08-21)

Third feature, planned in
`docs/superpowers/plans/2026-08-21-search-improvements.md` against
`docs/superpowers/specs/2026-08-21-search-improvements-design.md`. Six tasks, all
done. Results from every source are ranked in one pool by match quality plus a
capped usage boost, Store apps join the index, and a web search is offered when
nothing matches.

Test state at the documentation commit: `cargo test` 57 passed / 7 ignored,
`cargo clippy --all-targets -- -D warnings` clean, `npm test` 76 passed,
`npm run build` clean.

Decisions worth not relearning:

- **One ranked pool, not three groups.** The old order — every matching app,
  then tools, then recent files — was never a ranking decision. It was an
  artifact of the three sources being built and concatenated separately, and it
  meant a recent file the query matched perfectly sat below an app the query
  barely matched. `buildResults` (`src/lib/buildResults.ts`, pure and tested)
  now scores all three into one `Scored<Result>[]` and hands it to
  `rankByFrecency`. Per-kind caps went with the grouping: `LIMITS` is a single
  `total`, because a per-kind limit would quietly re-impose the ordering the
  merge exists to remove. Adding a fourth source means adding its
  `Scored<Result>[]` to the merge and nothing else.
- **`fuzzy` delegates to `fuzzyScored`.** The scorer always computed a score per
  item and then threw it away; frecency has to blend that number with a usage
  boost, so it now comes out. `fuzzy` is `fuzzyScored(...).map(s => s.item)` —
  one code path, so the scored and unscored callers can never rank differently.
  An empty query scores everything **0** rather than returning early: nothing was
  matched, so the boost alone should order it.
- **`BOOST_CAP = 8`, and the cap is the whole feature.** The fuzzy scorer pays
  +8 for a word-boundary start, +4 for a consecutive character and +2 per matched
  character, so the cap is worth exactly one word-boundary hit. That is enough to
  break a tie between comparable matches — which is what "rank by what I actually
  use" means — and never enough to overturn a clearly better match. Without a cap
  a heavily-used app wins queries it barely matches and the search bar starts
  ignoring what you typed, which reads as broken rather than smart. Recency is
  bucketed (`decay`: same day 1, week 0.7, month 0.4, older 0.15) because the
  precision a continuous curve would buy is not precision anyone can perceive,
  and a future timestamp is clamped to "brand new" so a clock that ran backwards
  cannot produce a negative age.
- **Usage lives outside the config on purpose.** `usage.json` sits beside
  `flux.config.json` in `%APPDATA%\com.flux.launcher`, not inside it. The config
  is a file the user is invited to hand-edit and holds their pins and
  workspaces; usage is rewritten on every single launch. Churning that file — and
  putting pins one bad counter write away from the corrupt-file path — is a bad
  trade for a ranking hint. Every failure in `usage.rs` collapses to "no history"
  for the same reason: losing the ordering is invisible, failing a launch because
  a counter file went bad would not be. Both files share `config::write_atomic`,
  so neither can drift from the other's write discipline, and `record_at` holds a
  process-wide `USAGE_LOCK` across the whole read-modify-write — two `(async)`
  commands genuinely overlap, and without the lock they share a temp file and can
  rename interleaved bytes over `usage.json`, losing every count the user has.
  Pruning keeps the 500 most recent entries so one-off files cannot grow it
  forever.
- **A packaged app is keyed by its AUMID, with `target` set to the AUMID too and
  no icon.** `shell:AppsFolder` gives a name and an AppUserModelID and nothing
  else — there is no executable behind a packaged app, so there is no path to put
  in `target` and nothing for `systemicons` to extract an icon from. `path` and
  `target` are both the AUMID (the dedup pass keys on `target`, and the AUMID is
  what makes it unique), `icon` is `None` so the letter avatar draws, and
  `buildResults` shows "Store app" as the detail line rather than repeating the
  AUMID. Reading the logo out of the package manifest is the upgrade path and is
  marked `// ponytail:` at the merge site in `apps.rs`. `is_packaged_aumid` — a
  `!` with a non-empty side each and no path separator — is what tells a packaged
  entry from the Win32 ones `shell:AppsFolder` also lists, and it is tested
  independently of the COM enumeration it guards.
- **URLs and AUMIDs must never go back through the `cmd` launcher.**
  `apps::start` builds a `cmd /C start "" "<path>"` line by hand and refuses any
  path containing `"` or `%`, because `cmd` expands `%…%` even inside quotes.
  Every multi-word web search is percent-encoded (`%20` in the query string), so
  the web fallback was refused outright by that guard; and `cmd` strips `!` when
  DelayedExpansion is enabled under `HKCU\Software\Microsoft\Command Processor`,
  which mangles every AUMID. `needs_shell_open` routes those two shapes — plus
  anything starting `shell:` — to `shell_open`, which is `tauri_plugin_opener`
  and therefore one `ShellExecuteExW` call taking the target as a single opaque
  wide string that nothing parses again. The obvious cheaper answer,
  `Command::new("explorer").arg(target)`, was tried and is wrong: verified on
  this machine, `explorer.exe` opens the Documents folder for any URL carrying a
  query string. Ordinary file paths and `.lnk` shortcuts keep the `cmd /C start`
  route, which is what gets a shortcut's arguments and working directory right.
- **`index_apps` is `(async)` and had to become so.** The Start Menu walk with
  icon extraction plus a full `shell:AppsFolder` COM enumeration (~0.86s
  measured, 96 packaged apps on this machine) runs on every showing; a
  synchronous command is called inline on the thread WebView2 raises IPC on, and
  it stalled the message pump — UI and tray with it.

The 7-Zip blank-icon quirk is FIXED, not documented around: `apps::is_blank_png`
fails an all-transparent extraction so the letter avatar draws. It needed
`image` as a direct dependency, but that crate was already in the tree via
`systemicons`, so the lock file gained exactly one line and no new crates.
Blank PNGs already sitting in the icon cache were removed once so they would be
re-extracted; three came back as zero-byte sentinels, as intended.

## Design system (2026-08-21)

Fourth feature, planned in
`docs/superpowers/plans/2026-08-21-design-system.md` against
`docs/superpowers/specs/2026-08-21-design-system-design.md`. Seven tasks, all
done. Accent, surface treatment and motion are three independent user choices
with a live preview in Settings and the first two offered during onboarding.

- **`motion.ts` is a builder, not a set of constants.** It exports
  `MOTION_PRESETS` and `buildMotion(preset)`; the vocabulary reaches components
  through `MotionProvider` and `useMotion()`. Adding an animated component
  therefore means calling the hook — there is no constant left to import, and an
  import of one would be a compile error rather than a component quietly stuck on
  one preset. `App` renders the provider, so anything in `App` itself that wants
  the vocabulary has to be a child component (`Entrance` exists for exactly
  that reason). The provider nests: the onboarding preview wraps its miniature in
  a second `MotionProvider` fed by the pending choice, because the app's provider
  reads `config.motion` and the wizard has not written anything yet.
- **`Card`, the overlay rail and the Settings nav read `--panel-*`.** Panel
  background, border and blur are `--panel-bg`, `--panel-border` and
  `--panel-blur`, selected by `data-surface` on the root, so changing panel
  treatment is one setting rather than an edit in every component. Hardcoding
  `bg-white/5 backdrop-blur-xl` into a new panel is the way to make it the one
  thing in the app that ignores the surface setting. `--popover` stays opaque on
  its own: a menu floating over a panel has to stay readable whatever the panel
  underneath is doing.
- **`data-flux-surface` and `data-surface` are unrelated.** The first is the
  click-away contract — App treats a mousedown outside anything carrying it as a
  click on the dim and hides. The second selects the visual treatment above.
  Nothing reads one expecting the other; the name collision is the trap, and both
  are commented at their definitions.
- **The 500ms entrance budget is enforced by a test, not by review.**
  `src/lib/motion.test.ts` asserts that entrance duration plus the stagger across
  the seven overlay sections stays under 500ms for every preset. That test earned
  its keep immediately: the plan's original preset numbers failed it, because
  seven staggers cost more than the durations do and scaling both put
  `cinematic` near a second. The fix was to give each preset an *absolute*
  stagger rather than a scaled one, so a fuller preset buys longer per-section
  motion and pays for it with a tighter cascade — the sections overlap more,
  which reads as one sweep rather than a queue. Change a preset and run the test;
  do not eyeball it.
- **Resolvers own every fallback.** `resolveAccent`, `resolveSurface`,
  `resolveMotion`/`resolveMotionName` map legacy and unknown values to a default,
  and they are called at the point of use rather than at load, so a hand-edited
  config still paints and nothing has to be migrated. The config fields stay
  plain `String` in Rust for the same reason: an unknown value must deserialise.
- **Onboarding is five steps and still one write.** Appearance sits after
  Welcome; its accent and motion join `onboarded`, `pins`, `workspaces` and
  `autostart` in the single `update` Finish makes. The pending accent is shown by
  writing `data-accent` on the root element — a DOM attribute, not a config
  write — and put back on unmount, so an abandoned run still leaves the config
  untouched. The hotkey step remains the one sanctioned exception, because a
  global shortcut is registered with Windows the moment it is accepted.
- **The pickers live in `src/components/AppearancePickers.tsx`.** Settings and
  the wizard render the same `AccentSwatches` and `MotionPicker` with different
  `onChange`s, so an accent added to `appearance.ts` appears in both and neither
  can offer a choice the other does not know about.

Test state at the documentation commit: `cargo test` 57 passed / 7 ignored,
`cargo clippy --all-targets -- -D warnings` clean, `npm test` 87 passed,
`npm run build` clean.

## Design review (2026-08-21)

A five-dimension review of the finished design system — typography, colour and
contrast, motion, layout, state coverage — followed by three rounds of parallel
fixes, `156c1fc..2293508`. What follows is the architecture as it now stands
plus the review's outcome, so neither has to be rediscovered from the diffs.

### The architecture, in the six facts that are load-bearing

- **`motion.ts` is a preset builder, consumed only through `useMotion()`.** It
  exports `MOTION_PRESETS`, `buildMotion(preset)` and `SECTION_BEATS`; the
  vocabulary reaches components through `MotionProvider`. Never import a motion
  constant — there is none left to import, and reaching around the hook is how a
  component ends up permanently on one preset while the rest of the app follows
  the user's choice.
- **`section.show` takes a beat, and a wrapper without `custom={beat}` loses its
  choreography silently.** `show` is `(beat = 0) => ({…, transition: { delay:
  beat * stagger }})`. The default is 0 on purpose: a section that forgets its
  `custom` arrives on the first beat, which looks early and correct, rather than
  never arriving. That is the right failure mode and it is also the trap — it
  does not crash, it does not warn, the entrance just quietly stops meaning
  anything. The beats are 0 search, 1 pinned grid and right column, 2 recent
  files and bottom row, 3 icon rail and footer.
- **Panels read `--panel-bg`, `--panel-border` and `--panel-blur`**, selected by
  `data-surface` on the root, so panel treatment is one setting rather than an
  edit in every component. All three fills are now subtractive — a dark tint at
  partial alpha. Glass was additive white, which meant a bright wallpaper made
  the panel brighter while the text on it stayed white: the same card title
  measured 5.3:1 on a dark desktop and 4.3:1 on a white one, and every contrast
  figure in the app was hostage to the user's wallpaper. Hardcoding
  `bg-white/5 backdrop-blur-xl` into a new panel is how to make it the one thing
  in the app that ignores the surface setting.
- **`data-flux-surface` and `data-surface` are unrelated despite the name.** The
  first is the click-away contract: `App` treats a mousedown outside anything
  carrying it as a click on the dim and hides. The second selects the visual
  treatment above. Nothing reads one expecting the other; the name collision is
  the trap, and both are commented at their definitions.
- **The 500ms entrance budget is enforced by a test derived from
  `SECTION_BEATS`.** `src/lib/motion.test.ts` resolves `section.show(SECTION_BEATS
  - 1)` — the real variant the last section is handed, not a recomputation of
  the delay maths — and asserts `delay + duration <= 500ms` for every preset.
  Adding a fifth beat therefore has to be paid for in duration or stagger rather
  than quietly spending the budget. The same file asserts the cascade is a sweep
  rather than a queue (last beat starts inside the first beat's travel) and that
  `shell.show` carries no `staggerChildren`, which is what used to put the inert
  icon rail first.
- **`--accent`/`--accent-text` and `--danger`/`--danger-text` are split because a
  fill colour measured against a panel is not a text colour.** `--accent` is
  correct as a fill and border; violet as *text* measured 4.48:1, just under AA,
  so `--accent-text` lightens it while the other five accents pass unchanged.
  `--danger` as text lands near 3.2:1, so `--danger-text` (#fca5a5, 9:1 on the
  panel) exists for warnings that are words — the "missing" badge, inline
  errors. `--focus` is a third colour again, because a focus ring has to clear
  3:1 against the panel *and* against the app's own light-grey hover border.

### What the review actually found and fixed

- **The indexing bug, the worst of them.** For the ~876ms the app index takes on
  every single open, every pin rendered greyed and badged MISSING with its
  `Alt+1-9` shortcut dead, and search offered the Google fallback instead of the
  app you were halfway through typing. One `indexing` flag threaded into
  `PinnedGrid` (`missing: app === null && !indexing`) and `buildResults` (an
  inert "Indexing apps…" row instead of the web fallback) fixed both.
- **`cinematic` was killing the frosted glass for the session.** It animated
  `filter`, which makes the element a backdrop root — leaving the
  `backdrop-filter` on every Card inside it with nothing to sample — and framer
  writes animated values inline and never clears them, so `filter: blur(0px)`
  outlived the entrance. Nothing in `motion.ts` animates `filter` now;
  `cinematic` earns its texture from travel, a scale settle and a wider cascade.
- **`instant` now genuinely means instant.** The system rings ran their own
  ~600ms spring regardless of preset; `ringSpring` is `{ type: false }` at scale
  0, because a spring has no duration to zero out.
- **Overflow.** `body { overflow: hidden }` with no scroll container silently
  clipped the bottom row and the footer on a 1366×768 laptop at 125% scaling.
  There is now a `short` custom variant (`@media (max-height: 700px)`) and a real
  scroll container.
- **A failure channel.** Around fourteen catch sites logged to a console nobody
  sees, so a failed click was indistinguishable from a dead one.
  `src/lib/notify.tsx` surfaces them in the same strip as `SaveError`. The
  deliberate exclusions — background polls, the frecency write, the two
  post-`hide()` clipboard calls, the wizard's autostart request — are each left
  as a bare `console.error` with a comment saying why.
- Mission Control gained a visible filter input, real empty states,
  `object-contain` thumbnails and a cross-fade; Quick Actions became four
  labelled groups of two with power on the second row; Settings' nav no longer
  runs off the bottom of the screen.

### Standing debt after the review (both still open)

Both were already recorded under Mission Control's standing debt and neither was
closed by this round — recorded again here because the review depended on both.

- **No component-test setup.** Every frontend test is a pure function in
  `src/lib`; nothing renders a component. That means the review's findings were
  verified by eye and by CDP, not by tests, and the fixes are protected by
  nothing but the same. `motion.test.ts` covers the vocabulary's *numbers*; it
  cannot tell you a wrapper forgot its `custom={beat}`, which is precisely the
  silent failure above. Pricing the jsdom setup is now overdue.
- **Release-build logging is invisible.** `main.rs` sets
  `windows_subsystem = "windows"`, so every `eprintln!` goes nowhere for a real
  user. The failure channel fixes this on the *frontend* side only — Rust-side
  failures, hotkey registration among them, still leave no trace in a shipped
  build. `tauri-plugin-log` writing to the app-data directory is the fix.

Test state at this documentation commit: `cargo test` 58 passed / 7 ignored,
`cargo clippy --all-targets -- -D warnings` clean, `npm test` 102 passed,
`npm run build` clean.
