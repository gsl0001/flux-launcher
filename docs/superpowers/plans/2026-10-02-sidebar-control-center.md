# Sidebar Control Center Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the overlay's right column (Tools, System, Quick Actions cards) into one grid of modules the user arranges iOS Control Center style: an edit mode with wiggling modules, remove badges, size cycling, drag to reorder, keyboard editing, and a gallery to add modules back.

**Architecture:** The layout is one ordered list of `{ id, size }` entries saved in the config (`sidebar`). A pure module (`src/lib/sidebarModules.ts`) owns the catalogue, the default layout and every edit; a `Sidebar` component draws the list on a 4-column CSS grid and runs edit mode; one shared data provider runs the polls the modules need; each module family is a small component reusing the tiles the old cards drew. No new dependency.

**Tech stack:** Tauri 2 (Rust config in `src-tauri/src/config.rs`), React 19, TypeScript, Tailwind v4 (container queries, `short:` custom variant), framer-motion (`layout` animation, `useMotionValue`), Vitest + Testing Library (jsdom).

**Spec:** `docs/superpowers/specs/2026-10-02-sidebar-control-center-design.md`.

---

## Before Task 1

The working tree holds uncommitted work from earlier (the widget-theme feature and the code-review fixes). Commit or ship it first, so every commit below holds only its own task:

```bash
git status --short
```

If anything is listed, commit it (or run `/ship`) before starting.

If you execute this plan with subagents in git worktrees: worktrees branch from `master`, so reset each worktree onto the working branch before starting a task.

## File structure

| File | Responsibility |
| --- | --- |
| `src-tauri/src/config.rs` (modify) | `SidebarEntry`, the `sidebar` field, shape checks in `sanitize` |
| `src/lib/commands.ts` (modify) | `ModuleSize`, `SidebarEntry`, `FluxConfig.sidebar` |
| `src/lib/sidebarModules.ts` (create) | Pure: catalogue, default layout, resolving a saved list, edits, gallery, poll needs, `orderToggles` (moved) |
| `src/lib/sidebarModules.test.ts` (create) | Every rule in the spec's Data section |
| `src/components/sidebar/tiles.tsx` (create) | `ActionTile` (now size-aware), `ToggleTile`, `VolumePopover`, toggle glyphs, moved from `QuickActions.tsx` |
| `src/components/SystemRings.tsx` (modify) | Exports `Ring`, `WifiRow`, `signalColor`, `ssdAlarm`, `useStatsSample`; keeps only the `line` variant |
| `src/components/sidebar/SidebarData.tsx` (create) | One provider running the stats, toggle and audio polls for every module |
| `src/components/sidebar/modules/*.tsx` (create) | `ToolModule`, `RingModule`, `NetworkModule`, `ActionModule`, `ToggleModule`, `MediaModule`, `VolumeModule` |
| `src/components/sidebar/Sidebar.tsx` (create) | The grid, edit mode, keyboard, long-press, Esc layer, drag |
| `src/components/sidebar/SidebarGallery.tsx` (create) | The "Add a control" sheet |
| `src/components/sidebar/Sidebar.tools.test.tsx`, `Sidebar.toggles.test.tsx`, `Sidebar.edit.test.tsx` (create) | Ported card tests plus edit mode and gallery |
| `src/views/Overlay.tsx` (modify) | Draws `Sidebar` in the right column |
| `src/index.css` (modify) | The wiggle keyframes |
| `src/components/QuickActions.tsx`, `ToolsGrid.tsx` and their tests (delete) | Replaced |
| `src/components/settings/General.tsx` (modify) | Toggle-order description |

---

### Task 1: The `sidebar` config field (Rust)

**Files:**
- Modify: `src-tauri/src/config.rs`
- Test: `src-tauri/src/config.rs` (the existing `tests` module)

- [ ] **Step 1: Write the failing tests**

Add to the `#[cfg(test)] mod tests` block in `config.rs`, next to `hand_edited_widget_cards_are_capped` (it uses the same `temp_dir` helper):

```rust
    /// The column's layout is the frontend's to interpret; this side only
    /// refuses entries nothing could draw, and draws each module once.
    #[test]
    fn the_sidebar_drops_bad_entries_and_repeats() {
        let dir = temp_dir("sidebar");
        let path = dir.join("flux.config.json");
        std::fs::write(
            &path,
            r#"{"sidebar": [
                {"id": "tool:terminal", "size": "small"},
                {"id": "", "size": "small"},
                {"id": "ring:cpu", "size": "huge"},
                {"id": "tool:terminal", "size": "wide"},
                {"id": "media", "size": "large"}
            ]}"#,
        )
        .unwrap();

        let cfg = load(&path).unwrap();

        assert_eq!(
            cfg.sidebar,
            vec![
                SidebarEntry {
                    id: "tool:terminal".into(),
                    size: "small".into()
                },
                SidebarEntry {
                    id: "media".into(),
                    size: "large".into()
                },
            ]
        );
    }

    /// Absent means never arranged, which the frontend draws as its default.
    #[test]
    fn a_config_without_a_sidebar_loads_as_never_arranged() {
        let dir = temp_dir("sidebar-absent");
        let path = dir.join("flux.config.json");
        std::fs::write(&path, r#"{"widgets": true}"#).unwrap();

        assert!(load(&path).unwrap().sidebar.is_empty());
    }

    #[test]
    fn the_sidebar_is_capped() {
        let dir = temp_dir("sidebar-cap");
        let path = dir.join("flux.config.json");
        let entries: Vec<String> = (0..100)
            .map(|i| format!(r#"{{"id":"m{i}","size":"small"}}"#))
            .collect();
        std::fs::write(&path, format!(r#"{{"sidebar":[{}]}}"#, entries.join(","))).unwrap();

        assert_eq!(load(&path).unwrap().sidebar.len(), MAX_SIDEBAR_ENTRIES);
    }
```

- [ ] **Step 2: Run the tests to verify they fail**

Run (from `src-tauri`): `cargo test --lib the_sidebar`
Expected: compile error, `cannot find struct ... SidebarEntry` and `no field sidebar`.

- [ ] **Step 3: Implement**

Add the type above `pub struct FluxConfig` (after the `#[derive]`-ed types that precede it):

```rust
/// One module on the overlay's right column (`FluxConfig::sidebar`).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct SidebarEntry {
    /// A module id from the frontend's catalogue (`sidebarModules.ts`).
    pub id: String,
    /// `small`, `wide` or `large`.
    pub size: String,
}
```

Add the field to `FluxConfig`, directly after `dark_mode_apps_only`:

```rust
    /// The overlay's right column as the user arranged it in edit mode, in draw
    /// order. Empty means never arranged, and the frontend draws its default.
    /// The ids belong to the frontend's catalogue; this side checks the shape.
    pub sidebar: Vec<SidebarEntry>,
```

Add to the `Default` impl, after `dark_mode_apps_only: false,`:

```rust
            sidebar: Vec::new(),
```

In `sanitize`, directly after `cfg.quick_toggles = dedup_non_empty(cfg.quick_toggles);`:

```rust
    // The column's layout. A blank id or an unknown size is a module nothing
    // can draw, and a repeated id would draw one module twice. The cap only
    // stops a hand-edited file asking for thousands: the catalogue is under 40.
    let mut seen = std::collections::HashSet::new();
    cfg.sidebar.retain(|e| {
        !e.id.trim().is_empty()
            && matches!(e.size.as_str(), "small" | "wide" | "large")
            && seen.insert(e.id.clone())
    });
    cfg.sidebar.truncate(MAX_SIDEBAR_ENTRIES);
```

And next to `MAX_WIDGET_CARDS`:

```rust
/// How many modules the right column may hold. Well above the catalogue, so it
/// only ever trims a file nobody arranged by hand.
pub const MAX_SIDEBAR_ENTRIES: usize = 64;
```

- [ ] **Step 4: Run the tests to verify they pass**

Run (from `src-tauri`): `cargo fmt; cargo test --lib`
Expected: all tests pass, including the three new ones. If a test that captures a whole config file fails on the new field, add `"sidebar": []` to its expected JSON.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/config.rs
git commit -m "feat: the overlay column's layout has a config field

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: The TypeScript side of the field

**Files:**
- Modify: `src/lib/commands.ts`
- Modify: `src/views/Overlay.a11y.test.tsx`, `src/views/Overlay.escape.test.tsx`, `src/views/Overlay.motion.test.tsx`, `src/components/settings/pages.test.tsx`

- [ ] **Step 1: Add the types**

In `src/lib/commands.ts`, directly above `export interface FluxConfig`:

```ts
/** How much of the right column's grid a module covers: 1×1, 2×1 or 2×2. */
export type ModuleSize = "small" | "wide" | "large";

/** One module on the right column, as saved. See `sidebarModules.ts`. */
export interface SidebarEntry {
  id: string;
  size: ModuleSize;
}
```

In `FluxConfig`, directly after `dark_mode_apps_only: boolean;`:

```ts
  /** The overlay's right column as arranged in edit mode, in draw order.
   *  Empty means never arranged: the column draws `defaultLayout`. Rust checks
   *  only the shape; `sidebarModules.ts` owns what the ids mean. */
  sidebar: SidebarEntry[];
```

- [ ] **Step 2: Typecheck to find the fixtures that need the field**

Run: `npx tsc --noEmit -p .`
Expected: errors in the four test files listed above, each saying `Property 'sidebar' is missing`.

- [ ] **Step 3: Add the field to each fixture**

In each of the four files, on the line after the fixture's `quick_toggles: ...,` entry, add:

```ts
  sidebar: [],
```

In `pages.test.tsx` that is the fixture at line ~101 (inside the `config` helper); the other `quick_toggles` mentions there are overrides and need nothing.

- [ ] **Step 4: Typecheck again**

Run: `npx tsc --noEmit -p .`
Expected: exit 0. If another `FluxConfig` literal is reported, add `sidebar: [],` there the same way.

- [ ] **Step 5: Commit**

```bash
git add src/lib/commands.ts src/views/Overlay.a11y.test.tsx src/views/Overlay.escape.test.tsx src/views/Overlay.motion.test.tsx src/components/settings/pages.test.tsx
git commit -m "feat: FluxConfig carries the column layout

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: The pure module catalogue and layout rules

**Files:**
- Create: `src/lib/sidebarModules.ts`
- Test: `src/lib/sidebarModules.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `src/lib/sidebarModules.test.ts`:

```ts
import { describe, expect, it } from "vitest";

import type { SidebarEntry, ToggleInfo } from "./commands";
import {
  addModule,
  available,
  catalogue,
  cycleSize,
  defaultLayout,
  entriesOf,
  moveModule,
  needsFor,
  orderToggles,
  removeModule,
  resolveLayout,
  specFor,
  splitModuleId,
  toSaved,
} from "./sidebarModules";

const toggle = (id: string, label: string): ToggleInfo => ({
  id,
  label,
  group: "radio",
  on: false,
  available: true,
  unavailable_reason: null,
});

const TOGGLES = [
  toggle("wifi", "Wi-Fi"),
  toggle("bluetooth", "Bluetooth"),
  toggle("dark_mode", "Dark mode"),
];

const ids = (list: readonly { id: string }[]) => list.map((e) => e.id);

describe("the default layout", () => {
  it("is today's column: tools, network, rings, actions, then the toggles", () => {
    expect(ids(defaultLayout(TOGGLES, ["dark_mode"]))).toEqual([
      "tool:terminal",
      "tool:snipping",
      "tool:calculator",
      "tool:clipboard",
      "tool:screen_record",
      "tool:settings_app",
      "network",
      "ring:cpu",
      "ring:ram",
      "ring:ssd",
      "action:screenshot",
      "action:lock",
      "action:sleep",
      "action:shutdown",
      "action:restart",
      "action:mic",
      "action:volume",
      "toggle:dark_mode",
      "toggle:wifi",
      "toggle:bluetooth",
    ]);
  });

  it("is small everywhere except the network row", () => {
    const layout = defaultLayout(TOGGLES, []);
    expect(layout.find((e) => e.id === "network")?.size).toBe("wide");
    expect(layout.filter((e) => e.id !== "network").every((e) => e.size === "small")).toBe(true);
  });
});

describe("resolveLayout", () => {
  it("draws the default for a column that was never arranged", () => {
    expect(ids(resolveLayout([], TOGGLES, []))).toEqual(ids(defaultLayout(TOGGLES, [])));
  });

  it("draws a new toggle on a never-arranged column but not on an arranged one", () => {
    const night = toggle("night_light", "Night light");
    expect(ids(resolveLayout([], [...TOGGLES, night], []))).toContain("toggle:night_light");

    const arranged: SidebarEntry[] = [{ id: "toggle:wifi", size: "small" }];
    expect(ids(resolveLayout(arranged, [...TOGGLES, night], []))).toEqual(["toggle:wifi"]);
  });

  it("skips an id nothing draws", () => {
    const saved: SidebarEntry[] = [
      { id: "future:thing", size: "small" },
      { id: "media", size: "wide" },
    ];
    expect(ids(resolveLayout(saved, TOGGLES, []))).toEqual(["media"]);
  });

  it("resolves a size the module does not offer to its default", () => {
    expect(resolveLayout([{ id: "network", size: "small" }], TOGGLES, [])[0].size).toBe("wide");
  });

  it("keeps a toggle drawable while the toggles are still loading", () => {
    const [placed] = resolveLayout([{ id: "toggle:wifi", size: "small" }], null, []);
    expect(placed.spec.label).toBe("wifi");
  });

  it("drops a toggle the machine no longer offers", () => {
    expect(resolveLayout([{ id: "toggle:focus_assist", size: "small" }], TOGGLES, [])).toEqual([]);
  });
});

describe("edits", () => {
  const list: SidebarEntry[] = [
    { id: "a", size: "small" },
    { id: "b", size: "small" },
    { id: "c", size: "small" },
  ];

  it("adds a module at its default size, once", () => {
    const media = specFor("media", TOGGLES)!;
    const added = addModule(list, media);
    expect(added[added.length - 1]).toEqual({ id: "media", size: "wide" });
    expect(addModule(added, media)).toEqual(added);
  });

  it("removes a module", () => {
    expect(ids(removeModule(list, "b"))).toEqual(["a", "c"]);
  });

  it("moves a module and clamps at the ends", () => {
    expect(ids(moveModule(list, 0, 2))).toEqual(["b", "c", "a"]);
    expect(ids(moveModule(list, 2, -5))).toEqual(["c", "a", "b"]);
  });

  it("cycles through the sizes a module offers and wraps", () => {
    const ring = specFor("ring:cpu", TOGGLES)!;
    const big = cycleSize([{ id: "ring:cpu", size: "small" }], "ring:cpu", ring);
    expect(big[0].size).toBe("large");
    expect(cycleSize(big, "ring:cpu", ring)[0].size).toBe("small");
  });

  it("leaves a single-size module alone", () => {
    const net = specFor("network", TOGGLES)!;
    expect(cycleSize([{ id: "network", size: "wide" }], "network", net)[0].size).toBe("wide");
  });
});

describe("saving", () => {
  it("keeps what it could not draw, after what it could", () => {
    const saved: SidebarEntry[] = [
      { id: "future:thing", size: "small" },
      { id: "media", size: "wide" },
      { id: "tool:terminal", size: "small" },
    ];
    const placed = resolveLayout(saved, TOGGLES, []);
    const edited = removeModule(entriesOf(placed), "media");

    expect(toSaved(edited, saved, placed)).toEqual([
      { id: "tool:terminal", size: "small" },
      { id: "future:thing", size: "small" },
    ]);
  });
});

describe("the gallery", () => {
  it("offers everything that is not already on the column", () => {
    const placed = resolveLayout([{ id: "media", size: "wide" }], TOGGLES, []);
    const offered = ids(available(placed, TOGGLES));

    expect(offered).not.toContain("media");
    expect(offered).toContain("volume");
    expect(offered).toContain("toggle:bluetooth");
    expect(offered.length).toBe(catalogue(TOGGLES).length - 1);
  });
});

describe("module ids", () => {
  it("splits on the first colon only", () => {
    expect(splitModuleId("toggle:power_plan:{381b}")).toEqual({
      kind: "toggle",
      rest: "power_plan:{381b}",
    });
    expect(splitModuleId("network")).toEqual({ kind: "network", rest: "" });
  });
});

describe("what the column needs polled", () => {
  it("polls stats and audio for the default column", () => {
    expect(needsFor([])).toEqual({ stats: true, audio: true });
  });

  it("polls neither for a column of tools", () => {
    expect(needsFor([{ id: "tool:terminal", size: "small" }])).toEqual({
      stats: false,
      audio: false,
    });
  });
});

describe("toggle order (QT-1)", () => {
  it("draws the named toggles in the order the config names them", () => {
    expect(ids(orderToggles(TOGGLES, ["dark_mode", "wifi", "bluetooth"]))).toEqual([
      "dark_mode",
      "wifi",
      "bluetooth",
    ]);
  });

  it("draws an unnamed toggle after the named ones", () => {
    expect(ids(orderToggles(TOGGLES, ["bluetooth"]))).toEqual(["bluetooth", "wifi", "dark_mode"]);
  });

  it("ignores an id that no toggle answers to", () => {
    expect(ids(orderToggles(TOGGLES, ["night_light", "wifi"]))).toEqual([
      "wifi",
      "bluetooth",
      "dark_mode",
    ]);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run src/lib/sidebarModules.test.ts`
