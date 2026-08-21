# Design System & Motion Presets Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Flux's look and motion user-selectable — six accents, three surface treatments, four motion presets — with a Settings panel that previews them live, then refine the result through parallel design review.

**Architecture:** `motion.ts` stops exporting constants and starts exporting `buildMotion(preset)`, supplied through a `MotionProvider` and read with `useMotion()`; eleven consumers change one import line each. Accent and surface become token sets selected by `data-` attributes on the root, with `Card` reading panel tokens instead of hardcoding them.

**Tech Stack:** Tauri 2.11.5, React 19.1, TypeScript (strict), Tailwind v4, framer-motion 13, vitest.

**Conventions for every task:** TDD where the logic is pure. Deliberate shortcuts get a `// ponytail:` comment naming the ceiling and upgrade path. Comments explain WHY. Every commit message ends with the trailer `Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>`.

**Dev environment:** cargo is at `%USERPROFILE%\.cargo\bin` and is NOT on PATH for non-interactive shells — prepend it. No HMR into the webview; restart after each frontend change. `Ctrl+Space` opens the launcher, `Ctrl+Alt+M` Mission Control. Find the Flux window by TITLE "Flux" via `EnumWindows`, not `MainWindowHandle`. The display is ~183% scaling — declare `SetProcessDpiAwareness(2)` before any `SetCursorPos` or capture, and capture with a DPI-aware screen BitBlt (`PrintWindow` on Flux's transparent surface returns black).

**The user's live data must survive untouched:** `%APPDATA%\com.flux.launcher\flux.config.json` (`hotkey` `Ctrl+Space`, `mission_hotkey` `Ctrl+Alt+M`, accent orange, opacity 0.85, autostart false, onboarded true, one VS Code pin, workspaces `[]`) and `usage.json` beside it. Back the config up before any dev run and diff at the end. **Flux is INSTALLED at `%LOCALAPPDATA%\Flux` and the user runs it** — stop it before a dev run and say so; the controller restarts it at the end.

---

### Task 1: The motion vocabulary becomes a function of a preset

The one task that touches every consumer. Nothing else in this plan can start until the vocabulary is dynamic.

**Files:**
- Modify: `src/lib/motion.ts`
- Create: `src/lib/motion.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `src/lib/motion.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { MOTION_NAMES, MOTION_PRESETS, buildMotion, resolveMotion } from "./motion";

/** Nothing the user picks may make the overlay feel slow to open. */
const BUDGET_MS = 500;

describe("motion presets", () => {
  it("offers exactly the four documented presets", () => {
    expect([...MOTION_NAMES]).toEqual(["instant", "subtle", "smooth", "cinematic"]);
  });

  it("builds a complete vocabulary for every preset", () => {
    // A missing key here is a crash at render, not a style bug.
    for (const name of MOTION_NAMES) {
      const m = buildMotion(MOTION_PRESETS[name]);
      expect(m.shell).toBeDefined();
      expect(m.section).toBeDefined();
      expect(m.hoverLift).toBeDefined();
      expect(m.tapPress).toBeDefined();
      expect(m.hoverTransition).toBeDefined();
      expect(m.layoutTransition).toBeDefined();
      expect(m.dropdown).toBeDefined();
      expect(m.scaleIn).toBeDefined();
    }
  });

  it("keeps every preset inside the entrance budget", () => {
    // Entrance duration plus the stagger across the seven overlay sections.
    for (const name of MOTION_NAMES) {
      const m = buildMotion(MOTION_PRESETS[name]);
      const show = m.shell.show as { transition: { duration: number; staggerChildren: number } };
      const total = (show.transition.duration + show.transition.staggerChildren * 7) * 1000;
      expect(total, `${name} entrance`).toBeLessThanOrEqual(BUDGET_MS);
    }
  });

  it("makes instant instant and cinematic the slowest", () => {
    const instant = buildMotion(MOTION_PRESETS.instant).hoverTransition as { duration: number };
    const subtle = buildMotion(MOTION_PRESETS.subtle).hoverTransition as { duration: number };
    const cinematic = buildMotion(MOTION_PRESETS.cinematic).hoverTransition as { duration: number };
    expect(instant.duration).toBe(0);
    expect(cinematic.duration).toBeGreaterThan(subtle.duration);
  });

  it("gives instant no travel and no hover movement", () => {
    const m = buildMotion(MOTION_PRESETS.instant);
    expect(m.section.hidden).toEqual({ opacity: 0 });
    expect(m.hoverLift).toEqual({});
  });

  it("falls back to subtle for an unknown name rather than rendering untokenised", () => {
    expect(resolveMotion("cinematic")).toBe(MOTION_PRESETS.cinematic);
    expect(resolveMotion("nonsense")).toBe(MOTION_PRESETS.subtle);
    expect(resolveMotion(undefined)).toBe(MOTION_PRESETS.subtle);
  });
});
```

- [ ] **Step 2: Run and watch it fail**

Run: `npm test`
Expected: cannot resolve `MOTION_NAMES` / `buildMotion` from `./motion`.

- [ ] **Step 3: Rewrite `src/lib/motion.ts`**

Keep the existing file's doc comment about why the entrance must read as "already there", and add the preset machinery. The whole file:

```ts
import type { Transition, Variants } from "framer-motion";

/**
 * The overlay's motion vocabulary — now a function of the user's chosen preset
 * rather than a set of constants.
 *
 * Flux is a launcher, so even the slowest preset has to read as "it is already
 * there", not as a curtain going up: the window itself is shown instantly by
 * Rust and only the content animates. Every preset is held inside a 500ms
 * end-to-end entrance budget by a test, not by good intentions.
 *
 * Reduced motion is not handled here and cannot be overridden by a preset.
 * `MotionConfig reducedMotion="user"` in `main.tsx` collapses every transform
 * and layout animation to an instant jump while leaving opacity alone — a user
 * who asked the OS for less motion outranks a style setting. `instant` exists
 * for people who want the same result without setting an OS preference.
 */

const EASE = "easeOut" as const;

export const MOTION_NAMES = ["instant", "subtle", "smooth", "cinematic"] as const;
export type MotionName = (typeof MOTION_NAMES)[number];

export interface MotionPreset {
  /** Multiplies every duration and stagger. 0 disables motion entirely. */
  scale: number;
  /** How a panel arrives. */
  entrance: "fade" | "rise" | "cinematic";
  /** What a tile does under the pointer. */
  hover: "none" | "lift" | "lift-scale";
  /** Pixels a section travels on entrance. */
  travel: number;
}

export const MOTION_PRESETS: Record<MotionName, MotionPreset> = {
  instant: { scale: 0, entrance: "fade", hover: "none", travel: 0 },
  subtle: { scale: 1, entrance: "rise", hover: "lift", travel: 8 },
  smooth: { scale: 1.6, entrance: "rise", hover: "lift-scale", travel: 14 },
  cinematic: { scale: 2.4, entrance: "cinematic", hover: "lift-scale", travel: 20 },
};

/** An unknown value must not leave the app unstyled, so it resolves to the default. */
export function resolveMotion(name: string | undefined): MotionPreset {
  return MOTION_PRESETS[(name ?? "") as MotionName] ?? MOTION_PRESETS.subtle;
}

/** Base durations, in seconds, at scale 1 — today's values. */
const BASE = {
  entrance: 0.18,
  stagger: 0.03,
  hover: 0.14,
  dropdown: 0.12,
  reorder: 0.2,
  scaleIn: 0.16,
};

export interface MotionVocabulary {
  shell: Variants;
  section: Variants;
  hoverLift: Record<string, number>;
  tapPress: Record<string, number>;
  hoverTransition: Transition;
  layoutTransition: Transition;
  dropdown: {
    initial: Record<string, unknown>;
    animate: Record<string, unknown>;
    exit: Record<string, unknown>;
    transition: Transition;
  };
  scaleIn: { initial: Record<string, unknown>; animate: Record<string, unknown>; transition: Transition };
}

export function buildMotion(preset: MotionPreset): MotionVocabulary {
  const s = (base: number) => Number((base * preset.scale).toFixed(3));
  const entrance = s(BASE.entrance);
  const travel = preset.scale === 0 ? 0 : preset.travel;

  const hidden =
    preset.entrance === "fade"
      ? { opacity: 0 }
      : preset.entrance === "rise"
        ? { opacity: 0, y: travel }
        : { opacity: 0, y: travel, filter: "blur(6px)" };

  const shown =
    preset.entrance === "cinematic"
      ? { opacity: 1, y: 0, filter: "blur(0px)" }
      : preset.entrance === "rise"
        ? { opacity: 1, y: 0 }
        : { opacity: 1 };

  const hoverLift =
    preset.hover === "none"
      ? {}
      : preset.hover === "lift"
        ? { y: -2 }
        : { y: preset.entrance === "cinematic" ? -4 : -3, scale: 1.03 };

  return {
    shell: {
      hidden: { opacity: 0, scale: preset.scale === 0 ? 1 : 0.98 },
      show: {
        opacity: 1,
        scale: 1,
        transition: { duration: entrance, ease: EASE, staggerChildren: s(BASE.stagger) },
      },
    },
    section: {
      hidden,
      show: { ...shown, transition: { duration: entrance, ease: EASE } },
    },
    hoverLift,
    tapPress: preset.hover === "none" ? {} : { scale: 0.98 },
    hoverTransition: { duration: s(BASE.hover), ease: EASE },
    layoutTransition: { duration: s(BASE.reorder), ease: EASE },
    dropdown: {
      initial: { opacity: 0, y: preset.scale === 0 ? 0 : 4 },
      animate: { opacity: 1, y: 0, pointerEvents: "auto" as const },
      // pointerEvents dies with the fade so a click racing the exit cannot
      // launch a result the query no longer shows.
      exit: { opacity: 0, y: preset.scale === 0 ? 0 : 4, pointerEvents: "none" as const },
      transition: { duration: s(BASE.dropdown), ease: EASE },
    },
    scaleIn: {
      initial: { opacity: 0, scale: preset.scale === 0 ? 1 : 0.96 },
      animate: { opacity: 1, scale: 1 },
      transition: { duration: s(BASE.scaleIn), ease: EASE },
    },
  };
}
```

- [ ] **Step 4: Run and watch it pass**

Run: `npm test` — the six new tests green. `npm run build` will now FAIL because eleven files import the deleted constants; that is expected and Task 2 fixes it.

- [ ] **Step 5: Commit**

```
git add src/lib/motion.ts src/lib/motion.test.ts
git commit -m "feat: make the motion vocabulary a function of a preset"
```

### Task 2: Provider, hook, and migrate every consumer

**Files:**
- Create: `src/lib/MotionProvider.tsx`
- Modify: `src/App.tsx`, `src/views/Overlay.tsx`, `src/views/MissionControl.tsx`, `src/components/ConfirmDialog.tsx`, `src/components/PinnedGrid.tsx`, `src/components/ActiveApps.tsx`, `src/components/SearchBar.tsx`, `src/components/ToolsGrid.tsx`, `src/components/WorkspaceBar.tsx`, `src/components/WindowTile.tsx`, `src/components/settings/Pins.tsx`

- [ ] **Step 1: Create the provider**

```tsx
import { createContext, useContext, useMemo, type ReactNode } from "react";

import { buildMotion, resolveMotion, type MotionVocabulary } from "./motion";

/**
 * Supplies the motion vocabulary built from the user's chosen preset.
 *
 * A context rather than a module constant because the preset is a setting: the
 * vocabulary has to change under a running app the moment it is picked, which a
 * module-level object cannot do. Memoised on the name so switching presets
 * rebuilds once rather than on every render of every animated component.
 */
const MotionContext = createContext<MotionVocabulary>(buildMotion(resolveMotion("subtle")));

export function MotionProvider({ name, children }: { name: string; children: ReactNode }) {
  const value = useMemo(() => buildMotion(resolveMotion(name)), [name]);
  return <MotionContext.Provider value={value}>{children}</MotionContext.Provider>;
}

export function useMotion(): MotionVocabulary {
  return useContext(MotionContext);
}
```

The default value is a real vocabulary, not `null`, so a consumer rendered outside the provider animates rather than crashing.

- [ ] **Step 2: Wrap the app**

In `src/App.tsx`, wrap the rendered branch in `<MotionProvider name={config?.motion ?? "subtle"}>`. It must sit **inside** the component that has `config` (so it can read it) and **outside** every view (so they all consume it). Replace `import { shell } from "./lib/motion"` with `const { shell } = useMotion();` inside the component.

- [ ] **Step 3: Migrate the ten remaining consumers**

Each is the same mechanical change — delete the `motion` import, call the hook. Exactly:

- `src/views/Overlay.tsx` — `const { section } = useMotion();`
- `src/views/MissionControl.tsx` — `const { section } = useMotion();`
- `src/components/SearchBar.tsx` — `const { dropdown } = useMotion();`
- `src/components/PinnedGrid.tsx` — `const { hoverLift, hoverTransition, layoutTransition, tapPress } = useMotion();`
- `src/components/ActiveApps.tsx`, `src/components/ToolsGrid.tsx`, `src/components/WorkspaceBar.tsx`, `src/components/WindowTile.tsx` — `const { hoverLift, hoverTransition, tapPress } = useMotion();`
- `src/components/settings/Pins.tsx` — `const { layoutTransition } = useMotion();`
- `src/components/ConfirmDialog.tsx` — `const { scaleIn } = useMotion();` and use `{...scaleIn}` in place of the `SCALE_IN_S` transition it builds by hand.

**Watch out:** `WindowTile` is wrapped in `React.memo`. A hook call inside it is fine, but the vocabulary object identity changes when the preset changes, which is exactly when a re-render is wanted — do not add it to a memo comparison. `PinnedGrid`'s `TileMenu` and `MissionControl`'s tiles are child components; each calls the hook itself rather than receiving the vocabulary as a prop.

- [ ] **Step 4: Verify**

Run `npm run build` — must compile clean, which proves every consumer migrated. Run `npm test` — all green. Then stop the installed Flux, `npm run tauri dev`, and confirm the overlay still animates exactly as before (the default preset is `subtle`, which reproduces today's values). Report what you saw.

- [ ] **Step 5: Commit**

```
git add -A
git commit -m "feat: supply motion through a provider"
```

### Task 3: Accent and surface tokens

**Files:**
- Modify: `src/theme.css`
- Modify: `src/components/Card.tsx`
- Create: `src/lib/appearance.ts`
- Create: `src/lib/appearance.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `src/lib/appearance.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { ACCENTS, SURFACES, resolveAccent, resolveSurface } from "./appearance";

describe("appearance", () => {
  it("offers the six accents and three surfaces", () => {
    expect([...ACCENTS]).toEqual(["amber", "violet", "cyan", "emerald", "rose", "slate"]);
    expect([...SURFACES]).toEqual(["glass", "solid", "minimal"]);
  });

  it("keeps the old config values working", () => {
    // Existing installs say "orange"/"purple"; nobody should have to migrate.
    expect(resolveAccent("orange")).toBe("amber");
    expect(resolveAccent("purple")).toBe("violet");
  });

  it("passes through the new names", () => {
    expect(resolveAccent("cyan")).toBe("cyan");
    expect(resolveSurface("solid")).toBe("solid");
  });

  it("falls back rather than leaving the app untokenised", () => {
    expect(resolveAccent("chartreuse")).toBe("amber");
    expect(resolveAccent(undefined)).toBe("amber");
    expect(resolveSurface("frosted")).toBe("glass");
    expect(resolveSurface(undefined)).toBe("glass");
  });
});
```

- [ ] **Step 2: Run and watch it fail**

Run: `npm test` — cannot resolve `./appearance`.

- [ ] **Step 3: Implement the resolver**

Create `src/lib/appearance.ts`:

```ts
export const ACCENTS = ["amber", "violet", "cyan", "emerald", "rose", "slate"] as const;
export type Accent = (typeof ACCENTS)[number];

export const SURFACES = ["glass", "solid", "minimal"] as const;
export type Surface = (typeof SURFACES)[number];

/** What the first two accents were called before there were six of them. */
const LEGACY: Record<string, Accent> = { orange: "amber", purple: "violet" };

export function resolveAccent(name: string | undefined): Accent {
  const key = name ?? "";
  if (key in LEGACY) return LEGACY[key];
  return (ACCENTS as readonly string[]).includes(key) ? (key as Accent) : "amber";
}

export function resolveSurface(name: string | undefined): Surface {
  const key = name ?? "";
  return (SURFACES as readonly string[]).includes(key) ? (key as Surface) : "glass";
}

/** Human labels for the settings UI, so the picker and the tokens cannot drift. */
export const ACCENT_LABELS: Record<Accent, string> = {
  amber: "Amber",
  violet: "Violet",
  cyan: "Cyan",
  emerald: "Emerald",
  rose: "Rose",
  slate: "Slate",
};

export const SURFACE_LABELS: Record<Surface, string> = {
  glass: "Glass",
  solid: "Solid",
  minimal: "Minimal",
};
```

- [ ] **Step 4: Run and watch it pass**

Run: `npm test` — four new tests green.

- [ ] **Step 5: Add the tokens**

Rewrite `src/theme.css`, keeping the existing header comment and the `--popover` reasoning. The accent blocks:

```css
:root,
:root[data-accent="amber"] {
  --accent: #f59e0b;
  --accent-strong: #d97706;
  --accent-soft: rgb(245 158 11 / 0.15);
  --accent-glow: rgb(245 158 11 / 0.35);
}

:root[data-accent="violet"] {
  --accent: #8b5cf6;
  --accent-strong: #7c3aed;
  --accent-soft: rgb(139 92 246 / 0.15);
  --accent-glow: rgb(139 92 246 / 0.35);
}

:root[data-accent="cyan"] {
  --accent: #22d3ee;
  --accent-strong: #0891b2;
  --accent-soft: rgb(34 211 238 / 0.15);
  --accent-glow: rgb(34 211 238 / 0.35);
}

:root[data-accent="emerald"] {
  --accent: #34d399;
  --accent-strong: #059669;
  --accent-soft: rgb(52 211 153 / 0.15);
  --accent-glow: rgb(52 211 153 / 0.35);
}

:root[data-accent="rose"] {
  --accent: #fb7185;
  --accent-strong: #e11d48;
  --accent-soft: rgb(251 113 133 / 0.15);
  --accent-glow: rgb(251 113 133 / 0.35);
}

:root[data-accent="slate"] {
  --accent: #94a3b8;
  --accent-strong: #64748b;
  --accent-soft: rgb(148 163 184 / 0.15);
  --accent-glow: rgb(148 163 184 / 0.35);
}
```

And the surface tokens, which `Card` will consume:

```css
/* How a panel is drawn. `Card` reads these rather than hardcoding its recipe,
   so the treatment is one setting rather than an edit in every component.
   `--popover` stays opaque independently: a menu floating above a panel has to
   stay readable whatever the panel underneath is doing. */
:root,
:root[data-surface="glass"] {
  --panel-bg: rgb(255 255 255 / 0.05);
  --panel-border: rgb(255 255 255 / 0.10);
  --panel-blur: 24px;
}

:root[data-surface="solid"] {
  --panel-bg: #121216;
  --panel-border: rgb(255 255 255 / 0.12);
  --panel-blur: 0px;
}

:root[data-surface="minimal"] {
  --panel-bg: transparent;
  --panel-border: rgb(255 255 255 / 0.08);
  --panel-blur: 0px;
}
```

- [ ] **Step 6: Make `Card` read the tokens**

`Card` currently hardcodes `border border-white/10 bg-white/5 backdrop-blur-xl`. Replace those three with the tokens, keeping everything else — the rounding, padding, `data-flux-surface` and the `className` passthrough — exactly as it is:

```tsx
      className={`rounded-2xl border p-4 ${className}`}
      style={{
        background: "var(--panel-bg)",
        borderColor: "var(--panel-border)",
        backdropFilter: "blur(var(--panel-blur))",
      }}
```

Keep `data-flux-surface` on it: that attribute is the click-away contract and has nothing to do with the visual surface setting, despite the name collision. Add a comment saying so, because the two meanings of "surface" in one file will otherwise trip someone.

- [ ] **Step 7: Verify**

`npm run build` and `npm test` clean. In a dev run, temporarily set `document.documentElement.dataset.surface = "solid"` from the devtools console and confirm panels go opaque; then `"minimal"`. Report what you saw.

- [ ] **Step 8: Commit**

```
git add -A
git commit -m "feat: add accent and surface token sets"
```

### Task 4: Config fields and application

**Files:**
- Modify: `src-tauri/src/config.rs`
- Modify: `src/lib/commands.ts`
- Modify: `src/App.tsx`

- [ ] **Step 1: Write the failing Rust test**

In `src-tauri/src/config.rs`, extend the defaults test and the round-trip fixture:

```rust
        assert_eq!(cfg.surface, "glass");
        assert_eq!(cfg.motion, "subtle");
```

in `load_missing_path_returns_defaults`, and add `surface: "solid".into(), motion: "cinematic".into(),` to `fixture()` with matching assertions in the round-trip test.

- [ ] **Step 2: Run and watch it fail**

Run in `src-tauri`: `cargo test config`
Expected: compile error — no field `surface` on `FluxConfig`.

- [ ] **Step 3: Add the fields**

```rust
    /// How panels are drawn: "glass" | "solid" | "minimal". Unknown values
    /// resolve to glass in the frontend rather than rendering untokenised.
    pub surface: String,
    /// Animation preset: "instant" | "subtle" | "smooth" | "cinematic".
    /// Defaults to subtle, which is exactly the behaviour before presets
    /// existed — an existing install moves identically until it is changed.
    pub motion: String,
```

and in `Default`: `surface: "glass".into(), motion: "subtle".into(),`.

- [ ] **Step 4: Run and watch it pass**

Run: `cargo test` — all green. `cargo clippy --all-targets -- -D warnings` clean.

- [ ] **Step 5: Wire the frontend**

Add `surface: string;` and `motion: string;` to the `FluxConfig` interface in `src/lib/commands.ts`.

In `App.tsx`, where `data-accent` is already written to `document.documentElement`, write the resolved values for both axes and feed the motion name to the provider:

```tsx
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.accent = resolveAccent(config?.accent);
    root.dataset.surface = resolveSurface(config?.surface);
  }, [config?.accent, config?.surface]);
```

Resolving here rather than writing the raw config value means a hand-edited nonsense value still paints.

- [ ] **Step 6: Verify**

`cargo test`, `npm run build`, `npm test` clean. Dev run: hand-edit a COPY of the config in a temp dir if you want, but do NOT edit the user's live config — instead flip `data-surface` and `data-accent` from the console as in Task 3 to confirm the effects, and confirm the app still starts with the user's real config untouched.

- [ ] **Step 7: Commit**

```
git add -A
git commit -m "feat: persist surface and motion settings"
```

### Task 5: The Appearance settings section with live preview

**Files:**
- Create: `src/components/settings/Appearance.tsx`
- Create: `src/components/settings/MotionPreview.tsx`
- Modify: `src/components/settings/General.tsx`, `src/views/Settings.tsx`

- [ ] **Step 1: Build the preview**

`src/components/settings/MotionPreview.tsx` — a miniature that replays its entrance whenever the motion preset changes:

```tsx
import { useEffect } from "react";
import { motion, useAnimationControls } from "framer-motion";

import { useMotion } from "../../lib/MotionProvider";

/**
 * A small stand-in for the overlay that animates under the current settings.
 *
 * It exists because "cinematic" is not a word anyone can evaluate from a radio
 * button, and because changing motion otherwise means dismissing Settings to
 * see what you picked. Replays on every preset change — `replay` is the preset
 * name, so choosing one is what triggers the demonstration.
 *
 * ponytail: a fixed miniature rather than a live mirror of the real overlay.
 * A true mirror would mean rendering the whole tree twice; this shows the three
 * things that actually differ between presets — fade, travel and hover.
 */
export function MotionPreview({ replay }: { replay: string }) {
  const { shell, section, hoverLift, hoverTransition } = useMotion();
  const controls = useAnimationControls();

  useEffect(() => {
    controls.set("hidden");
    void controls.start("show");
  }, [replay, controls]);

  return (
    <motion.div
      variants={shell}
      initial="hidden"
      animate={controls}
      aria-hidden="true"
      className="flex flex-col gap-2 rounded-xl border p-3"
      style={{ background: "var(--panel-bg)", borderColor: "var(--panel-border)" }}
    >
      <motion.div variants={section} className="h-6 rounded-md bg-white/10" />
      <motion.div variants={section} className="flex gap-2">
        {[0, 1, 2, 3].map((i) => (
          <motion.div
            key={i}
            whileHover={hoverLift}
            transition={hoverTransition}
            className="h-10 flex-1 rounded-md"
            style={{ background: i === 0 ? "var(--accent-soft)" : "rgb(255 255 255 / 0.06)" }}
          />
        ))}
      </motion.div>
      <motion.div variants={section} className="h-3 w-2/3 rounded bg-white/[0.07]" />
    </motion.div>
  );
}

export default MotionPreview;
```

- [ ] **Step 2: Build the Appearance section**

`src/components/settings/Appearance.tsx` holds accent swatches, surface options, the motion picker and the dim slider, with the preview beside them. Follow `General.tsx`'s existing markup conventions exactly — `Card` per group, `aria-pressed` toggle buttons like the existing accent picker and the workspace icon picker, focus rings (`focus-visible:ring-2 focus-visible:ring-[var(--accent)]` + `outline-none`) and an `aria-label` on every control.

Accent swatches are round buttons filled with that accent's colour, so the choice is visible rather than named — but each keeps an `aria-label` from `ACCENT_LABELS`, because colour alone is not a name. Surface and motion are labelled option buttons with a one-line description each: for motion, "No animation" / "Quick and quiet" / "Fuller movement" / "The full show".

The dim slider moves here from General (it is appearance, not general), keeping its existing range and step.

- [ ] **Step 3: Wire it into Settings**

Add "Appearance" to `Settings.tsx`'s left nav between General and Pins, rendering `<Appearance config={config} update={update} />`. Remove the accent picker and dim slider from `General.tsx`, leaving it Shortcuts and Startup.

- [ ] **Step 4: Verify**

`npm run build` and `npm test` clean. Then a dev run — this is the task whose whole point is visual, so verify it by looking:
1. Every one of the six accents changes the overlay's accent live.
2. Each of the three surfaces visibly changes panel treatment.
3. Each motion preset changes the preview's animation, and `instant` genuinely has no movement.
4. Closing Settings and reopening the overlay shows the chosen motion in the real entrance.
5. All four settings survive an app restart.
Capture before/after screenshots for at least one accent change and one surface change. **Restore the user's settings to amber/glass/subtle/0.85 when finished** and diff the config against your backup.

- [ ] **Step 5: Commit**

```
git add -A
git commit -m "feat: add the Appearance settings section"
```

### Task 6: Onboarding gets the choice

**Files:**
- Modify: `src/components/onboarding/steps.tsx`, `src/views/Onboarding.tsx`

- [ ] **Step 1: Add a style step**

The wizard currently sets hotkey, pins and a workspace. Insert an **Appearance** step after Welcome: the six accent swatches and the four motion presets, with the same `MotionPreview` beside them, so the first thing a new user does is make it theirs. Surface stays out of the wizard — three treatments is one decision too many at first run, and it is a click away in Settings.

The step follows the wizard's existing contract exactly: it holds its choice in `Onboarding`'s state and writes **nothing** until Finish, which already commits everything in one `update`. Add `accent` and `motion` to that single write.

Update `STEPS` to five entries with its `{ title, next }` records, and confirm the progress line and dots follow automatically.

- [ ] **Step 2: Verify**

`npm run build` and `npm test` clean. Then back up the user's config, set `onboarded` false in it, run the wizard end to end confirming the appearance step previews live and that the finished config carries the chosen accent and motion — then **restore the backup byte-for-byte** so the user's real setup is untouched.

- [ ] **Step 3: Commit**

```
git add -A
git commit -m "feat: choose accent and motion during onboarding"
```

### Task 7: Documentation

**Files:**
- Modify: `README.md`, `HANDOVER.md`

- [ ] **Step 1: README**

Add the three axes to the feature list and a short "Appearance" subsection under Configuration documenting `accent`, `surface` and `motion` — their allowed values, their defaults, and that an unknown value falls back rather than breaking the UI. Note that reduced motion at the OS level overrides any preset.

- [ ] **Step 2: HANDOVER**

Record: that `motion.ts` is now a builder consumed through `MotionProvider`/`useMotion` and that adding an animated component means calling the hook, never importing a constant; that `Card` reads `--panel-*` tokens so panel treatment is one setting rather than an edit per component; that `data-flux-surface` (click-away) and `data-surface` (visual treatment) are unrelated despite the name; and that the entrance budget is enforced by a test rather than by review.

- [ ] **Step 3: Full test pass and commit**

Run and paste all four: `cargo test`, `cargo clippy --all-targets -- -D warnings`, `npm test`, `npm run build`.

```
git add -A
git commit -m "docs: document the design system"
```

---

## Self-review notes

- **Spec coverage.** Motion builder + presets + budget → Task 1. Provider, hook, migration → Task 2. Accent and surface tokens, `Card` reading them → Task 3. Config fields and application → Task 4. Appearance section and live preview → Task 5. Onboarding → Task 6 (spec implies first-run choice; added explicitly). Docs → Task 7. The design-review-and-fix rounds are deliberately NOT tasks here — they are run by the controller with parallel agents once this lands, because their findings cannot be written in advance.
- **Type consistency.** `MotionName`/`MOTION_PRESETS`/`buildMotion`/`resolveMotion` (Task 1) are what `MotionProvider` consumes (Task 2) and what the tests assert. `MotionVocabulary`'s keys — `shell`, `section`, `hoverLift`, `tapPress`, `hoverTransition`, `layoutTransition`, `dropdown`, `scaleIn` — are exactly the names destructured in Task 2's migration list and used by Task 5's preview. `resolveAccent`/`resolveSurface`/`ACCENTS`/`SURFACES`/`ACCENT_LABELS`/`SURFACE_LABELS` (Task 3) are used in Tasks 4, 5 and 6. Config fields `surface` and `motion` are strings in Rust (Task 4) and in the TS interface, resolved at the edge rather than typed as unions, so a hand-edited file cannot fail to deserialise.
- **Ordering.** Task 1 must precede Task 2 (which imports the builder). Task 3's resolvers are used by Task 4. Tasks 5 and 6 both need 1-4. Task 2 leaves the build red between Steps 1 and 3 by design — it is the one place in this plan where a task must be finished before the tree compiles.
- **Known risk.** Task 2 touches eleven files mechanically; the compiler is the safety net, and Step 4 requires a clean `npm run build` before the task may be called done.
