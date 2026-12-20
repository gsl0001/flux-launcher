# Flux — technical overview

> The user guide is the [README](../README.md). This page is the detailed reference: requirement IDs, internals and CI gates.

Flux is a local launcher for Windows that switches to the window you already
have open instead of starting a second copy, reaches Windows Settings pages and
Control Panel applets by name, previews a file on the space bar, and keeps a
clipboard history and a set of snippets on the machine. It runs from the system
tray as one full-screen overlay that is shown and hidden rather than opened and
closed, and it can put a layer of widgets on the desktop underneath everything
else. There is no account, no subscription and no telemetry. The build makes
three kinds of network request and you ask for two of them yourself: the
update check, which you can turn off; the browser opening a web search you
pressed Enter on; and, only while the weather card is on, a place is set and Connect has been pressed,
Open-Meteo for that place and its forecast. `docs/PRIVACY-CLAUSES.md` maps
every sentence of the shipped privacy statement to the requirement behind it.
This is 0.2.0,
Horizon 1 of `docs/superpowers/specs/production/`. The elevated file indexer,
keyboard window placement and layout restore, and the signed `uiAccess` build
are Horizon 2; selection actions and OCR are Horizon 3.

## Install

`npm run tauri build` produces one artifact,
`src-tauri/target/release/bundle/msi/Flux_<version>_x64_en-US.msi` (PA-12). The
MSI installs per-machine to `%ProgramFiles%\Flux\`. It is a real artifact
rather than a plan: the MSI and its installed footprint are both weighed in CI
against PA-30's ceilings, and both steps produce a number rather than skipping.
Installing it needs an elevation prompt, so the install half of PA-12's
acceptance is a manual row (`docs/release/manual-matrix.md`, row 15) rather
than a CI one. The NSIS target is not
built: it installs per-user into `%LocalAppData%\Flux\`, which is Flux's own
local data root, and it would break the `uiAccess` install location Horizon 2
needs. If an earlier build installed Flux with NSIS, uninstall it before
running the MSI.

## The launcher

`Ctrl+Space` shows the overlay; pressing it again puts it away. Every default
chord below is `KB1_ROWS` in `src-tauri/src/lib.rs`, which is the registry
KB-1 defines. No combination uses the Windows key (WS-31), and a fallback is
offered where a default is known to collide.

| Action | Default | Fallback |
| --- | --- | --- |
| Show/hide the overlay | `Ctrl+Space` | `Alt+Space` |
| Clipboard history | `Ctrl+Alt+V` | `Ctrl+Shift+V` |
| Quick Look on the selection | `Ctrl+Alt+Space` | `Ctrl+Shift+Space` |
| Act on the selection | `Ctrl+Alt+A` | `Ctrl+Shift+A` |
| Cycle default audio output | `Ctrl+Alt+O` | `Ctrl+Shift+O` |
| Capture text on screen (OCR) | unbound | unbound |
| Place window: left half | `Ctrl+Alt+Left` | `Ctrl+Alt+Shift+[` |
| Place window: right half | `Ctrl+Alt+Right` | `Ctrl+Alt+Shift+]` |
| Place window: maximize | `Ctrl+Alt+Up` | `Ctrl+Shift+Alt+Up` |
| Place window: restore | `Ctrl+Alt+Down` | `Ctrl+Shift+Alt+Down` |
| Place window: quarters | `Ctrl+Alt+1` … `Ctrl+Alt+4` | — |
| Place window: centre | `Ctrl+Alt+5` | — |
| Place window: fill the work area | `Ctrl+Alt+6` | — |
| Move window to previous/next monitor | `Ctrl+Alt+Shift+Left` / `Right` | — |
| Restore this topology's layout | `Ctrl+Alt+Shift+R` | — |

The halves fallback is bracket keys rather than another arrow because some OEM
display-rotation drivers take `Ctrl+Alt+Arrow`, and the arrow spelling is
already the monitor-move default.

Three of those chords are registered by this build: the launcher, clipboard
history and the audio cycle. The rest are the registry KB-1 defines and
Settings shows; their features land with keyboard placement (Horizon 2) and
selection actions (Horizon 3). A chord another process already holds cannot be
taken, so Settings says so under the row instead of leaving the field looking
healthy, and rebinding takes effect with no restart.

Inside the overlay: `↑`/`↓` move the selection, `Enter` runs the primary
action, `Tab` opens the row's action menu, `→` expands a collapsed group,
`Space` previews when it cannot be part of the query (KB-9), and `Esc` clears
the query or dismisses the overlay when the query is already empty.
`Shift+Enter` and `Ctrl+Enter` run each row's alternates, which KB-8 fixes per
kind: on an app that is not running `Shift+Enter` launches it elevated, on the
web-search fallback it searches in a private window, and on a snippet it opens
Settings → Snippets on that snippet. One cell is still empty — `Ctrl+Enter` on
a window row is placement, which is Horizon 2.

## Search

One ranked pool holds every kind (SI-1): `app`, `window`, `setting`, `file`,
`snippet`, `action`, `tool`, plus `clip` in clipboard mode. The sources that
ship in 0.2 are Start Menu and packaged apps, open windows, the Windows
Settings and Control Panel catalogue, recent files and folders, snippets,
audio endpoints and quick toggles as action rows, built-in tools, and custom
`/` commands, with a web search offered only when nothing else matched. At
most eight rows are shown; `file` is capped at three, windows are bounded per
app, and the rest are uncapped (SI-68). Results do not reorder once the
selection has committed (PA-34).

- `/` opens the custom command list; commands are written on Settings →
  Commands.
- `//` enters clipboard mode. Clipboard entries never join the general pool
  (CL-16); when everything else is empty, a single "search clipboard history"
  row offers the mode.