Expected: FAIL, `Failed to resolve import "./sidebarModules"`.

- [ ] **Step 3: Implement**

Create `src/lib/sidebarModules.ts`:

```ts
import type { ModuleSize, SidebarEntry, ToggleInfo } from "./commands";

/**
 * The overlay's right column as modules: what exists, the sizes each offers,
 * the default arrangement, and the edits edit mode makes.
 *
 * Pure, so each rule in the design
 * (`docs/superpowers/specs/2026-10-02-sidebar-control-center-design.md`) is a
 * test rather than a claim. `Sidebar.tsx` draws what this decides.
 */

export type ModuleFamily = "tools" | "system" | "actions" | "media";

export interface ModuleSpec {
  id: string;
  family: ModuleFamily;
  label: string;
  /** The sizes it offers; the first is the size it is added at. */
  sizes: readonly ModuleSize[];
}

/** One module as the column draws it: a saved entry joined to its spec, at a
 *  size the module actually offers. */
export interface Placed {
  id: string;
  size: ModuleSize;
  spec: ModuleSpec;
}

const TILE: readonly ModuleSize[] = ["small", "wide"];
const RING: readonly ModuleSize[] = ["small", "large"];

const STATIC: readonly ModuleSpec[] = [
  { id: "tool:terminal", family: "tools", label: "Terminal", sizes: TILE },
  { id: "tool:snipping", family: "tools", label: "Snipping", sizes: TILE },
  { id: "tool:calculator", family: "tools", label: "Calculator", sizes: TILE },
  { id: "tool:clipboard", family: "tools", label: "Clipboard", sizes: TILE },
  { id: "tool:screen_record", family: "tools", label: "Record", sizes: TILE },
  { id: "tool:settings_app", family: "tools", label: "Settings", sizes: TILE },
  { id: "ring:cpu", family: "system", label: "CPU", sizes: RING },
  { id: "ring:ram", family: "system", label: "RAM", sizes: RING },
  { id: "ring:ssd", family: "system", label: "SSD", sizes: RING },
  { id: "network", family: "system", label: "Network", sizes: ["wide"] },
  { id: "action:screenshot", family: "actions", label: "Screenshot", sizes: TILE },
  { id: "action:lock", family: "actions", label: "Lock", sizes: TILE },
  { id: "action:sleep", family: "actions", label: "Sleep", sizes: TILE },
  { id: "action:shutdown", family: "actions", label: "Shut down", sizes: TILE },
  { id: "action:restart", family: "actions", label: "Restart", sizes: TILE },
  { id: "action:mic", family: "actions", label: "Microphone", sizes: TILE },
  { id: "action:volume", family: "actions", label: "Volume", sizes: TILE },
  { id: "media", family: "media", label: "Now playing", sizes: ["wide", "large"] },
  { id: "volume", family: "media", label: "Volume slider", sizes: ["wide"] },
];

/** Today's column, as modules: what an install that never pressed Edit draws.
 *  The toggles follow, in `quick_toggles` order. */
const DEFAULT_IDS: readonly string[] = [
  "tool:terminal",
  "tool:snipping",
  "tool:calculator",
  "tool:clipboard",
  "tool:screen_record",
  "tool:settings_app",
  "network",
  "ring:cpu",
  "ring:ram",
  "ring:ssd",
  "action:screenshot",
  "action:lock",
  "action:sleep",
  "action:shutdown",
  "action:restart",
  "action:mic",
  "action:volume",
];

export const FAMILY_ORDER: readonly ModuleFamily[] = ["tools", "system", "actions", "media"];

export const FAMILY_LABELS: Record<ModuleFamily, string> = {
  tools: "Tools",
  system: "System",
  actions: "Actions",
  media: "Media",
};

const TOGGLE_PREFIX = "toggle:";

export const toggleModuleId = (toggleId: string) => `${TOGGLE_PREFIX}${toggleId}`;

/** `kind:rest`, split on the first colon only: a power plan's toggle id,
 *  `power_plan:<guid>`, carries a colon of its own. */
export function splitModuleId(id: string): { kind: string; rest: string } {
  const at = id.indexOf(":");
  return at === -1 ? { kind: id, rest: "" } : { kind: id.slice(0, at), rest: id.slice(at + 1) };
}

const toggleSpec = (id: string, label: string): ModuleSpec => ({
  id,
  family: "actions",
  label,
  sizes: TILE,
});

/** Everything that can be on the column, given the toggles this machine has. */
export function catalogue(toggles: readonly ToggleInfo[]): ModuleSpec[] {
  return [...STATIC, ...toggles.map((t) => toggleSpec(toggleModuleId(t.id), t.label))];
}

/**
 * The spec for one id, or `undefined` for an id nothing draws.
 *
 * `toggles` is `null` until the first `list_toggles` answers. A toggle id stays
 * drawable meanwhile — its module shows itself disabled until the read lands —
 * because dropping it would make the column jump when the answer arrives.
 */
export function specFor(
  id: string,
  toggles: readonly ToggleInfo[] | null,
): ModuleSpec | undefined {
  if (id.startsWith(TOGGLE_PREFIX)) {
    const toggleId = id.slice(TOGGLE_PREFIX.length);
    if (toggles === null) return toggleSpec(id, toggleId);
    const row = toggles.find((t) => t.id === toggleId);
    return row ? toggleSpec(id, row.label) : undefined;
  }
  return STATIC.find((s) => s.id === id);
}

/**
 * Sorts the toggles into the order `quick_toggles` names (QT-1): the named ones
 * first, in that order, then everything else in the backend's order. An id no
 * toggle answers to is ignored.
 */
export function orderToggles(toggles: readonly ToggleInfo[], wanted: readonly string[]): ToggleInfo[] {
  const rank = new Map(wanted.map((id, i) => [id, i]));
  const named = toggles
    .filter((t) => rank.has(t.id))
    .sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0));
  return [...named, ...toggles.filter((t) => !rank.has(t.id))];
}

export function defaultLayout(
  toggles: readonly ToggleInfo[],
  quickToggles: readonly string[],
): SidebarEntry[] {
  return [
    ...DEFAULT_IDS.map(
      (id): SidebarEntry => ({ id, size: id === "network" ? "wide" : "small" }),
    ),
    ...orderToggles(toggles, quickToggles).map(
      (t): SidebarEntry => ({ id: toggleModuleId(t.id), size: "small" }),
    ),
  ];
}

/**
 * What the column draws. An empty saved list is the default; an id nothing
 * draws is skipped (and kept by `toSaved`); a size the module does not offer
 * becomes its default size.
 */
export function resolveLayout(
  saved: readonly SidebarEntry[],
  toggles: readonly ToggleInfo[] | null,
  quickToggles: readonly string[],
): Placed[] {
  const source = saved.length === 0 ? defaultLayout(toggles ?? [], quickToggles) : saved;
  const placed: Placed[] = [];
  for (const entry of source) {
    const spec = specFor(entry.id, toggles);
    if (!spec) continue;
    const size = spec.sizes.includes(entry.size) ? entry.size : spec.sizes[0];
    placed.push({ id: entry.id, size, spec });
  }
  return placed;
}

export const entriesOf = (placed: readonly Placed[]): SidebarEntry[] =>
  placed.map(({ id, size }) => ({ id, size }));

/**
 * The list to write after an edit: the edited, drawable entries, then every
 * saved entry this build could not draw — a module from a newer build, or a
 * toggle this machine stopped offering — so a round trip keeps it.
 */
export function toSaved(
  edited: readonly SidebarEntry[],
  saved: readonly SidebarEntry[],
  placed: readonly Placed[],
): SidebarEntry[] {
  const shown = new Set(placed.map((p) => p.id));
  const kept = new Set(edited.map((e) => e.id));
  return [...edited, ...saved.filter((e) => !shown.has(e.id) && !kept.has(e.id))];
}

export function addModule(list: readonly SidebarEntry[], spec: ModuleSpec): SidebarEntry[] {
  if (list.some((e) => e.id === spec.id)) return [...list];
  return [...list, { id: spec.id, size: spec.sizes[0] }];
}

export function removeModule(list: readonly SidebarEntry[], id: string): SidebarEntry[] {
  return list.filter((e) => e.id !== id);
}

export function moveModule(list: readonly SidebarEntry[], from: number, to: number): SidebarEntry[] {
  if (from < 0 || from >= list.length) return [...list];
  const target = Math.max(0, Math.min(list.length - 1, to));
  const next = [...list];
  const [entry] = next.splice(from, 1);
  next.splice(target, 0, entry);
  return next;
}

export function cycleSize(
  list: readonly SidebarEntry[],
  id: string,
  spec: ModuleSpec,
): SidebarEntry[] {
  return list.map((e) => {
    if (e.id !== id) return e;
    const at = spec.sizes.indexOf(e.size);
    return { ...e, size: spec.sizes[(at + 1) % spec.sizes.length] };
  });
}

/** The gallery: every module not already on the column, in catalogue order. */
export function available(placed: readonly Placed[], toggles: readonly ToggleInfo[]): ModuleSpec[] {
  const on = new Set(placed.map((p) => p.id));
  return catalogue(toggles).filter((s) => !on.has(s.id));
}

/** Which shared polls the column needs, read off the saved list so it is known
 *  before the toggles have loaded. */
export function needsFor(saved: readonly SidebarEntry[]): { stats: boolean; audio: boolean } {
  const ids = saved.length === 0 ? DEFAULT_IDS : saved.map((e) => e.id);
  return {
    stats: ids.some((id) => id.startsWith("ring:") || id === "network"),
    audio: ids.some((id) => id === "action:mic" || id === "action:volume" || id === "volume"),
  };
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run src/lib/sidebarModules.test.ts`
Expected: PASS, 21 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/sidebarModules.ts src/lib/sidebarModules.test.ts
git commit -m "feat: the column's module catalogue, default layout and edits

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Shared tiles and stats, moved where the modules can reach them

No behaviour changes. The old cards keep working on the moved code until Task 7 removes them.

**Files:**
- Create: `src/components/sidebar/tiles.tsx`
- Modify: `src/components/QuickActions.tsx`
- Modify: `src/components/SystemRings.tsx`

- [ ] **Step 1: Create `src/components/sidebar/tiles.tsx`**

```tsx
import { useEffect, useId, useRef, type MouseEvent, type Ref } from "react";
import { motion } from "framer-motion";

import { useMotion } from "../../lib/MotionProvider";
import type { ModuleSize, ToggleInfo } from "../../lib/commands";

/**
 * The tiles the overlay's right column is drawn with. Moved here from the old
 * Quick Actions card, which was the only thing that drew them, so every module
 * draws the same control.
 */

/**
 * How long a write owns the value it wrote. The endpoint takes a moment to
 * settle, so a poll landing right after a change still reports the old reading
 * and would flip the control back for a whole poll period.
 */
export const WRITE_SETTLE_MS = 1200;

export const MIC_D =
  "M12 4a2.5 2.5 0 0 1 2.5 2.5v5a2.5 2.5 0 0 1-5 0v-5A2.5 2.5 0 0 1 12 4ZM6 11a6 6 0 0 0 12 0M12 17v3";
export const VOLUME_D =
  "M4 9.5h3L11 6v12l-4-3.5H4zM15 9.6a3.5 3.5 0 0 1 0 4.8M17.6 7a7 7 0 0 1 0 10";

/** A power plan's id is `power_plan:<guid>`, so its glyph is matched on the
 *  prefix; every scheme on the machine shares one. */
const TOGGLE_GLYPHS: Record<string, string> = {
  wifi: "M12 19.5h.01M4.5 11a10.5 10.5 0 0 1 15 0M7.5 14a6.5 6.5 0 0 1 9 0",
  bluetooth: "M8 7.5 16 16l-4 3.5v-15L16 8l-8 8.5",
  dark_mode: "M20 14.7A8 8 0 0 1 9.3 4 8 8 0 1 0 20 14.7Z",
  night_light:
    "M12 6.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11ZM12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2",
  focus_assist:
    "M12 4.5a7.5 7.5 0 0 1 7.5 7.5v4l1.5 2.5H3l1.5-2.5v-4A7.5 7.5 0 0 1 12 4.5ZM10 20a2 2 0 0 0 4 0",
  power_plan: "M12 3.5v8M7.8 6.4a7.5 7.5 0 1 0 8.4 0",
};

export const glyphFor = (id: string): string =>
  TOGGLE_GLYPHS[id] ?? TOGGLE_GLYPHS[id.split(":")[0]] ?? TOGGLE_GLYPHS.power_plan;

interface ActionTileProps {
  /** The full name, announced and shown on hover. */
  label: string;
  /** The caption printed with the glyph. */
  caption: string;
  d: string;
  /** `small` stacks the glyph over a truncated caption; `wide` and `large` lay
   *  them side by side with the whole caption — which is what stops two long
   *  captions running into each other the way the old four-across row did. */
  size?: ModuleSize;
  /** Draws the "off" diagonal through the glyph (muted mic, muted output). */
  slashed?: boolean;
  disabled?: boolean;
  expanded?: boolean;
  /** Overrides the hover tooltip; the label is used when it is not given. QT-4
   *  puts the unavailable reason here as well as in `describedBy`. */
  title?: string;
  /** Id of an element carrying the reason this control cannot be used (QT-4). */
  describedBy?: string;
  /** A toggle's state, for `aria-pressed` and the lit fill. Omitted on the
   *  fire-and-forget tiles, which must not claim to be toggles. */
  pressed?: boolean;
  /** `alert` is a state the control is *in*; `danger` is what it will do. */
  tone?: "normal" | "alert" | "danger";
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
  ref?: Ref<HTMLButtonElement>;
}

export function ActionTile({
  label,
  caption,
  d,
  size = "small",
  slashed = false,
  disabled = false,
  expanded,
  title,
  describedBy,
  pressed,
  tone = "normal",
  onClick,
  ref,
}: ActionTileProps) {
  const wide = size !== "small";
  // A disabled control still has to look like a control: the colour is
  // floored at the tertiary tier, and the slash and the cursor say "not now".
  const look = disabled
    ? "cursor-not-allowed text-[var(--text-tertiary)]"
    : tone !== "normal"
      ? "text-[var(--danger-text)] hover:bg-[var(--danger-soft)]"
      : pressed
        ? "bg-[color-mix(in_srgb,var(--accent)_22%,transparent)] text-[var(--text-primary)]"
        : "text-[var(--text-secondary)] hover:bg-white/10 hover:text-[var(--text-primary)]";

  return (
    <button
      type="button"
      ref={ref}
      title={title ?? label}
      aria-label={label}
      aria-expanded={expanded}
      aria-pressed={pressed}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={onClick}
      className={`flex h-full w-full items-center rounded-2xl transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0a0a0e] ${
        wide ? "flex-row justify-start gap-2.5 px-3" : "flex-col justify-center gap-1 px-1 py-2"
      } ${look}`}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className="h-[18px] w-[18px] shrink-0"
      >
        <path d={d} />
        {slashed && <path d="M4 4 20 20" />}
      </svg>
      <span
        aria-hidden="true"
        style={{ fontSize: wide ? "var(--text-label)" : "var(--text-badge)" }}
        className={wide ? "min-w-0 flex-1 truncate text-left" : "w-full truncate text-center"}
      >
        {caption}
      </span>
    </button>
  );
}

/**
 * One quick toggle: a tile that shows a state rather than firing an action.
 *
 * QT-4's unavailable rule: the reason goes in the `title` *and* in an
 * `aria-describedby` target, so a pointer user hovers it and a screen-reader
 * user is read it. `on: null` means the state could not be read, and it is
 * never drawn as "off".
 */
export function ToggleTile({
  row,
  size = "small",
  onFlip,
}: {
  row: ToggleInfo;
  size?: ModuleSize;
  onFlip: () => void;
}) {
  const reasonId = useId();
  const unavailable = !row.available;
  const on = row.on ?? false;

  return (
    <div className="relative flex h-full w-full">
      <ActionTile
        size={size}
        label={
          unavailable
            ? `${row.label} — unavailable`
            : `${row.label}, ${row.on === null ? "state unknown" : on ? "on" : "off"}`
        }
        caption={row.label}
        title={row.unavailable_reason ?? undefined}
        describedBy={row.unavailable_reason ? reasonId : undefined}
        d={glyphFor(row.id)}
        slashed={unavailable || (row.on !== null && !on)}
        disabled={unavailable}
        pressed={unavailable ? undefined : row.on === null ? undefined : on}
        onClick={onFlip}
      />
      {row.unavailable_reason && (
        <span id={reasonId} className="sr-only">
          {row.unavailable_reason}
        </span>
      )}
    </div>
  );
}

/**
 * The volume slider, in a popover above the button that opened it. Routed
 * through the shared `dropdown` motion vocabulary like every other popover.
 *
 * Centring is on the wrapper, not on the animated element: framer writes the
 * animated `y` into the inline `transform`, which would overwrite a
 * `-translate-x-1/2` utility.
 */
export function VolumePopover({
  level,
  onChange,
  onClose,
}: {
  level: number;
  onChange: (pct: number) => void;
  onClose: () => void;
}) {
  const { dropdown } = useMotion();
  const slider = useRef<HTMLInputElement>(null);

  useEffect(() => slider.current?.focus(), []);

  return (
    <div className="absolute bottom-full left-1/2 z-30 mb-2 w-48 -translate-x-1/2">
      <motion.div
        data-flux-surface=""
        initial={dropdown.initial}
        animate={dropdown.animate}
        exit={dropdown.exit}
        transition={dropdown.transition}
        className="relative flex items-center gap-3 rounded-xl border border-white/10 bg-[var(--popover)] px-3 py-2 shadow-2xl"
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          // Esc closes the popover only; App's listener would take the overlay.
          e.stopPropagation();
          onClose();
        }}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) onClose();
        }}
      >
        <input
          ref={slider}
          type="range"
          min={0}
          max={100}
          step={1}
          value={level}
          aria-label="Volume"
          onChange={(e) => onChange(Number(e.target.value))}
          className="h-1 flex-1 cursor-pointer appearance-none rounded-full bg-white/15 accent-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--popover)]"
        />
        <span className="w-8 shrink-0 text-right font-mono text-xs tabular-nums text-[var(--text-secondary)]">
          {level}
        </span>
        <span
          aria-hidden="true"
          className="absolute left-1/2 top-full h-2.5 w-2.5 -translate-x-1/2 -translate-y-[6px] rotate-45 rounded-[2px] border-b border-r border-white/10 bg-[var(--popover)]"
        />
      </motion.div>
    </div>
  );
}
```

