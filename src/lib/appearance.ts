import { MOTION_NAMES, MOTION_PRESETS, resolveMotion, type MotionName } from "./motion";

export const ACCENTS = ["flux", "amber", "violet", "cyan", "emerald", "rose", "slate"] as const;
export type Accent = (typeof ACCENTS)[number];

export const SURFACES = ["noir", "glass", "solid", "minimal", "liquid"] as const;
export type Surface = (typeof SURFACES)[number];

/**
 * ST-14 / AX-6's two modes.
 *
 * `auto` follows Windows, which the stylesheet does on its own through
 * `@media (forced-colors: active)` — no JavaScript is involved and no repaint
 * has to be scheduled, which is what makes AX-6's "repaints within one showing"
 * true by construction. `always` applies the same token set through a root
 * attribute, for a user who wants the treatment without turning the whole OS
 * over to it.
 *
 * Anything else on disk resolves to `auto`, the rule accent, surface and motion
 * already follow: an unknown value loses the setting, not the file.
 */
export const HIGH_CONTRAST_MODES = ["auto", "always"] as const;
export type HighContrast = (typeof HIGH_CONTRAST_MODES)[number];

export const HIGH_CONTRAST_LABELS: Record<HighContrast, string> = {
  auto: "Follow Windows",
  always: "Always on",
};

export const HIGH_CONTRAST_HINTS: Record<HighContrast, string> = {
  auto: "On whenever Windows high contrast is",
  always: "System colours, no glass, 2px borders",
};

export function resolveHighContrast(name: string | undefined): HighContrast {
  return HIGH_CONTRAST_MODES.find((id) => id === name) ?? "auto";
}

/**
 * Writes — or removes — the root attribute `theme.css` selects `always` on.
 *
 * A function rather than four lines inside App's effect so that "the attribute
 * is set" is a thing a test can assert without standing up the whole app. Only
 * `always` writes anything: `auto` is the stylesheet's own
 * `@media (forced-colors: active)`, and an attribute for it would be a second
 * mechanism that could disagree with the first.
 */
export function applyHighContrast(root: HTMLElement, name: string | undefined): void {
  // `undefined` is "no config yet", not "auto": the attribute `preboot.js`
  // painted from the stored value, and that value, both outlive the load.
  if (name === undefined) return;
  const always = resolveHighContrast(name) === "always";
  if (always) {
    root.dataset.highContrast = "always";
  } else {
    delete root.dataset.highContrast;
  }
  // AX-6: the config only arrives after `get_config` resolves, which is a
  // frame or two after the window is on screen — long enough for a user who
  // asked for system colours to be shown glass first. `preboot.js` reads this
  // back and writes the attribute before the first paint. Per-origin, and it
  // holds one of two words about a display preference.
  try {
    if (always) window.localStorage.setItem(HIGH_CONTRAST_KEY, "always");
    else window.localStorage.removeItem(HIGH_CONTRAST_KEY);
  } catch {
    // A window with no storage still paints; it just pays the flash.
  }
}

/**
 * Where `applyHighContrast` leaves the last value for `preboot.js` to find.
 *
 * Both sides have to agree on it, and `preboot.js` is a classic script that
 * cannot import — so the string is repeated there, and this test-visible
 * constant is what keeps the two honest.
 */
export const HIGH_CONTRAST_KEY = "flux.high-contrast";

/**
 * How much of itself the overlay shows while you use it.
 *
 * `workbench` is the shipped composition — search with the pinned grid, the
 * open windows and the recent list around it. `sheet` is the other end of the
 * same idea: one column, results in place of everything else, the rest behind a
 * keystroke. They are two answers to one question, so they are one setting
 * rather than a pile of per-panel switches.
 */
export const LAYOUTS = ["workbench", "sheet"] as const;
export type Layout = (typeof LAYOUTS)[number];

/**
 * What the first two accents were called before there were six of them.
 *
 * A Map rather than an object literal because the lookup key comes from a file
 * a user can hand-edit: an object would answer "toString" or "constructor" out
 * of its prototype, and that answer is not an accent.
 */
const LEGACY = new Map<string, Accent>([
  ["orange", "amber"],
  ["purple", "violet"],
]);

export function resolveAccent(name: string | undefined): Accent {
  const key = name ?? "";
  const legacy = LEGACY.get(key);
  if (legacy) return legacy;
  return (ACCENTS as readonly string[]).includes(key) ? (key as Accent) : "flux";
}

/** Flux and Noir are the fallbacks for accent and surface: Signal noir is what
 *  a new install is written with (DESIGN.md), and every file Flux has ever
 *  written names its own choice, so no existing install changes appearance. */
export function resolveSurface(name: string | undefined): Surface {
  const key = name ?? "";
  return (SURFACES as readonly string[]).includes(key) ? (key as Surface) : "noir";
}

/** Workbench is the fallback: it is what every existing install already has. */
export function resolveLayout(name: string | undefined): Layout {
  const key = name ?? "";
  return (LAYOUTS as readonly string[]).includes(key) ? (key as Layout) : "workbench";
}