- Setting rows are matched **word-anchored** (SI-38): every query token must
  be a prefix of a whole word of the title, alias or keyword, consumed left to
  right. Without it the catalogue's short generic English out-scores real apps
  (`chr` returned *Advanced display* above *Google Chrome*). Every other kind
  keeps ordinary subsequence matching.

Ranking is match score plus a frecency boost plus a kind prior; exactly two
priors are non-zero (SI-66).

## Window switching

A `window` row focuses the window you already have rather than launching a
second copy. The switch is one verified chain (WS-5, WS-6): it attaches thread
input, restores a minimized window, calls `SetForegroundWindow`, then polls
until the foreground actually is that window, with a 450 ms ceiling, and
returns a named outcome. A failure is never silent. A window that has closed,
one Windows refuses to raise, or an elevated window all produce a message in
the overlay's red strip. Elevated windows are enumerated, ranked and badged
`Elevated`, and the switch is refused until Horizon 2's signed `uiAccess`
build. `Shift+Enter` launches a new instance instead.

## Clipboard history

Capture is **off** until the user answers the one-time question in onboarding
(OB-7, CL-9); nothing is recorded before that. The store lives at
`%LocalAppData%\Flux\store\clipboard\`, sealed with DPAPI at user scope
(PA-43). Defaults are a 1 GiB byte budget (adjustable 128 MiB to 8 GiB), a
10,000-item ceiling and "until I delete it" retention. Content an application
marks as excluded is dropped before its payload is fetched, and nothing is
written for it, not even a placeholder row (CL-5).

`//` or `Ctrl+Alt+V` opens the history. `Enter` pastes into the window that had
focus before Flux, `Ctrl+Enter` pastes as plain text, `Shift+Enter` copies
without pasting, and `Delete` removes one entry immediately. Entries can be
pinned. Pasting hides the overlay, returns focus through the same verified
chain, settles, then sends `Ctrl+V`; a paste that fails after the overlay is
down raises a Windows notification, sets the tray tooltip and queues the
sentence for the next showing. Flux
never changes Windows' own clipboard history setting; `Win+V` is untouched
(CL-20).

## Snippets