- [ ] **Step 2: Point `QuickActions.tsx` at the moved code**

In `src/components/QuickActions.tsx`, delete these definitions (they now live in `tiles.tsx`): the `TOGGLE_GLYPHS` constant, `glyphFor`, `WRITE_SETTLE_MS`, `MIC_D`, `VOLUME_D`, the `ToggleTile` function, the `ActionTileProps` interface, the `ActionTile` function and the `VolumePopover` function. Keep `orderToggles` for now; Task 7 deletes the file.

Replace the import block at the top of the file with:

```tsx
import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence } from "framer-motion";

import Card from "./Card";
import ConfirmDialog from "./ConfirmDialog";
import hide from "../lib/hide";
import { useNotify } from "../lib/notify";
import useVisiblePoll from "../lib/useVisiblePoll";
import { useRefresh } from "../lib/RefreshProvider";
import {
  ActionTile,
  MIC_D,
  ToggleTile,
  VOLUME_D,
  VolumePopover,
  WRITE_SETTLE_MS,
} from "./sidebar/tiles";
import {
  getAudioState,
  listToggles,
  runAction,
  setToggle,
  setVolume as setSystemVolume,
  toggleMicMute,
  type ActionId,
  type AudioState,
  type ToggleInfo,
  type ToggleOutcome,
} from "../lib/commands";
```

- [ ] **Step 3: Export the stats pieces from `SystemRings.tsx`**

In `src/components/SystemRings.tsx`:

1. `const signalColor =` becomes `export const signalColor =`, and `const ssdAlarm =` becomes `export const ssdAlarm =`.
2. `function Ring({` becomes `export function Ring({`, with a `maxWidth` prop. Its parameter list becomes:

```tsx
export function Ring({
  label,
  pct,
  color,
  alarm = false,
  maxWidth = 70,
}: {
  label: string;
  pct: number | undefined;
  color: string;
  alarm?: boolean;
  /** The ring's largest size in pixels; a large module draws it bigger. */
  maxWidth?: number;
}) {
```

and the ring's wrapper `<div className="relative w-full max-w-[70px]">` becomes:

```tsx
      <div className="relative w-full" style={{ maxWidth }}>
```

3. `function WifiRow(` becomes:

```tsx
export function WifiRow({
  ssid,
  failed,
  framed = true,
}: {
  ssid: string | null;
  failed: boolean;
  /** `false` inside a module, which is already a framed surface. */
  framed?: boolean;
}) {
```

and its root `<div className="mt-3 flex items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2">` becomes:

```tsx
    <div
      className={
        framed
          ? "mt-3 flex items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2"
          : "flex w-full items-center gap-2 px-2 py-2"
      }
    >
```

4. Replace the body of `SystemRings` above its `if (variant === "line")` with a call to a new hook, and add the hook above the component:

```tsx
/**
 * The stats sample the command sheet's line and the column's modules read,
 * with the CPU-baseline handling in one place. `enabled` false polls nothing:
 * a column with no ring or network module asks for no stats.
 */
export function useStatsSample(enabled = true): {
  stats: Stats | null;
  cpu: number | undefined;
  failed: boolean;
} {
  const [sample, setSample] = useState<Sample | null>(null);
  const [failed, setFailed] = useState(false);

  const poll = async () => {
    if (!enabled) return;
    let stats: Stats;
    try {
      stats = await getStats();
    } catch (e) {
      console.error("flux: stats poll failed", e);
      setFailed(true);
      // Rethrown on purpose: it stops the loop until the next showing.
      throw e;
    }
    const baseline = !cpuPrimed;
    cpuPrimed = true;
    setSample({ stats, cpuKnown: !baseline });
    setFailed(false);
  };

  // Until the baseline has a successor the CPU reads "—", so it is chased at
  // PRIME_MS instead of leaving a hole on screen for a whole poll period.
  useVisiblePoll(poll, !enabled ? null : sample?.cpuKnown ? POLL_MS : PRIME_MS);

  const stats = failed ? null : (sample?.stats ?? null);
  return { stats, cpu: sample?.cpuKnown ? stats?.cpu_pct : undefined, failed };
}

export function SystemRings({ variant = "card" }: SystemRingsProps) {
  const { stats, cpu, failed } = useStatsSample();
```

Everything in `SystemRings` from `if (variant === "line") {` down stays as it is.

- [ ] **Step 4: Run the existing tests**

Run: `npx tsc --noEmit -p .; npx vitest run src/components src/views`
Expected: tsc exit 0; every test passes, including `QuickActions.toggles.test.tsx` and `ToolsGrid.test.tsx`, which now exercise the moved tiles.

- [ ] **Step 5: Commit**

```bash
git add src/components/sidebar/tiles.tsx src/components/QuickActions.tsx src/components/SystemRings.tsx
git commit -m "refactor: move the column's tiles and stats sample where modules can share them

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: One provider for the column's polls

**Files:**
- Create: `src/components/sidebar/SidebarData.tsx`

The logic is `QuickActions.tsx`'s, moved: the audio poll, the toggle poll and `flip`, the mic toggle and the volume write. It is tested through the ported toggle tests in Task 7.

- [ ] **Step 1: Create `src/components/sidebar/SidebarData.tsx`**

```tsx
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { useNotify } from "../../lib/notify";
import { useRefresh } from "../../lib/RefreshProvider";
import useVisiblePoll from "../../lib/useVisiblePoll";
import { useStatsSample } from "../SystemRings";
import { WRITE_SETTLE_MS } from "./tiles";
import {
  getAudioState,
  listToggles,
  setToggle,
  setVolume as setSystemVolume,
  toggleMicMute,
  type AudioState,
  type Stats,
  type ToggleInfo,
  type ToggleOutcome,
} from "../../lib/commands";

/**
 * The column's shared readings. One poll per kind of reading however many
 * modules show it: ten toggle modules are one `list_toggles` every 2 s, not
 * ten. Stats and audio are polled only while a module on the column needs
 * them (`needsFor`); toggles always are, because the gallery and a
 * never-arranged column both list them.
 */

const AUDIO_POLL_MS = 2000;
/** QT-1's read cadence: an external change shows within one poll. */
const TOGGLE_POLL_MS = 2000;

export interface SidebarNeeds {
  stats: boolean;
  audio: boolean;
}

export interface SidebarData {
  stats: Stats | null;
  cpu: number | undefined;
  statsFailed: boolean;
  /** `null` until the first read answers; `[]` after one fails. */
  toggles: ToggleInfo[] | null;
  flip: (row: ToggleInfo) => Promise<void>;
  audio: AudioState | null;
  /** Percent, as the volume controls show it; `null` until first read. */
  level: number | null;
  micUnavailable: boolean;
  toggleMic: () => Promise<void>;
  commitVolume: (pct: number) => void;
}

const SidebarContext = createContext<SidebarData | null>(null);

export function useSidebarData(): SidebarData {
  const data = useContext(SidebarContext);
  if (!data) throw new Error("useSidebarData is only available inside SidebarDataProvider");
  return data;
}

export function SidebarDataProvider({
  needs,
  children,
}: {
  needs: SidebarNeeds;
  children: ReactNode;
}) {
  const notify = useNotify();
  const refreshKey = useRefresh();
  const { stats, cpu, failed: statsFailed } = useStatsSample(needs.stats);

  const [audio, setAudio] = useState<AudioState | null>(null);
  const [level, setLevel] = useState<number | null>(null);
  const [micUnavailable, setMicUnavailable] = useState(false);
  const volumeWrite = useRef(0);
  const micWrite = useRef(0);

  const pollAudio = useCallback(async () => {
    if (!needs.audio) return;
    let state: AudioState;
    try {
      state = await getAudioState();
    } catch (e) {
      // A background poll, so no strip: the audio controls go disabled, which
      // is the visible counterpart.
      console.error("flux: audio poll failed", e);
      setAudio(null);
      throw e; // stops the loop until the next showing
    }
    // A just-toggled mic keeps the state the toggle reported until the
    // endpoint has caught up.
    setAudio((prev) =>
      prev && Date.now() - micWrite.current <= WRITE_SETTLE_MS
        ? { ...state, mic_muted: prev.mic_muted }
        : state,
    );
    if (Date.now() - volumeWrite.current > WRITE_SETTLE_MS) {
      setLevel(Math.round(state.volume * 100));
    }
  }, [needs.audio]);

  useVisiblePoll(pollAudio, needs.audio ? AUDIO_POLL_MS : null);

  const [toggles, setToggles] = useState<ToggleInfo[] | null>(null);
  /** Toggles whose write owns their state for the settle window (QT-1). */
  const toggleWrites = useRef(new Map<string, { on: boolean; at: number }>());

  const pollToggles = useCallback(async () => {
    let next: ToggleInfo[];
    try {
      next = await listToggles();
    } catch (e) {
      console.error("flux: toggle poll failed", e);
      setToggles([]);
      throw e;
    }
    setToggles(
      next.map((row) => {
        const pending = toggleWrites.current.get(row.id);
        if (pending === undefined || Date.now() - pending.at > WRITE_SETTLE_MS) return row;
        // Only the state is held back; availability comes from the fresh read.
        return { ...row, on: pending.on };
      }),
    );
  }, []);

  useVisiblePoll(pollToggles, TOGGLE_POLL_MS);

  // The retired mic button is reconsidered on every showing, so plugging a
  // headset in only costs one showing.
  useEffect(() => setMicUnavailable(false), [refreshKey]);

  /** QT-4: toggles never confirm and always report. */
  const flip = useCallback(
    async (row: ToggleInfo) => {
      const wanted = !(row.on ?? false);
      toggleWrites.current.set(row.id, { on: wanted, at: Date.now() });
      setToggles((prev) =>
        prev ? prev.map((t) => (t.id === row.id ? { ...t, on: wanted } : t)) : prev,
      );

      let outcome: ToggleOutcome;
      try {
        outcome = await setToggle(row.id, wanted);
      } catch (e) {
        console.error("flux: toggle failed", row.id, e);
        toggleWrites.current.delete(row.id);
        notify(`${row.label} could not be changed.`);
        void pollToggles().catch(() => {});
        return;
      }

      if (outcome.status !== "ok") {
        // The write did not take, so the optimistic state goes with it.
        toggleWrites.current.delete(row.id);
        notify(outcome.message);
      }
      void pollToggles().catch(() => {});
    },
    [notify, pollToggles],
  );

  const toggleMic = useCallback(async () => {
    try {
      const muted = await toggleMicMute();
      micWrite.current = Date.now();
      setAudio((prev) => (prev ? { ...prev, mic_muted: muted } : prev));
    } catch (e) {
      // The machine may have no capture device; the button retires rather
      // than failing on every press.
      console.error("flux: mic toggle failed", e);
      notify("Could not toggle the microphone — no capture device answered.");
      setMicUnavailable(true);
    }
  }, [notify]);

  const commitVolume = useCallback(
    (pct: number) => {
      setLevel(pct);
      volumeWrite.current = Date.now();
      // Written on every step of a drag: a volume control that only takes
      // effect on release is impossible to aim by ear.
      setSystemVolume(pct / 100).catch((e) => {
        console.error("flux: set volume failed", e);
        notify("Could not change the volume.");
      });
    },
    [notify],
  );

  return (
    <SidebarContext.Provider
      value={{
        stats,
        cpu,
        statsFailed,
        toggles,
        flip,
        audio,
        level,
        micUnavailable,
        toggleMic,
        commitVolume,
      }}
    >
      {children}
    </SidebarContext.Provider>
  );
}
```

- [ ] **Step 2: Typecheck**

Run: `npx tsc --noEmit -p .`
Expected: exit 0.

- [ ] **Step 3: Commit**

```bash
git add src/components/sidebar/SidebarData.tsx
git commit -m "feat: one provider runs the column's polls for every module

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: The module components

**Files:**
- Create: `src/components/sidebar/modules/ToolModule.tsx`
- Create: `src/components/sidebar/modules/RingModule.tsx`
- Create: `src/components/sidebar/modules/NetworkModule.tsx`
- Create: `src/components/sidebar/modules/ActionModule.tsx`
- Create: `src/components/sidebar/modules/ToggleModule.tsx`
- Create: `src/components/sidebar/modules/MediaModule.tsx`
- Create: `src/components/sidebar/modules/VolumeModule.tsx`

Each module fills the cell `Sidebar` gives it and owns nothing about its placement. They are tested through `Sidebar` in Task 7.

