# Flux

**Launch. Switch. Control.**

Flux is a full-screen overlay launcher for Windows 11. It lives in the system
tray, stays out of the way, and comes forward on one keystroke: a dimmed sheet
over the whole desktop with a search field at the top, your pinned apps and
recent files in the middle, Windows tools and live machine stats down the right,
and power controls, workspaces and a switcher for everything currently running
along the bottom. Pick something, and it gets out of the way again.

## Features

- **Fuzzy search** over Start Menu apps, Store apps, recent files and Flux's own
  tools, with keyboard-only navigation and Enter to launch. All four sources are
  ranked in one pool by how well they match what you typed *and* how often and
  recently you launch them, so the thing you actually use rises to the top
  between comparable matches. When nothing matches at all, the only row offered
  is a web search for the query on Google — except while the app index is still
  being read, when the list says "Indexing apps…" instead of offering the web
  for a search that has not actually happened yet.
- **Pinned grid** of up to nine apps, launchable directly with `Alt+1`–`Alt+9`
  and reorderable from the tile's right-click menu.
- **Recent files** read from the Windows Recent folder, newest first, with dead
  shortcuts filtered out.
- **Tools grid**: Terminal, Snipping Tool, Calculator, Clipboard history, Screen
  recorder, and Flux's own Settings.
- **System panel**: CPU, RAM and SSD usage rings plus the associated Wi-Fi
  network, refreshed while the overlay is open and idle while it is not.
- **Quick actions**: lock, sleep, shut down, restart, clipboard history,
  screenshot, microphone mute and volume — four labelled groups of two rather
  than a row of unlabelled glyphs, with the everyday actions on the first row
  and the power ones on the second. The destructive ones ask first.
- **Workspaces**: name a set of apps and launch them together.
- **Active apps**: every visible top-level window, click to focus it.
- **Mission Control**: a second global shortcut opens a full-screen grid of every
  open window, each captured as a thumbnail that cross-fades in as it arrives.
  A visible filter field in the header takes what you type, arrow keys move,
  Enter or a click switches and dismisses. Nothing open, or a filter that matches
  nothing, says so rather than showing an empty grid.
- **Appearance**, three separate choices rather than one bundled theme: six
  **accent** colours, three **surface** treatments for how panels are drawn
  (glass, solid, minimal) and four **motion** presets from `instant` to
  `cinematic`, with a live preview in Settings that replays under whatever is
  selected.
- **Settings** for the hotkey, autostart, appearance, background dim, pins and
  workspaces, all applied live.
- **First-run onboarding**: five steps that pick an accent and a motion preset,
  set the hotkey, pick pins and build an optional first workspace.
- **Failure is visible.** An action that fails — a launch, a power command, a
  capture, an autostart toggle — puts a dismissable red strip at the top of the
  overlay saying so, instead of the window simply staying open and leaving a
  failed click indistinguishable from one that never registered.

## Keys

| Key | Does |
| --- | --- |
| `Ctrl+Space` | Show or hide the overlay (rebindable in Settings) |
| `Ctrl+Alt+Space` | Show or hide Mission Control (rebindable in Settings) |
| `Alt+1` … `Alt+9` | Launch the pin in that slot |
| `Esc` | Clear the search query, or dismiss the overlay when it is already empty |
| `↑` `↓` `Enter` | Move through search results and launch |

Either shortcut is a toggle: pressing it while its own view is on screen puts
Flux away, and pressing it while the other view is up switches between them
without hiding.

Inside the Mission Control grid:

| Key | Does |
| --- | --- |
| `←` `→` | Move one tile, wrapping around the whole list |
| `↑` `↓` | Move one row, stopping rather than wrapping at the top and bottom |
| `Enter` | Switch to the selected window and dismiss Flux |
| any character | Filter the grid by window title and executable name |
| `Backspace` | Delete the last character of the filter |
| `Esc` | Clear the filter, or dismiss Flux when the filter is already empty |

