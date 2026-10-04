# Overlay right column as a customizable Control Center

**Status:** approved design, 2026-10-02. Implementation plan to follow.

## Goal

The overlay's right column (today: the Tools, System and Quick Actions cards)
becomes one grid of modules the user arranges the way iOS Control Center is
arranged: an edit mode where modules wiggle, can be dragged, removed with a
minus badge, resized, and added back from a gallery.

## What the user can do

- **Enter edit mode** with the Edit button at the top of the column (shown on
  hover, always reachable with Tab), by right-clicking any module, or by
  holding the pointer on a module for 500 ms. A long press or right-click that
  enters edit mode never also runs the module.
- **In edit mode:**
  - every module wiggles (±1.2°, staggered phase); under reduced motion it gets
    a dashed outline instead and does not move;
  - a minus badge on each module removes it;
  - a corner button on modules with more than one size cycles that size;
  - dragging a module moves it, and the others slide out of its way;
  - an **Add control** tile at the end opens the gallery;
  - modules do nothing when pressed, so a toggle cannot flip by accident.
- **Leave edit mode** with Done or Esc. Esc leaves edit mode before it closes
  the overlay (a new KB-10 layer, above the query). Hiding the overlay also
  leaves edit mode; nothing is lost, because every change is already saved.
- **Keyboard (AX-8):** with a module focused in edit mode, Left or Up moves it one place earlier in the list and Right or Down one place later (once sizes differ a row has no fixed number of modules, so there is no "move one row"), Delete or Backspace removes it, S cycles its size. Focus stays on the moved module.
- **Gallery:** a sheet over the column listing every module not already on it,
  grouped Tools, System, Actions, Media. Pressing one appends it at its
  default size and closes the sheet. Esc closes the sheet first.

## Modules