Snippets are `{id, trigger, name, body, case_sensitive, word_boundary,
enabled}` in `%LocalAppData%\Flux\store\snippets.json`, and they do join the
general pool. Bodies carry placeholders: `{clipboard}`, `{date}`, `{time}`,
`{uuid}`, `{cursor}` and named fills. A named fill prompts inline, one at a
time, above the results (`FillPrompt.tsx`); `Enter` takes the next fill and
`Esc` cancels.

Typing a trigger expands it in place, but only with `snippets_expand_enabled`
on **and** at least one enabled snippet carrying a trigger, because a
keyboard hook that cannot fire should not be installed. Turning the flag off removes the hook
immediately. Bodies of 512 UTF-16 code units or fewer are typed with
`SendInput`; longer ones go through the clipboard and put the previous
clipboard back. Expansion is refused into a password field, into an excluded
application, and into an elevated window, where Flux says which application
blocked it rather than failing silently. Import accepts Flux JSON and Espanso
YAML.

## Quick Look

`Space` on a row opens a side panel when the key cannot be part of the query
(KB-9). Renderers: images, shell thumbnails, PDF in a sandboxed iframe on the
asset protocol, video and audio, folder listings, plain text with syntax
highlighting, and Markdown. Caps: 2 MiB of text read whole, or the first MiB
and last 256 KiB of anything larger; 128 MiB and 100 megapixels for images;
200 children per folder. Anything without a renderer gets a metadata card
saying so. Files are granted to the asset protocol one at a time at preview
time; the configured scope holds the icon cache only (PA-55).

## Audio and toggles

Audio output devices appear as `action` rows keyed on the endpoint GUID, so
renaming a device keeps its history. `Ctrl+Alt+O` cycles the default render
device through the favourites list, or through the active endpoints in
enumeration order, and announces the new device with a Windows notification and
the tray tooltip without summoning the overlay.
Quick toggles ship for Wi-Fi, Bluetooth, the power plan and dark mode, all on
documented APIs. Night light and Focus Assist sit behind
`quick_toggles_experimental` because the only way to set either is a registry
blob whose layout is undocumented; Flux parses it, refuses to write unless the
shape matches exactly, reads back after writing, and reverts and disables the
toggle on a mismatch.

## Desktop widgets

An optional layer of cards that sit *on* the desktop rather than over it, off
by default and switched on in Settings (`widgets` in the config). Each card the
user turns on gets its own window, labelled `widget-<card>`, over the same
bundle as the overlay: `src/main.tsx` reads `?view=widget` off the query string
and renders `src/views/WidgetWindow.tsx` instead of the app. One window per card
rather than one panel of stacked cards, so the clock can sit in one corner and
the meters in another.

Nine cards: clock, system meters, weather, recents, a launch strip of pinned
apps, sound and what is playing, reminders and to-dos, workspaces, and a tools
card of Windows actions the user picks. Clock and system are on by default.
Every card has a glance and an opened reading, and the opened one never restates
the collapsed one.

The windows are transparent, undecorated, shadowless, always at the bottom of
the z-order, kept out of the taskbar and never focused, which is what makes them
furniture rather than apps (`src-tauri/src/widgets.rs`). A card is dragged by
the grip at its head and sized by the corner at its foot; the position is saved
per card in physical pixels and the size as a scale multiplier on the card's
drawn size. A saved position that no longer lands on any screen is
treated as no position and the card goes back in the default column, so
unplugging a monitor cannot hide a widget. The set of open windows is
reconciled from the config rather than opened and closed call by call, and the
reconciliation runs on the main thread because building a webview from inside a
command handler deadlocks the message loop.

Twenty-three themes (Noir, Slate, Glass, Carbon, Paper, Everforest, Kanagawa,
Dawn, Matrix, Halftone, Aura, Holo, Gunmetal, Poster, Tokyo, Caelestia, Liquid,
Thermal, Toybox, Playroom, Prism, Pebble and Pebble Dark) each set one attribute on the widget root. No card names a colour, a
typeface or a corner: each is written against `--w-bg`, `--w-font`, `--w-ring`,
`--w-radius` and their neighbours, and a theme is a block of CSS plus one entry
in `src/lib/widgetTheme.ts`. Slate is the fallback, so a config that has never
chosen looks exactly as it did.

