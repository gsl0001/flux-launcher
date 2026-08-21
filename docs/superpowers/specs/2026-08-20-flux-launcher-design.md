# Flux â€” Windows Launcher: Design Spec

Date: 2026-08-20
Status: awaiting user approval
Repo: C:\spy\contol-hud

## What it is

Flux is a full-screen overlay launcher for Windows 11, resident in the system
tray. A global hotkey (default Ctrl+Space, configurable) toggles a
transparent, always-on-top overlay that dims the desktop; Esc closes it. It
launches apps, opens recent files, runs system quick actions, shows live
system stats, and switches between named workspaces.

Visual target: the orange full-overlay mockup is the blueprint. The right
panel is replaced by the purple mockup's Tools grid and System widgets.
Orange accent, dark glassmorphism cards, rounded corners, Inter-style
typography.

## Stack

- Tauri 2 (Rust backend) + React 18 + Vite + Tailwind CSS
- framer-motion for all animations
- tauri-plugin-global-shortcut (hotkey), tauri-plugin-autostart (run at login)
- sysinfo crate (CPU/RAM/disk), windows crate (Win32 calls)
- State persisted as one JSON config file in the Tauri app-data dir

## Layout (single overlay window)

- **Center panel**: left icon rail (Search, Pinned, Files, Terminal,
  Settingsâ€¦), search bar with fuzzy search over apps + recent files +
  tools, Pinned app grid (digits 1â€“9 launch by position), Recent files
  list with paths and relative timestamps, page dots when pins overflow.
- **Right panel**: Tools grid (Terminal, Snipping Tool, Calculator,
  Clipboard, Screen Record, Settings) and System widgets â€” CPU / RAM / SSD
  animated rings, Wi-Fi SSID + connected status.
- **Bottom**: Quick Actions bar (Lock, Sleep, Shutdown, Restart, Clipboard,
  Screenshot, Mic Mute, Volume, Wi-Fi), Workspaces list with + button,
  Active Apps strip, Pro Tip footer with Settings shortcut.
- **Footer/status**: "Flux is active" badge, version, "Press Esc to close".

## Features

### App index & search
Rust scans Start Menu `.lnk` files (user + all-users) at startup and on a
refresh command, resolves targets, extracts icons (PNG cache on disk).
Frontend does fuzzy search (fzf-style scoring, no heavy dep) across apps,
recent files, tools, and quick actions. Enter launches the top hit;
arrow keys navigate; digits 1â€“9 launch pinned items.

### Recent files
Rust reads `%APPDATA%\Microsoft\Windows\Recent`, resolves `.lnk` targets,
filters dead targets, sorts by modified time. Clicking opens with the
default app.

### Pinned apps
User-curated grid, add from search results or Settings, drag to reorder,
remove via context menu. Persisted in config JSON.

### Workspaces
Named groups (Development, Designâ€¦) each holding a list of apps. Click =
launch all apps in the group (skip ones already running). Create/edit in
Settings or via the + button. Active workspace is highlighted.

### System stats
CPU %, RAM %, SSD usage as animated progress rings, polled every 2s while
the overlay is visible (no polling while hidden). Wi-Fi SSID via
`netsh wlan show interfaces`.

### Quick actions
Lock (`LockWorkStation`), Sleep (`SetSuspendState`), Shutdown / Restart
(`shutdown.exe`, with a confirm dialog inside the overlay), Clipboard
(opens Windows clipboard history), Screenshot (`ms-screenclip:`), Mic mute
toggle and master volume slider (Core Audio via windows crate), Wi-Fi
status toggle. Destructive actions (shutdown/restart) always confirm.

### Active apps
`EnumWindows` for visible top-level windows â†’ title + process icon cards;
click focuses that window (`SetForegroundWindow`). Icon cards, not live
DWM thumbnails (v1 simplification, marked in code).

### Settings interface
A Settings view inside the overlay (gear icons all route here):
- General: hotkey capture field, launch at startup, accent color
  (orange default, purple alternative), overlay opacity/blur level.
- Pins: add/remove/reorder pinned apps.
- Workspaces: create/rename/delete groups, manage their app lists.
- About: version, config file location, "re-run onboarding".
All changes apply live and persist to the config JSON.

### Onboarding (first run)
Animated 4-step wizard shown when no config file exists:
1. Welcome â€” logo, "Launch. Switch. Control." intro.
2. Hotkey â€” keep Ctrl+Space or capture a custom one.
3. Pins â€” pick starting pinned apps from the freshly built index.
4. Workspace â€” optionally create a first workspace; finish â†’ sets
   onboarded flag, enables autostart (opt-out checkbox), opens the main
   overlay.

### Animations
framer-motion throughout: overlay fade+scale on open/close, staggered card
entrance per section, hover lift on tiles, animated ring fills, smooth
layout transitions when reordering pins, wizard step slide transitions.
All â‰¤250ms, interruptible; respects `prefers-reduced-motion`.

## Architecture

- `src/` React app: `views/` (Overlay, Settings, Onboarding), `components/`
  (SearchBar, PinnedGrid, RecentFiles, ToolsGrid, SystemRings,
  QuickActions, WorkspaceBar, ActiveApps), `lib/` (fuzzy search, config
  hooks, Tauri command wrappers).
- `src-tauri/src/` Rust: `apps.rs` (index + launch), `recent.rs`,
  `stats.rs`, `actions.rs`, `windows_list.rs`, `config.rs`. Each exposes
  Tauri commands; frontend is the only consumer.
- One window, three views switched in React. Tray icon with Open/Settings/
  Quit menu.

## Error handling

Rust commands return `Result<T, String>`; frontend shows non-blocking toast
on failure and degrades (e.g., stats widget shows "â€”" if a probe fails).
Dead `.lnk` targets are skipped silently. Config JSON parse failure â†’ back
up the bad file, regenerate defaults, surface a toast.

## Testing

- Rust unit tests: `.lnk` parsing, recent-files resolution, config
  load/migrate/backup path.
- Smoke check: `apps::index()` returns > 0 entries on a real machine.
- Frontend: one test for fuzzy-search ranking.
No E2E harness in v1.

## Deliberate v1 simplifications (marked `ponytail:` in code)

- Active Apps = icon cards, upgrade path: DWM thumbnail API.
- Win32 `.lnk` apps only; UWP/Store app indexing later if missed.
- Clipboard tile opens Windows clipboard history, not a custom manager.
- Screen Record tile launches Snipping Tool's recorder, not custom capture.