- [ ] **Step 1: `ToolModule.tsx`**

```tsx
import hide from "../../../lib/hide";
import { useNotify } from "../../../lib/notify";
import { runAction, type ActionId, type ModuleSize } from "../../../lib/commands";
import { ActionTile } from "../tiles";

interface Tool {
  label: string;
  /** `null` for the two tools that swap Flux's own view instead (CL-21). */
  action: ActionId | null;
  d: string;
}

/** The six utilities the old Tools card offered, keyed by the module id's
 *  suffix (`tool:<key>`). */
const TOOLS: Record<string, Tool> = {
  terminal: {
    label: "Terminal",
    action: "terminal",
    d: "M4 5h16v14H4zM7.5 9.5 10 12l-2.5 2.5M12.5 15H16",
  },
  snipping: {
    label: "Snipping",
    action: "snipping",
    d: "M6 4v11a3 3 0 1 0 3 3M18 4v11a3 3 0 1 1-3 3M8 12h8",
  },
  calculator: {
    label: "Calculator",
    action: "calculator",
    d: "M6 3h12v18H6zM9 7h6M9 12h.01M12 12h.01M15 12h.01M9 16h.01M12 16h.01M15 16h.01",
  },
  clipboard: {
    label: "Clipboard",
    action: null,
    d: "M9 4h6v3H9zM7 5H6a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-1M9 12h6M9 16h4",
  },
  screen_record: {
    label: "Record",
    action: "screen_record",
    d: "M3 7a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM14 10.5 21 7v10l-7-3.5z",
  },
  settings_app: {
    label: "Settings",
    action: null,
    d: "M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Zm0-6 1.4 2.3 2.7-.4.5 2.7 2.3 1.4-1.4 2.5 1.4 2.5-2.3 1.4-.5 2.7-2.7-.4L12 20.5l-1.4-2.3-2.7.4-.5-2.7L5.1 14.5 6.5 12 5.1 9.5l2.3-1.4.5-2.7 2.7.4L12 3.5Z",
  },
};

/**
 * A tool launches something and gets out of the way, except Clipboard and
 * Settings, which swap the view in this same window. A failed launch keeps
 * the overlay up and says which tool failed: hiding would look like it worked.
 */
export function ToolModule({
  tool,
  size,
  onOpenSettings,
  onOpenClipboard,
}: {
  tool: string;
  size: ModuleSize;
  onOpenSettings: () => void;
  onOpenClipboard: () => void;
}) {
  const notify = useNotify();
  const def = TOOLS[tool];
  if (!def) return null;

  const launch = async (id: ActionId) => {
    try {
      await runAction(id);
    } catch (e) {
      console.error("flux: tool failed", id, e);
      notify(`${def.label} could not be opened.`);
      return;
    }
    hide();
  };

  // The two view-swapping tools name the view they open (CL-21).
  const name = def.action
    ? `Open ${def.label}`
    : tool === "clipboard"
      ? "Open Flux clipboard history"
      : "Open Flux settings";

  return (
    <ActionTile
      size={size}
      label={name}
      title={def.label}
      caption={def.label}
      d={def.d}
      onClick={() =>
        def.action
          ? void launch(def.action)
          : tool === "clipboard"
            ? onOpenClipboard()
            : onOpenSettings()
      }
    />
  );
}
```

- [ ] **Step 2: `RingModule.tsx`**

```tsx
import type { ModuleSize } from "../../../lib/commands";
import { Ring, signalColor, ssdAlarm } from "../../SystemRings";
import { useSidebarData } from "../SidebarData";

/** One of CPU, RAM or SSD. Small fits a 1×1 cell; large is the 2×2 dial. */
export function RingModule({ ring, size }: { ring: string; size: ModuleSize }) {
  const { stats, cpu } = useSidebarData();
  const pct = ring === "cpu" ? cpu : ring === "ram" ? stats?.ram_pct : stats?.disk_pct;

  return (
    <div className="flex h-full w-full items-center justify-center p-1">
      <Ring
        label={ring.toUpperCase()}
        pct={pct}
        color={signalColor(pct)}
        alarm={ring === "ssd" && ssdAlarm(pct)}
        maxWidth={size === "large" ? 120 : 40}
      />
    </div>
  );
}
```

- [ ] **Step 3: `NetworkModule.tsx`**

```tsx
import { WifiRow } from "../../SystemRings";
import { useSidebarData } from "../SidebarData";

/** The Wi-Fi row the System card used to end with. Always wide. */
export function NetworkModule() {
  const { stats, statsFailed } = useSidebarData();
  return (
    <div className="flex h-full w-full items-center">
      <WifiRow ssid={stats?.wifi_ssid ?? null} failed={statsFailed} framed={false} />
    </div>
  );
}
```

- [ ] **Step 4: `ActionModule.tsx`**

```tsx
import { useEffect, useRef, useState } from "react";
import { AnimatePresence } from "framer-motion";

import ConfirmDialog from "../../ConfirmDialog";
import hide from "../../../lib/hide";
import { useNotify } from "../../../lib/notify";
import { useRefresh } from "../../../lib/RefreshProvider";
import { runAction, type ActionId, type ModuleSize } from "../../../lib/commands";
import { useSidebarData } from "../SidebarData";
import { ActionTile, MIC_D, VOLUME_D, VolumePopover } from "../tiles";

interface RunnableAction {
  key: ActionId;
  label: string;
  d: string;
  /** The question asked before it runs; `null` for the reversible ones. */
  confirm: string | null;
}

const RUNNABLE: Record<string, RunnableAction> = {
  screenshot: {
    key: "screenshot",
    label: "Screenshot",
    d: "M4 8h3l1.5-2h7L17 8h3v11H4zM12 16.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z",
    confirm: null,
  },
  lock: { key: "lock", label: "Lock", d: "M7 11V8a5 5 0 0 1 10 0v3M5.5 11h13v9.5h-13z", confirm: null },
  sleep: { key: "sleep", label: "Sleep", d: "M20 14.7A8 8 0 0 1 9.3 4 8 8 0 1 0 20 14.7Z", confirm: null },
  shutdown: {
    key: "shutdown",
    label: "Shut down",
    d: "M12 3.5v8M7.8 6.4a7.5 7.5 0 1 0 8.4 0",
    confirm: "Shut down the computer?",
  },
  restart: {
    key: "restart",
    label: "Restart",
    d: "M20 12a8 8 0 1 1-2.4-5.7M20.5 3.5v4.2h-4.2",
    confirm: "Restart the computer?",
  },
};

/** The machine-level actions: power, capture, the mic and the volume button. */
export function ActionModule({ action, size }: { action: string; size: ModuleSize }) {
  if (action === "mic") return <MicTile size={size} />;
  if (action === "volume") return <VolumeTile size={size} />;
  const def = RUNNABLE[action];
  return def ? <RunTile def={def} size={size} /> : null;
}

/** Shut down and Restart ask first and wear the danger tone; the rest run on
 *  the press. A failure keeps the overlay up and says what failed. */
function RunTile({ def, size }: { def: RunnableAction; size: ModuleSize }) {
  const notify = useNotify();
  const refreshKey = useRefresh();
  const [confirming, setConfirming] = useState(false);

  // A question left open when the overlay was dismissed is not still asking.
  useEffect(() => setConfirming(false), [refreshKey]);

  const run = () =>
    runAction(def.key).then(hide, (e) => {
      console.error("flux: action failed", def.key, e);
      notify(`${def.label} failed.`);
    });

  return (
    <>
      <ActionTile
        size={size}
        label={def.label}
        caption={def.label}
        d={def.d}
        tone={def.confirm ? "danger" : "normal"}
        onClick={() => (def.confirm ? setConfirming(true) : void run())}
      />
      <AnimatePresence>
        {confirming && (
          <ConfirmDialog
            message={def.confirm ?? ""}
            confirmLabel={def.label}
            onConfirm={() => {
              setConfirming(false);
              void run();
            }}
            onCancel={() => setConfirming(false)}
          />
        )}
      </AnimatePresence>
    </>
  );
}

function MicTile({ size }: { size: ModuleSize }) {
  const { audio, micUnavailable, toggleMic } = useSidebarData();
  const muted = audio?.mic_muted ?? false;
  // "Still polling" and "no capture device" both disable the button; the label
  // says which, because they ask for different things from the user.
  const label = micUnavailable
    ? "Microphone unavailable"
    : !audio
      ? "Microphone"
      : muted
        ? "Unmute microphone"
        : "Mute microphone";
  const caption = micUnavailable ? "No mic" : muted ? "Mic off" : "Mic";

  return (
    <ActionTile
      size={size}
      label={label}
      caption={caption}
      d={MIC_D}
      slashed={muted || micUnavailable}
      disabled={micUnavailable || !audio}
      tone={muted ? "alert" : "normal"}
      onClick={() => void toggleMic()}
    />
  );
}

function VolumeTile({ size }: { size: ModuleSize }) {
  const { audio, level, commitVolume } = useSidebarData();
  const refreshKey = useRefresh();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);

  // A popover left open when the overlay was dismissed should not be hanging
  // there on the way back in.
  useEffect(() => setOpen(false), [refreshKey]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest("[data-flux-volume]")) setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [open]);

  return (
    // Raised while open so the popover paints over the modules after it.
    <div data-flux-volume="" className={`relative flex h-full w-full ${open ? "z-30" : ""}`}>
      <ActionTile
        ref={button}
        size={size}
        label="Volume"
        caption={audio?.muted ? "Volume off" : "Volume"}
        d={VOLUME_D}
        slashed={audio?.muted ?? false}
        disabled={!audio}
        expanded={open}
        onClick={() => setOpen((was) => !was)}
      />
      <AnimatePresence>
        {open && level !== null && (
          <VolumePopover
            level={level}
            onChange={commitVolume}
            onClose={() => {
              setOpen(false);
              button.current?.focus();
            }}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
```

- [ ] **Step 5: `ToggleModule.tsx`**

```tsx
import type { ModuleSize } from "../../../lib/commands";
import { useSidebarData } from "../SidebarData";
import { ActionTile, ToggleTile, glyphFor } from "../tiles";

/**
 * One quick toggle. Until `list_toggles` has answered, the module holds its
 * place as a disabled tile rather than vanishing and making the column jump.
 */
export function ToggleModule({
  toggleId,
  label,
  size,
}: {
  toggleId: string;
  label: string;
  size: ModuleSize;
}) {
  const { toggles, flip } = useSidebarData();
  const row = toggles?.find((t) => t.id === toggleId);

  if (!row) {
    return (
      <ActionTile
        size={size}
        label={`${label}, loading`}
        caption={label}
        d={glyphFor(toggleId)}
        disabled
        onClick={() => {}}
      />
    );
  }
  return <ToggleTile row={row} size={size} onFlip={() => void flip(row)} />;
}
```

- [ ] **Step 6: `MediaModule.tsx`**

```tsx
import { useCallback, useEffect, useState } from "react";

import { useNotify } from "../../../lib/notify";
import useVisiblePoll from "../../../lib/useVisiblePoll";
import {
  getMediaArt,
  getNowPlaying,
  mediaControl,
  type MediaAction,
  type ModuleSize,
  type NowPlaying,
} from "../../../lib/commands";

/** Slower than the meters: a track changes in minutes, not seconds. */
const MEDIA_POLL_MS = 3000;

const PLAY_D = "M8 5.5v13l11-6.5z";
const PAUSE_D = "M8 5h3v14H8zM13 5h3v14h-3z";
const NEXT_D = "M6 5.5v13l9-6.5zM17 5v14";
const PREVIOUS_D = "M18 5.5v13l-9-6.5zM7 5v14";

/**
 * Now Playing. Wide is the track and play/pause; large adds the cover and the
 * skip buttons. The cover is fetched once per track, not once per poll.
 */
export function MediaModule({ size }: { size: ModuleSize }) {
  const notify = useNotify();
  const [now, setNow] = useState<NowPlaying | null>(null);
  const [art, setArt] = useState<string | null>(null);

  const poll = useCallback(async () => {
    try {
      setNow(await getNowPlaying());
    } catch (e) {
      console.error("flux: now playing failed", e);
      setNow(null);
      throw e;
    }
  }, []);

  useVisiblePoll(poll, MEDIA_POLL_MS);

  const title = now?.title ?? "";
  useEffect(() => {
    if (size !== "large" || !title) {
      setArt(null);
      return;
    }
    let live = true;
    getMediaArt().then(
      (cover) => {
        if (live) setArt(cover);
      },
      () => {
        if (live) setArt(null);
      },
    );
    return () => {
      live = false;
    };
  }, [title, size]);

  const send = (action: MediaAction) =>
    mediaControl(action).then(
      () => poll().catch(() => {}),
      (e) => {
        console.error("flux: media control failed", action, e);
        notify("The player did not respond.");
      },
    );

  if (!now) {
    return (
      <div className="flex h-full w-full items-center px-3 text-xs text-[var(--text-tertiary)]">
        Nothing playing
      </div>
    );
  }

  const track = (
    <div className="min-w-0 flex-1">
      <p className="truncate text-xs font-medium text-[var(--text-primary)]" title={now.title}>
        {now.title}
      </p>
      {now.artist && (
        <p className="truncate text-[11px] text-[var(--text-tertiary)]">{now.artist}</p>
      )}
    </div>
  );
  const playPause = (
    <MediaButton
      label={now.playing ? "Pause" : "Play"}
      d={now.playing ? PAUSE_D : PLAY_D}
      onClick={() => void send("playpause")}
    />
  );

  if (size !== "large") {
    return (
      <div className="flex h-full w-full items-center gap-2 px-3">
        {track}
        {playPause}
      </div>
    );
  }

  return (
    <div className="flex h-full w-full flex-col gap-2 p-3">
      <div className="min-h-0 flex-1 overflow-hidden rounded-xl bg-white/5">
        {art && <img src={art} alt="" className="h-full w-full object-cover" />}
      </div>
      {track}
      <div className="flex items-center justify-center gap-1">
        <MediaButton
          label="Previous"
          d={PREVIOUS_D}
          disabled={!now.can_previous}
          onClick={() => void send("previous")}
        />
        {playPause}
        <MediaButton
          label="Next"
          d={NEXT_D}
          disabled={!now.can_next}
          onClick={() => void send("next")}
        />
      </div>
    </div>
  );
}

function MediaButton({
  label,
  d,
  disabled = false,
  onClick,
}: {
  label: string;
  d: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] transition hover:bg-white/10 hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:text-[var(--text-tertiary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
    >
      <svg
        viewBox="0 0 24 24"
        fill="currentColor"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
        aria-hidden="true"
        className="h-3.5 w-3.5"
      >
        <path d={d} />
      </svg>
    </button>
  );
}
```

- [ ] **Step 7: `VolumeModule.tsx`**

```tsx
import { useSidebarData } from "../SidebarData";
import { VOLUME_D } from "../tiles";

/** The volume as a slider in the open, Control Center style. Always wide. */
export function VolumeModule() {
  const { audio, level, commitVolume } = useSidebarData();

  return (
    <div className="flex h-full w-full items-center gap-2.5 px-3 text-[var(--text-secondary)]">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className="h-[18px] w-[18px] shrink-0"
      >
        <path d={VOLUME_D} />
        {audio?.muted && <path d="M4 4 20 20" />}
      </svg>
      <input
        type="range"
        min={0}
        max={100}
        step={1}
        value={level ?? 0}
        disabled={level === null}
        aria-label="Volume"
        onChange={(e) => commitVolume(Number(e.target.value))}
        className="h-1 min-w-0 flex-1 cursor-pointer appearance-none rounded-full bg-white/15 accent-[var(--accent)] disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
      />
      <span className="w-7 shrink-0 text-right font-mono text-xs tabular-nums">
        {level ?? "—"}
      </span>
    </div>
  );
}
```

- [ ] **Step 8: Typecheck**

Run: `npx tsc --noEmit -p .`
Expected: exit 0.

- [ ] **Step 9: Commit**

