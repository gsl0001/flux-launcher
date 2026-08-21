# Mission Control Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a macOS Mission Control-style window overview to Flux: a second global hotkey opens a full-screen grid of captured window thumbnails that can be filtered by typing and navigated with the arrow keys.

**Architecture:** A new Rust module captures any window to a JPEG data URL with `PrintWindow`; the frontend renders the grid immediately from the existing window list and fills thumbnails in progressively. A second global shortcut requires the hotkey state in `lib.rs` to become two slots, and a new `flux:open-view` event lets Rust say which view a showing is for — which also lets the tray's Settings item finally open Settings.

**Tech Stack:** Tauri 2.11.5, React 19.1, TypeScript (strict), Tailwind v4, framer-motion 13, `windows` crate 0.62 (Win32 GDI + DWM), `image` 0.25 (already a direct dependency).

**Conventions for every task:** TDD wherever logic is pure (capture sizing, blank detection, grid navigation). Rust commands that do slow or blocking work are `#[tauri::command(async)]`. Frontend hides go through `src/lib/hide.ts`, never `getCurrentWindow().hide()`. Show/hide signals come from `flux:visibility` via `RefreshProvider`/`useVisiblePoll` — never `onFocusChanged`. Interactive chrome outside a `Card` carries `data-flux-surface`. Every commit message ends with the trailer `Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>`. Deliberate shortcuts get a `// ponytail:` comment naming the ceiling and the upgrade path.

**Dev environment:** cargo is at `%USERPROFILE%\.cargo\bin` and may not be on a fresh shell's PATH — prepend it. There is no HMR into the webview; a frontend change needs a full `npm run tauri dev` restart. Drive the app with the real hotkey; find the window by TITLE "Flux" via `EnumWindows` (not `MainWindowHandle`); capture with a DPI-aware screen BitBlt (`PrintWindow` on Flux's own transparent window returns black). The seeded config at `%APPDATA%\com.flux.launcher\flux.config.json` must end each task as it started: `onboarded` true, `Ctrl+Space`, orange, 0.85, autostart false.

---

### Task 1: Rust `thumbs` module — capture a window to a JPEG data URL

**Files:**
- Create: `src-tauri/src/thumbs.rs`
- Modify: `src-tauri/src/lib.rs` (add `mod thumbs;` and register the command)
- Modify: `src-tauri/src/windows_list.rs` (add `minimized` to `ActiveApp`)
- Modify: `src-tauri/Cargo.toml` (base64, and the GDI feature if absent)

- [ ] **Step 1: Check whether `base64` is already in the tree**

Run in `src-tauri`:

```
cargo tree -i base64
```

If it resolves (Tauri depends on it), add it as a direct dependency the way `image` was — `cargo add base64` — and confirm `Cargo.lock` gains only a dependency line, no new crates. If it does **not** resolve, still `cargo add base64`; it is a tiny, ubiquitous crate and hand-rolling base64 for a binary payload is not worth the bug surface. Record which case applied in your report.

Also confirm `Win32_Graphics_Gdi` is in the `windows` crate's feature list in `Cargo.toml` (it was added during the original build). Add it if missing.

- [ ] **Step 2: Write the failing tests**

Create `src-tauri/src/thumbs.rs` containing only the two pure helpers' signatures (returning `unimplemented!()`) plus this test module, so the tests compile and fail:

```rust
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scaled_size_keeps_aspect_and_never_upscales() {
        // Wider than the cap: scaled down, aspect kept.
        assert_eq!(scaled_size(1600, 900, 400), (400, 225));
        // Taller than wide, still capped on width.
        assert_eq!(scaled_size(600, 1200, 400), (400, 800));
        // Already narrower: left alone rather than blown up.
        assert_eq!(scaled_size(320, 240, 400), (320, 240));
        // Degenerate sizes must not divide by zero or return zero dimensions.
        assert_eq!(scaled_size(0, 0, 400), (1, 1));
        assert_eq!(scaled_size(1000, 1, 400), (400, 1));
    }

    #[test]
    fn is_blank_spots_uniform_frames_only() {
        // All black — what a protected or GPU-exclusive window gives back.
        assert!(is_blank(&[0, 0, 0, 0, 0, 0]));
        // All white is just as uniform, and just as useless.
        assert!(is_blank(&[255, 255, 255, 255, 255, 255]));
        // Any variation at all means there is something to look at.
        assert!(!is_blank(&[0, 0, 0, 1, 0, 0]));
        // An empty buffer has nothing to show, so it counts as blank.
        assert!(is_blank(&[]));
    }
}
```

- [ ] **Step 3: Run the tests to watch them fail**

Run in `src-tauri`: `cargo test thumbs`
Expected: both tests fail (panic from `unimplemented!()`), not a compile error.

- [ ] **Step 4: Implement the two pure helpers**

```rust
/// Fits `w`x`h` inside `max_width`, keeping the aspect ratio and never
/// upscaling: a window smaller than the cap is already the best image we have.
/// Never returns a zero dimension — `image` rejects those, and a zero-area
/// window is a real thing Windows will hand us.
fn scaled_size(w: u32, h: u32, max_width: u32) -> (u32, u32) {
    if w == 0 || h == 0 {
        return (1, 1);
    }
    if w <= max_width {
        return (w, h);
    }
    let height = ((h as u64 * max_width as u64) / w as u64) as u32;
    (max_width, height.max(1))
}

/// True when every byte is the same, which is what a capture of protected or
/// GPU-exclusive content looks like: one flat colour, usually black. Callers
/// treat that as "no image" and fall back to the app icon rather than showing
/// the user a black rectangle and calling it a thumbnail.
fn is_blank(pixels: &[u8]) -> bool {
    match pixels.first() {
        None => true,
        Some(first) => pixels.iter().all(|b| b == first),
    }
}
```

- [ ] **Step 5: Run the tests to watch them pass**

Run: `cargo test thumbs`
Expected: `test result: ok. 2 passed`.

- [ ] **Step 6: Implement the capture command**

