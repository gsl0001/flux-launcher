# Flux Launcher Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build Flux, a full-screen overlay launcher for Windows 11 (global hotkey, app search/launch, recent files, system stats, workspaces, quick actions, settings UI, onboarding) per the spec at `docs/superpowers/specs/2026-08-20-flux-launcher-design.md`.

**Architecture:** Tauri 2 desktop app. Rust backend exposes small command modules (`apps`, `recent`, `stats`, `actions`, `windows_list`, `config`); a single transparent always-on-top window hosts a React app with three views (Overlay, Settings, Onboarding) switched in React. State persists as one JSON file in the app-data dir.

**Tech Stack:** Tauri 2, React 18, Vite, Tailwind CSS, framer-motion, tauri-plugin-global-shortcut, tauri-plugin-autostart, sysinfo, lnk, systemicons, windows crates.

**Conventions for every task:** TDD where the logic is testable (Rust parsers, config, fuzzy search); UI tasks verify via `npm run tauri dev` visual check. Commit after every task with a `feat:`/`test:` message ending in the Claude co-author trailer. All deliberate shortcuts get a `// ponytail:` comment naming the ceiling and upgrade path.

---

### Task 1: Scaffold the project

**Files:**
- Create: entire Tauri 2 + React + Vite scaffold at repo root (`package.json`, `src/`, `src-tauri/`, `index.html`, `vite.config.ts`)
- Modify: `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `src-tauri/src/lib.rs`, `src-tauri/capabilities/default.json`

- [ ] **Step 1: Scaffold** — from `C:\spy\contol-hud` run:
  `npm create tauri-app@latest . -- --template react-ts --manager npm --yes` (if it refuses a non-empty dir, scaffold into `tmp-scaffold` and move contents up, preserving `docs/` and `README.md`). Then `npm install`.
- [ ] **Step 2: Add deps** — `npm install framer-motion @tauri-apps/plugin-global-shortcut @tauri-apps/plugin-autostart tailwindcss @tailwindcss/vite` and wire the Tailwind v4 Vite plugin into `vite.config.ts`, `@import "tailwindcss";` at the top of `src/index.css`.
  In `src-tauri/Cargo.toml` add: `tauri-plugin-global-shortcut = "2"`, `tauri-plugin-autostart = "2"`, `sysinfo = "0.31"`, `lnk = "0.5"`, `systemicons = "0.7"`, `serde_json = "1"`, `dirs = "5"`, and `windows = { version = "0.58", features = ["Win32_UI_WindowsAndMessaging", "Win32_System_Shutdown", "Win32_Media_Audio", "Win32_System_Com", "Win32_UI_Shell", "Win32_Foundation", "Win32_Graphics_Gdi", "Win32_UI_Input_KeyboardAndMouse"] }`. (Adjust exact versions/features to whatever compiles — verify against docs via context7 if a build error appears.)
- [ ] **Step 3: Window config** — in `tauri.conf.json` set the main window: `"fullscreen": true, "transparent": true, "decorations": false, "alwaysOnTop": true, "skipTaskbar": true, "visible": false, "title": "Flux"`. App identifier `com.flux.launcher`, productName `Flux`.
- [ ] **Step 4: Plugins + tray in `lib.rs`** — register both plugins; add a tray icon with menu (Open, Settings, Quit); register Ctrl+Space to toggle window show/hide + focus; Esc handling stays in the frontend (hide via `getCurrentWindow().hide()`).

```rust
// src-tauri/src/lib.rs (core of setup)
use tauri::{Manager, tray::TrayIconBuilder, menu::{Menu, MenuItem}};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, None))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        if let Some(w) = app.get_webview_window("main") {
                            if w.is_visible().unwrap_or(false) { let _ = w.hide(); }
                            else { let _ = w.show(); let _ = w.set_focus(); }
                        }
                    }
                })
                .build(),
        )
        .setup(|app| {
            app.global_shortcut().register("Ctrl+Space")?;
            let quit = MenuItem::with_id(app, "quit", "Quit Flux", true, None::<&str>)?;
            let open = MenuItem::with_id(app, "open", "Open", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &quit])?;
            TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .on_menu_event(|app, e| match e.id.as_ref() {
                    "open" => { if let Some(w) = app.get_webview_window("main") { let _ = w.show(); let _ = w.set_focus(); } }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running flux");
}
```

- [ ] **Step 5: Verify** — `npm run tauri dev` compiles; Ctrl+Space shows a transparent fullscreen window with the template page; tray icon appears; Quit works.
- [ ] **Step 6: Commit** — also add a `.gitignore` covering `node_modules/`, `dist/`, `src-tauri/target/`.

### Task 2: Rust `config` module (TDD)

**Files:**
- Create: `src-tauri/src/config.rs`
- Modify: `src-tauri/src/lib.rs` (register module + commands)

Config shape (serde, all fields defaulted so old configs migrate by filling defaults):

```rust
#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
pub struct FluxConfig {
    pub onboarded: bool,
    pub hotkey: String,            // default set in Default impl: "Ctrl+Space"
    pub accent: String,            // "orange" | "purple"
    pub autostart: bool,
    pub opacity: f32,              // 0.0..=1.0, default 0.85
    pub pins: Vec<String>,         // app paths, launch order = grid order
    pub workspaces: Vec<Workspace>,
}
#[derive(Serialize, Deserialize, Clone)]
pub struct Workspace { pub name: String, pub icon: String, pub apps: Vec<String> }
```

- [ ] **Step 1: Write failing tests** in `config.rs` `#[cfg(test)]`: (a) `load` on a missing path returns defaults with `hotkey == "Ctrl+Space"`; (b) `save` then `load` round-trips; (c) `load` on a corrupt file renames it to `flux.config.json.bak` and returns defaults. Functions take an explicit `&Path` so tests use `std::env::temp_dir()` subdirs.
- [ ] **Step 2: Run** `cargo test` in `src-tauri` — expect compile failure / test failures.
- [ ] **Step 3: Implement** `load(path) -> FluxConfig`, `save(path, &FluxConfig) -> Result<(), String>`, plus Tauri commands `get_config` / `set_config` that resolve the real path via `app.path().app_data_dir()` joined with `flux.config.json`.
- [ ] **Step 4: Run** `cargo test` — all pass.
- [ ] **Step 5: Commit.**

### Task 3: Rust `apps` module — index, icons, launch (TDD for parsing)

**Files:**
- Create: `src-tauri/src/apps.rs`
- Modify: `src-tauri/src/lib.rs`

```rust
#[derive(Serialize, Clone)]
pub struct AppEntry { pub name: String, pub path: String, pub target: String, pub icon: Option<String> }
```

- [ ] **Step 1: Write failing test** — `scan_dir(dir)` on a temp dir containing one real `.lnk` created by the test via PowerShell (`WScript.Shell` COM through a `std::process::Command` powershell one-liner) returns 1 entry whose `name` is the lnk stem; a second test: entries with dead targets are filtered out.
- [ ] **Step 2: Run** `cargo test` — fails.
- [ ] **Step 3: Implement** — `scan_dir` walks `*.lnk` recursively (both `%APPDATA%\Microsoft\Windows\Start Menu\Programs` and `%ProgramData%\Microsoft\Windows\Start Menu\Programs` in the public `index_apps` command), parses with the `lnk` crate, resolves target path, dedupes by target, skips uninstallers (name contains "uninstall"). Icons: `systemicons::get_icon(&target, 64)` → PNG bytes → write to `app_data_dir/icons/<hash>.png` once, return the path; on any icon failure `icon: None` (frontend letter-avatar fallback). `// ponytail: Win32 .lnk apps only, add UWP via shell:AppsFolder enumeration if missed`. Command `launch_app(path)` uses `std::process::Command::new("cmd").args(["/C", "start", "", &path])` so `.lnk` files open exactly as Explorer would.
- [ ] **Step 4: Run** `cargo test` — pass. Also add smoke test `#[test] #[ignore] fn index_returns_entries()` asserting `index_apps_impl().len() > 0`; run once with `cargo test -- --ignored` on this machine and confirm.
- [ ] **Step 5: Commit.**

### Task 4: Rust `recent` module (TDD)

**Files:**
- Create: `src-tauri/src/recent.rs`
- Modify: `src-tauri/src/lib.rs`

- [ ] **Step 1: Failing test** — `recent_from_dir(dir)` on a temp dir with a `.lnk` pointing at an existing temp file returns 1 `RecentFile { name, path, modified_ms }`; a `.lnk` pointing at a deleted file is skipped.
- [ ] **Step 2:** `cargo test` fails.
- [ ] **Step 3: Implement** — parse `.lnk` files in `%APPDATA%\Microsoft\Windows\Recent`, resolve targets, skip missing/dir targets, sort by lnk modified time desc, cap 20. Command `get_recent_files()`. Command `open_path(path)` reuses the same start-launcher as `launch_app`.
- [ ] **Step 4:** `cargo test` passes. **Step 5: Commit.**

### Task 5: Rust `stats` module

**Files:**
- Create: `src-tauri/src/stats.rs`
- Modify: `src-tauri/src/lib.rs`

- [ ] **Step 1: Implement** command `get_stats() -> Stats { cpu_pct, ram_pct, disk_pct, wifi_ssid: Option<String>, connected: bool }` using a `Mutex<System>` kept in Tauri state (sysinfo needs two refreshes for CPU; keep the instance alive). SSID: run `netsh wlan show interfaces`, regex `^\s*SSID\s*:\s*(.+)$` on stdout; `connected` = ssid present. `// ponytail: netsh parse, swap to WlanQueryInterface if locale breaks it`.
- [ ] **Step 2: Test** — unit test the `parse_ssid(&str) -> Option<String>` function against a captured netsh output sample and an empty output. `cargo test` passes.
- [ ] **Step 3: Verify live** — temporary `cargo test -- --ignored` smoke asserting cpu_pct in 0..=100. **Step 4: Commit.**

### Task 6: Rust `actions` module

**Files:**
- Create: `src-tauri/src/actions.rs`
- Modify: `src-tauri/src/lib.rs`

- [ ] **Step 1: Implement** command `run_action(id: String)` matching:
  - `lock` → `LockWorkStation()` (windows crate)
  - `sleep` → `Command rundll32 powrprof.dll,SetSuspendState 0,1,0` `// ponytail: rundll32, hibernates if hibernate enabled; SetSuspendState via powrprof link-up if that bites`
  - `shutdown` → `shutdown /s /t 0`; `restart` → `shutdown /r /t 0` (frontend confirms first)
  - `screenshot` → `start ms-screenclip:`; `clipboard` → simulate Win+V via `SendInput`; `screen_record` → `start ms-screenclip:` (Snipping Tool hosts record) `// ponytail: same URI as screenshot`
  - `terminal` → `start wt` (fallback `cmd`); `calculator` → `start calc:`; `snipping` → `start ms-screenclip:`; `settings_app` → `start ms-settings:`
  - `mic_mute` / `volume_set(level)` / `get_audio_state()` → Core Audio `IAudioEndpointVolume` on the default render/capture endpoints (COM init per call):

```rust
fn endpoint_volume(dataflow: EDataFlow) -> windows::core::Result<IAudioEndpointVolume> {
    unsafe {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let device = enumerator.GetDefaultAudioEndpoint(dataflow, eConsole)?;
        device.Activate::<IAudioEndpointVolume>(CLSCTX_ALL, None)
    }
}
```

- [ ] **Step 2: Verify** — run `flux` dev, temporary debug buttons or devtools `invoke('run_action', {id:'calculator'})`; confirm calculator, terminal, screenshot, volume set, mic mute each work. No unit tests (thin OS shims). **Step 3: Commit.**

### Task 7: Rust `windows_list` module

**Files:**
- Create: `src-tauri/src/windows_list.rs`
- Modify: `src-tauri/src/lib.rs`

- [ ] **Step 1: Implement** `get_active_apps() -> Vec<ActiveApp { hwnd: isize, title, exe, icon: Option<String> }>` via `EnumWindows`: keep windows that are visible, non-tool-window, titled, and not Flux itself; resolve exe path via `GetWindowThreadProcessId` + `QueryFullProcessImageNameW`; icon via the Task 3 icon cache keyed by exe. `focus_window(hwnd)` → `ShowWindow(SW_RESTORE)` + `SetForegroundWindow`. `// ponytail: icon cards not DWM thumbnails, upgrade path DwmRegisterThumbnail`.
- [ ] **Step 2: Verify** dev-run returns the real open windows and focusing works. **Step 3: Commit.**

### Task 8: Frontend lib — commands, config hook, fuzzy search (TDD)

**Files:**
- Create: `src/lib/commands.ts` (typed `invoke` wrappers for every Rust command), `src/lib/useConfig.ts` (load on mount, `update(partial)` saves optimistically), `src/lib/fuzzy.ts`, `src/lib/fuzzy.test.ts`
- Modify: `package.json` (add `vitest`, script `"test": "vitest run"`)

- [ ] **Step 1: Failing tests** for `fuzzy(query, items, key)`: subsequence match ("vsc" → "Visual Studio Code"), word-boundary bonus ranks "Visual Studio Code" over "Discovery", case-insensitive, empty query → original order, no match → excluded.
- [ ] **Step 2:** `npm test` fails.
- [ ] **Step 3: Implement** ~30-line scorer: +2 per matched char, +8 word-boundary, +4 consecutive, subsequence required. `// ponytail: hand-rolled scorer, swap for fzf-for-js if ranking feels off`.
- [ ] **Step 4:** `npm test` passes. **Step 5: Commit.**

### Task 9: Theme + overlay shell

**Files:**
- Create: `src/views/Overlay.tsx`, `src/components/Card.tsx`, `src/theme.css`
- Modify: `src/App.tsx`, `src/index.css`

- [ ] **Step 1: Theme** — CSS variables on `:root`: `--accent` (orange `#f59e0b` / purple `#8b5cf6` switched by a `data-accent` attribute from config), dark glass card recipe (`bg-white/5 backdrop-blur-xl border border-white/10 rounded-2xl`), Inter via `@fontsource-variable/inter` (npm). Body background: transparent with a `bg-black/60` dim layer.
- [ ] **Step 2: Shell grid** — `App.tsx` routes `{!config.onboarded ? <Onboarding/> : view === 'settings' ? <Settings/> : <Overlay/>}` (placeholder stubs for Settings/Onboarding for now). `Overlay.tsx` lays out the blueprint: center column (rail + search + pinned + recent), right column (Tools, System), bottom row (Quick Actions / Workspaces / Active Apps), footer badges — each region an empty `Card` with its title, real components arrive in Tasks 10–12.
- [ ] **Step 3: Esc + blur** — `keydown` Esc hides the window; window `blur` also hides `// ponytail: hide-on-blur, make configurable if it annoys`. On window `show` (Tauri `focus` event) refetch stats/recents/active apps.
- [ ] **Step 4: Verify** dev-run: hotkey opens a dimmed overlay with the framed layout, Esc closes. **Step 5: Commit.**

### Task 10: Center panel — SearchBar, PinnedGrid, RecentFiles

**Files:**
- Create: `src/components/SearchBar.tsx`, `src/components/PinnedGrid.tsx`, `src/components/RecentFiles.tsx`, `src/components/AppIcon.tsx`
- Modify: `src/views/Overlay.tsx`

- [ ] **Step 1: AppIcon** — renders the cached PNG via `convertFileSrc(icon)`; fallback: rounded tile with the first letter on an accent gradient.
- [ ] **Step 2: SearchBar** — autofocused input; results = `fuzzy()` over apps + recent files + a static tools/actions list; dropdown list, ↑/↓ + Enter launches, result rows show icon + name + dim path. When query is empty the dropdown is hidden.
- [ ] **Step 3: PinnedGrid** — config.pins resolved against the app index; 1–9 badge on each tile; global digit keypress (when search empty) launches by position; right-click context menu (Unpin, Move left/right); "+ Add" tile opens search in add-to-pins mode. Reorder persists via `useConfig.update`.
- [ ] **Step 4: RecentFiles** — rows with type icon, name, dim path, relative time ("2m ago" — small `timeAgo` util inline); click opens; "View all" expands from 5 to 20.
- [ ] **Step 5: Verify** dev-run: search finds and launches real apps, digits launch pins, recents open. **Step 6: Commit.**

### Task 11: Right panel — ToolsGrid + SystemRings

**Files:**
- Create: `src/components/ToolsGrid.tsx`, `src/components/SystemRings.tsx`
- Modify: `src/views/Overlay.tsx`

- [ ] **Step 1: ToolsGrid** — six tiles (Terminal, Snipping Tool, Calculator, Clipboard, Screen Record, Settings) calling `run_action`; Settings tile switches to the Settings view.
- [ ] **Step 2: SystemRings** — SVG ring (r=28, `stroke-dasharray`) per metric, animated with framer-motion spring on value change; colors: CPU accent, RAM blue, SSD orange→red past 80%; Wi-Fi row beneath with SSID + green dot when connected. Poll `get_stats` every 2s **only while visible** (clear interval on hide).
- [ ] **Step 3: Verify** rings move under load, SSID correct. **Step 4: Commit.**

### Task 12: Bottom row — QuickActions, WorkspaceBar, ActiveApps

**Files:**
- Create: `src/components/QuickActions.tsx`, `src/components/WorkspaceBar.tsx`, `src/components/ActiveApps.tsx`, `src/components/ConfirmDialog.tsx`
- Modify: `src/views/Overlay.tsx`

- [ ] **Step 1: QuickActions** — icon buttons: Lock, Sleep, Shutdown, Restart, Clipboard, Screenshot, Mic Mute (state from `get_audio_state`, red when muted), Volume (popover slider → `volume_set`), Wi-Fi indicator. Shutdown/Restart open `ConfirmDialog` (framer-motion scale-in, Enter confirms, Esc cancels without closing the overlay).
- [ ] **Step 2: WorkspaceBar** — config.workspaces as pills with icon + name; click launches every app in the group not already in `get_active_apps()` (match by exe path), then highlights as active; "+" pill jumps to Settings→Workspaces.
- [ ] **Step 3: ActiveApps** — cards with exe icon + title, click `focus_window` then hide overlay; "+ Add app" card focuses search.
- [ ] **Step 4: Verify** all actions live (skip actually shutting down — confirm the dialog and cancel). **Step 5: Commit.**

### Task 13: Settings view

**Files:**
- Create: `src/views/Settings.tsx`, `src/components/HotkeyCapture.tsx`
- Modify: `src/App.tsx`, `src-tauri/src/lib.rs` (command `set_hotkey` that unregisters old + registers new), `src/lib/commands.ts`

- [ ] **Step 1: Layout** — left nav (General, Pins, Workspaces, About), content pane, back button to Overlay.
- [ ] **Step 2: General** — HotkeyCapture (focus the field, next chord pressed becomes the hotkey string, calls `set_hotkey`, reverts with a toast if registration fails), autostart toggle (`enable()`/`disable()` from the autostart plugin), accent radio (orange/purple, applies live via `data-accent`), opacity slider (drives the dim layer alpha).
- [ ] **Step 3: Pins** — reorderable list (framer-motion `Reorder`), remove buttons, add-from-search box reusing `fuzzy` over the app index.
- [ ] **Step 4: Workspaces** — list; create/rename/delete; per-workspace app list with the same add-from-search; emoji-ish icon picker (fixed set of 8 lucide icons).
- [ ] **Step 5: About** — version (from `@tauri-apps/api/app` `getVersion()`), config path, "Re-run onboarding" (sets `onboarded:false`).
- [ ] **Step 6: Verify** every control persists across app restart (`get_config` reflects changes; hotkey change takes effect immediately). **Step 7: Commit.**

### Task 14: Onboarding wizard

**Files:**
- Create: `src/views/Onboarding.tsx`
- Modify: `src/App.tsx`

- [ ] **Step 1: 4 steps**, framer-motion slide transitions, progress dots, Back/Next:
  1. Welcome — logo mark ("F" tile), "Launch. Switch. Control.", Get Started.
  2. Hotkey — shows Ctrl+Space, "Change" reveals HotkeyCapture (reused from Task 13).
  3. Pins — app index as a searchable multi-select grid, pick up to 9, preselect VS Code/Chrome/Terminal-alikes if found in the index.
  4. Workspace — optional name + app picker; "Enable launch at startup" checkbox (default on); Finish → save `{onboarded:true, pins, workspaces, autostart}`, call autostart enable if checked, switch to Overlay.
- [ ] **Step 2: Verify** — delete `flux.config.json`, relaunch, walk the wizard, confirm the resulting config file and that next launch goes straight to Overlay. **Step 3: Commit.**

### Task 15: Animation polish + reduced motion

**Files:**
- Modify: `src/views/Overlay.tsx`, all components from Tasks 10–12

- [ ] **Step 1** — overlay open: fade+scale (0.98→1, 180ms) via `AnimatePresence`; per-section staggered children (40ms stagger, 200ms each); tile hover lift (`whileHover={{y:-2, scale:1.03}}`); list item layout animations (`layout` prop) for pins reorder.
- [ ] **Step 2** — wrap in `MotionConfig reducedMotion="user"`; verify with Windows "Show animations" off that motion collapses to fades.
- [ ] **Step 3** — cap: every transition ≤250ms. Verify feel in dev-run. **Step 4: Commit.**

### Task 16: Final assembly

**Files:**
- Modify: `README.md`, `src-tauri/tauri.conf.json` (icon), `docs/superpowers/plans/2026-08-20-flux-launcher.md` (check boxes)

- [ ] **Step 1: App icon** — generate a simple orange-gradient "F" 512px PNG (ImageMagick or a rendered HTML canvas screenshot), run `npm run tauri icon <png>`.
- [ ] **Step 2: Full test pass** — `cargo test` (in `src-tauri`) and `npm test` both green; paste outputs.
- [ ] **Step 3: Release build** — `npm run tauri build`; run the built exe: tray, hotkey, onboarding, launch, stats, quick actions, settings persistence all verified by hand once.
- [ ] **Step 4: README** — what Flux is, hotkey, dev commands (`npm run tauri dev`, tests), config file location, screenshots-later note.
- [ ] **Step 5: Commit.**

---

## Self-review notes

- Spec coverage: every spec feature maps to a task (search/index→3+10, recents→4+10, pins→10+13, workspaces→12+13, stats→5+11, quick actions→6+12, active apps→7+12, settings→13, onboarding→14, animations→9/15, tray+hotkey→1, error toasts→degradation baked into components; config backup→2).
- Toast: use a 20-line inline `Toast.tsx` if any command error needs surfacing (first needed in Task 9's refetch) — not a library.
- Type consistency: `AppEntry.path` (the .lnk) is what pins/workspaces store and `launch_app` receives; `target` is only for dedupe/icons. `hwnd: isize` matches `focus_window(hwnd: isize)`.
