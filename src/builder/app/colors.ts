import { contrastRatio, over, parseColor, type Rgba } from "../../lib/a11y/contrast";

/** `color(srgb r g b / a)`, which is how a browser computes `color-mix(in srgb, …)`. */
const SRGB = /^color\(srgb\s+([\d.e+-]+)\s+([\d.e+-]+)\s+([\d.e+-]+)(?:\s*\/\s*([\d.e+-]+))?\s*\)$/i;

/** A colour the board reports, a frame computes or the state holds, or null
 *  when it cannot be read (`color-mix(…)` itself, a keyword, another colour
 *  space). The alpha of `#rrggbbaa` is dropped. */
export function readColor(value: string | null | undefined): Rgba | null {
  if (!value) return null;
  const srgb = SRGB.exec(value.trim());
  if (srgb) {
    const [r, g, b, a] = srgb.slice(1).map((n) => (n === undefined ? 1 : Number(n)));
    if (![r, g, b, a].every(Number.isFinite)) return null;
    const channel = (n: number) => Math.min(255, Math.max(0, n * 255));
    return { r: channel(r), g: channel(g), b: channel(b), a: Math.min(1, Math.max(0, a)) };
  }
  const eight = /^(#[0-9a-f]{6})[0-9a-f]{2}$/i.exec(value.trim());
  try {
    return parseColor(eight ? eight[1] : value);
  } catch {
    return null;
  }
}

/** `<input type="color">` takes `#rrggbb` only. */
export function toHex(value: string | null | undefined): string {
  const c = readColor(value);
  if (!c) return "#000000";
  return `#${[c.r, c.g, c.b].map((n) => Math.round(n).toString(16).padStart(2, "0")).join("")}`;
}

/** 0–1; 1 when the value has no alpha or cannot be read. */
export function alphaOf(value: string | null | undefined): number {
  if (!value) return 1;
  const eight = /^#[0-9a-f]{6}([0-9a-f]{2})$/i.exec(value.trim());
  if (eight) return parseInt(eight[1], 16) / 255;
  return readColor(value)?.a ?? 1;
}

/** `#rrggbb` at 100 %, `#rrggbbaa` below it. */
export function withAlpha(hex: string, percent: number): string {
  if (percent >= 100) return hex;
  return `${hex}${Math.round((percent * 255) / 100).toString(16).padStart(2, "0")}`;
}

/** A see-through `fill` as it shows over `behind`, as `rgb(…)`; the fill
 *  unchanged when it is opaque or either colour cannot be read. */
export function shownOver(fill: string, behind: string | null | undefined): string {
  const f = readColor(fill);
  const b = readColor(behind);
  const a = alphaOf(fill);
  if (!f || !b || a >= 1) return fill;
  const c = over({ ...f, a }, b);
  return `rgb(${c.r}, ${c.g}, ${c.b})`;
}

const floor2 = (n: number) => Math.floor(n * 100) / 100;

/** "Contrast 2.1:1 against <against> — below 4.5:1", or null when the pair
 *  clears the bar or either colour cannot be read. */
export function contrastNote(fg: string | null | undefined, bg: string | null | undefined, bar: number, against: string): string | null {
  const f = readColor(fg);
  const b = readColor(bg);
  if (!f || !b) return null;
  const ratio = contrastRatio(over(f, b), b);
  return ratio < bar ? `Contrast ${floor2(ratio)}:1 against ${against} — below ${bar}:1` : null;
}