Add to `src-tauri/src/thumbs.rs`. The exact `windows` 0.62 signatures for the GDI calls may differ slightly from what is written here (several took bare handles in older releases and take `Option<_>` now) — adjust to whatever compiles, and check docs.rs or the context7 MCP for the current shape rather than guessing.

```rust
use base64::Engine;
use image::codecs::jpeg::JpegEncoder;
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
    ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HGDIOBJ,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetWindowRect, IsIconic, IsWindow, PrintWindow, PRINT_WINDOW_FLAGS,
};

/// The flag that makes `PrintWindow` work on the modern desktop. Without it,
/// anything drawing through the compositor — Chromium, Electron, WebView2, which
/// is most of what is open — comes back black.
const PW_RENDERFULLCONTENT: PRINT_WINDOW_FLAGS = PRINT_WINDOW_FLAGS(2);

/// JPEG rather than PNG: these are photographic, need no alpha, and land around
/// 40 KB each instead of several hundred. They cross to the webview as data URLs
/// rather than files — a thumbnail is good for one showing, so writing a dozen
/// of them to disk every time the grid opens would be churn for nothing.
const JPEG_QUALITY: u8 = 70;

/// Captures `hwnd` and returns a `data:image/jpeg;base64,…` URL.
///
/// `Ok(None)` means "there is no usable image, draw the icon card instead" — a
/// blank capture is an ordinary outcome for protected content, not a failure.
/// `Err` is kept for a handle that is not a window at all, which is worth
/// telling the frontend about because it means its list is stale.
///
/// Async because a capture of a large window costs tens of milliseconds and the
/// grid asks for several at once; on the main thread that would be visible.
#[tauri::command(async)]
pub fn capture_window(hwnd: isize, max_width: u32) -> Result<Option<String>, String> {
    let hwnd = HWND(hwnd as *mut core::ffi::c_void);
    unsafe {
        if !IsWindow(Some(hwnd)).as_bool() {
            return Err("that window is gone".into());
        }
        // A minimized window has nothing on screen to copy; PrintWindow returns
        // stale or empty pixels for one. The caller skips these anyway — this is
        // the backstop for a window minimized between listing and capture.
        if IsIconic(hwnd).as_bool() {
            return Ok(None);
        }
    }

    let (width, height) = window_size(hwnd)?;
    let pixels = grab_pixels(hwnd, width, height)?;
    if is_blank(&pixels) {
        return Ok(None);
    }

    let (tw, th) = scaled_size(width, height, max_width);
    let source = image::RgbImage::from_raw(width, height, pixels)
        .ok_or("captured pixel buffer did not match the window size")?;
    let scaled = image::imageops::resize(&source, tw, th, image::imageops::FilterType::Triangle);

    let mut jpeg = Vec::new();
    JpegEncoder::new_with_quality(&mut jpeg, JPEG_QUALITY)
        .encode_image(&scaled)
        .map_err(|e| format!("could not encode the thumbnail: {e}"))?;

    let b64 = base64::engine::general_purpose::STANDARD.encode(&jpeg);
    Ok(Some(format!("data:image/jpeg;base64,{b64}")))
}

fn window_size(hwnd: HWND) -> Result<(u32, u32), String> {
    let mut rect = windows::Win32::Foundation::RECT::default();
    unsafe { GetWindowRect(hwnd, &mut rect) }.map_err(|e| format!("no window rect: {e}"))?;
    let w = (rect.right - rect.left).max(0) as u32;
    let h = (rect.bottom - rect.top).max(0) as u32;
    if w == 0 || h == 0 {
        return Err("that window has no area".into());
    }
    Ok((w, h))
}

/// Copies the window into a memory bitmap and reads it back as tightly packed
/// RGB. Every GDI object created here is released on every path, including the
/// early returns — leaking a DC or a bitmap in a function the grid calls a dozen
/// times per showing would bleed handles for the life of the process.
fn grab_pixels(hwnd: HWND, width: u32, height: u32) -> Result<Vec<u8>, String> {
    unsafe {
        let screen = GetDC(None);
        if screen.is_invalid() {
            return Err("no screen DC".into());
        }
        let mem = CreateCompatibleDC(Some(screen));
        let bitmap = CreateCompatibleBitmap(screen, width as i32, height as i32);

        let finish = |ok: Result<Vec<u8>, String>| {
            let _ = DeleteObject(HGDIOBJ(bitmap.0));
            let _ = DeleteDC(mem);
            ReleaseDC(None, screen);
            ok
        };

        if mem.is_invalid() || bitmap.is_invalid() {
            return finish(Err("could not make a capture surface".into()));
        }
        let previous = SelectObject(mem, HGDIOBJ(bitmap.0));

        if !PrintWindow(hwnd, mem, PW_RENDERFULLCONTENT).as_bool() {
            SelectObject(mem, previous);
            return finish(Err("PrintWindow refused this window".into()));
        }

        // Negative height asks GDI for top-down rows; the default is bottom-up
        // and the image would arrive upside down.
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width as i32,
                biHeight: -(height as i32),
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };

        let mut bgra = vec![0u8; (width as usize) * (height as usize) * 4];
        let read = GetDIBits(
            mem,
            bitmap,
            0,
            height,
            Some(bgra.as_mut_ptr().cast()),
            &mut info,
            DIB_RGB_COLORS,
        );
        SelectObject(mem, previous);
        if read == 0 {
            return finish(Err("could not read the captured pixels".into()));
        }

        // GDI hands back BGRA whose alpha byte is meaningless for most windows —
        // often zero, which would render the whole thumbnail invisible if it were
        // trusted. Drop it and keep BGR, reordered to RGB.
        let mut rgb = Vec::with_capacity((width as usize) * (height as usize) * 3);
        for px in bgra.chunks_exact(4) {
            rgb.extend_from_slice(&[px[2], px[1], px[0]]);
        }
        finish(Ok(rgb))
    }
}
```

- [ ] **Step 7: Add the live smoke test**

Append to the `tests` module in `src-tauri/src/thumbs.rs`:

```rust
    /// Opt-in: needs a real window on a real desktop. Captures Flux's own
    /// enumeration of the desktop is not available here, so this drives the
    /// foreground window, whatever it is.
    #[test]
    #[ignore]
    fn captures_a_real_window() {
        use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
        let hwnd = unsafe { GetForegroundWindow() };
        let url = capture_window(hwnd.0 as isize, 400)
            .expect("capture failed")
            .expect("foreground window produced a blank frame");
        assert!(url.starts_with("data:image/jpeg;base64,"));
        // A real capture is not a handful of bytes.
        assert!(url.len() > 2000, "suspiciously small thumbnail: {} bytes", url.len());
        println!("captured {} bytes of data URL", url.len());
    }
```

- [ ] **Step 8: Add `minimized` to the window list**

In `src-tauri/src/windows_list.rs`, add the field to `ActiveApp` and populate it:

```rust
pub struct ActiveApp {
    pub hwnd: isize,
    pub title: String,
    pub exe: String,
    pub icon: Option<String>,
    /// Minimized windows are listed but never captured — `PrintWindow` has
    /// nothing on screen to copy — so the grid labels them instead.
    pub minimized: bool,
}
```

Populate it with `unsafe { IsIconic(hwnd) }.as_bool()` where the struct is built (`IsIconic` is already imported in that file for `focus_window`).

- [ ] **Step 9: Register the module and command**

In `src-tauri/src/lib.rs`: add `mod thumbs;` beside the other module declarations, and `thumbs::capture_window` to the `tauri::generate_handler![...]` list.

- [ ] **Step 10: Run the full suites**

Run in `src-tauri`: `cargo test` — expect the previous 31 plus the 2 new pure tests, 0 failed, 6 ignored.
Run: `cargo test thumbs -- --ignored` — expect the live capture to pass; paste the printed byte count.
Run: `cargo clippy --all-targets -- -D warnings` — expect no warnings.

- [ ] **Step 11: Commit**

```
git add src-tauri
git commit -m "feat: capture windows to thumbnail data URLs"
```

### Task 2: Two hotkey slots

**Files:**
- Modify: `src-tauri/src/config.rs` (add `mission_hotkey`, extend the default test)
- Modify: `src-tauri/src/lib.rs` (two-slot state, handler routing, `set_hotkey` slot parameter)
- Modify: `src/lib/commands.ts` (`setHotkey` gains a slot; `FluxConfig` gains `mission_hotkey`; `ActiveApp` gains `minimized`; add `captureWindow`)
- Modify: `src/components/HotkeyCapture.tsx` (pass the slot through)

- [ ] **Step 1: Write the failing config test**

In `src-tauri/src/config.rs`, extend the defaults test to assert the new field, and add it to the round-trip fixture:

```rust
    #[test]
    fn load_missing_path_returns_defaults() {
        let dir = temp_dir("defaults");
        let cfg = load(&dir.join(CONFIG_FILE)).expect("defaults");
        assert_eq!(cfg.hotkey, "Ctrl+Space");
        assert_eq!(cfg.mission_hotkey, "Ctrl+Alt+Space");
        assert_eq!(cfg.accent, "orange");
        std::fs::remove_dir_all(&dir).ok();
    }
```

(Keep the rest of that test as it already is; only the `mission_hotkey` assertion is new.)

- [ ] **Step 2: Run it and watch it fail**

Run in `src-tauri`: `cargo test config`
Expected: a compile error — `no field mission_hotkey on type FluxConfig`.

- [ ] **Step 3: Add the field**

In `src-tauri/src/config.rs`, add to `FluxConfig` and to its manual `Default`:

```rust
pub struct FluxConfig {
    pub onboarded: bool,
    pub hotkey: String,
    /// The Mission Control combo. `#[serde(default)]` on the struct means a
    /// config written before this existed gains it on load rather than being
    /// rejected, so no migration is needed.
    pub mission_hotkey: String,
    pub accent: String,
    pub autostart: bool,
    pub opacity: f32,
    pub pins: Vec<String>,
    pub workspaces: Vec<Workspace>,
}
```

In the `Default` impl: `mission_hotkey: "Ctrl+Alt+Space".to_string(),`.

- [ ] **Step 4: Run it and watch it pass**

Run: `cargo test config` — expect all config tests green.

- [ ] **Step 5: Replace the one-slot hotkey state in `lib.rs`**

Replace `struct Hotkey(Mutex<String>);` and its uses:

```rust
/// Which shortcut a rebind is talking about.
#[derive(serde::Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Slot {
    Launcher,
    Mission,
}

/// The combos Flux last asked the OS for, one per slot.
///
/// Tracked rather than re-derived from the config because the two can disagree:
/// startup registration is allowed to fail, and a rebind has to release exactly
/// what it registered, not what the file happens to say now.
struct Hotkeys {
    launcher: String,
    mission: String,
}

impl Hotkeys {
    fn slot(&mut self, slot: Slot) -> &mut String {
        match slot {
            Slot::Launcher => &mut self.launcher,
            Slot::Mission => &mut self.mission,
        }
    }
}

struct HotkeyState(Mutex<Hotkeys>);
```

- [ ] **Step 6: Route the handler by which combo fired**

The old handler toggled the overlay on any registered shortcut, which was only correct while exactly one existed. Replace it:

```rust
.plugin(
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, shortcut, event| {
            if event.state() != ShortcutState::Pressed {
                return;
            }
            // Two shortcuts are registered now, so "whichever fired" is a real
            // question. An unrecognised one is ignored rather than assumed to
            // be the launcher.
            let Some(state) = app.try_state::<HotkeyState>() else {
                return;
            };
            let Ok(keys) = state.0.lock() else {
                return;
            };
            let matches = |combo: &str| {
                combo
                    .parse::<Shortcut>()
                    .map(|parsed| parsed == *shortcut)
                    .unwrap_or(false)
            };
            let view = if matches(&keys.launcher) {
                VIEW_OVERLAY
            } else if matches(&keys.mission) {
                VIEW_MISSION
            } else {
                return;
            };
            drop(keys);
            request_view(app, view);
        })
        .build(),
)
```

`request_view` arrives in Task 3; until then, stub it as `fn request_view<R: tauri::Runtime>(app: &tauri::AppHandle<R>, _view: &str) { toggle_overlay(app); }` with a `// TODO(Task 3)`-free comment saying the view routing lands next, and define `const VIEW_OVERLAY: &str = "overlay";` / `const VIEW_MISSION: &str = "mission";` now so both tasks agree on the strings.