```bash
git add src/components/sidebar/modules
git commit -m "feat: the column's modules

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: The `Sidebar` grid replaces the three cards

**Files:**
- Create: `src/components/sidebar/Sidebar.tsx`
- Test: `src/components/sidebar/Sidebar.tools.test.tsx`, `src/components/sidebar/Sidebar.toggles.test.tsx`
- Modify: `src/views/Overlay.tsx`, `src/components/SystemRings.tsx`, `src/views/Overlay.clipboardNote.test.tsx`
- Delete: `src/components/QuickActions.tsx`, `src/components/QuickActions.toggles.test.tsx`, `src/components/ToolsGrid.tsx`, `src/components/ToolsGrid.test.tsx`

- [ ] **Step 1: Write the failing tests (ported from the old cards, plus Now Playing)**

Create `src/components/sidebar/Sidebar.tools.test.tsx`:

```tsx
// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FluxConfig, SidebarEntry } from "../../lib/commands";

/**
 * The tool and action modules — CL-21's tests, ported from the old Tools
 * card — and the Now Playing module, over a fake backend. The overlay is
 * pinned visible so the polls run.
 */

vi.mock("../../lib/RefreshProvider", () => ({
  useVisibility: () => true,
  useRefresh: () => 0,
  useIsShowing: () => () => true,
  useRecheckVisibility: () => () => {},
}));

const invoked: Array<{ cmd: string; args: unknown }> = [];
let playing: unknown = null;

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: unknown) => {
    invoked.push({ cmd, args });
    if (cmd === "list_toggles") return [];
    if (cmd === "get_audio_state") return { volume: 0.5, muted: false, mic_muted: false };
    if (cmd === "get_now_playing") return playing;
    return null;
  },
}));

const hidden = vi.fn();
vi.mock("../../lib/hide", () => ({
  default: () => hidden(),
  hideAndSettle: async () => hidden(),
  HIDE_SETTLED_EVENT: "flux:hide-settled",
  VISIBILITY_EVENT: "flux:visibility",
}));

import Sidebar from "./Sidebar";

const show = (sidebar: SidebarEntry[] = []) => {
  const onOpenSettings = vi.fn();
  const onOpenClipboard = vi.fn();
  render(
    <Sidebar
      config={{ sidebar, quick_toggles: [] } as unknown as FluxConfig}
      onUpdate={async () => true}
      onOpenSettings={onOpenSettings}
      onOpenClipboard={onOpenClipboard}
    />,
  );
  return { onOpenSettings, onOpenClipboard };
};

const ran = () => invoked.filter((c) => c.cmd === "run_action");

beforeEach(() => {
  invoked.length = 0;
  hidden.mockClear();
  playing = null;
});

afterEach(cleanup);

describe("the Clipboard tool (CL-21)", () => {
  it("swaps the view and runs nothing", async () => {
    const { onOpenClipboard, onOpenSettings } = show();

    await userEvent.click(screen.getByRole("button", { name: "Open Flux clipboard history" }));

    expect(onOpenClipboard).toHaveBeenCalledTimes(1);
    expect(onOpenSettings).not.toHaveBeenCalled();
    expect(ran()).toEqual([]);
    expect(hidden).not.toHaveBeenCalled();
  });

  it("still launches the tools that launch something, then gets out of the way", async () => {
    show();

    await userEvent.click(screen.getByRole("button", { name: "Open Terminal" }));

    expect(ran()).toEqual([{ cmd: "run_action", args: { id: "terminal" } }]);
    await waitFor(() => expect(hidden).toHaveBeenCalledTimes(1));
  });

  it("names the view each swapping tool opens, rather than calling both Settings", () => {
    show();
    expect(screen.getByRole("button", { name: "Open Flux clipboard history" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open Flux settings" })).toBeTruthy();
  });
});

describe("the power actions", () => {
  it("asks before shutting down, and runs only on confirm", async () => {
    show([{ id: "action:shutdown", size: "small" }]);

    await userEvent.click(screen.getByRole("button", { name: "Shut down" }));
    expect(ran()).toEqual([]);

    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Shut down" }));

    expect(ran()).toEqual([{ cmd: "run_action", args: { id: "shutdown" } }]);
  });
});

describe("the Now Playing module", () => {
  it("says so when nothing is playing", async () => {
    show([{ id: "media", size: "wide" }]);
    expect(await screen.findByText("Nothing playing")).toBeTruthy();
  });

  it("shows the track and sends play/pause", async () => {
    playing = {
      title: "Midnight City",
      artist: "M83",
      playing: true,
      can_next: true,
      can_previous: true,
      source: "Spotify.exe",
      position_s: 10,
      duration_s: 200,
    };
    show([{ id: "media", size: "wide" }]);

    expect(await screen.findByText("Midnight City")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Pause" }));

    expect(invoked.find((c) => c.cmd === "media_control")?.args).toEqual({ action: "playpause" });
  });
});
```

Create `src/components/sidebar/Sidebar.toggles.test.tsx` (QT-1, QT-2 and QT-4, ported from `QuickActions.toggles.test.tsx`; the pure `orderToggles` tests moved to `sidebarModules.test.ts` in Task 3):

```tsx
// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FluxConfig, ToggleInfo } from "../../lib/commands";

/**
 * QT-1, QT-2 and QT-4, over a fake `list_toggles`, through a never-arranged
 * column — which draws every toggle, in `quick_toggles` order.
 */

vi.mock("../../lib/RefreshProvider", () => ({
  useVisibility: () => true,
  useRefresh: () => 0,
  useIsShowing: () => () => true,
  useRecheckVisibility: () => () => {},
}));

let toggles: ToggleInfo[] = [];
const calls: Array<{ cmd: string; args: unknown }> = [];
let setOutcome: unknown = { status: "ok" };

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: unknown) => {
    calls.push({ cmd, args });
    if (cmd === "list_toggles") return toggles;
    if (cmd === "set_toggle") return setOutcome;
    if (cmd === "get_audio_state") return { volume: 0.5, muted: false, mic_muted: false };
    return null;
  },
}));

import Sidebar from "./Sidebar";

const toggle = (over: Partial<ToggleInfo>): ToggleInfo => ({
  id: "wifi",
  label: "Wi-Fi",
  group: "radio",
  on: true,
  available: true,
  unavailable_reason: null,
  ...over,
});

const show = (quick_toggles: string[]) =>
  render(
    <Sidebar
      config={{ sidebar: [], quick_toggles } as unknown as FluxConfig}
      onUpdate={async () => true}
      onOpenSettings={() => {}}
      onOpenClipboard={() => {}}
    />,
  );

beforeEach(() => {
  calls.length = 0;
  setOutcome = { status: "ok" };
  toggles = [
    toggle({ id: "wifi", label: "Wi-Fi", on: true }),
    toggle({ id: "bluetooth", label: "Bluetooth", on: false }),
    toggle({ id: "dark_mode", label: "Dark mode", group: "appearance", on: true }),
  ];
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("QT-1, draw order", () => {
  it("draws the toggles in the order the config names them", async () => {
    show(["dark_mode", "bluetooth", "wifi"]);
    await screen.findByRole("button", { name: /^Wi-Fi,/ });

    const names = screen
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label") ?? "")
      .filter((n) => /^(Wi-Fi|Bluetooth|Dark mode),/.test(n));
    expect(names.map((n) => n.split(",")[0])).toEqual(["Dark mode", "Bluetooth", "Wi-Fi"]);
  });
});

describe("QT-1, state", () => {
  it("reports each toggle's state in its accessible name and aria-pressed", async () => {
    show(["wifi", "bluetooth"]);

    const wifi = await screen.findByRole("button", { name: "Wi-Fi, on" });
    expect(wifi.getAttribute("aria-pressed")).toBe("true");
    const bt = screen.getByRole("button", { name: "Bluetooth, off" });
    expect(bt.getAttribute("aria-pressed")).toBe("false");
  });

  it("says the state is unknown rather than calling it off", async () => {
    toggles = [toggle({ id: "wifi", label: "Wi-Fi", on: null })];
    show(["wifi"]);

    const wifi = await screen.findByRole("button", { name: "Wi-Fi, state unknown" });
    expect(wifi.hasAttribute("aria-pressed")).toBe(false);
  });

  it("picks up an external change on the next poll", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    show(["wifi"]);
    await screen.findByRole("button", { name: "Wi-Fi, on" });

    toggles = [toggle({ id: "wifi", label: "Wi-Fi", on: false })];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });

    expect(screen.getByRole("button", { name: "Wi-Fi, off" })).toBeTruthy();
  });

  it("does not poll faster than the 2 s interval", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    show(["wifi"]);
    await screen.findByRole("button", { name: "Wi-Fi, on" });

    const before = calls.filter((c) => c.cmd === "list_toggles").length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(calls.filter((c) => c.cmd === "list_toggles").length).toBe(before);
  });
});

describe("QT-4, unavailable and failure", () => {
  it("puts the unavailable reason where both a pointer and a screen reader find it", async () => {
    toggles = [
      toggle({
        id: "wifi",
        label: "Wi-Fi",
        on: null,
        available: false,
        unavailable_reason: "Group policy blocks the radio on this machine.",
      }),
    ];
    show(["wifi"]);

    const tile = await screen.findByRole("button", { name: "Wi-Fi — unavailable" });
    expect(tile.hasAttribute("disabled")).toBe(true);
    expect(tile.getAttribute("title")).toBe("Group policy blocks the radio on this machine.");
    const describedBy = tile.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent).toBe(
      "Group policy blocks the radio on this machine.",
    );
  });

  it("sets the toggle with no confirm dialog", async () => {
    show(["bluetooth"]);
    fireEvent.click(await screen.findByRole("button", { name: "Bluetooth, off" }));

    await waitFor(() => expect(calls.filter((c) => c.cmd === "set_toggle").length).toBe(1));
    expect(calls.find((c) => c.cmd === "set_toggle")?.args).toEqual({ id: "bluetooth", on: true });
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("reports a refusal rather than leaving the tile looking changed", async () => {
    setOutcome = {
      status: "unsupported",
      id: "focus_assist",
      message: "Windows lets Flux read Focus assist but not change it.",
    };
    toggles = [toggle({ id: "focus_assist", label: "Focus assist", group: "experimental", on: true })];
    show(["focus_assist"]);

    fireEvent.click(await screen.findByRole("button", { name: "Focus assist, on" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "set_toggle").length).toBe(1));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Focus assist, on" })).toBeTruthy(),
    );
  });
});

describe("QT-2, the experimental pair", () => {
  it("draws no experimental tile when the backend sends none", async () => {
    show(["wifi", "night_light", "focus_assist"]);
    await screen.findByRole("button", { name: "Wi-Fi, on" });

    expect(screen.queryByRole("button", { name: /Night light/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Focus assist/ })).toBeNull();
  });

  it("draws them when the backend sends them", async () => {
    toggles = [
      ...toggles,
      toggle({ id: "night_light", label: "Night light", group: "experimental", on: false }),
    ];
    show(["night_light"]);
    expect(await screen.findByRole("button", { name: "Night light, off" })).toBeTruthy();
  });
});