| Id | Family | Sizes (first is default) | Behaviour |
| --- | --- | --- | --- |
| `tool:terminal`, `tool:snipping`, `tool:calculator`, `tool:screen_record` | Tools | small, wide | `runAction`, then hide; failure names the tool and keeps the overlay up (today's `ToolsGrid` rule) |
| `tool:clipboard` | Tools | small, wide | Opens Flux's clipboard view (CL-21) |
| `tool:settings_app` | Tools | small, wide | Opens Flux Settings |
| `ring:cpu`, `ring:ram`, `ring:ssd` | System | small, large | Today's rings; SSD keeps its "SSD full" warning at large |
| `network` | System | wide | Today's Wi-Fi row (SSID or "No Wi-Fi") |
| `action:screenshot`, `action:lock`, `action:sleep` | Actions | small, wide | Today's actions, no confirmation |
| `action:shutdown`, `action:restart` | Actions | small, wide | Ask first with today's confirm dialog; keep the `danger-action` treatment |
| `action:mic` | Actions | small, wide | Toggles the microphone mute |
| `action:volume` | Actions | small, wide | Today's volume button and popover |
| `toggle:<id>` | Actions | small, wide | One per entry `list_toggles` returns (Wi-Fi, Bluetooth, dark mode, each power plan, night light when enabled). Unavailable ones draw disabled with their reason, as today |
| `media` | Media | wide, large | Now Playing: title, artist, play/pause, previous, next. Uses `getNowPlaying`, `mediaControl`, `getMediaArt` |
| `volume` | Media | wide | A volume slider. Uses `getAudioState` and `setVolume` |

Sizes on a 4-column grid: `small` 1×1, `wide` 2×1, `large` 2×2. A small module
shows its icon and a one-line label truncated with the full name as `title`
and accessible name; a wide one shows the full label beside the icon. That
retires today's overlapping Quick Actions captions.

Each module appears at most once.

## Layout

- 4 columns; under the existing `short:` breakpoint, where the column already
  goes full width, 8 columns. Row height equals column width.
- Modules flow row by row in list order, with no `dense` packing, so the
  visual order is always the list order (the order keyboard focus and screen
  readers follow). A wide or large module that does not fit at the end of a
  row starts the next row and leaves a gap.
- The column is as tall as its modules and does not scroll: a scroll container would clip the volume popover and the edit badges. At default sizes the whole catalogue is seven rows (about 550 px) on four columns, and four rows on a short screen's eight.
- In edit mode, a click on the grid between modules leaves edit mode (as a tap on empty space does on iOS) rather than dismissing the overlay.

## Data

A new config field, `sidebar`, holds the column:

```json
"sidebar": [
  { "id": "tool:terminal", "size": "small" },
  { "id": "media", "size": "wide" }
]
```

- **Rust (`config.rs`):** `sidebar: Vec<SidebarEntry>` with `#[serde(default)]`
  (empty). `SidebarEntry { id: String, size: String }`. `sanitize` drops
  entries with an empty id or a size other than `small`/`wide`/`large`,
  removes duplicate ids keeping the first, and caps the list at 64 entries.
  Rust does not know the module catalogue; the frontend owns it. No schema
  bump: the field is additive and an older build ignores it.
- **Empty means never customized.** The frontend then draws the default
  layout below, and the first edit writes the full list.
- **Unknown ids** (a hand edit, or a module a later build removed) are skipped
  when drawing and kept when saving, so a newer build's modules survive a
  round trip through an older one. A size a module does not offer resolves to
  its default size.
- **Toggles Windows adds later** (a new power plan) do not appear on a
  customized column; they appear in the gallery. A never-customized column
  includes every toggle, in `quick_toggles` order.
- `quick_toggles` stays as it is: it still orders `list_toggles`, which the
  search action source uses.

**Default layout** (today's column, as modules, in this order):
`tool:terminal`, `tool:snipping`, `tool:calculator`, `tool:clipboard`,
`tool:screen_record`, `tool:settings_app`, `network` (wide), `ring:cpu`,
`ring:ram`, `ring:ssd`, `action:screenshot`, `action:lock`, `action:sleep`,
`action:shutdown`, `action:restart`, `action:mic`, `action:volume`, then every
toggle in `quick_toggles` order. All small except `network`.

## Components

- `src/lib/sidebarModules.ts` — pure, no React: the catalogue (id, family,
  label, sizes), `defaultLayout(toggles, quickToggles)`, `resolveLayout`
  (config list to the entries to draw), and the edits: `add`, `remove`,
  `move(from, to)`, `cycleSize`. This is where the rules above live and are
  tested.
- `src/components/sidebar/Sidebar.tsx` — the grid, edit mode, long press,
  keyboard handling, the Edit and Done buttons, the Add tile. Saves through
  `update`. The drag is `useModuleDrag.ts`; one module's cell, its edit badges
  and its body are `ModuleCell.tsx`.
- `src/components/sidebar/SidebarGallery.tsx` — the add sheet.
- `src/components/sidebar/modules/` — one file per family: `ToolModule`,
  `RingModule`, `NetworkModule`, `ActionModule`, `ToggleModule`,
  `MediaModule`, `VolumeModule`. Each takes `{ size, editing }` and owns its
  own polling, reusing today's code (`runAction` and the failure notify; the
  ring drawing; `ToggleTile`'s flip logic and `WRITE_SETTLE_MS`; the confirm
  dialog; `VolumePopover`).
- **Polling:** one shared `getStats` poll for the rings and network module (as
  `SystemRings` does today) and one shared `listToggles` poll for the toggle
  modules, so ten toggle modules do not mean ten polls. Media and volume poll
  only while one of them is on the column and the overlay is visible.
- **Removed:** `ToolsGrid.tsx` and `QuickActions.tsx` once their pieces have moved: the shared tiles (`ActionTile`, `ToggleTile`, `VolumePopover`, the toggle glyphs) to `sidebar/tiles.tsx`, the polls to `SidebarData.tsx`. `SystemRings` keeps only its `line` variant (used elsewhere in the overlay) and exports `Ring`, `WifiRow`, `signalColor`, `ssdAlarm` and a `useStatsSample` hook, which `RingModule`, `NetworkModule` and `SidebarData` use rather than copying.
- **Settings → General:** the Quick toggles order list stays: it still orders the toggles in search, and in the column until the user arranges it. Its description says so, and says the column is arranged with Edit in the overlay.

## Drag

- Pointer down on a module in edit mode, then 4 px of travel, starts a drag.
  The module follows the pointer and lifts slightly. The module under the
  pointer decides the target index, and the list is reordered live; framer
  `layout` animates the others into place (instant under reduced motion).
- Drop saves. Esc during a drag cancels it and restores the order from before
  the drag.
- Pointer capture keeps the drag alive when the pointer leaves the column.
- No new dependency.

## Saving and errors

- Every edit (add, remove, move on drop, size change) calls
  `update({ sidebar })`, which re-reads the config from disk before merging.
- A failed save is rolled back by `useConfig`, and the column shows the
  rolled-back layout with the error strip the overlay already uses.
- A module whose backend call fails behaves as its predecessor did today:
  tools and actions notify and keep the overlay up, toggles report their
  outcome, rings show "Stats unavailable".

## Testing

- `sidebarModules.test.ts`:
  - the default layout matches today's column;
  - `add`, `remove`, `move` and `cycleSize`, including cycling past the last
    size and a module with one size;
  - an unknown id is skipped when drawing and kept when saving;
  - a size the module does not offer resolves to its default;
  - a new toggle appears on a never-customized column but not on a customized
    one.
- `Sidebar.test.tsx`:
  - Edit, right-click and long-press each enter edit mode, and none of them
    runs the module;
  - modules do not run while editing;
  - Esc leaves edit mode and does not hide the overlay; a second Esc does;
  - the arrow keys, Delete and S edit the focused module, and each edit calls
    `update` with the new list;
  - the gallery lists only modules that are not on the column.
- `config.rs`: `sanitize` drops bad sizes and duplicate ids, and caps the list.
- The existing overlay a11y and Escape tests are updated for the new column.

## Out of scope

- Free placement with gaps the user chooses (iOS home-screen style).
- Pages or more than one column layout.
- Customizing the left icon rail or the main column.
- Third-party or user-defined modules.
