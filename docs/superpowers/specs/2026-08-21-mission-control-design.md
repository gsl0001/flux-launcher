# Mission Control — Design Spec

Date: 2026-08-21
Status: approved
Repo: C:\spy\contol-hud (Flux v0.1.0)

## What it is

A second view for Flux: a full-screen grid of every open window, each shown as a
captured thumbnail with its app icon and title. It answers "where is that
window" the way macOS Mission Control does.

Opened by its own global hotkey (default `Ctrl+Alt+Space`, rebindable in
Settings), it works whether or not the launcher overlay is already up. Type to
filter, arrows to move, Enter or click to focus a window and dismiss. Esc clears
the filter, or closes the view when the filter is already empty.

## Scope

In v1:

- Window grid with captured thumbnails, app icon and title.
- Own rebindable global hotkey.
- Type-to-filter over window title and executable name.
- Arrow-key navigation with Enter to focus; click to focus.
- Minimized windows listed and labelled, restored on focus.

Explicitly out of v1: closing a window from the grid, grouping windows by app,
and Windows virtual desktops (switching desktops needs undocumented COM
interfaces that break between Windows builds).

## Thumbnails

New Rust module `src-tauri/src/thumbs.rs`, one async command:

```rust
capture_window(hwnd: isize, max_width: u32) -> Result<Option<String>, String>
```

`Ok(None)` means "no usable image, draw the icon card" — a blank capture is a
normal outcome, not an error. `Err` is reserved for a handle that is not a
window at all.

Pipeline: `GetWindowRect` → `CreateCompatibleDC` / `CreateCompatibleBitmap` →
`PrintWindow(hwnd, hdc, PW_RENDERFULLCONTENT)` → `GetDIBits` into a buffer →
`image` crate downscale to `max_width` → JPEG encode (quality ~70) → base64
`data:image/jpeg;base64,…`.

Decisions and why:

- **`PW_RENDERFULLCONTENT` (flag 2)**, because plain `PrintWindow` returns black
  for Chromium, Electron and WebView2 windows, which is most of the desktop.
- **Data URL, not a disk cache.** Thumbnails are per-showing and change
  constantly; writing them next to the icon cache would mean churn plus widening
  the asset-protocol scope. `AppIcon` already passes data URLs through
  untouched. JPEG rather than PNG because these are photographic and need no
  alpha — roughly 30–60 KB each at 400 px instead of several hundred.
- **Blank detection**, mirroring `apps::is_blank_png`: a capture that is uniform
  (all black, all transparent) is reported as `Ok(None)` so protected content and
  exclusive-fullscreen games fall back to the icon card rather than showing a
  black rectangle.
- **Minimized windows are never captured.** `PrintWindow` on a minimized window
  yields garbage; the tile shows the icon card with a "Minimized" label.
- **`#[tauri::command(async)]`**, like every other slow command, so a capture
  cannot block the main thread.

`windows_list::ActiveApp` gains `minimized: bool` (from `IsIconic`) so the
frontend can label those tiles and skip their captures.

## Two hotkeys

`lib.rs` today tracks one registered combo in `Hotkey(Mutex<String>)`, and the
plugin handler toggles the overlay on any registered shortcut — correct only
because exactly one is ever registered. A second hotkey makes that false, so:

- The managed state becomes a two-slot struct holding the launcher combo and the
  mission combo, still tracking what was actually registered rather than what the
  config says (startup registration is allowed to fail).
- The plugin handler matches the fired shortcut against both slots and routes
  accordingly. An unmatched shortcut is ignored rather than assumed.

Each hotkey means "show me this view, or put it away", which fully determines
the three cases:

| Window state when the mission hotkey fires | Result |
| --- | --- |
| Hidden | Show, opening on Mission Control |
| Showing Mission Control | Hide |
| Showing the launcher or Settings | Stay up, switch to Mission Control |

The launcher hotkey behaves symmetrically: pressing it while Mission Control is
up switches back to the launcher rather than hiding.

Resolving that needs the current view, and the current view lives in the
frontend — so the frontend decides, and Rust does not duplicate the state:

- Window hidden: Rust emits the requested view, then shows.
- Window already visible: Rust only emits the requested view. The frontend
  switches to it, or, if it is already on that view, calls `hide()` through
  `lib/hide.ts` — the same path every other frontend-initiated hide uses, so the
  visibility event still announces itself exactly once.