describe("nothing to draw", () => {
  it("draws no toggle at all when there are no toggles", async () => {
    toggles = [];
    show(["wifi"]);
    await waitFor(() => expect(calls.some((c) => c.cmd === "list_toggles")).toBe(true));
    expect(screen.queryByRole("button", { name: /^Wi-Fi/ })).toBeNull();
  });
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run src/components/sidebar`
Expected: FAIL, `Failed to resolve import "./Sidebar"`.

- [ ] **Step 3: Create `src/components/sidebar/Sidebar.tsx` (the grid, no edit mode yet)**

```tsx
import { useMemo } from "react";

import type { FluxConfig } from "../../lib/commands";
import type { UseConfig } from "../../lib/useConfig";
import { needsFor, resolveLayout, splitModuleId, type Placed } from "../../lib/sidebarModules";
import { SidebarDataProvider, useSidebarData } from "./SidebarData";
import { ActionModule } from "./modules/ActionModule";
import { MediaModule } from "./modules/MediaModule";
import { NetworkModule } from "./modules/NetworkModule";
import { RingModule } from "./modules/RingModule";
import { ToggleModule } from "./modules/ToggleModule";
import { ToolModule } from "./modules/ToolModule";
import { VolumeModule } from "./modules/VolumeModule";

/** How much of the grid each size covers. */
const SPAN = { small: "", wide: "col-span-2", large: "col-span-2 row-span-2" } as const;

/** A module's tile: the same lift the old Tools tiles had. Plain classes, not
 *  the `data-flux-surface` panel recipe — `.flux-sheet` flattens every surface
 *  inside it. The column's root is the one surface, for click-away. */
const TILE = "border border-white/10 bg-white/5";

/** Four columns whose rows are as tall as a column is wide, so a small module
 *  is square; `cqw` because the column's width is fluid. Eight columns on a
 *  short screen, where the column runs full width. `relative` so a cell's
 *  `offsetLeft` is measured from the grid (the drag uses it). */
const GRID =
  "relative grid grid-cols-4 gap-2 [grid-auto-rows:calc((100cqw_-_1.5rem)/4)] short:grid-cols-8 short:[grid-auto-rows:calc((100cqw_-_3.5rem)/8)]";

export interface SidebarProps {
  config: FluxConfig;
  /** `useConfig().update`, App's one write queue. */
  onUpdate: UseConfig["update"];
  onOpenSettings: () => void;
  onOpenClipboard: () => void;
}

/**
 * The overlay's right column: modules on a grid, in the order and at the sizes
 * the config says (spec: docs/superpowers/specs/2026-10-02-sidebar-control-center-design.md).
 */
export function Sidebar(props: SidebarProps) {
  const needs = useMemo(() => needsFor(props.config.sidebar), [props.config.sidebar]);
  return (
    <SidebarDataProvider needs={needs}>
      <Column {...props} />
    </SidebarDataProvider>
  );
}

function Column({ config, onOpenSettings, onOpenClipboard }: SidebarProps) {
  const { toggles } = useSidebarData();
  const placed = resolveLayout(config.sidebar, toggles, config.quick_toggles);

  return (
    <div data-flux-surface="" className="@container">
      <div role="list" aria-label="Controls" className={GRID}>
        {placed.map((p) => (
          <div
            key={p.id}
            role="listitem"
            data-module-id={p.id}
            className={`relative rounded-2xl ${TILE} ${SPAN[p.size]}`}
          >
            <ModuleBody placed={p} onOpenSettings={onOpenSettings} onOpenClipboard={onOpenClipboard} />
          </div>
        ))}
      </div>
    </div>
  );
}

function ModuleBody({
  placed,
  onOpenSettings,
  onOpenClipboard,
}: {
  placed: Placed;
  onOpenSettings: () => void;
  onOpenClipboard: () => void;
}) {
  const { kind, rest } = splitModuleId(placed.id);
  switch (kind) {
    case "tool":
      return (
        <ToolModule
          tool={rest}
          size={placed.size}
          onOpenSettings={onOpenSettings}
          onOpenClipboard={onOpenClipboard}
        />
      );
    case "ring":
      return <RingModule ring={rest} size={placed.size} />;
    case "network":
      return <NetworkModule />;
    case "action":
      return <ActionModule action={rest} size={placed.size} />;
    case "toggle":
      return <ToggleModule toggleId={rest} label={placed.spec.label} size={placed.size} />;
    case "media":
      return <MediaModule size={placed.size} />;
    case "volume":
      return <VolumeModule />;
    default:
      return null;
  }
}

export default Sidebar;
```

- [ ] **Step 4: Run the new tests**

Run: `npx vitest run src/components/sidebar`
Expected: PASS, 17 tests.

- [ ] **Step 5: Put `Sidebar` in the overlay**

In `src/views/Overlay.tsx`:

1. Delete `import QuickActions from "../components/QuickActions";` and `import ToolsGrid from "../components/ToolsGrid";`, and add:

```tsx
import Sidebar from "../components/sidebar/Sidebar";
```

2. Replace the right column (the block starting `{/* Right column: tools, system stats, quick actions.` and ending with the `</motion.div>` that closes it) with:

```tsx
        {/* Right column: the user's Control Center — tools, readings, actions
            and toggles as modules they arrange themselves (Edit). Full width
            on a short screen, where the grid goes to eight columns. */}
        <motion.div
          variants={section}
          custom={1}
          className="short:w-full flex w-[clamp(250px,22vw,300px)] shrink-0 flex-col gap-3"
        >
          <Sidebar
            config={config}
            onUpdate={onUpdate}
            onOpenSettings={onOpenSettings}
            onOpenClipboard={openClipboard}
          />
        </motion.div>
```

3. `<SystemRings variant="line" />` becomes `<SystemRings />`.

- [ ] **Step 6: Reduce `SystemRings` to its line**

In `src/components/SystemRings.tsx`, delete `import Card from "./Card";` and the `SystemRingsProps` interface, and replace the whole `SystemRings` function with:

```tsx
/** CPU, RAM and SSD as one line of numbers, for the command sheet. The
 *  column's rings are modules now (`RingModule`). */
export function SystemRings() {
  const { stats, cpu } = useStatsSample();
  return (
    <div className="flex items-center gap-4" aria-label="System">
      <Reading label="CPU" pct={cpu} />
      <Reading label="RAM" pct={stats?.ram_pct} />
      <Reading label="SSD" pct={stats?.disk_pct} />
    </div>
  );
}
```

- [ ] **Step 7: Delete the old cards and point the remaining mock at `Sidebar`**

```bash
git rm src/components/QuickActions.tsx src/components/QuickActions.toggles.test.tsx src/components/ToolsGrid.tsx src/components/ToolsGrid.test.tsx
```

In `src/views/Overlay.clipboardNote.test.tsx`, replace the two lines

```tsx
vi.mock("../components/QuickActions", () => ({ default: () => <div>actions</div> }));
vi.mock("../components/ToolsGrid", () => ({ default: () => <div>tools</div> }));
```

with

```tsx
vi.mock("../components/sidebar/Sidebar", () => ({ default: () => <div>controls</div> }));
```

Then confirm nothing else imports the deleted files:

Run: `git grep -n -e "components/QuickActions" -e "components/ToolsGrid" -e "./QuickActions" -e "./ToolsGrid" -- src`
Expected: no output.

- [ ] **Step 8: Run everything**

Run: `npx tsc --noEmit -p .; npx vitest run`
Expected: tsc exit 0; all tests pass. The overlay's a11y, Escape and motion tests now render the column through `Sidebar`; if an a11y test reports a duplicate accessible name, it is a real collision between two modules and the module's label is what to fix.

- [ ] **Step 9: Commit**

```bash
git add src/components/sidebar src/views/Overlay.tsx src/components/SystemRings.tsx src/views/Overlay.clipboardNote.test.tsx
git commit -m "feat: the right column is one grid of modules

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: Edit mode — Edit/Done, right-click, long press, badges, keyboard, Esc

**Files:**
- Modify: `src/components/sidebar/Sidebar.tsx` (full replacement below)
- Modify: `src/index.css`
- Test: `src/components/sidebar/Sidebar.edit.test.tsx`

- [ ] **Step 1: Write the failing tests**

Create `src/components/sidebar/Sidebar.edit.test.tsx`:

```tsx
// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FluxConfig, SidebarEntry } from "../../lib/commands";
import type { UseConfig } from "../../lib/useConfig";

vi.mock("../../lib/RefreshProvider", () => ({
  useVisibility: () => true,
  useRefresh: () => 0,
  useIsShowing: () => () => true,
  useRecheckVisibility: () => () => {},
}));

const invoked: string[] = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string) => {
    invoked.push(cmd);
    if (cmd === "list_toggles") return [];
    if (cmd === "get_audio_state") return { volume: 0.5, muted: false, mic_muted: false };
    return null;
  },
}));

const hidden = vi.fn();
vi.mock("../../lib/hide", () => ({
  default: () => hidden(),
  hideAndSettle: async () => hidden(),
  HIDE_SETTLED_EVENT: "flux:hide-settled",
  VISIBILITY_EVENT: "flux:visibility",
}));

import Sidebar from "./Sidebar";

const LAYOUT: SidebarEntry[] = [
  { id: "tool:terminal", size: "small" },
  { id: "action:lock", size: "small" },
  { id: "tool:calculator", size: "small" },
];

let onUpdate = vi.fn<UseConfig["update"]>(async () => true);

const show = (sidebar: SidebarEntry[] = LAYOUT) => {
  onUpdate = vi.fn<UseConfig["update"]>(async () => true);
  return render(
    <Sidebar
      config={{ sidebar, quick_toggles: [] } as unknown as FluxConfig}
      onUpdate={onUpdate}
      onOpenSettings={() => {}}
      onOpenClipboard={() => {}}
    />,
  );
};

const cell = (id: string) => document.querySelector<HTMLElement>(`[data-module-id="${id}"]`)!;
const editing = () => screen.queryByRole("button", { name: "Remove Terminal" }) !== null;
const enter = () => fireEvent.click(screen.getByRole("button", { name: "Edit controls" }));
// Index arithmetic, not `.at()`: the tsconfig targets ES2020.
const lastSaved = () => {
  const calls = onUpdate.mock.calls;
  return calls[calls.length - 1][0].sidebar!;
};

beforeEach(() => {
  invoked.length = 0;
  hidden.mockClear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("entering and leaving edit mode", () => {
  it("Edit enters it and Done leaves it", () => {
    show();
    expect(editing()).toBe(false);
    enter();
    expect(editing()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Done editing controls" }));
    expect(editing()).toBe(false);
  });

  it("a right-click enters it without running the module", () => {
    show();
    fireEvent.contextMenu(cell("tool:terminal"));
    expect(editing()).toBe(true);
    expect(invoked).not.toContain("run_action");
  });

  it("a long press enters it, and the click that ends the press runs nothing", () => {
    vi.useFakeTimers();
    show();
    fireEvent.pointerDown(cell("tool:terminal"), { button: 0, clientX: 10, clientY: 10 });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(editing()).toBe(true);

    fireEvent.pointerUp(cell("tool:terminal"));
    fireEvent.click(cell("tool:terminal").querySelector("button")!);
    expect(invoked).not.toContain("run_action");
  });

  it("modules do not run while editing", () => {
    show();
    enter();
    fireEvent.click(cell("tool:terminal").querySelector("button")!);
    expect(invoked).not.toContain("run_action");
    expect(hidden).not.toHaveBeenCalled();
  });

  it("a click on the grid between modules leaves edit mode", () => {
    show();
    enter();
    fireEvent.click(screen.getByRole("list", { name: "Controls" }));
    expect(editing()).toBe(false);
  });

  it("Esc leaves edit mode before it reaches the overlay; the next Esc reaches it", () => {
    const overlayEsc = vi.fn();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") overlayEsc();
    };
    window.addEventListener("keydown", onKey);
    try {
      show();
      enter();
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(editing()).toBe(false);
      expect(overlayEsc).not.toHaveBeenCalled();

      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(overlayEsc).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("keydown", onKey);
    }
  });
});

describe("editing", () => {
  it("moves a module one place with the arrow keys", () => {
    show();
    enter();
    fireEvent.keyDown(cell("action:lock"), { key: "ArrowLeft" });
    expect(lastSaved().map((e) => e.id)).toEqual(["action:lock", "tool:terminal", "tool:calculator"]);
  });

  it("does nothing at the ends of the list", () => {
    show();
    enter();
    fireEvent.keyDown(cell("tool:terminal"), { key: "ArrowUp" });
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("removes a module with Delete", () => {
    show();
    enter();
    fireEvent.keyDown(cell("tool:terminal"), { key: "Delete" });
    expect(lastSaved().map((e) => e.id)).toEqual(["action:lock", "tool:calculator"]);
  });

  it("cycles a module's size with S", () => {
    show();
    enter();
    fireEvent.keyDown(cell("tool:calculator"), { key: "s" });
    expect(lastSaved().find((e) => e.id === "tool:calculator")?.size).toBe("wide");
  });

  it("the badges remove and resize", () => {
    show();
    enter();
    fireEvent.click(screen.getByRole("button", { name: "Change size of Lock, now small" }));
    expect(lastSaved().find((e) => e.id === "action:lock")?.size).toBe("wide");

    fireEvent.click(screen.getByRole("button", { name: "Remove Calculator" }));
    expect(lastSaved().map((e) => e.id)).toEqual(["tool:terminal", "action:lock"]);
  });

  it("keeps a module this build cannot draw when it saves", () => {
    show([...LAYOUT, { id: "future:widget", size: "small" }]);
    enter();
    fireEvent.keyDown(cell("tool:terminal"), { key: "Delete" });
    expect(lastSaved().map((e) => e.id)).toEqual(["action:lock", "tool:calculator", "future:widget"]);
  });
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run src/components/sidebar/Sidebar.edit.test.tsx`
Expected: FAIL, `Unable to find an accessible element with the role "button" and name "Edit controls"`.

- [ ] **Step 3: Replace `src/components/sidebar/Sidebar.tsx`**

```tsx
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { motion, useReducedMotion } from "framer-motion";

import { useRefresh } from "../../lib/RefreshProvider";
import type { FluxConfig, SidebarEntry } from "../../lib/commands";
import type { UseConfig } from "../../lib/useConfig";
import {
  cycleSize,
  entriesOf,
  moveModule,
  needsFor,
  removeModule,
  resolveLayout,
  sameLayout,
  splitModuleId,
  toSaved,
  type Placed,
} from "../../lib/sidebarModules";
import { SidebarDataProvider, useSidebarData } from "./SidebarData";
import { ActionModule } from "./modules/ActionModule";
import { MediaModule } from "./modules/MediaModule";
import { NetworkModule } from "./modules/NetworkModule";
import { RingModule } from "./modules/RingModule";
import { ToggleModule } from "./modules/ToggleModule";
import { ToolModule } from "./modules/ToolModule";
import { VolumeModule } from "./modules/VolumeModule";

/**
 * The overlay's right column: modules on a grid, arranged by the user the way
 * iOS Control Center is (spec:
 * docs/superpowers/specs/2026-10-02-sidebar-control-center-design.md).
 *
 * Edit mode is entered with the Edit button, a right-click, or a long press on
 * any module. In it modules wiggle and do nothing when pressed; a badge removes
 * one, another cycles its size, and the keyboard does both (AX-8). Every edit is
 * saved at once, so leaving — Done, Esc, or the overlay hiding — loses nothing.
 */

/** How much of the grid each size covers. */
const SPAN = { small: "", wide: "col-span-2", large: "col-span-2 row-span-2" } as const;

/** A module's tile: the same lift the old Tools tiles had. Plain classes, not
 *  the `data-flux-surface` panel recipe — `.flux-sheet` flattens every surface
 *  inside it. The column's root is the one surface, for click-away. */
const TILE = "border border-white/10 bg-white/5";

/** Four columns whose rows are as tall as a column is wide, so a small module
 *  is square; `cqw` because the column's width is fluid. Eight columns on a
 *  short screen, where the column runs full width. `relative` so a cell's
 *  `offsetLeft` is measured from the grid (the drag uses it). */
const GRID =
  "relative grid grid-cols-4 gap-2 [grid-auto-rows:calc((100cqw_-_1.5rem)/4)] short:grid-cols-8 short:[grid-auto-rows:calc((100cqw_-_3.5rem)/8)]";

/** How long a press must be held to enter edit mode, and how far it may
 *  wander before it is a drag rather than a press. */
const LONG_PRESS_MS = 500;
const LONG_PRESS_SLOP = 8;

/** A press that began in a module's own transient UI — the volume slider, its
 *  popover (`data-flux-popover`), or a confirm dialog, which React portals out but still bubbles
 *  through the cell — is about that UI, never a long press or right-click on
 *  the module. */
const fromTransientUi = (e: { currentTarget: Element; target: EventTarget }) =>
  !e.currentTarget.contains(e.target as Node) ||
  (e.target as Element).closest?.("input, [data-flux-popover]") != null;

export interface SidebarProps {
  config: FluxConfig;
  /** `useConfig().update`, App's one write queue. */
  onUpdate: UseConfig["update"];
  onOpenSettings: () => void;
  onOpenClipboard: () => void;
}

export function Sidebar(props: SidebarProps) {
  const needs = useMemo(() => needsFor(props.config.sidebar), [props.config.sidebar]);
  return (
    <SidebarDataProvider needs={needs}>
      <Column {...props} />
    </SidebarDataProvider>
  );
}

function Column({ config, onUpdate, onOpenSettings, onOpenClipboard }: SidebarProps) {
  const { toggles } = useSidebarData();
  const refreshKey = useRefresh();
  const reduceMotion = useReducedMotion();
  const [editing, setEditing] = useState(false);
  /** The list just written, drawn until the config catches up with it, so a
   *  second key press builds on the first rather than on the stale config. */
  const [pending, setPending] = useState<SidebarEntry[] | null>(null);
  const cells = useRef(new Map<string, HTMLElement>());
  const focusAfter = useRef<string | null>(null);
  const press = useRef<{ x: number; y: number; timer: number } | null>(null);

  const saved = pending ?? config.sidebar;
  const placed = resolveLayout(saved, toggles, config.quick_toggles);

  /** A never-arranged column draws every toggle once they load; editing it
   *  before then would save a layout without them, so edit mode waits. */
  const canEdit = saved.length > 0 || toggles !== null;
  /** Cells re-measure only when the arrangement changes, not on every poll. */
  const layoutKey = placed.map((p) => `${p.id}:${p.size}`).join("|");

  // The config caught up (or a failed save rolled it back): draw what it says.
  useEffect(() => setPending(null), [config.sidebar]);

  // A new showing starts out of edit mode; every edit is already saved.
  useEffect(() => setEditing(false), [refreshKey]);

  // KB-10: edit mode is a layer above the query, so Esc leaves it before it can
  // reach the search field or App's dismissal. Capture phase on window runs
  // ahead of both.
  useEffect(() => {
    if (!editing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setEditing(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [editing]);

  // After a keyboard edit, focus follows the module that moved, or the one that
  // took a removed module's place.
  useLayoutEffect(() => {
    const id = focusAfter.current;
    if (!id) return;
    focusAfter.current = null;
    cells.current.get(id)?.focus();
  });

  const cancelPress = () => {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
  };
  useEffect(() => cancelPress, []);

  const save = (edited: SidebarEntry[], focus: string | null = null) => {
    // A never-arranged column draws every toggle, but only once they have
    // loaded; saving before then would write a layout without them.
    if (saved.length === 0 && toggles === null) return;
    // An edit that changed nothing (Left on the first module, a drop back where
    // it started) writes nothing, and leaves a never-arranged column that way.
    if (sameLayout(edited, entriesOf(placed))) return;
    const next = toSaved(edited, saved, placed);
    focusAfter.current = focus;
    setPending(next);
    void onUpdate({ sidebar: next });
  };

  const onCellKeyDown = (e: ReactKeyboardEvent<HTMLElement>, index: number, p: Placed) => {
    if (!editing || e.target !== e.currentTarget) return;
    const entries = entriesOf(placed);
    const move = (to: number) => {
      if (to >= 0 && to < entries.length) save(moveModule(entries, index, to), p.id);
    };
    switch (e.key) {
      case "ArrowLeft":
      case "ArrowUp":
        move(index - 1);
        break;
      case "ArrowRight":
      case "ArrowDown":
        move(index + 1);
        break;
      case "Delete":
      case "Backspace":
        save(removeModule(entries, p.id), placed[index + 1]?.id ?? placed[index - 1]?.id ?? null);
        break;
      case "s":
      case "S":
        if (p.spec.sizes.length > 1) save(cycleSize(entries, p.id, p.spec), p.id);
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  const onCellPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    // `> 0` rather than `!== 0`: an event with no button is the primary one.
    if (editing || e.button > 0 || !canEdit) return;
    if (fromTransientUi(e)) return;
    cancelPress();
    press.current = {
      x: e.clientX,
      y: e.clientY,
      timer: window.setTimeout(() => {
        press.current = null;
        setEditing(true);
      }, LONG_PRESS_MS),
    };
  };

  const onCellPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const p = press.current;
    if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > LONG_PRESS_SLOP) cancelPress();
  };

  return (
    <div data-flux-surface="" className="group/side relative flex min-h-0 flex-col gap-2">
      <div className="flex justify-end">
        <button
          type="button"
          aria-label={editing ? "Done editing controls" : "Edit controls"}
          disabled={!editing && !canEdit}
          onClick={() => setEditing((on) => !on)}
          className={`rounded-full px-2.5 py-0.5 text-xs font-medium transition focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] ${
            editing
              ? "bg-[var(--accent)] text-white"
              : "text-[var(--text-tertiary)] opacity-0 hover:text-[var(--text-primary)] group-hover/side:opacity-100"
          }`}
        >
          {editing ? "Done" : "Edit"}
        </button>
      </div>

      <div className="@container">
        <div
          role="list"
          aria-label="Controls"
          className={GRID}
          // In edit mode a click on the gaps between modules leaves edit mode,
          // as a tap on empty space does on iOS.
          // AX-9: the gaps take no focus; Esc does the same job.
          data-flux-key-equivalent="Escape"
          onClick={(e) => {
            if (editing && e.target === e.currentTarget) setEditing(false);
          }}
        >
          {placed.map((p, index) => (
            <motion.div
              key={p.id}
              layout={!reduceMotion}
              layoutDependency={layoutKey}
              ref={(el: HTMLDivElement | null) => {
                if (el) cells.current.set(p.id, el);
                else cells.current.delete(p.id);
              }}
              role="listitem"
              tabIndex={editing ? 0 : undefined}
              aria-label={
                editing
                  ? `${p.spec.label}, ${p.size}. Arrow keys move it, Delete removes it, S changes its size.`
                  : undefined
              }
              data-module-id={p.id}
              onKeyDown={(e) => onCellKeyDown(e, index, p)}
              onContextMenu={(e) => {
                if (fromTransientUi(e)) return;
                e.preventDefault();
                if (canEdit) setEditing(true);
              }}
              onPointerDown={onCellPointerDown}
              onPointerMove={onCellPointerMove}
              onPointerUp={cancelPress}
              onPointerCancel={cancelPress}
              onPointerLeave={cancelPress}
              // In edit mode a press is about the module, never for it: nothing
              // inside runs, the edit badges excepted.
              onClickCapture={(e) => {
                if (!editing || (e.target as HTMLElement).closest("[data-edit-control]")) return;
                e.preventDefault();
                e.stopPropagation();
              }}
              className={`relative rounded-2xl ${TILE} ${SPAN[p.size]} ${
                editing
                  ? "flux-jiggle touch-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
                  : ""
              }`}
              // Staggered so the column does not rock in lockstep.
              style={{ animationDelay: `${(index % 5) * -70}ms` }}
            >
              <div className="h-full w-full" inert={editing}>
                <ModuleBody
                  placed={p}
                  onOpenSettings={onOpenSettings}
                  onOpenClipboard={onOpenClipboard}
                />
              </div>
              {editing && (
                <EditBadges
                  placed={p}
                  onRemove={() => save(removeModule(entriesOf(placed), p.id))}
                  onResize={() => save(cycleSize(entriesOf(placed), p.id, p.spec))}
                />
              )}
            </motion.div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** The minus badge at the top left, and the size badge at the bottom right for
 *  a module with more than one size. */
function EditBadges({
  placed,
  onRemove,
  onResize,
}: {
  placed: Placed;
  onRemove: () => void;
  onResize: () => void;
}) {
  const { label } = placed.spec;
  return (
    <>
      <button
        type="button"
        data-edit-control=""
        aria-label={`Remove ${label}`}
        title={`Remove ${label}`}
        onClick={onRemove}
        className="absolute -top-1.5 -left-1.5 z-10 flex h-5 w-5 items-center justify-center rounded-full border border-white/20 bg-[var(--popover)] text-[var(--text-primary)] hover:bg-[var(--danger-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
      >
        <svg viewBox="0 0 12 12" aria-hidden="true" className="h-2.5 w-2.5">
          <path d="M2.5 6h7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      </button>
      {placed.spec.sizes.length > 1 && (
        <button
          type="button"
          data-edit-control=""
          aria-label={`Change size of ${label}, now ${placed.size}`}
          title="Change size"
          onClick={onResize}
          className="absolute -right-1.5 -bottom-1.5 z-10 flex h-5 w-5 items-center justify-center rounded-full border border-white/20 bg-[var(--popover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
        >
          <svg viewBox="0 0 12 12" fill="none" aria-hidden="true" className="h-2.5 w-2.5">
            <path
              d="M7 2.5h2.5V5M5 9.5H2.5V7M9.5 2.5 6.5 5.5M2.5 9.5l3-3"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      )}
    </>
  );
}

function ModuleBody({
  placed,
  onOpenSettings,
  onOpenClipboard,
}: {
  placed: Placed;
  onOpenSettings: () => void;
  onOpenClipboard: () => void;
}) {
  const { kind, rest } = splitModuleId(placed.id);
  switch (kind) {
    case "tool":
      return (
        <ToolModule
          tool={rest}
          size={placed.size}
          onOpenSettings={onOpenSettings}
          onOpenClipboard={onOpenClipboard}
        />
      );
    case "ring":
      return <RingModule ring={rest} size={placed.size} />;
    case "network":
      return <NetworkModule />;
    case "action":
      return <ActionModule action={rest} size={placed.size} />;
    case "toggle":
      return <ToggleModule toggleId={rest} label={placed.spec.label} size={placed.size} />;
    case "media":
      return <MediaModule size={placed.size} />;
    case "volume":
      return <VolumeModule />;
    default:
      return null;
  }
}

export default Sidebar;
```

- [ ] **Step 3b: Mark the volume popover, and give the large media title room**

The guard above must not match the Volume tile's own button, whose wrapper carries `data-flux-volume`, so the popover gets a marker of its own. In `src/components/sidebar/tiles.tsx`, on `VolumePopover`'s root element (the `<div className="absolute bottom-full left-1/2 z-30 mb-2 w-48 -translate-x-1/2">`), add the attribute `data-flux-popover=""`.

In `src/components/sidebar/modules/MediaModule.tsx`, the large layout's cover box `h-14 w-14` becomes `h-10 w-10`, so the track title beside it is readable at a 250 px column. Add both files to this task's commit.
- [ ] **Step 4: Add the wiggle to `src/index.css`**

Append at the end of the file:

```css
/* The overlay column's edit mode: every module rocks a little, the way iOS
 * says "these can be moved". `rotate`, not `transform`, so it composes with
 * the transform framer writes while modules slide into new places. Reduced
 * motion keeps them still and dashes the edge instead, which says the same
 * thing without moving. */
@keyframes flux-jiggle {
  0%,
  100% {
    rotate: -1.1deg;
  }
  50% {
    rotate: 1.1deg;
  }
}

.flux-jiggle {
  animation: flux-jiggle 280ms ease-in-out infinite;
}

@media (prefers-reduced-motion: reduce) {
  .flux-jiggle {
    animation: none;
    border-style: dashed;
  }
}
```

- [ ] **Step 5: Run the tests**

Run: `npx tsc --noEmit -p .; npx vitest run src/components/sidebar`
Expected: tsc exit 0; all sidebar tests pass (12 new, 18 from Task 7).

- [ ] **Step 6: Commit**

```bash
git add src/components/sidebar/Sidebar.tsx src/components/sidebar/Sidebar.edit.test.tsx src/index.css src/components/sidebar/tiles.tsx src/components/sidebar/modules/MediaModule.tsx
git commit -m "feat: edit mode for the column — wiggle, badges, keyboard, Esc layer

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: The "Add a control" gallery

**Files:**
- Create: `src/components/sidebar/SidebarGallery.tsx`
- Modify: `src/components/sidebar/Sidebar.tsx`
- Test: `src/components/sidebar/Sidebar.edit.test.tsx` (append)

- [ ] **Step 1: Write the failing tests**

In `Sidebar.edit.test.tsx`, add `within` to the Testing Library import:

```tsx
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
```

and append:

```tsx
describe("the gallery", () => {
  const openGallery = () => {
    enter();
    fireEvent.click(screen.getByRole("button", { name: "Add control" }));
    return screen.getByRole("dialog", { name: "Add a control" });
  };

  it("offers only what is not on the column, grouped by family", () => {
    show();
    const sheet = openGallery();
    const names = within(sheet)
      .getAllByRole("button")
      .map((b) => b.textContent);

    expect(names).toContain("Snipping");
    expect(names).not.toContain("Terminal");
    expect(within(sheet).getByRole("region", { name: "Media" })).toBeTruthy();
  });

  it("adds at the module's default size and closes", () => {
    show();
    const sheet = openGallery();
    fireEvent.click(within(sheet).getByRole("button", { name: "Now playing" }));

    const saved = lastSaved();
    expect(saved[saved.length - 1]).toEqual({ id: "media", size: "wide" });
    expect(screen.queryByRole("dialog", { name: "Add a control" })).toBeNull();
  });

  it("Esc closes the gallery first, then edit mode", () => {
    show();
    openGallery();

    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Add a control" })).toBeNull();
    expect(editing()).toBe(true);

    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(editing()).toBe(false);
  });
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run src/components/sidebar/Sidebar.edit.test.tsx`
Expected: the three gallery tests FAIL (`... name "Add control"`); the rest pass.

- [ ] **Step 3: Create `src/components/sidebar/SidebarGallery.tsx`**

```tsx
import { useEffect, useRef } from "react";

import { FAMILY_LABELS, FAMILY_ORDER, type ModuleSpec } from "../../lib/sidebarModules";

/**
 * The "Add a control" sheet: every module not already on the column, grouped
 * by family. It covers the column rather than opening a window, so the
 * overlay keeps its focus. Esc belongs to the column, which closes this
 * before it leaves edit mode.
 */
export function SidebarGallery({
  specs,
  onAdd,
  onClose,
}: {
  specs: readonly ModuleSpec[];
  onAdd: (spec: ModuleSpec) => void;
  onClose: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    root.current?.querySelector<HTMLButtonElement>("button[data-add]")?.focus();
  }, []);

  return (
    <div
      ref={root}
      role="dialog"
      aria-label="Add a control"
      className="absolute inset-x-0 top-0 z-40 flex max-h-[70vh] min-h-full flex-col gap-3 overflow-y-auto rounded-2xl border p-3 shadow-2xl"
      style={{ background: "var(--popover)", borderColor: "var(--panel-border)" }}
    >
      <div className="flex items-center justify-between">
        <h2 className="flux-eyebrow-quiet">Add a control</h2>
        <button
          type="button"
          onClick={onClose}
          className="rounded-full px-2.5 py-0.5 text-xs text-[var(--text-secondary)] hover:bg-white/10 hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
        >
          Close
        </button>
      </div>

      {specs.length === 0 ? (
        <p className="text-xs text-[var(--text-tertiary)]">Everything is already on the column.</p>
      ) : (
        FAMILY_ORDER.map((family) => {
          const group = specs.filter((s) => s.family === family);
          if (group.length === 0) return null;
          return (
            <section key={family} aria-label={FAMILY_LABELS[family]} className="flex flex-col gap-1.5">
              <h3 className="text-[11px] uppercase tracking-wider text-[var(--text-tertiary)]">
                {FAMILY_LABELS[family]}
              </h3>
              <div className="grid grid-cols-2 gap-1.5">
                {group.map((spec) => (
                  <button
                    key={spec.id}
                    type="button"
                    data-add=""
                    onClick={() => onAdd(spec)}
                    className="truncate rounded-lg border border-white/10 bg-white/5 px-2 py-1.5 text-left text-xs text-[var(--text-secondary)] transition hover:bg-white/10 hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
                  >
                    {spec.label}
                  </button>
                ))}
              </div>
            </section>
          );
        })
      )}
    </div>
  );
}
```

- [ ] **Step 4: Wire it into `Sidebar.tsx`**

1. In the `sidebarModules` import, add `addModule` and `available`:

```tsx
import {
  addModule,
  available,
  cycleSize,
  entriesOf,
  moveModule,
  needsFor,
  removeModule,
  resolveLayout,
  sameLayout,
  splitModuleId,
  toSaved,
  type Placed,
} from "../../lib/sidebarModules";
```

and below `import { SidebarDataProvider, useSidebarData } from "./SidebarData";` add:

```tsx
import { SidebarGallery } from "./SidebarGallery";
```

2. Below `const [editing, setEditing] = useState(false);` add:

```tsx
  const [galleryOpen, setGalleryOpen] = useState(false);
```

3. Replace the Esc effect (the `useEffect` whose comment starts `// KB-10: edit mode is a layer above the query`) with:

```tsx
  // KB-10: edit mode is a layer above the query, and the gallery a layer above
  // edit mode, so Esc peels them in that order before it can reach the search
  // field or App's dismissal. Capture phase on window runs ahead of both.
  useEffect(() => {
    if (!editing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (galleryOpen) setGalleryOpen(false);
      else setEditing(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [editing, galleryOpen]);

  useEffect(() => {
    if (!editing) setGalleryOpen(false);
  }, [editing]);
```

4. Replace the end of `Column`'s JSX — from the `</motion.div>` that closes the last cell down to the end of the function:

```tsx
            </motion.div>
          ))}
        </div>
      </div>
    </div>
  );
}
```

with:

```tsx
            </motion.div>
          ))}
          {editing && (
            <div role="listitem" className="col-span-2">
              <button
                type="button"
                onClick={() => setGalleryOpen(true)}
                className="flex h-full w-full items-center justify-center gap-1.5 rounded-2xl border border-dashed border-white/20 text-xs text-[var(--text-secondary)] transition hover:bg-white/5 hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
              >
                <svg viewBox="0 0 12 12" aria-hidden="true" className="h-3 w-3">
                  <path d="M6 2v8M2 6h8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                </svg>
                Add control
              </button>
            </div>
          )}
        </div>
      </div>

      {galleryOpen && (
        <SidebarGallery
          specs={available(placed, toggles ?? [])}
          onAdd={(spec) => {
            save(addModule(entriesOf(placed), spec), spec.id);
            setGalleryOpen(false);
          }}
          onClose={() => setGalleryOpen(false)}
        />
      )}
    </div>
  );
}
```

- [ ] **Step 5: Run the tests**

Run: `npx tsc --noEmit -p .; npx vitest run src/components/sidebar`
Expected: tsc exit 0; all sidebar tests pass.

- [ ] **Step 6: Commit**

```bash
git add src/components/sidebar/SidebarGallery.tsx src/components/sidebar/Sidebar.tsx src/components/sidebar/Sidebar.edit.test.tsx
git commit -m "feat: add modules back from a gallery

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 10: Drag to reorder

jsdom has no layout, so the drag is verified by hand in Task 11; the reorder rule it applies (`moveModule`) is already tested.

**Files:**
- Modify: `src/components/sidebar/Sidebar.tsx`

- [ ] **Step 1: Import `useMotionValue`**

```tsx
import { motion, useMotionValue, useReducedMotion } from "framer-motion";
```

- [ ] **Step 2: Add the drag constant** below `LONG_PRESS_SLOP`:

```tsx
/** How far a pressed module must move in edit mode before it is being dragged. */
const DRAG_THRESHOLD = 4;
```

- [ ] **Step 3: Replace the whole `Column` function with this version**

It is Task 9's `Column` with the drag added: a live `order` while dragging, the dragged cell following the pointer through two motion values, the module under the pointer deciding where it goes, Esc cancelling, and pointer-up saving.

```tsx
function Column({ config, onUpdate, onOpenSettings, onOpenClipboard }: SidebarProps) {
  const { toggles } = useSidebarData();
  const refreshKey = useRefresh();
  const reduceMotion = useReducedMotion();
  const [editing, setEditing] = useState(false);
  const [galleryOpen, setGalleryOpen] = useState(false);
  /** The list just written, drawn until the config catches up with it, so a
   *  second edit builds on the first rather than on the stale config. */
  const [pending, setPending] = useState<SidebarEntry[] | null>(null);
  /** The live order while a module is dragged; `null` otherwise. */
  const [order, setOrder] = useState<SidebarEntry[] | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const dragX = useMotionValue(0);
  const dragY = useMotionValue(0);
  const grid = useRef<HTMLDivElement>(null);
  const cells = useRef(new Map<string, HTMLElement>());
  const focusAfter = useRef<string | null>(null);
  const press = useRef<{ x: number; y: number; timer: number } | null>(null);
  const drag = useRef<{
    id: string;
    pointerId: number;
    x: number;
    y: number;
    grabX: number;
    grabY: number;
    active: boolean;
  } | null>(null);
  const pointer = useRef({ x: 0, y: 0 });
  /** The module the dragged one last swapped with, so a swap does not undo
   *  itself while that module is still sliding out from under the pointer. */
  const lastTarget = useRef<string | null>(null);

  const saved = pending ?? config.sidebar;
  const settled = resolveLayout(saved, toggles, config.quick_toggles);
  const placed = order ? resolveLayout(order, toggles, config.quick_toggles) : settled;

  /** A never-arranged column draws every toggle once they load; editing it
   *  before then would save a layout without them, so edit mode waits. */
  const canEdit = saved.length > 0 || toggles !== null;
  /** Cells re-measure only when the arrangement changes, not on every poll. */
  const layoutKey = placed.map((p) => `${p.id}:${p.size}`).join("|");

  // The config caught up (or a failed save rolled it back): draw what it says.
  useEffect(() => setPending(null), [config.sidebar]);

  // A new showing starts out of edit mode; every edit is already saved.
  useEffect(() => setEditing(false), [refreshKey]);

  useEffect(() => {
    if (!editing) setGalleryOpen(false);
  }, [editing]);

  const save = (edited: SidebarEntry[], focus: string | null = null) => {
    // A never-arranged column draws every toggle, but only once they have
    // loaded; saving before then would write a layout without them.
    if (saved.length === 0 && toggles === null) return;
    // An edit that changed nothing (Left on the first module, a drop back where
    // it started) writes nothing, and leaves a never-arranged column that way.
    if (sameLayout(edited, entriesOf(placed))) return;
    const next = toSaved(edited, saved, placed);
    focusAfter.current = focus;
    setPending(next);
    void onUpdate({ sidebar: next });
  };

  /** Ends a drag: saves the new order on a drop, puts everything back on a
   *  cancel. A press that never became a drag does nothing. */
  const endDrag = (commit: boolean) => {
    const d = drag.current;
    drag.current = null;
    lastTarget.current = null;
    if (!d?.active) return;
    if (commit && order && order.some((e, i) => e.id !== settled[i]?.id)) save(order, d.id);
    setOrder(null);
    setDragId(null);
    dragX.set(0);
    dragY.set(0);
  };

  // KB-10: edit mode is a layer above the query, and the gallery a layer above
  // edit mode, so Esc peels them in that order before it can reach the search
  // field or App's dismissal. A drag in progress is cancelled first of all.
  useEffect(() => {
    if (!editing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (drag.current?.active) endDrag(false);
      else if (galleryOpen) setGalleryOpen(false);
      else setEditing(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [editing, galleryOpen]);

  // After a keyboard edit, focus follows the module that moved, or the one that
  // took a removed module's place.
  useLayoutEffect(() => {
    const id = focusAfter.current;
    if (!id) return;
    focusAfter.current = null;
    cells.current.get(id)?.focus();
  });

  /** Puts the dragged cell under the pointer, measured from its current slot:
   *  `offsetLeft` ignores the transform, so this holds as the slot changes. */
  const follow = () => {
    const d = drag.current;
    const el = d ? cells.current.get(d.id) : undefined;
    const box = grid.current?.getBoundingClientRect();
    if (!d || !el || !box) return;
    dragX.set(pointer.current.x - d.grabX - box.left - el.offsetLeft);
    dragY.set(pointer.current.y - d.grabY - box.top - el.offsetTop);
  };

  // A reorder moves the dragged cell's slot; re-anchor it before paint.
  useLayoutEffect(() => {
    if (dragId) follow();
  }, [order, dragId]);

  /** The module under the pointer takes the dragged one's place. */
  const retarget = () => {
    const d = drag.current;
    if (!d) return;
    const under = (document.elementsFromPoint?.(pointer.current.x, pointer.current.y) ?? [])
      .map((el) => el.closest<HTMLElement>("[data-module-id]"))
      .find((el) => el !== null && el.dataset.moduleId !== d.id);
    const target = under?.dataset.moduleId ?? null;
    if (target === lastTarget.current) return;
    lastTarget.current = target;
    if (!target) return;
    setOrder((current) => {
      const list = current ?? entriesOf(settled);
      const from = list.findIndex((e) => e.id === d.id);
      const to = list.findIndex((e) => e.id === target);
      return from === -1 || to === -1 || from === to ? list : moveModule(list, from, to);
    });
  };

  const cancelPress = () => {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
  };
  useEffect(() => cancelPress, []);

  const onCellKeyDown = (e: ReactKeyboardEvent<HTMLElement>, index: number, p: Placed) => {
    if (!editing || e.target !== e.currentTarget) return;
    const entries = entriesOf(placed);
    const move = (to: number) => {
      if (to >= 0 && to < entries.length) save(moveModule(entries, index, to), p.id);
    };
    switch (e.key) {
      case "ArrowLeft":
      case "ArrowUp":
        move(index - 1);
        break;
      case "ArrowRight":
      case "ArrowDown":
        move(index + 1);
        break;
      case "Delete":
      case "Backspace":
        save(removeModule(entries, p.id), placed[index + 1]?.id ?? placed[index - 1]?.id ?? null);
        break;
      case "s":
      case "S":
        if (p.spec.sizes.length > 1) save(cycleSize(entries, p.id, p.spec), p.id);
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  const onCellPointerDown = (e: ReactPointerEvent<HTMLElement>, id: string) => {
    // `> 0` rather than `!== 0`: an event with no button is the primary one.
    if (e.button > 0 || fromTransientUi(e)) return;
    if (!editing) {
      if (!canEdit) return;
      cancelPress();
      press.current = {
        x: e.clientX,
        y: e.clientY,
        timer: window.setTimeout(() => {
          press.current = null;
          setEditing(true);
        }, LONG_PRESS_MS),
      };
      return;
    }
    if ((e.target as HTMLElement).closest("[data-edit-control]")) return;
    const box = e.currentTarget.getBoundingClientRect();
    // Captured so the drag survives the pointer leaving the column.
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = {
      id,
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      grabX: e.clientX - box.left,
      grabY: e.clientY - box.top,
      active: false,
    };
  };

  const onCellPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const p = press.current;
    if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > LONG_PRESS_SLOP) cancelPress();

    const d = drag.current;
    if (!d || e.pointerId !== d.pointerId) return;
    pointer.current = { x: e.clientX, y: e.clientY };
    if (!d.active) {
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < DRAG_THRESHOLD) return;
      d.active = true;
      setDragId(d.id);
      setOrder(entriesOf(settled));
    }
    follow();
    retarget();
  };

  return (
    <div data-flux-surface="" className="group/side relative flex min-h-0 flex-col gap-2">
      <div className="flex justify-end">
        <button
          type="button"
          aria-label={editing ? "Done editing controls" : "Edit controls"}
          disabled={!editing && !canEdit}
          onClick={() => setEditing((on) => !on)}
          className={`rounded-full px-2.5 py-0.5 text-xs font-medium transition focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] ${
            editing
              ? "bg-[var(--accent)] text-white"
              : "text-[var(--text-tertiary)] opacity-0 hover:text-[var(--text-primary)] group-hover/side:opacity-100"
          }`}
        >
          {editing ? "Done" : "Edit"}
        </button>
      </div>

      <div className="@container">
        <div
          ref={grid}
          role="list"
          aria-label="Controls"
          className={GRID}
          // In edit mode a click on the gaps between modules leaves edit mode,
          // as a tap on empty space does on iOS.
          // AX-9: the gaps take no focus; Esc does the same job.
          data-flux-key-equivalent="Escape"
          onClick={(e) => {
            if (editing && e.target === e.currentTarget) setEditing(false);
          }}
        >
          {placed.map((p, index) => {
            const dragged = p.id === dragId;
            return (
              <motion.div
                key={p.id}
                layout={!reduceMotion && !dragged}
                layoutDependency={layoutKey}
                ref={(el: HTMLDivElement | null) => {
                  if (el) cells.current.set(p.id, el);
                  else cells.current.delete(p.id);
                }}
                role="listitem"
                tabIndex={editing ? 0 : undefined}
                aria-label={
                  editing
                    ? `${p.spec.label}, ${p.size}. Arrow keys move it, Delete removes it, S changes its size.`
                    : undefined
                }
                data-module-id={p.id}
                onKeyDown={(e) => onCellKeyDown(e, index, p)}
                onContextMenu={(e) => {
                  if (fromTransientUi(e)) return;
                  e.preventDefault();
                  if (canEdit) setEditing(true);
                }}
                onPointerDown={(e) => onCellPointerDown(e, p.id)}
                onPointerMove={onCellPointerMove}
                onPointerUp={() => {
                  cancelPress();
                  endDrag(true);
                }}
                onPointerCancel={() => {
                  cancelPress();
                  endDrag(false);
                }}
                onPointerLeave={cancelPress}
                // In edit mode a press is about the module, never for it:
                // nothing inside runs, the edit badges excepted.
                onClickCapture={(e) => {
                  if (!editing || (e.target as HTMLElement).closest("[data-edit-control]")) return;
                  e.preventDefault();
                  e.stopPropagation();
                }}
                className={`relative rounded-2xl ${TILE} ${SPAN[p.size]} ${
                  dragged
                    ? "z-20 cursor-grabbing touch-none shadow-2xl"
                    : editing
                      ? "flux-jiggle cursor-grab touch-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
                      : ""
                }`}
                // Staggered so the column does not rock in lockstep.
                style={{
                  animationDelay: `${(index % 5) * -70}ms`,
                  x: dragged ? dragX : 0,
                  y: dragged ? dragY : 0,
                }}
              >
                <div className="h-full w-full" inert={editing}>
                  <ModuleBody
                    placed={p}
                    onOpenSettings={onOpenSettings}
                    onOpenClipboard={onOpenClipboard}
                  />
                </div>
                {editing && !dragged && (
                  <EditBadges
                    placed={p}
                    onRemove={() => save(removeModule(entriesOf(placed), p.id))}
                    onResize={() => save(cycleSize(entriesOf(placed), p.id, p.spec))}
                  />
                )}
              </motion.div>
            );
          })}
          {editing && (
            <div role="listitem" className="col-span-2">
              <button
                type="button"
                onClick={() => setGalleryOpen(true)}
                className="flex h-full w-full items-center justify-center gap-1.5 rounded-2xl border border-dashed border-white/20 text-xs text-[var(--text-secondary)] transition hover:bg-white/5 hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
              >
                <svg viewBox="0 0 12 12" aria-hidden="true" className="h-3 w-3">
                  <path d="M6 2v8M2 6h8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                </svg>
                Add control
              </button>
            </div>
          )}
        </div>
      </div>

      {galleryOpen && (
        <SidebarGallery
          specs={available(placed, toggles ?? [])}
          onAdd={(spec) => {
            save(addModule(entriesOf(placed), spec), spec.id);
            setGalleryOpen(false);
          }}
          onClose={() => setGalleryOpen(false)}
        />
      )}
    </div>
  );
}
```

- [ ] **Step 4: Run the tests**

Run: `npx tsc --noEmit -p .; npx vitest run src/components/sidebar`
Expected: tsc exit 0; all sidebar tests still pass (the long-press test now goes through the `!editing` branch of `onCellPointerDown`).

- [ ] **Step 5: Commit**

```bash
git add src/components/sidebar/Sidebar.tsx
git commit -m "feat: drag modules to reorder the column

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 11: Settings wording, changelog, and the whole check

**Files:**
- Modify: `src/components/settings/General.tsx`
- Modify: `CHANGELOG.md`

- [ ] **Step 1: Reword the toggle-order description**

In `src/components/settings/General.tsx`, replace:

```tsx
        The order the Quick Actions card draws these in. Every toggle this build offers is here;
        the list sets where each one sits, not whether it appears.
```

with:

```tsx
        The order toggles appear in search, and in the overlay's right column until you arrange
        it yourself (hover the column and press Edit). Every toggle this build offers is here;
        the list sets where each one sits, not whether it appears.
```

- [ ] **Step 2: Add a changelog entry**

In `CHANGELOG.md`, under `## [Unreleased]` → `### Added`, add:

```markdown
- **The overlay's right column is yours to arrange.** Tools, the CPU/RAM/SSD
  rings, the network row, the power actions and the quick toggles are now
  modules on one grid, with Now Playing and a volume slider to add. Hover the
  column and press Edit (or right-click, or hold any module) and the column
  works like iOS Control Center: modules wiggle, a minus badge removes one, a
  corner badge cycles it between small, wide and large, you drag to reorder, and
  Add control brings anything back. Every edit works from the keyboard too, and
  Esc leaves edit mode before it closes the overlay. The layout is saved in
  `flux.config.json` as `sidebar`; an install that never presses Edit keeps
  today's column.
```

- [ ] **Step 2b: Document the column's keys (KB-10, KB-12)**

KB-12 says `src/lib/keys.json` lists every key once, and the About page renders it. Edit mode adds a KB-10 Esc layer (above the query; the gallery is a layer above edit mode; a drag in progress is cancelled first) and keyboard editing on a focused module (Left/Up and Right/Down move it one place, Delete or Backspace removes it, S changes its size; the Edit button enters edit mode). Read `src/lib/keys.json` and add these following its existing shape. Then extend the tests that pin the Esc layers — `src/components/SearchBar.keys.test.tsx` (around line 330) and `src/components/settings/About.keys.test.tsx` (around line 50) — so they include the new layers, and add an edit-mode step to the Esc session in `src/views/Overlay.escape.test.tsx`: enter edit mode with the Edit button, press Esc, assert edit mode ended and the overlay is still shown, press Esc again and assert the next layer runs. Add these files to this task's commit.
- [ ] **Step 3: Run every check CI runs**

Run: `npx tsc --noEmit -p .; npx vitest run`
Expected: tsc exit 0; all tests pass.

Run (from `src-tauri`): `cargo fmt --check; cargo clippy --all-targets --locked -- -D warnings; cargo test --lib`
Expected: no formatting diff, no clippy warnings, all tests pass.

- [ ] **Step 4: Check it by hand in the running app**

Run `npm run tauri dev`, open the overlay with your shortcut, and confirm each of these:

1. The column looks like today's tools, rings, actions and toggles, as modules, with no overlapping labels.
2. Hovering the column shows Edit; pressing it makes the modules wiggle with minus and size badges.
3. Right-click and a half-second press on a module also enter edit mode, and neither runs the module.
4. Dragging a module moves it, the others slide out of the way, and dropping it keeps the new order.
5. The size badge cycles small, wide (and large for rings and Now Playing).
6. Add control lists only what is missing; adding Now Playing puts it at the end, wide.
7. Esc during a drag cancels it; Esc with the gallery open closes the gallery; Esc in edit mode leaves edit mode and the overlay stays; the next Esc closes the overlay.
8. Tab to a module in edit mode: arrows move it, S resizes, Delete removes it.
9. Hide and reopen the overlay, then restart Flux: the arrangement is the same.
10. Shut down and Restart still ask first (cancel the dialog).
11. Right-click a ring (not focusable) and a disabled tile to enter edit mode, then press Esc: edit mode ends and the overlay stays. That confirms focus left the search field.
12. Put the volume module in the top row and the fourth column and open its popover: it should stay on screen.
13. On a short screen (under 700 px tall) the column goes to eight columns; check it is not uncomfortably tall.
14. With the keyboard only: open the gallery, press Esc, and check focus is on Add control (visible focus ring); open it again and press its Close button, same check. With the gallery open, Shift+Tab must not reach the modules behind it.

- [ ] **Step 5: Commit**

```bash
git add src/components/settings/General.tsx CHANGELOG.md src/lib/keys.json src/components/SearchBar.keys.test.tsx src/components/settings/About.keys.test.tsx src/views/Overlay.escape.test.tsx
git commit -m "docs: the column is arranged with Edit

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