Clicking a tile does what Enter does, and hovering one moves the selection.
"Back to launcher" in the header returns to the overlay without hiding.

## Development

```
npm install
npm run tauri dev     # run the app against the Vite dev server
npm test              # frontend tests (vitest)
npm run build         # typecheck + production frontend bundle
```

```
cd src-tauri
cargo test                # Rust tests
cargo test -- --ignored   # plus the ones that touch the real machine
```

A handful of Rust tests are `#[ignore]`d because they read the real Start Menu,
the real Recent folder, live CPU and disk counters or the live window list. They
are useful on a developer's machine and meaningless anywhere else, hence opt-in.

### Release build

```
npm run tauri build
```

Produces `src-tauri/target/release/flux.exe` plus two installers:

- `src-tauri/target/release/bundle/msi/Flux_<version>_x64_en-US.msi`
- `src-tauri/target/release/bundle/nsis/Flux_<version>_x64-setup.exe`

`scripts/verify-release.ps1` drives the built exe through hotkey, search, Esc and
Settings and drops screenshots in `%TEMP%\flux-verify`; `scripts/verify-tray.ps1`
finds the tray icon in the hidden-icons flyout and quits from its menu. Both are
smoke-test aids, not part of the app.

### App icon

`scripts/make-icon.ps1` regenerates the source mark at
`src-tauri/icons/flux-source.png` using System.Drawing, so no image tooling has
to be installed. Feed it back through
`npm run tauri icon src-tauri/icons/flux-source.png` to rebuild the platform
icon set.

## Configuration

Settings live at `%APPDATA%\com.flux.launcher\flux.config.json`:

```json
{
  "onboarded": true,
  "hotkey": "Ctrl+Space",
  "mission_hotkey": "Ctrl+Alt+Space",
  "accent": "amber",
  "surface": "glass",
  "motion": "subtle",
  "autostart": false,
  "opacity": 0.85,
  "pins": ["C:\\Path\\To\\App.lnk"],
  "workspaces": [{ "name": "Work", "icon": "code", "apps": ["C:\\Path\\To\\App.lnk"] }]
}
```

Every field has a default, so a partial file is filled in rather than rejected —
which also means a misspelled key is ignored rather than reported. The file must
be UTF-8; a BOM is tolerated, a UTF-16 save from an editor is not. A file that
does not parse is moved aside to `flux.config.json.bak` and defaults are used, so
a bad hand-edit costs you the settings but never the app. There is one backup
slot: if a `.bak` already exists it is kept, and the newly corrupted file is left
where it is for the next save to replace — the older, likelier-good copy wins.
Extracted app icons are
cached next to it in `%APPDATA%\com.flux.launcher\icons`; deleting that folder is
safe and it refills itself.

### Appearance

Three independent fields, each resolved when it is read rather than validated
when it is written:

| Field | Values | Default |
| --- | --- | --- |
| `accent` | `amber`, `violet`, `cyan`, `emerald`, `rose`, `slate` | `amber` |
| `surface` | `glass`, `solid`, `minimal` | `glass` |
| `motion` | `instant`, `subtle`, `smooth`, `cinematic` | `subtle` |

`accent` also still accepts the two names it had before there were six colours:
`orange` reads as `amber` and `purple` as `violet`, so an existing file keeps
working and no migration is written — which is why a config Flux writes from
scratch still says `orange` and still paints amber. An unrecognised value on any of the three
falls back to that axis's default rather than breaking the UI — a hand-edited
`"chartreuse"` paints amber, not an untokenised overlay.

`surface` is how a panel is drawn: `glass` is translucent and blurred, `solid`
is opaque with no blur (for legibility over busy wallpapers, and for machines
where backdrop blur is expensive), `minimal` is an outline with no fill.

