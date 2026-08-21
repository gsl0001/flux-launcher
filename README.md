# Flux

**Launch. Switch. Control.**

Flux is a full-screen overlay launcher for Windows 11. It lives in the system
tray, stays out of the way, and comes forward on one keystroke: a dimmed sheet
over the whole desktop with a search field at the top, your pinned apps and
recent files in the middle, Windows tools and live machine stats down the right,
and power controls, workspaces and a switcher for everything currently running
along the bottom. Pick something, and it gets out of the way again.

## Features

- **Fuzzy search** over Start Menu apps, recent files and Flux's own tools, with
  keyboard-only navigation and Enter to launch.
- **Pinned grid** of up to nine apps, launchable directly with `Alt+1`–`Alt+9`
  and reorderable from the tile's right-click menu.
- **Recent files** read from the Windows Recent folder, newest first, with dead
  shortcuts filtered out.
- **Tools grid**: Terminal, Snipping Tool, Calculator, Clipboard history, Screen
  recorder, and Flux's own Settings.
- **System panel**: CPU, RAM and SSD usage rings plus the associated Wi-Fi
  network, refreshed while the overlay is open and idle while it is not.
- **Quick actions**: lock, sleep, shut down, restart, clipboard history,
  screenshot, microphone mute and volume. The destructive ones ask first.
- **Workspaces**: name a set of apps and launch them together.
- **Active apps**: every visible top-level window, click to focus it.
- **Settings** for the hotkey, autostart, accent colour, background dim, pins and
  workspaces, all applied live.
- **First-run onboarding**: four steps that set the hotkey, pick pins and build
  an optional first workspace.

## Keys

| Key | Does |
| --- | --- |
| `Ctrl+Space` | Show or hide the overlay (rebindable in Settings) |
| `Alt+1` … `Alt+9` | Launch the pin in that slot |
| `Esc` | Clear the search query, or dismiss the overlay when it is already empty |
| `↑` `↓` `Enter` | Move through search results and launch |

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
  "accent": "orange",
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

## Known issues

- **Hotkey contention.** `Ctrl+Space` is popular — IME switching, ChatGPT
  Desktop and several editors all want it, and whoever registers it first wins.
  If Flux's hotkey does nothing, rebind it under Settings → General → Shortcut;
  the change takes effect immediately, no restart.
- **Win32 apps only.** The index reads `.lnk` shortcuts from the Start Menu, so
  Store/UWP apps do not appear, and neither do MSI advertised shortcuts that
  carry their target only as a shell item list.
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
enumeration and focus), with `lib.rs` owning the tray, the global shortcut and
the show/hide lifecycle. The frontend reaches Rust only through the commands
registered there.

Frontend: React 19, Tailwind v4, framer-motion, Vite. Reduced motion is honoured
through `MotionConfig reducedMotion="user"`.