- [ ] **Step 7: Register both at startup and rebind by slot**

In `setup`, read both combos and register both, each failure non-fatal:

```rust
let cfg = config::config_path(app.handle())
    .and_then(|path| config::load(&path))
    .unwrap_or_else(|e| {
        eprintln!("flux: could not read the configured hotkeys ({e}); using defaults");
        config::FluxConfig::default()
    });

for (label, combo) in [("launcher", &cfg.hotkey), ("mission", &cfg.mission_hotkey)] {
    if let Err(e) = app.global_shortcut().register(combo.as_str()) {
        eprintln!("flux: failed to register the {label} shortcut {combo}: {e}");
    }
}
app.manage(HotkeyState(Mutex::new(Hotkeys {
    launcher: cfg.hotkey,
    mission: cfg.mission_hotkey,
})));
```

Rewrite `set_hotkey` to take the slot. Keep its existing guarantees — parse before unregistering, restore the old combo on a failed registration, no-op when the combo is already in force — and keep the comment recording that it is deliberately **not** async because `RegisterHotKey` is thread-affine to the message-pumping main thread:

```rust
#[tauri::command]
fn set_hotkey(
    app: AppHandle,
    current: State<'_, HotkeyState>,
    slot: Slot,
    hotkey: String,
) -> Result<(), String> {
    let mut keys = current
        .0
        .lock()
        .map_err(|e| format!("hotkey state is poisoned: {e}"))?;
    let registered = keys.slot(slot);

    let shortcuts = app.global_shortcut();
    if hotkey == *registered && shortcuts.is_registered(hotkey.as_str()) {
        return Ok(());
    }

    let shortcut: Shortcut = hotkey
        .parse()
        .map_err(|e| format!("{hotkey} is not a valid shortcut: {e}"))?;

    // Refuse a combo the other slot already holds: registering it would fail
    // anyway, and this way the message names the real reason.
    let other = match slot {
        Slot::Launcher => keys.mission.clone(),
        Slot::Mission => keys.launcher.clone(),
    };
    if hotkey == other {
        return Err(format!("{hotkey} is already Flux's other shortcut"));
    }
    let registered = keys.slot(slot);

    let _ = shortcuts.unregister(registered.as_str());
    match shortcuts.register(shortcut) {
        Ok(()) => {
            *registered = hotkey;
            Ok(())
        }
        Err(e) => {
            if let Err(back) = shortcuts.register(registered.as_str()) {
                eprintln!("flux: failed to restore {registered} after a failed rebind: {back}");
            }
            Err(format!("could not register {hotkey}: {e}"))
        }
    }
}
```

- [ ] **Step 8: Update the TypeScript bridge**

In `src/lib/commands.ts`:

```ts
/** Which of Flux's two global shortcuts a rebind is talking about. */
export type HotkeySlot = "launcher" | "mission";

export function setHotkey(slot: HotkeySlot, hotkey: string): Promise<void> {
  return invoke("set_hotkey", { slot, hotkey });
}

/**
 * A window as a `data:image/jpeg;base64,…` URL, or null when there is no usable
 * image — protected content, or a window minimized since it was listed. Null is
 * an ordinary answer, not an error; the caller draws the app icon instead.
 */
export function captureWindow(hwnd: number, maxWidth: number): Promise<string | null> {
  return invoke("capture_window", { hwnd, maxWidth });
}
```

Add `mission_hotkey: string;` to `FluxConfig` and `minimized: boolean;` to `ActiveApp`.

Note the argument name: the Rust parameter is `max_width`, and Tauri 2 converts snake_case parameters to camelCase for JS, so the payload key is `maxWidth`. Every other command in this file takes single-word parameters, so this is the first one where the conversion is visible — say so in a comment.

- [ ] **Step 9: Keep the existing call site compiling**

`src/components/HotkeyCapture.tsx` calls `setHotkey(combo)`. Give the component a `slot` prop typed `HotkeySlot`, pass it through to `setHotkey(slot, combo)`, and have the two current usages (`src/components/settings/General.tsx` and the onboarding hotkey step in `src/components/onboarding/steps.tsx`) pass `slot="launcher"`.

- [ ] **Step 10: Verify**

Run in `src-tauri`: `cargo test` (all green) and `cargo clippy --all-targets -- -D warnings`.
Run at the repo root: `npm run build` and `npm test` — both clean.

- [ ] **Step 11: Commit**

```
git add -A
git commit -m "feat: track two global shortcuts, rebindable by slot"
```

### Task 3: `flux:open-view` — Rust says which view a showing is for

**Files:**
- Modify: `src-tauri/src/lib.rs` (`request_view`, the event, tray Settings routing)
- Create: `src/lib/openView.ts`
- Modify: `src/App.tsx` (a `mission` branch with a placeholder, and applying the requested view at show time)

- [ ] **Step 1: Implement `request_view` in `lib.rs`**

Replace the Task 2 stub:

