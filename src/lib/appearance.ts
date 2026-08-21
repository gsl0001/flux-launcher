import { MOTION_NAMES, MOTION_PRESETS, resolveMotion, type MotionName } from "./motion";

export const ACCENTS = ["amber", "violet", "cyan", "emerald", "rose", "slate"] as const;
export type Accent = (typeof ACCENTS)[number];

export const SURFACES = ["glass", "solid", "minimal"] as const;
export type Surface = (typeof SURFACES)[number];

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

/**
 * Mirrors the `--accent` value each `data-accent` block sets in `theme.css`.
 *
 * A swatch has to paint its own colour, not the current one, so it cannot use
 * the token — the token only ever holds the accent in force.
 */
export const ACCENT_SWATCHES: Record<Accent, string> = {
  amber: "#f59e0b",
  violet: "#8b5cf6",
  cyan: "#22d3ee",
  emerald: "#34d399",
  rose: "#fb7185",
  slate: "#94a3b8",
};

export const SURFACE_HINTS: Record<Surface, string> = {
  glass: "Blurred and translucent",
  solid: "Opaque, no blur",
  minimal: "Outline only, no fill",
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