## Settings and onboarding

Ten pages: General, Search, Windows, Clipboard, Snippets, Commands,
Appearance, Privacy, Diagnostics, About. Onboarding runs seven steps: a
welcome, appearance, the hotkey, pins, an optional first workspace, the
clipboard question, and a page on search and speed. It can be re-run from
Diagnostics.

## Diagnostics and privacy

There is no telemetry and no analytics of any kind, and CI fails the build if
an HTTP client is linked into the Windows target (PA-52). Settings → Privacy
lists every store Flux writes with its live path and size, generated from the
same table as the specification, and a test walks the real data roots and fails
on anything on disk that no row claims (PR-2). "Delete everything Flux has
stored" removes every store and leaves a freshly written default config
(PR-3). Settings → Diagnostics shows capture, audio and toggle read-outs and
latency percentiles, copies a diagnostics block to the clipboard, and saves a
bundle of redacted logs and a reduced config to a path the user picks (PA-51).
Logs are redacted at write time: basenames rather than full paths at INFO,
`%USERPROFILE%` substituted, and search queries never logged (PA-47).

## Data locations

- `%AppData%\com.flux.launcher\`: `flux.config.json` and its backups,
  `usage.json`, `notes.json`, `settings-index.user.json`, `icons\`
- `%LocalAppData%\Flux\`: `store\` (clipboard, snippets), `cache\`, `logs\`
  (5 files x 5 MB), `crashes\` (10 files)

## Development

```
npm ci
npm run tauri dev     # the app against the Vite dev server
npm run build         # typecheck + production frontend bundle
```

Verify, the whole tree:

```
npm ci && npm run build && npx tsc --noEmit && npx vitest run --no-file-parallelism
cd src-tauri && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
```

`npm run build` first because the bundle-size tests read `dist/`. Some Rust
tests are `#[ignore]`d because they read the real Start Menu, the real Recent
folder, live counters or the live window list; run them with
`cargo test -- --ignored`.

## CI gates

`.github/workflows/ci.yml` fails the build on any of: typecheck, vitest, cargo
test, `cargo clippy --all-targets -D warnings`, `cargo fmt --check`; an MSI
over the 12 MB ceiling or an installed footprint over 40 MB (PA-30); a
disallowed call inside the hook procedure's grepped region (SN-5); a
`SetWindowsHookEx`/`CreateRemoteThread`/`WriteProcessMemory`/`VirtualAllocEx`
hit without an approved `// av-exempt:` justification (PA-19); a committed
settings catalogue that does not match what `settings-index.toml` compiles to;
any write to Windows' own clipboard history setting (CL-20); the three
manifests disagreeing on the version (PA-22); and `reqwest`, `hyper`, `ureq`,
`tokio-tungstenite` or `isahc` linked into the Windows target (PA-52). Separate
jobs run `cargo deny`, `cargo audit` and `npm audit`, and report the dist size.

## Known issues

`docs/KNOWN-ISSUES.md` records every deviation from the specification and every
residual this build ships with.

## Architecture

A Tauri 2 shell around a React 19 frontend. The overlay is one always-created,
always-on-top, transparent, undecorated full-screen window, shown and hidden
rather than opened and closed, so it is instant every time. The desktop widgets
are the other windows this build creates: one per switched-on card, transparent
and undecorated like the overlay but always at the *bottom* of the z-order and
never focused, opened and closed as cards are turned on and off. Rust owns the tray,
the global shortcuts, the show/hide lifecycle and which view a showing draws;
the frontend reaches Rust only through the registered commands. The ranked pool
is built in the frontend (`src/lib/buildResults.ts`) over the source interface
in `src/lib/sources/`.