```rust
/// Names the view a showing is for, so a hotkey can open straight into Mission
/// Control instead of the launcher.
///
/// Emitted *before* the visibility event when Rust is about to show the window,
/// so the frontend has the view in hand by the time it is asked to draw.
pub const OPEN_VIEW_EVENT: &str = "flux:open-view";

pub const VIEW_OVERLAY: &str = "overlay";
pub const VIEW_MISSION: &str = "mission";
pub const VIEW_SETTINGS: &str = "settings";

/// Asks for a view, showing the window first if it is down.
///
/// When the window is already up, this only emits: the frontend owns the current
/// view, so it is the only thing that can tell "switch to Mission Control" from
/// "Mission Control is already what you are looking at, put it away". In the
/// second case the frontend hides through `lib/hide.ts`, the same path as every
/// other frontend-initiated hide, so the visibility event still fires exactly
/// once. Rust deliberately does not keep a copy of the current view; two copies
/// of that state would be one too many.
fn request_view<R: tauri::Runtime>(app: &tauri::AppHandle<R>, view: &str) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if let Err(e) = window.emit(OPEN_VIEW_EVENT, view) {
        eprintln!("flux: open-view emit failed: {e}");
    }
    if !window.is_visible().unwrap_or(false) {
        set_overlay_visible(&window, true);
    }
}
```

- [ ] **Step 2: Point the tray at it**

The tray's "Settings" item currently calls `show_overlay`, with a `ponytail:` comment saying it should open Settings once the frontend can be told which view to draw. It can now:

```rust
"open" => request_view(app, VIEW_OVERLAY),
"settings" => request_view(app, VIEW_SETTINGS),
```

Delete that `ponytail:` comment — the debt is paid, and a stale marker is worse than none.

- [ ] **Step 3: Create the frontend listener**

Create `src/lib/openView.ts`:

```ts
import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";

/** Must match `OPEN_VIEW_EVENT` in `src-tauri/src/lib.rs`. */
export const OPEN_VIEW_EVENT = "flux:open-view";

export type FluxView = "overlay" | "mission" | "settings";

/**
 * Calls `onRequest` every time Rust asks for a view.
 *
 * A subscription rather than a piece of state on purpose: asking for the view
 * that is already on screen is a meaningful event — it means "put it away" — and
 * a state value would collapse two identical requests into one silent no-op.
 *
 * `handler` is read through a ref so a caller can pass a fresh closure every
 * render without tearing the listener down and rebuilding it.
 */
export function useOpenView(onRequest: (view: FluxView) => void) {
  const handler = useRef(onRequest);
  handler.current = onRequest;

  useEffect(() => {
    let live = true;
    let stop: (() => void) | undefined;
    void listen<FluxView>(OPEN_VIEW_EVENT, (e) => handler.current(e.payload)).then((unlisten) => {
      // The listener can finish registering after the effect was already torn
      // down; drop it immediately in that case rather than leaking it.
      if (live) stop = unlisten;
      else unlisten();
    });
    return () => {
      live = false;
      stop?.();
    };
  }, []);
}
```

Import `useRef` alongside `useEffect`.

- [ ] **Step 4: Wire it into `App.tsx`**

`App.tsx` currently resets the view to `"overlay"` on every `refreshKey` bump. Replace that with the requested view, defaulting to the launcher:

```tsx
// What the next showing should draw. Rust emits the view before it shows the
// window, so this is set by the time the visibility bump arrives.
const pendingView = useRef<FluxView>("overlay");

useOpenView((view) => {
  pendingView.current = view;
  // Already on screen: switch, or treat a request for the current view as
  // "put it away" — which is what makes each hotkey a toggle.
  if (visible) {
    if (view === view_) void hide();
    else setView(view);
  }
});

useEffect(() => {
  setView(pendingView.current);
  pendingView.current = "overlay";
}, [refreshKey]);
```

Name the state variable to avoid the `view_` placeholder above — the existing state is `view`/`setView`, so read the current value through a ref (`viewRef.current`) inside the `useOpenView` callback rather than closing over a stale `view`. `visible` comes from `useVisibility()`.

Extend the view union to include `"mission"` and add the branch, with a placeholder component for now so the hotkey is verifiable end to end before Task 5 exists:

```tsx
{view === "mission" && (
  <Card title="Mission Control">
    <p className="text-sm text-white/50">Window grid — Task 5.</p>
  </Card>
)}
```

- [ ] **Step 5: Verify end to end**

Run `npm run build` (clean), then `npm run tauri dev`. With the app running:
1. Press `Ctrl+Alt+Space` with the window hidden — it shows, displaying the Mission Control placeholder.
2. Press `Ctrl+Alt+Space` again — it hides.
3. Press `Ctrl+Space` — it shows the launcher.
4. Press `Ctrl+Alt+Space` while the launcher is up — it switches to the placeholder without hiding.
5. Press `Ctrl+Space` while the placeholder is up — it switches back to the launcher.
6. Tray → Settings — the window shows the Settings view, not the launcher.

Report the result of each. Kill the dev processes afterwards.

- [ ] **Step 6: Commit**

```
git add -A
git commit -m "feat: let Rust request which view a showing draws"
```

### Task 4: Grid navigation math

**Files:**
- Create: `src/lib/gridNav.ts`
- Create: `src/lib/gridNav.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `src/lib/gridNav.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { moveSelection } from "./gridNav";

describe("moveSelection", () => {
  // A 3-column grid holding 7 tiles: the last row is ragged (indices 6 only).
  const grid = { count: 7, columns: 3 };

  it("steps left and right through the whole list, wrapping at the ends", () => {
    expect(moveSelection(0, grid, "ArrowRight")).toBe(1);
    expect(moveSelection(6, grid, "ArrowRight")).toBe(0);
    expect(moveSelection(0, grid, "ArrowLeft")).toBe(6);
    expect(moveSelection(3, grid, "ArrowLeft")).toBe(2);
  });

  it("steps a whole row vertically", () => {
    expect(moveSelection(0, grid, "ArrowDown")).toBe(3);
    expect(moveSelection(4, grid, "ArrowUp")).toBe(1);
  });

  it("stays put rather than falling off a ragged last row", () => {
    // Index 4 + 3 columns = 7, past the end: nothing to move to.
    expect(moveSelection(4, grid, "ArrowDown")).toBe(4);
    // Top row has nothing above it.
    expect(moveSelection(1, grid, "ArrowUp")).toBe(1);
  });

  it("holds still in a single-tile grid", () => {
    const one = { count: 1, columns: 3 };
    for (const key of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"] as const) {
      expect(moveSelection(0, one, key)).toBe(0);
    }
  });

  it("returns 0 for an empty grid rather than a negative index", () => {
    const none = { count: 0, columns: 3 };
    expect(moveSelection(0, none, "ArrowRight")).toBe(0);
  });
});
```

- [ ] **Step 2: Run and watch it fail**

Run at the repo root: `npm test`
Expected: the suite fails to resolve `./gridNav`.

- [ ] **Step 3: Implement**

Create `src/lib/gridNav.ts`:

```ts
/**
 * Where the selection lands after an arrow key.
 *
 * Left and right walk the whole list and wrap, so holding one direction always
 * reaches every tile. Up and down move a full row and refuse to move rather than
 * wrap, because a ragged last row makes vertical wrapping unpredictable — the
 * tile you land on would depend on how many windows happen to be open.
 */
