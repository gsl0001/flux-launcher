# Changelog

All notable changes to Flux are recorded here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
Flux uses [semantic versioning](https://semver.org/spec/v2.0.0.html) as PA-22
defines it: `MAJOR.MINOR.PATCH`, single-sourced across `package.json`,
`src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`, with a CI step that fails
when the three disagree.

Two numbers version independently of the release version and are recorded here
whenever they move (PA-22):

- the **config schema** (`flux.config.json`'s `schema` field, PA-40) — now **2**;
- the **helper protocol** (`PROTOCOL_VERSION`, §1.4) — not yet shipped.

`MAJOR` is reserved for a change that invalidates a user's config or data store
in a way migration cannot fix. `1.0.0` is the first release with the signed MSI,
the helper and `uiAccess` — that is what "production" means here.

## [Unreleased]

### Added

- **Five new themes** for the widgets and the launcher, twenty-one in all:
  Liquid (tinted glass over a soft copy of the wallpaper), Thermal (a thermal
  camera in flat colour), Toybox (a white studio of moulded toys), Playroom
  (the same studio printed flat) and Prism (hexagonal keys with a holographic
  sheen).
- **Pebble and Pebble Dark**, two more themes for the widgets and the
  launcher, twenty-three in all: soft clay in light grey and in charcoal,
  raised cards and keys, pressed wells, and orange liquid in the meters.
- **Frosted Aura.** Aura's panes are slightly translucent with a milky haze,
  and while the launcher follows the widget theme its window gets Windows'
  acrylic blur. The widgets themselves are not blurred.

### Fixed

- **A first launch showed nothing.** Flux starts hidden, so someone who had
  just installed it saw only the tray icon. It now opens straight to
  onboarding when onboarding has not been done.

## [0.2.4] - 2026-12-08

### Fixed

- Flux exits when Windows ends the session or services the app, instead of
  staying up until it is ended. Its shutdown work has a three-second limit.
- A close request no longer destroys a window for Flux to rebuild: on the open
  launcher it hides it, on a widget it is ignored, and on the hidden launcher
  from outside it exits the app.
- Starting Flux while it is already running shows the running copy instead of
  starting a second one that could not open its windows.
- A display error in the launcher or a widget reloads it, rather than leaving
  the launcher stuck over the screen or the widget blank.
- The weather widget can reach Open-Meteo. Its two addresses were missing from
  the app's content security policy, so it only ever said "Weather unavailable".
- The media, Bluetooth, startup and Wi-Fi name checks give up after a few
  seconds instead of waiting on a system service that has stopped answering.
- The window list and text expansion recover if their background worker fails.
- Settings changes and widget changes made at the same moment no longer undo
  each other.
- Quick actions no longer log an error for an icon that is a name, not a file.
- The launcher no longer opens and hides itself again. Opening it could report
  a momentary focus loss, most often on the first press after startup, and Flux
  hid on it. It now hides only when another window is actually in front.

### Changed

- The weather widget asks before it goes online. After you set a place it shows
  a Connect button and sends nothing until you press it; changing or clearing
  the place asks again, and Settings has a Disconnect button.

## [0.2.3] - 2026-12-05

### Fixed

- Flux waits for a launcher or widget window to finish closing before it tries
  to recover it. The tray stays available if the last window is lost.

## [0.2.2] - 2026-12-03

### Added

- **Six new themes** for the widgets and the launcher: Aura, Holo, Gunmetal,
  Poster, Tokyo and Caelestia, sixteen in all.

### Security

- **Dependency advisories fixed.** `zip` 9.9 (nine advisories, including
  writing files outside the destination when extracting), `cookie` 0.18.3,
  `url` 2.5.9, `vite` 7.3.8 and `markdown-it` 14.3.3; the yanked
  `pin-project-lite` 0.2.17 is replaced by 0.2.19.

### Changed

- **CI runs on GitHub-hosted Windows runners** instead of a self-hosted one,
  with a read-only workflow token by default.
- **The README is a user guide.** The detailed reference moved to
  `docs/TECHNICAL-OVERVIEW.md`.

## [0.2.1] - 2026-10-08

The first working Microsoft Store release.

### Fixed

- **The Store package opened as a frozen, empty screen.** The 0.2.0 Store
  package was built with a bare `cargo build --release`, which leaves out the
  embedded interface, so every window loaded nothing and covered the desktop.
  `scripts/make-msix.ps1` now builds through the Tauri CLI, and a release build
  that has no embedded interface exits at startup instead of opening.

### Added

- **Signal noir, the new default look.** A new install starts on the Flux
  magenta accent, the Noir panel surface (opaque hull, wire edge, square
  corners) and the Noir widget theme. The whole app now uses the Signal noir
  neutrals and readings — void ground, bone/fog/ghost text, cyan, caution and
  ember for CPU/RAM/SSD — and three bundled faces: Tektur for titles, Geist for
  the interface, Geist Mono for data. They ship inside the app, so no font is
  fetched. Every earlier accent, surface and widget theme is still in Settings →
  Appearance, and an install that already chose one keeps it. `DESIGN.md`
  records the system; `docs/a11y/contrast-matrix.md` measures it.
- **A website.** `site/` is a static page (HTML, CSS and a small script that
  draws the vector art), with its fonts self-hosted.

- **Widget themes you write yourself.** Any `.css` file in
  `%LocalAppData%\Flux\themes\` appears under Settings → Appearance → Widget
  theme, painted over a built-in base it names. Every card part now carries a
  `data-card` / `data-part` hook, so a theme can restyle layout, type and shape
  rather than only colours, and saving the file redraws the desktop within a
  second. `docs/widget-themes.md` lists every token and part; the folder's
  first-run `example.css` shows them in use. Themes are CSS only: the existing
  content security policy keeps scripts and network loads out.
- **The overlay's right column is yours to arrange.** Tools, the CPU/RAM/SSD
  rings, the network row, the power actions and the quick toggles are now
  modules on one grid, with Now Playing and a volume slider to add. Hover the
  column and press Edit (or right-click, or hold any module) and the column
  works like iOS Control Center: modules wiggle, a minus badge removes one, a
  corner badge cycles it between small, wide and large, you drag to reorder, and
  Add control brings anything back. Every edit works from the keyboard too, and
  Esc pressed inside the column leaves edit mode before it closes the overlay.
  The layout is saved in `flux.config.json` as `sidebar`; an install that never
  presses Edit keeps today's column.

## [0.2.0] - 2026-09-05

Horizon 1 of the production specification: everything that needs no new
privileges and no new distribution requirements. The elevated file indexer,
keyboard window placement and the signed `uiAccess` build are Horizon 2;
selection actions and OCR are Horizon 3. Deviations and residuals are recorded
in `docs/KNOWN-ISSUES.md`.

### Added


- **Real notifications.** A failure raised after the overlay is down, a webview
  that keeps crashing, a hotkey pressed under an exclusive full-screen game, and
  the audio cycle all raise a Windows notification titled "Flux" rather than only
  writing a tray tooltip (FR-4, PA-38, PA-49, AU-5). Nothing is granted to the
  webview: every notification is raised in Rust, so the plugin's commands stay
  denied (PA-54).
- **Launch elevated**, `Shift+Enter` on an app that is not running: the shell's
  `runas` verb on the target, so the UAC prompt is the consent and declining it
  is an answer rather than an error (KB-8).
- **Search in a private window**, `Shift+Enter` on the web-search fallback. Flux
  reads your default browser out of its `UserChoice` ProgId and uses that
  family's switch — `--inprivate`, `--incognito`, `-private-window`,
  `--private`. A browser with no switch still searches, and says which window it
  got (KB-8).
- **`Shift+Enter` on a snippet opens Settings → Snippets on that snippet**,
  selected, scrolled to and focused (SI-17, ST-9). That closes the last of KB-8's
  three open cells; the one that remains is placement, which is Horizon 2.
- **The MSI actually builds.** The crate has two binaries and named no
  `default-run`, so `tauri build` failed before the bundler started and both of
  PA-30's weigh-in steps had only ever taken their inert branch. The first MSI
  this project has produced is 6,283,264 bytes against the 12 MB ceiling, for an
  installed footprint of 17,802,721 bytes against 40 MB (PA-12, PA-30).
- **A hung-window harness flag.** `flux-testwin --hang-after <ms>` creates a
  window on its own thread that stops pumping at the deadline, so a test can
  make a genuinely not-responding window and keep driving the harness. The
  integration job is fourteen rows (WS-57, WS-58).

- **A log file.** Diagnostics go to
  `%LocalAppData%\Flux\logs\flux-YYYY-MM-DD.jsonl`, rotating by day and by size,
  five files of five megabytes (PA-46). Before this, every diagnostic in the app
  was written to a console that does not exist in a release build.
- **Redaction, structurally.** Your profile directory is replaced with
  `%USERPROFILE%` in every logged path at every level, and at the default level
  a path keeps only its extension. Search queries, clipboard contents and
  snippets are never logged, at any level, in any build (PA-47).
- **Crash capture.** A Rust panic is written to the log and to
  `%LocalAppData%\Flux\crashes\`, with a backtrace, before the process dies
  (PA-48). If the overlay's webview crashes, Flux rebuilds the window and keeps
  going; past three rebuilds in ten minutes it stays in the tray with the hotkey
  still registered (PA-49).
- **Diagnostics you can send us.** "Copy diagnostics" puts a Markdown block on
  the clipboard and "Save diagnostics bundle" writes a `.zip` — both local, both
  redacted, neither uploaded anywhere (PA-51).
- **A content security policy** on the main window, which previously had none
  (PA-53).
- **Latency and memory measurement.** Keystroke-to-paint and cold-invoke times
  are sampled into a ring buffer, and the memory figure counts the WebView2
  child processes rather than just `flux.exe` (PA-27…PA-31).
- **Clipboard history**, off until you turn it on, encrypted at rest, with
  password managers excluded by default (CL-8…CL-13).
- **Clipboard mode.** `//` in the search field, or `Ctrl+Alt+V`, opens the
  history. Clips never join the general pool; when nothing else matched, one
  "search clipboard history" row offers the mode (CL-15…CL-24). `Enter` pastes
  into the window that had focus before Flux, `Ctrl+Enter` pastes as plain
  text, `Shift+Enter` copies without pasting, `Delete` removes one entry, and
  entries can be pinned. A failure raised after the overlay is down reaches the
  user through the tray tooltip and a queued strip on the next showing
  (FR-1…FR-5).
- **Snippets and text expansion** (SN-1…SN-12). A store, an Espanso YAML
  importer, and placeholders: `{clipboard}`, `{date}`, `{time}`, `{uuid}`,
  `{cursor}` and named fills prompted inline one at a time. The overlay path is
  the primary one and works with expansion disabled; typing a trigger expands
  in place only once the flag is on and a snippet with a trigger exists. Short
  bodies are typed with `SendInput`, long ones pasted with the previous
  clipboard restored, and expansion is refused into password fields, excluded
  applications and elevated windows.
- **Quick Look** (QL-1…QL-15). `Space` on a row opens a side panel wherever the
  key cannot be part of the query (KB-9), with renderers for images, shell
  thumbnails, PDF, video and audio, folder listings, highlighted plain text and
  Markdown, each under a stated byte and pixel cap. Files reach the asset
  protocol one grant at a time at preview time; the configured scope still
  holds the icon cache only (PA-55).
- **A settings catalogue**: Windows' own Settings pages and Control Panel
  applets are searchable from the overlay, with user additions of their own
  (SI-36…SI-44).
- **Audio device switching** and quick toggles from the overlay (AU-2…AU-5,
  QT-1, QT-2). Wi-Fi, Bluetooth, power plan and dark mode ship on documented
  APIs; night light and Focus Assist sit behind
  `quick_toggles_experimental` because the only way to set either is an
  undocumented registry blob.
- **A Privacy page that lists what is on disk.** Every store Flux writes is
  shown with its live path and size, generated from the same table as the
  specification, and "Delete everything Flux has stored" removes all of them
  and leaves a freshly written default config (PR-1…PR-3). A test walks the
  real data roots and fails on anything no row claims.
- **A row action menu** on `Tab`, with per-kind verbs and accessible names for
  every row state (KB-6, AX-7).
- **Custom `/` commands**, written on their own Settings page and ranked in the
  pool like everything else.
- **"Show over full-screen games"**, a switch on the Overlay card of General:
  off by default, Flux stays hidden while an exclusive full-screen game or a
  presentation is running, and turning it on opens over one anyway (PA-38).
- **An audio favourites editor** on General: the output devices the audio-cycle
  shortcut steps through, in the order it steps through them, chosen from the
  devices on this machine and reordered with Up and Down. Empty means the
  shortcut cycles every output device (AU-5).
- **"Keep the communications device"**, a switch on General beside the
  audio-cycle shortcut: with it on, cycling changes the default playback device
  and leaves the communications device where it is (AU-3).
- **A quick-toggles order picker** on General: the order the overlay's Quick
  Actions card draws its toggles in, set with Up and Down buttons. Order only —
  a toggle the list does not name still draws, after the ones it does (QT-1).

### Changed


- **Config schema 1 → 2.** `flux.config.json` gains a `schema` field, and load
  applies an ordered migration chain (PA-40). Migration 1→2 normalises the
  accent aliases on disk: `orange` becomes `amber` and `purple` becomes
  `violet`. The read-time aliases stay forever regardless, so a hand-edited file
  saying `orange` still works. Before the first migration writes, the previous
  file is copied to `flux.config.json.v1.bak` — one per schema, no timestamps,
  so it cannot accumulate. A file whose schema is *higher* than the running
  build's loads normally and is never written back, so running a newer build and
  then downgrading does not cost you your settings.
- **The default accent is now `amber`**, which is what `orange` already resolved
  to. Nothing about an existing install's appearance changes.
- **Window switching replaces window launching.** A window that is already open
  is offered as a window rather than as another copy of the app, and selecting
  it focuses that window (WS-1…WS-23, SI-20…SI-35).
- **Window previews are captured with Windows.Graphics.Capture** instead of
  `PrintWindow`, which returned black on every GPU-composited window — which in
  2026 is every browser and every Electron app (PA-23). Live previews stay off
  by default: Windows paints a yellow border around anything a capture session
  is open on, and an unpackaged app cannot suppress it (PA-24).
- **One ranked pool, with sources behind one interface.** Apps, windows,
  settings, recent files, snippets, actions, tools and custom commands are
  merged and ranked together rather than assembled per panel. At most eight
  rows show; `file` is capped at three, windows are bounded per app, and the
  rest are uncapped (SI-68). Adding a source never lengthens the list, it only
  changes what the first row is.
- **Results stop reordering under the cursor.** Once the selection has
  committed (an arrow key, `Home`, `End`, `PageUp`, `PageDown`, `Tab`, `→`, or
  a pointer hover), an in-flight query's answer cannot rearrange the rows under
  it (PA-34, SI-72…SI-76). Each keystroke opens a generation and abandons the
  previous one.
- **Setting rows match word-anchored** (SI-38). Every query token must be a
  prefix of a whole word of the row's title, alias or keyword, consumed left to
  right. Measured against the shipped catalogue, ordinary subsequence matching
  let ~325 rows of short generic English out-score real apps: `chr` returned
  *Advanced display* above *Google Chrome*, and `code` returned *Connected
  devices* above *Visual Studio Code*. Every other kind is unchanged.
- **One foreground path for the whole product.** The paste path no longer has
  its own `AttachThreadInput` loop and 400 ms ceiling; it calls the same
  verified switch chain window switching uses, with WS-6's verification and a
  450 ms ceiling (FR-2, WS-5). What stays paste-specific is hiding the overlay
  first, the settle before `Ctrl+V`, and the clipboard save and restore.
- **The launcher's shortcut is registered after the app index is warm**, or
  after 1.5 seconds, whichever is first, with the tray reading
  `Flux — starting…` until then (PA-32).
- **Ten Settings pages** replace the single page: General, Search, Windows,
  Clipboard, Snippets, Commands, Appearance, Privacy, Diagnostics and About.
  Onboarding grew to seven steps, gained the clipboard question, and can be
  re-run from Diagnostics.

### Removed


- **Mission Control.** The separate Exposé-style view was built, shipped and
  removed at the product owner's request. Window switching lives in the
  overlay's result list and the active-apps strip instead, which is where a
  launcher's answer to "go to the thing I already have open" belongs. The
  removal is recorded as a non-goal so it is not re-proposed.
- **The second global hotkey slot.** `Hotkeys { launcher, mission }` and its
  `Slot` enum went with Mission Control: the launcher's registration is a
  single `Option<Shortcut>` again, so there is no unused slot for a rebind to
  fail into. KB-1's other shortcuts are a separate map keyed by slot, because
  losing one of those costs a feature while losing the launcher costs the way
  into the app.
- **The NSIS installer.** `bundle.targets` is `["msi"]` (PA-12). NSIS is an
  antivirus false-positive magnet, and its per-user `%LocalAppData%\<product>`
  default is the same folder as Flux's local data root and is not a location
  `uiAccess` can be installed to. Uninstall an NSIS-installed Flux before
  installing the MSI.
- **Closing a window from the overlay.** Both bindings that offered it were
  removed: a destructive action on a foreign window, reached from a fuzzy row,
  is not a launcher's to offer. `Ctrl+Enter` on a window row is placement
  instead.

### Fixed


- **35 of 171 Start Menu shortcuts came back.** The app index kept only the
  shortcuts carrying a plain filesystem path, which silently dropped a third of
  the Start Menu — Task Manager, Command Prompt, both PowerShell ISEs, System
  Configuration, System Information, Services, Task Scheduler, WSL, Narrator,
  Magnify and On-Screen Keyboard among them. It now reads a shortcut's IDList
  through the shell, and an MSI advertised shortcut through the installer
  (SI-22).
- **Control Panel rows are no longer retired the first time you open one.**
  `control.exe` exits 1 for all forty applets on Windows 11 26200 even when the
  applet is on the screen, so the exit code SI-43 was built on carries no
  information. Only a launcher that never started retires a row now (SI-43).
- **High contrast.** Three surfaces drew their own colours through the Windows
  high-contrast themes and one lost its focus ring; all four are fixed, and the
  sweep is now a measurement rather than a review by eye (AX-12, AX-14).
- **The Settings rail scrolls** when the window is short, instead of putting
  the last pages out of reach.
- **Every interactive target is at least 24 px** on its short side, enumerated
  across the whole surface rather than sampled (AX-13).
- **A capture that never answers no longer wedges the ladder.** Each live
  thumbnail tier carries a 750 ms ceiling; a `PrintWindow` into a window that is
  not pumping messages is left to finish on its own thread while the ladder
  moves on, and the miss is counted (PA-24).
- **Idle memory has a gate rather than an anecdote.** The release script pins
  the configuration it measures — the shipped default widget layer — and gates
  on resident private working set: 137.4 MB against the 150 MB ceiling. Nine
  cards reads 240.1 MB and is a recorded residual (PA-29).

- **The first keystroke after the hotkey is never dropped** (PA-32). The overlay
  appears the instant the hotkey fires, which can be before the app has finished
  starting — so anything typed in that gap used to land nowhere. Two changes fix
  it: the shortcut is not registered until the app index is in memory (or 1.5
  seconds have passed, whichever comes first, with the tray reading
  `Flux — starting…` until then), and a buffer in the page itself catches
  anything typed before the search field exists and replays it.
- **A superseded search stops immediately** instead of finishing and having its
  answer thrown away (PA-33). Every keystroke starts a new generation, and work
  from an older one abandons at its next checkpoint.

### Security


- **The build is reproducible.** Eight clean links of one commit produced three
  distinct binaries; the cause was the release profile's sixteen codegen units,
  which rustc does not partition deterministically for a crate this size. With
  `codegen-units = 1` eight clean links produce one binary, and CI's
  `reproducible` job is a gate rather than a coin. Path-independence is still
  owed: `trim-paths` is unstable on the pinned toolchain (PA-62).
- **CI asserts no private virtual-desktop interface** enters the tree — source,
  manifest or lockfile — while permitting the three documented
  `IVirtualDesktopManager` methods the badge is built on (SI-33).
- **The keyboard hook's bench checks both clauses** of its budget, p99 and the
  0.2 ms ceiling. Only the p99 was asserted before, and the ceiling is the half
  Windows enforces by removing the hook silently (SN-5).

- **There is still no telemetry, and now it is checked rather than promised.**
  CI fails the build if an HTTP client enters the dependency tree, if an
  analytics package enters the npm tree, or if any source file names a host that
  is not on an explicit allow-list (PA-52). There is no analytics endpoint, no
  crash-reporting service, and no "anonymous usage statistics" toggle — not even
  one defaulted to off.
- `cargo deny`, `cargo audit` and `npm audit` run on every pull request and
  block on any High or Critical advisory (PA-61). The Rust toolchain and the
  Node version are pinned, and builds use `--locked`.
- **The clipboard store is sealed with DPAPI at user scope**, and content an
  application marks as excluded is dropped before its payload is fetched, so
  nothing is written for it at all (CL-5, PA-43). Password managers are
  excluded by default, and Flux never touches Windows' own clipboard history
  setting; a CI grep asserts that registry value is only ever read (CL-20).
- **The keyboard hook is gated, justified and watchdogged.** It is installed
  only with expansion enabled and a triggered snippet present, the buffer is
  bounded at 64 units and never persisted or logged, the procedure's contents
  are held to a grepped region CI enforces (SN-5), and every low-level hook API
  in the tree carries an approved `// av-exempt:` justification (PA-19).
- **CI gates the release, not just the tests.** `cargo clippy --all-targets -D
  warnings` and `cargo fmt --check` block the build; so do an MSI over the
  12 MB ceiling or an installed footprint over 40 MB (PA-30), a settings
  catalogue that does not match what its source compiles to, and the three
  version manifests disagreeing (PA-22).

## [0.1.0] - 2026-08-22

The pre-production build, recorded here so every shipped feature has a
changelog home. The desktop widget layer, the widget themes and the overlay's
two layouts all arrived in this line of work and are still in 0.2.0.

### Added

- **A desktop widget layer.** Cards that live *on* the desktop rather than over
  it: always at the bottom of the z-order, never in the taskbar, never taking
  focus. Off by default, switched on in Settings. The first cut stacked every
  card in one panel; it became a window per card, labelled `widget-<card>`, so
  the clock can sit in one corner and the meters in another. Each window runs
  the same bundle behind `?view=widget`, so there is one Vite input and one copy
  of the theme.
- **Cards you can handle.** A card is dragged by the grip at its head, sized by
  the corner at its foot, and opens on a click to a second reading: the clock to
  a month calendar, the meters to the quantities behind the percentages, the
  weather to a six-hour strip. Position is saved per card in physical pixels,
  because this webview lays out about 1.22x finer than Windows reports and a
  logical round trip clipped the card; size is saved as a scale multiplier on
  the card's drawn size.
- **Nine cards.** Clock, system meters, weather, recents and a launch strip of
  pinned apps, then sound and now-playing, reminders and to-dos, workspaces, and
  a tools card. The launch strip is icons and a plus, with a green dot on a
  running app; the tools card carries seventeen Windows actions the user picks
  from, and restart, shutdown and sleep are absent from the catalogue and
  unaddable because furniture must not be able to take the machine down on one
  stray click. The pure half of all of it (week grids, package matching, tile
  sizing, duration and storage formatting) lives in `widgetFacts.ts` behind its
  own tests.
- **Nine widget themes.** Slate, Glass, Carbon, Paper, Everforest, Kanagawa,
  Dawn, Matrix and Halftone. A theme is a block of CSS and one entry in
  `widgetTheme.ts`: every card is written against `--w-bg`, `--w-font`,
  `--w-ring`, `--w-radius` and their neighbours and names no colour, face or
  corner of its own. Each sets its text face, its numerals, its edge and its
  corner, so the themes differ in more than shade. Matrix and Halftone are one
  dotted variable face in two materials, lit and printed, and only readouts and
  labels are dotted. Slate is the fallback, so an install that never chose looks
  unchanged.
- **The now-playing card takes its colours from the cover**, as a gradient of
  the two colours the artwork is actually made of rather than one average, and
  resolves a packaged media session's AppUserModelID through the shell to the
  logo Explorer draws.
- **Two overlay layouts.** `workbench` is the shipped composition and the
  fallback for any config that does not name one; `sheet` is a single column
  with the search field and its results and nothing else. One setting rather
  than a switch per panel.
- **Real icons everywhere.** Packaged apps render through
  `IShellItemImageFactory` instead of carrying no icon at all, and recent files
  carry their file-type icon from the same cache.

### Fixed

- **Switching a widget on froze the whole app.** Building a webview needs the
  main thread's message loop to pump, and a synchronous command is called inline
  from the IPC handler on that same thread; reconciliation now runs on the event
  loop's own turn from a worker.
- **The widget switch could never turn the layer on.** Reconciliation read the
  flag back off disk while the file still said off, computed "no cards wanted"
  and closed everything instead of opening it.
- **A widget could not be dragged at all.** Tauri 2.11 treats a bare
  `data-tauri-drag-region` as self-only and the attribute sat on a root the card
  covered completely, so no pixel of any widget was draggable.
- **A card whose saved position fell off every screen** is placed back in the
  default column instead of being dragged somewhere its owner never put it.
- **A failed read of the to-do list wrote an empty one over it.**
- **Pressing a button on the active-apps strip pinned it out of the stack.**