/**
 * The dim floor each surface treatment imposes (ST-13, AX-4).
 *
 * Surface and dim are offered as independent axes but they multiply: the dim is
 * the only other thing between the text and the desktop, so the thinnest
 * substrates fail AA at the bottom of the dim range. Rather than removing
 * either control, the surface raises the floor of the other one.
 *
 * `glass` at **0.60** is AX-4's one known failure — tertiary text on glass at
 * dim 0.5 over a pure white wallpaper, measured at 3.08:1 — resolved here
 * rather than by lifting `--text-tertiary`, which would have to out-shine
 * `--text-secondary` to work.
 *
 * `minimal` is **0.80** rather than the 0.75 it shipped with, and the matrix
 * (`lib/a11y/contrastMatrix.ts`) is why: at 0.75 over a pure white wallpaper
 * the same tertiary tier measures 4.33:1, the same failure one surface along.
 * 0.80 measures 4.72:1. The floor moves rather than the tier, for ST-13's
 * reason — a tertiary bright enough to fix this would have to out-shine
 * secondary — and the two floors now have one derivation instead of two.
 */
export const SURFACE_DIM_FLOOR: Record<Surface, number> = {
  // Opaque like solid, so the same floor.
  noir: 0.5,
  glass: 0.6,
  solid: 0.5,
  minimal: 0.8,
  // Clear glass over the wallpaper the overlay paints: its fill is thin, so
  // the dim carries the legibility, as it does for minimal (same 0.80 floor).
  liquid: 0.8,
};

/**
 * The dim actually painted, given what is stored and which surface is on.
 *
 * Clamped **on read**, exactly the way accent, surface, layout and motion
 * resolve on read rather than validate on write (ST-13). A config holding
 * `{"opacity": 0.4, "surface": "glass"}` therefore renders at 0.60 without the
 * file being rewritten: a user who switches back to `solid` gets their 0.5
 * back, which a write-side clamp would have thrown away.
 */
export function resolveOpacity(opacity: number | undefined, surface: string | undefined): number {
  const floor = SURFACE_DIM_FLOOR[resolveSurface(surface)];
  const value = typeof opacity === "number" && Number.isFinite(opacity) ? opacity : 1;
  return Math.min(Math.max(value, floor), 1);
}

/** Human labels for the settings UI, so the picker and the tokens cannot drift. */
export const ACCENT_LABELS: Record<Accent, string> = {
  flux: "Flux",
  amber: "Amber",
  violet: "Violet",
  cyan: "Cyan",
  emerald: "Emerald",
  rose: "Rose",
  slate: "Slate",
};

export const SURFACE_LABELS: Record<Surface, string> = {
  noir: "Noir",
  glass: "Glass",
  solid: "Solid",
  minimal: "Minimal",
  liquid: "Liquid",
};

/**
 * Mirrors the `--accent` value each `data-accent` block sets in `theme.css`.
 *
 * A swatch has to paint its own colour, not the current one, so it cannot use
 * the token — the token only ever holds the accent in force.
 */
export const ACCENT_SWATCHES: Record<Accent, string> = {
  flux: "#ff2e88",
  amber: "#f59e0b",
  violet: "#8b5cf6",
  cyan: "#22d3ee",
  emerald: "#34d399",
  rose: "#fb7185",
  slate: "#94a3b8",
};

export const LAYOUT_LABELS: Record<Layout, string> = {
  workbench: "Workbench",
  sheet: "Command sheet",
};

export const LAYOUT_HINTS: Record<Layout, string> = {
  workbench: "Search, pins, windows and recents together",
  sheet: "One column: search and its results, nothing else",
};

export const SURFACE_HINTS: Record<Surface, string> = {
  noir: "Opaque, square, wired edge",
  glass: "Blurred and translucent",
  solid: "Opaque, no blur",
  minimal: "Outline only, no fill",
  liquid: "Soft wallpaper, translucent panels, and lit edges",
};

/** Motion labels live here beside the other two axes so the pickers — Settings'
 *  and the wizard's — read one list rather than each keeping a copy. */
export const MOTION_LABELS: Record<MotionName, string> = {
  instant: "Instant",
  subtle: "Subtle",
  smooth: "Smooth",
  cinematic: "Cinematic",
};

export const MOTION_HINTS: Record<MotionName, string> = {
  instant: "No animation",
  subtle: "Quick and quiet",
  smooth: "Fuller movement",
  cinematic: "The full show",
};

/**
 * The preset name behind a config value, for a picker that has to light one
 * option. By identity through `resolveMotion`, so the fallback lives in exactly
 * one place rather than being spelled again at each call site.
 */
export function resolveMotionName(name: string | undefined): MotionName {
  const preset = resolveMotion(name);
  return MOTION_NAMES.find((id) => MOTION_PRESETS[id] === preset) ?? "subtle";
}
