import { contrastRatio, over, parseColor, type Rgba } from "../../lib/a11y/contrast";

/** A colour the board reports, a frame computes or the state holds, or null
 *  when `parseColor` cannot read it (`color-mix(…)`, a keyword). The alpha of
 *  `#rrggbbaa` is dropped. */
export function readColor(value: string | null | undefined): Rgba | null {
  if (!value) return null;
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