export type ArrowKey = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown";

export interface Grid {
  count: number;
  columns: number;
}

export function moveSelection(index: number, { count, columns }: Grid, key: ArrowKey): number {
  if (count <= 0) return 0;
  const cols = Math.max(1, columns);

  switch (key) {
    case "ArrowRight":
      return (index + 1) % count;
    case "ArrowLeft":
      return (index - 1 + count) % count;
    case "ArrowDown": {
      const next = index + cols;
      return next < count ? next : index;
    }
    case "ArrowUp": {
      const next = index - cols;
      return next >= 0 ? next : index;
    }
  }
}
```

- [ ] **Step 4: Run and watch it pass**

Run: `npm test` — expect the previous 33 plus 5 new, all passing.

- [ ] **Step 5: Commit**

```
git add src/lib/gridNav.ts src/lib/gridNav.test.ts
git commit -m "feat: add grid navigation math"
```

### Task 5: The Mission Control view

**Files:**
- Create: `src/components/WindowTile.tsx`
- Create: `src/views/MissionControl.tsx`
- Modify: `src/App.tsx` (replace the placeholder with the real view)

- [ ] **Step 1: Build the tile**

Create `src/components/WindowTile.tsx`. It shows the thumbnail when there is one and the app icon when there is not — the icon is not a loading state, it is what some windows will always show.

```tsx
import { motion } from "framer-motion";

import AppIcon from "./AppIcon";
import { hoverLift, hoverTransition, tapPress } from "../lib/motion";
import type { ActiveApp } from "../lib/commands";

/** "C:\\Program Files\\…\\msedge.exe" → "msedge" */
export const exeName = (path: string) =>
  path.split(/[\\/]/).pop()?.replace(/\.exe$/i, "") || path;

interface WindowTileProps {
  window: ActiveApp;
  /** A data URL, or null while it is still being captured or if it never will be. */
  shot: string | null;
  selected: boolean;
  onFocus: () => void;
  onHover: () => void;
}

export function WindowTile({ window, shot, selected, onFocus, onHover }: WindowTileProps) {
  return (
    <motion.button
      type="button"
      data-flux-surface
      whileHover={hoverLift}
      whileTap={tapPress}
      transition={hoverTransition}
      onClick={onFocus}
      onMouseEnter={onHover}
      aria-label={`Switch to ${window.title}${window.minimized ? ", minimized" : ""}`}
      className={`group flex flex-col overflow-hidden rounded-xl border text-left transition-colors focus-visible:outline-none ${
        selected
          ? "border-[var(--accent)] ring-2 ring-[var(--accent)]"
          : "border-white/10 hover:border-white/25"
      }`}
    >
      <div className="relative flex aspect-video w-full items-center justify-center overflow-hidden bg-black/40">
        {shot ? (
          <img src={shot} alt="" className="h-full w-full object-cover" />
        ) : (
          <AppIcon name={window.title} icon={window.icon} size={48} />
        )}
        {window.minimized && (
          <span className="absolute right-1.5 top-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-white/70">
            Minimized
          </span>
        )}
      </div>

      <div className="flex items-center gap-2 px-2.5 py-2">
        <AppIcon name={window.title} icon={window.icon} size={16} />
        <span className="min-w-0 flex-1 truncate text-xs text-white/80">{window.title}</span>
      </div>
    </motion.button>
  );
}

export default WindowTile;
```

Check `AppIcon`'s actual prop names before writing this — it takes `{name, icon, size?}` — and match them exactly.

- [ ] **Step 2: Build the view**

Create `src/views/MissionControl.tsx`:

```tsx
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";

import WindowTile, { exeName } from "../components/WindowTile";
import { moveSelection, type ArrowKey } from "../lib/gridNav";
import { fuzzy } from "../lib/fuzzy";
import { captureWindow, focusWindow, getActiveApps, type ActiveApp } from "../lib/commands";
import { hide } from "../lib/hide";
import { useRefresh } from "../lib/RefreshProvider";
import { section } from "../lib/motion";

/**
 * Every open window at a glance: pick one and Flux gets out of the way.
 *
 * The grid does not wait for thumbnails. It draws from the window list the
 * moment that arrives — icon and title are enough to recognise a window — and
 * swaps captures in as they land, a few at a time. A twenty-window desktop would
 * otherwise stall on the captures before showing anything at all.
 */

/** Wide enough to recognise a window, small enough to encode quickly. */
const THUMB_WIDTH = 400;

/** How many captures are in flight at once. Each one is tens of milliseconds of
 *  another process's window being copied; all of them at once buys nothing and
 *  makes the first tile arrive later. */
const CONCURRENCY = 4;

const COLUMNS = 4;

interface MissionControlProps {
  onBack: () => void;
}