- `set_hotkey` takes which slot it is rebinding. Its existing guarantees hold per
  slot: parse before unregistering, restore the previous combo on a failed
  registration, and return `Err` so the UI reverts.
- `FluxConfig` gains `mission_hotkey: String`, defaulting to `Ctrl+Alt+Space`.
  `#[serde(default)]` means existing config files gain it silently on load.
- Startup registers both, and a failure of either stays non-fatal.

## Opening into a view

Rust must be able to say *which* view a showing is for. A new event carries it:

```
flux:open-view  payload: "overlay" | "mission" | "settings"
```

emitted immediately before the visibility event when Rust initiates a show. App
holds the requested view and applies it at show time, instead of the current
unconditional reset to `overlay`. A plain launcher showing still requests
`overlay`, so existing behaviour is unchanged.

This also closes the standing `ponytail:` note in `lib.rs`: the tray's "Settings"
item can now request the Settings view instead of merely showing the overlay.
Same wiring, so it lands with this work rather than waiting for its own task.

## Frontend

- `src/views/MissionControl.tsx` — the view: fetches `get_active_apps` on show,
  renders tiles immediately from icon and title, then requests captures.
- `src/components/WindowTile.tsx` — one tile: thumbnail or icon fallback, app
  icon, title, minimized badge, selected ring.
- `src/lib/gridNav.ts` — the pure arrow-key index math, extracted because it is
  the one genuinely error-prone piece of logic here.

Behaviour:

- **Progressive capture.** Captures run at most four at a time, in the order the
  grid renders, so a twenty-window desktop fills in steadily instead of stalling.
  A tile without a thumbnail is not a loading state; it is the icon card, which
  may simply be what that window ends up showing.
- **Filtering** reuses `lib/fuzzy.ts` over `title` and the executable's base name.
  An empty filter shows everything.
- **Keyboard.** Arrows move a 2D selection using the rendered column count; Enter
  focuses; Esc clears a non-empty filter without closing, and closes the view when
  the filter is already empty — the two-stage Esc the search bar already uses.
  Typing anywhere goes to the filter without a visible input focus dance.
- **Focus** calls `focus_window(hwnd)` then `hide()`. A rejection (stale handle)
  refetches the list and stays open, matching the existing ActiveApps rule.
- **Animation** reuses `lib/motion.ts`: tiles fade and scale in on a short
  stagger, hover lift on tiles, everything within the 250 ms cap and under
  `MotionConfig reducedMotion="user"`.
- **Empty state**: "No open windows."

App routing gains `'mission'` alongside `'overlay'` and `'settings'`. The
click-away contract still applies: tiles and chrome carry `data-flux-surface`,
clicking the dim dismisses.

## Settings

Settings → General gains a second hotkey row, "Mission Control shortcut",
reusing `HotkeyCapture` with its existing arm/capture/revert behaviour and
inline failure reporting. The two rows are independent; rebinding one never
touches the other.

## Error handling

| Failure | Behaviour |
| --- | --- |
| Capture returns blank | Tile keeps the icon card. Not an error. |
| Capture command rejects | Logged, tile keeps the icon card. |
| `focus_window` rejects | Refetch the window list, stay open. |
| No windows | Empty state. |
| Mission hotkey registration fails at startup | Logged, non-fatal; the launcher hotkey and tray still work, and Settings can rebind. |

## Testing

Rust:

- Unit test for blank-frame detection (uniform black, uniform white, real
  content).
- Unit test for the downscale sizing (a wide window and a tall one both land at
  `max_width` with the aspect ratio kept, and a window already narrower is not
  upscaled).
- `#[ignore]` live test: capture a real on-screen window, assert a non-blank JPEG
  of the expected width.

Frontend:

- Unit tests for `gridNav`: wrapping at row ends, clamping onto a ragged last
  row, and no movement in a single-tile grid.

## Deliberate simplifications (marked `ponytail:` in code)

- Snapshots, not live thumbnails. DWM live thumbnails composite over the webview,
  which forbids labels, rounded corners, hover effects and animation on top of
  them; the upgrade path, if live ever matters, is `Windows.Graphics.Capture`
  rather than `DwmRegisterThumbnail`.
- Fixed capture width rather than one sized to the rendered tile.
- Captures are taken once per showing and not refreshed while the view is open.
