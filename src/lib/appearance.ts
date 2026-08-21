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