`motion` scales the whole animation vocabulary. `subtle` is exactly the
behaviour Flux had before presets existed, so an existing install moves
identically until it is changed; `instant` removes animation entirely. Every
preset is held inside a 500ms end-to-end entrance budget, because a launcher
that makes you wait is broken however good the wait looks.

**Asking Windows for less motion overrides all of this.** The OS reduced-motion
preference collapses transforms and layout animation whatever preset is
selected; `instant` exists for people who want the same result without setting
an OS-wide preference.

Search ranking history lives beside the settings in
`%APPDATA%\com.flux.launcher\usage.json`: one entry per thing you have launched
from the search bar, keyed the way the result list keys it (`app:<path or
AUMID>`, `file:<path>`, `tool:<id>`, `web`), each holding a launch `count` and a
`last_used_ms` timestamp. It is deliberately *not* part of `flux.config.json` —
it is rewritten on every launch, and a counter file going bad should never be
able to cost you your pins. Nothing but result ordering reads it, so deleting it
is free: search goes back to ranking on match quality alone and the file rebuilds
itself as you launch things. It is capped at 500 entries, the least recently used
dropped first, so it cannot grow forever on one-off files. Pinning an app in
add-mode is not a launch and is not recorded.

## Known issues

- **Hotkey contention.** Both defaults are popular — `Ctrl+Space` goes to IME
  switching, ChatGPT Desktop and several editors, and `Ctrl+Alt+Space` is taken
  by its share of apps too — and whoever registers a combination first wins.
  Flux cannot take one that is already gone, so that shortcut simply does
  nothing. Settings → General → Shortcuts says so inline underneath the row
  rather than leaving the field looking healthy, and rebinding takes effect
  immediately, with no restart. Losing one shortcut never costs you the other,
  and the tray icon is always a way in. The two must also differ from each
  other: give them the same combination and Mission Control is left unbound,
  because the launcher is registered first.
- **Some windows cannot be captured.** Protected or DRM content and some
  exclusive-fullscreen games hand back a blank frame, and Flux would rather show
  you nothing than a black rectangle: a capture that comes back one flat colour
  is discarded and the tile falls back to the app's icon and title. That is the
  tile's final state, not a thumbnail still loading. Minimized windows are never
  captured at all — there is nothing on screen to copy — so they are listed with
  a "Minimized" badge and the same icon card; clicking one still restores it.
- **One contrast corner is short of full AA.** Text colour is three tiers
  (`--text-primary/secondary/tertiary`), measured by compositing the real stack
  of wallpaper, dim, panel and text. Every surface, dim and wallpaper
  combination clears 4.5:1 except one: `theme.css` records that "Glass at dim
  0.5 over a *pure white* wallpaper composites the panel to rgb(64 64 67), where
  tertiary lands at 4.11:1 — large-text AA, not AA." Dim 0.5 is the slider's
  minimum, so that is the single worst case rather than a typical one, and the
  tier it replaced was at 2.7:1 there. Lifting tertiary to ~0.56, or giving
  glass the dim floor `minimal` already has, is the fix.
- **A hung window can park a Mission Control tile.** Captures run a few at a
  time and `captureWindow` has no deadline, so a process that has stopped
  answering leaves its worker waiting: most of the grid fills in and a tile or
  two stays on its placeholder for the rest of the showing. Racing each capture
  against a timeout is the fix.
- **Not every text colour is on the new tiers yet.** The three text tiers landed
  across the files the design review touched; the remaining ad-hoc
  `text-white/NN` values elsewhere are a later mechanical pass, and until then a
  couple of quiet labels are still darker than the tertiary floor.
- **Advertised shortcuts are missed.** Store/UWP apps now come from
  `shell:AppsFolder` and appear normally — Notepad and Calculator among them —
  but the Start Menu half of the index still reads `.lnk` files itself, and a
  shortcut that carries its target only as a shell item list rather than a path
  resolves to nothing and is skipped. MSI advertised shortcuts are the usual
  case, and Windows' own `System Tools\Command Prompt.lnk` is one: it is on disk,
  it opens fine from Explorer, and Flux does not list it. Walking the ItemIDList
  is the fix.