export function MissionControl({ onBack }: MissionControlProps) {
  const [windows, setWindows] = useState<ActiveApp[]>([]);
  const [shots, setShots] = useState<Map<number, string>>(new Map());
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const refreshKey = useRefresh();

  const load = useCallback(async () => {
    const list = await getActiveApps();
    setWindows(list);
    setSelected(0);
    return list;
  }, []);

  // Re-read on every showing: the desktop moves on while Flux is down.
  useEffect(() => {
    let live = true;
    void load().catch((e) => {
      if (live) console.error("flux: could not list windows", e);
    });
    return () => {
      live = false;
    };
  }, [load, refreshKey]);

  // Captures, a few at a time, in the order the grid renders them.
  useEffect(() => {
    let live = true;
    setShots(new Map());
    const targets = windows.filter((w) => !w.minimized).map((w) => w.hwnd);
    let cursor = 0;

    const worker = async () => {
      while (live && cursor < targets.length) {
        const hwnd = targets[cursor++];
        try {
          const shot = await captureWindow(hwnd, THUMB_WIDTH);
          if (live && shot) {
            setShots((prev) => new Map(prev).set(hwnd, shot));
          }
        } catch (e) {
          // A window that closed mid-capture is ordinary; the tile keeps its icon.
          console.error("flux: capture failed", e);
        }
      }
    };

    void Promise.all(Array.from({ length: CONCURRENCY }, worker));
    return () => {
      live = false;
    };
  }, [windows]);

  const shown = useMemo(() => {
    if (!query.trim()) return windows;
    return fuzzy(query, windows, (w) => `${w.title} ${exeName(w.exe)}`);
  }, [query, windows]);

  // The filter can shrink the list out from under the selection.
  useEffect(() => {
    setSelected((prev) => (prev < shown.length ? prev : 0));
  }, [shown.length]);

  const focus = useCallback(
    async (target: ActiveApp) => {
      try {
        await focusWindow(target.hwnd);
        await hide();
      } catch (e) {
        // A stale handle means the list is out of date, not that Flux should go
        // away: refetch and let the user pick again.
        console.error("flux: could not focus that window", e);
        void load();
      }
    },
    [load],
  );

  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const shownRef = useRef(shown);
  shownRef.current = shown;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const list = shownRef.current;

      if (e.key.startsWith("Arrow") && list.length > 0) {
        e.preventDefault();
        setSelected((prev) =>
          moveSelection(prev, { count: list.length, columns: COLUMNS }, e.key as ArrowKey),
        );
        return;
      }
      if (e.key === "Enter") {
        const target = list[selectedRef.current];
        if (target) {
          e.preventDefault();
          void focus(target);
        }
        return;
      }
      if (e.key === "Escape") {
        // Two-stage, the way the launcher's search box behaves: clear what you
        // typed first, leave only when there is nothing left to clear.
        if (queryRef.current) {
          e.stopPropagation();
          setQuery("");
        }
        return;
      }
      if (e.key === "Backspace") {
        setQuery((prev) => prev.slice(0, -1));
        return;
      }
      // Typing anywhere filters, with no input to click into first.
      if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
        setQuery((prev) => prev + e.key);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [focus]);

  const queryRef = useRef(query);
  queryRef.current = query;

  return (
    <motion.div variants={section} className="flex h-full w-full flex-col gap-4 p-10">
      <header data-flux-surface className="flex items-baseline gap-3">
        <h2 className="text-lg font-medium text-white/90">Mission Control</h2>
        <span className="text-xs text-white/40">
          {shown.length} {shown.length === 1 ? "window" : "windows"}
        </span>
        {query && (
          <span className="rounded bg-white/10 px-2 py-0.5 text-xs text-white/70">{query}</span>
        )}
        <button
          type="button"
          onClick={onBack}
          data-flux-surface
          className="ml-auto rounded-lg px-2 py-1 text-xs text-white/50 hover:text-white/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          Back to launcher
        </button>
      </header>

      {shown.length === 0 ? (
        <p data-flux-surface className="text-sm text-white/40">
          {windows.length === 0 ? "No open windows." : "No window matches that."}
        </p>
      ) : (
        <div
          className="grid flex-1 content-start gap-4 overflow-y-auto flux-scroll"
          style={{ gridTemplateColumns: `repeat(${COLUMNS}, minmax(0, 1fr))` }}
        >
          {shown.map((w, i) => (
            <WindowTile
              key={w.hwnd}
              window={w}
              shot={shots.get(w.hwnd) ?? null}
              selected={i === selected}
              onFocus={() => void focus(w)}
              onHover={() => setSelected(i)}
            />
          ))}
        </div>
      )}
    </motion.div>
  );
}

export default MissionControl;
```

Move the `queryRef` declaration above the keyboard effect that reads it — as written above it is declared after, which TypeScript will reject. Fix that while transcribing rather than shipping the ordering bug.

- [ ] **Step 3: Replace the placeholder in `App.tsx`**

Swap the Task 3 placeholder card for `<MissionControl onBack={() => setView("overlay")} />`.

- [ ] **Step 4: Verify**

`npm run build` and `npm test` clean, then `npm run tauri dev` and check, reporting each:
1. `Ctrl+Alt+Space` opens the grid; tiles appear immediately with icons and titles; thumbnails fill in within a second or two.
2. The thumbnails show the right windows (compare against what is actually open).
3. Typing filters the grid; the typed text appears in the header chip; Backspace deletes; Esc clears it without leaving; a second Esc leaves.
4. Arrow keys move the accent ring, including across rows; Enter focuses the selected window and Flux hides.
5. Clicking a tile focuses that window and hides.
6. Minimize a window, reopen the grid: it is listed with a "Minimized" badge and no thumbnail; clicking it restores and focuses it.
7. "Back to launcher" returns to the overlay without hiding.

- [ ] **Step 5: Commit**

```
git add -A
git commit -m "feat: add the Mission Control window grid"
```

### Task 6: Rebinding the Mission Control shortcut in Settings

**Files:**
- Modify: `src/components/settings/General.tsx`

- [ ] **Step 1: Add the second row**

Below the existing shortcut row, add another `HotkeyCapture` bound to the mission slot. Follow the existing row's markup exactly — the same label/description/control structure — so the two read as one list:

```tsx
<HotkeyCapture
  slot="mission"
  hotkey={config.mission_hotkey}
  onCommit={(hotkey) => update({ mission_hotkey: hotkey })}
  label="Mission Control shortcut"
