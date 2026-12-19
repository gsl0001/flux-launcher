import { colorAlpha } from "../lib/themeCheck";
import { COLOR_TOKENS, FONT_SLOTS, type ColorToken, type FontSlot } from "./state";

/**
 * Which shared settings paint an element: the colour tokens its computed
 * colours resolve to, the font slot its face comes from, and the corner
 * radius when the radius token sets it. The frame reads the element and its
 * theme root (`readPainted`, `resolveTokens`); the matching itself is pure.
 */

/** What an element looks like, read from its computed style. */
export interface Painted {
  /** Computed `color`, `background-color` and `border-top-color`. */
  color: string;
  background: string;
  border: string;
  /** The first non-transparent background at or above the element, or null. */
  backdrop: string | null;
  /** The first family of the computed `font-family`, unquoted. */
  font: string;
  /** Computed `font-size`, in px. */
  size: number;
  weight: number;
  /** The largest computed corner radius, in px. */
  radius: number;
  /** Computed `opacity`, 0–1. */
  opacity: number;
}

export type SharedRow = { kind: "color"; token: ColorToken } | { kind: "font"; slot: FontSlot } | { kind: "radius" };

/** The theme root's tokens as computed values: colours as `getComputedStyle`
 *  reports a colour, fonts as their first family, the radius in px.
 *  Undeclared tokens are absent. */
export interface Resolved {
  colors: Partial<Record<ColorToken, string>>;
  fonts: Partial<Record<FontSlot, string>>;
  radius?: number;
}

/** The custom properties the Type controls write (`FONT_VAR` in `themeFile.ts`). */
export const FONT_TOKENS: Record<FontSlot, string> = { text: "--w-font", num: "--w-font-num", label: "--w-font-label" };
/** The custom property the radius control writes (`generateCss` in `themeFile.ts`). */
export const RADIUS_TOKEN = "--w-radius";

export function firstFamily(list: string): string {
  const m = /^\s*(?:"([^"]*)"|'([^']*)'|([^,]*))/.exec(list);
  return (m?.[1] ?? m?.[2] ?? m?.[3] ?? "").trim();
}

export function matchShared(p: Painted, r: Resolved): SharedRow[] {
  const rows: SharedRow[] = [];
  const seen = new Set<ColorToken>();
  for (const value of [p.color, p.background, p.border]) {
    if (!value || colorAlpha(value) === 0) continue;
    for (const t of COLOR_TOKENS)
      if (!seen.has(t) && r.colors[t] === value) {
        seen.add(t);
        rows.push({ kind: "color", token: t });
      }
  }
  const family = p.font.toLowerCase();
  if (family) for (const slot of FONT_SLOTS) if (r.fonts[slot]?.toLowerCase() === family) rows.push({ kind: "font", slot });
  if (p.radius > 0 && r.radius !== undefined && Math.abs(p.radius - r.radius) <= 0.5) rows.push({ kind: "radius" });
  return rows;
}

export function readPainted(el: Element): Painted {
  const view = el.ownerDocument.defaultView ?? window;
  const cs = view.getComputedStyle(el);
  const corners = [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius].map(
    (v) => parseFloat(v) || 0,
  );
  let backdrop: string | null = null;
  for (let n: Element | null = el; n && backdrop === null; n = n.parentElement) {
    const bg = view.getComputedStyle(n).backgroundColor;
    if (bg && colorAlpha(bg) > 0) backdrop = bg;
  }
  const opacity = parseFloat(cs.opacity);
  return {
    color: cs.color,
    background: cs.backgroundColor,
    border: cs.borderTopColor,
    backdrop,
    font: firstFamily(cs.fontFamily),
    size: parseFloat(cs.fontSize) || 16,
    weight: parseInt(cs.fontWeight, 10) || 400,
    radius: Math.max(...corners),
    opacity: Number.isFinite(opacity) ? opacity : 1,
  };
}

/**
 * Each colour token as a computed colour, by painting a hidden probe inside
 * `root` with it. The probe's colour is inline and `!important`, which no
 * theme rule outranks. A token the root does not declare is skipped: `var()` of
 * it would fall back to the inherited colour and match by accident.
 */
export function resolveTokens(root: Element): Resolved {
  const view = root.ownerDocument.defaultView ?? window;
  const declared = view.getComputedStyle(root);
  const out: Resolved = { colors: {}, fonts: {} };
  const probe = root.ownerDocument.createElement("span");
  probe.style.setProperty("display", "none", "important");
  root.appendChild(probe);
  try {
    for (const t of COLOR_TOKENS) {
      if (declared.getPropertyValue(t).trim() === "") continue;
      probe.style.setProperty("color", `var(${t})`, "important");
      out.colors[t] = view.getComputedStyle(probe).color;
    }
    if (declared.getPropertyValue(RADIUS_TOKEN).trim() !== "") {
      probe.style.setProperty("border-top-left-radius", `var(${RADIUS_TOKEN})`, "important");
      const px = parseFloat(view.getComputedStyle(probe).borderTopLeftRadius);
      if (Number.isFinite(px)) out.radius = px;
    }
  } finally {
    probe.remove();
  }
  for (const slot of FONT_SLOTS) {
    const value = declared.getPropertyValue(FONT_TOKENS[slot]).trim();
    if (value) out.fonts[slot] = firstFamily(value);
  }
  return out;
}