- **Store apps show a letter, not their real icon.** Deliberate: `systemicons`
  extracts an icon from a file path, and a packaged app is identified by an
  AppUserModelID with no executable behind it, so there is nothing to extract
  from. Those rows get the same letter avatar any icon-less entry gets, and their
  second line reads "Store app". Reading the logo out of the package manifest is
  the upgrade path.
- **Elevated windows are skipped.** The active-apps switcher cannot read the
  executable path of a process running as administrator, so those windows are
  left out rather than listed blank.
- **Wi-Fi means associated, not online.** The network tile reports the SSID
  Windows has joined; a joined network with no internet access still shows up.
- **Some icons show a letter instead.** Windows hands back a blank icon for a few
  executables (7-Zip's `7zFM.exe` among them). Flux detects the blank and draws
  the app's initial, which is deliberate rather than a failed extraction.

## Architecture

A Tauri 2 shell around a React 19 frontend: one always-created, always-on-top,
transparent, undecorated full-screen window that is shown and hidden rather than
opened and closed, so the overlay is instant every time.

The Rust side is small and split by concern — `config` (load and atomic save),
`apps` (Start Menu indexing, shortcut resolution, icon extraction and caching),
`recent` (the Recent folder), `stats` (CPU/RAM/disk via sysinfo, SSID via
netsh), `actions` (power, capture, audio endpoints), `windows_list` (window
enumeration and focus), `thumbs` (window capture to a JPEG data URL, via
`PrintWindow` and a GDI `StretchBlt` downscale), with `lib.rs` owning the tray,
both global shortcuts and the show/hide lifecycle. The frontend reaches Rust
only through the commands registered there.

Which view a showing draws is Rust's to name: `lib.rs` emits `flux:open-view`
just before it shows the window, so the Mission Control shortcut and the tray's
Settings item land on their own view rather than always on the launcher.

Frontend: React 19, Tailwind v4, framer-motion, Vite. Reduced motion is honoured
through `MotionConfig reducedMotion="user"`.

### The design system

`src/theme.css` holds the tokens and is the only place a colour or a type size
is decided:

- **Type is six named steps**, not nine inline sizes. `--text-input` is
  deliberately the largest thing in the resting overlay — the search field is
  what the hotkey was pressed for, and it used to sit at the same 14px as a
  filename. `.flux-eyebrow` and `.flux-eyebrow-quiet` are the one recipe for a
  caps section heading, in two ranks, so the panels stop shouting at each other
  at identical volume.
- **Text is three tiers.** `--text-primary`, `--text-secondary` and
  `--text-tertiary` replace a ladder that ran down to `text-white/25`; tertiary
  is the quietest text allowed.
- **Panels are subtractive.** All three surface fills are a dark tint at partial
  alpha, so a panel's luminance is bounded whatever the desktop behind it is
  doing. The glass fill used to be additive white, which made every contrast
  number in the app a function of the user's wallpaper.
- **`--accent` and `--accent-text` are split**, as are `--danger` and
  `--danger-text`: a fill colour measured against the panel it sits on is not a
  text colour, and reusing one as the other is how a warning ends up at 3.2:1.
- **Motion is beat-indexed.** `src/lib/motion.ts` is a preset builder reached
  through `useMotion()`; sections declare which of `SECTION_BEATS` they arrive
  on, so the entrance leads with the search field rather than with whatever the
  reconciler registered first. A test derived from `SECTION_BEATS` holds every
  preset inside the 500ms budget.
- **The overlay scrolls.** A `short` viewport variant (`max-height: 700px`)
  rearranges the columns and a real scroll container carries the overflow, so a
  1366×768 laptop at 125% scaling no longer has its bottom row and footer
  silently clipped off the screen.