/>
```

Check `HotkeyCapture`'s real prop names first and match them; `slot`, `label` and `hint` are the props added in Task 2.

- [ ] **Step 1b: Show which shortcuts are actually live**

Task 2's review surfaced a gap this row would otherwise ship into. A combo can be in the config but hold no registration — another app won the race at startup, or the two slots aliased and the launcher won — and `get_config` reports *intent*, not reality. Without this, Settings renders a shortcut that does nothing and offers the user no way to find out.

Add a `get_hotkey_status() -> HotkeyStatus { launcher: bool, mission: bool }` command in `lib.rs` reporting whether each slot currently holds a registration (the slots are `Option<Shortcut>`, so this is reading whether each is `Some`). Wrap it in `commands.ts`, call it from the General section on mount and after every successful rebind, and when a slot reads false show an inline note beside that row — "Windows gave this shortcut to another app. Pick a different one." — rather than leaving the field looking healthy.

- [ ] **Step 2: Verify**

`npm run build` clean, then `npm run tauri dev`:
1. Settings → General shows both shortcut rows with their current combos.
2. Rebind Mission Control to `Ctrl+Alt+M`; confirm `Ctrl+Alt+M` opens the grid and `Ctrl+Alt+Space` no longer does.
3. Restart the app; confirm `Ctrl+Alt+M` still works — proving startup reads the saved combo.
4. Try to rebind Mission Control to `Ctrl+Space`; confirm the inline error says it is already Flux's other shortcut and the config is unchanged.
5. Rebind back to `Ctrl+Alt+Space` and confirm it works.

Leave the config at `Ctrl+Space` / `Ctrl+Alt+Space`.

- [ ] **Step 3: Commit**

```
git add -A
git commit -m "feat: rebind the Mission Control shortcut in Settings"
```

### Task 7: Documentation and final pass

**Files:**
- Modify: `README.md`
- Modify: `HANDOVER.md`

- [ ] **Step 1: Update the README**

Add Mission Control to the feature list, add `Ctrl+Alt+Space` and the grid's keys to the key table, add `mission_hotkey` to the config schema example, and add one known issue: some windows cannot be captured — protected or DRM content and some exclusive-fullscreen games come back blank — and those tiles show the app icon instead. Verify each claim against the code as you write it rather than describing from memory.

- [ ] **Step 2: Update HANDOVER.md**

Add a Mission Control section under BUILD COMPLETE recording: the two-slot hotkey state and that the plugin handler now routes by which combo fired; the `flux:open-view` event and that it is what lets a hotkey open a specific view (and that it retired the tray-Settings ponytail note); the snapshot-not-live-thumbnails decision and that `Windows.Graphics.Capture` is the upgrade path if live ever matters.

Record this second piece of standing debt too, raised in Task 6's review: **there is no component-test setup at all.** Every one of the frontend tests lives in `src/lib` and covers a pure function; nothing renders a component. That was a deliberate early call — jsdom plus testing-library is roughly fifty packages — but the untested surface now includes logic whose correctness arguments are subtle enough to need one, notably `HotkeyCapture`'s `finally`-placed `onSettled` (a success-only guard there is exactly the bug Task 6 fixed, and nothing would catch its return) and Mission Control's keyboard handler. Worth pricing the jsdom setup before the next feature, rather than after another round of manual-only verification.

Also record this standing debt, found during Task 2's review and deliberately not fixed there because it is app-wide rather than Mission Control's: **every `eprintln!` in the Rust side is invisible in a release build**, because `main.rs` sets `windows_subsystem = "windows"` and no console is attached. Several of those lines are the only record of a hotkey registration silently diverging from what the config claims, so in a shipped build the honest answer to "does every failure path leave a trace" is no. `tauri-plugin-log` writing to the app-data directory is the fix, and it wants doing before the next feature adds more of them.

- [ ] **Step 3: Full test pass**

Run and paste the output of all four:

```
cd src-tauri && cargo test
cd src-tauri && cargo clippy --all-targets -- -D warnings
npm test
npm run build
```

- [ ] **Step 4: Release build**

Run `npm run tauri build`. Launch the built exe once and confirm: tray appears, `Ctrl+Space` opens the launcher, `Ctrl+Alt+Space` opens Mission Control with thumbnails, Enter focuses a window, tray → Quit exits cleanly. Kill anything left running. Do not delete the user's config.

- [ ] **Step 5: Commit**

```
git add -A
git commit -m "docs: document Mission Control"
```

---

## Self-review notes

- **Spec coverage.** Thumbnail pipeline → Task 1. `minimized` flag → Task 1. Two hotkeys, config field, slot rebinding, refusing a duplicate combo → Task 2. `flux:open-view`, toggle semantics, tray Settings → Task 3. Arrow-key math → Task 4. Grid, progressive capture, filtering, keyboard, focus-failure refetch, empty state, animation → Task 5. Settings row → Task 6. README, HANDOVER, release → Task 7. Testing requirements are inside the tasks that create the code they cover.
- **Type consistency.** `capture_window(hwnd: isize, max_width: u32) -> Result<Option<String>, String>` in Task 1 is `captureWindow(hwnd: number, maxWidth: number): Promise<string | null>` in Task 2 and is called with `THUMB_WIDTH` in Task 5. `Slot`/`HotkeySlot` is `"launcher" | "mission"` in Rust (lowercase serde) and TS alike. `ActiveApp.minimized` added in Task 1, typed in Task 2, read in Task 5. `moveSelection(index, {count, columns}, key)` matches between Tasks 4 and 5. The view strings `"overlay" | "mission" | "settings"` are shared by `VIEW_*` in Rust and `FluxView` in TS.
- **Two transcription traps are called out inline rather than left to bite:** `queryRef` is declared after the effect that reads it in the Task 5 listing, and the Task 5 keyboard handler must not swallow keys the launcher needs — it only runs while the mission view is mounted.
- **Known risk.** `PrintWindow` with `PW_RENDERFULLCONTENT` covers the overwhelming majority of windows but not all; the blank-frame path in Task 1 is what keeps that from looking like a bug.
