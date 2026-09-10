/**
 * WCAG 2.2 contrast arithmetic, and nothing else (AX-4).
 *
 * Pure: it takes colours and returns numbers, so the matrix in
 * `contrast.fixture.ts` can enumerate every combination the product offers
 * without a DOM, a stylesheet or a rendered frame. The compositing is the
 * reason it exists at all — Flux's text never sits on a flat colour, it sits on
 * a panel drawn over a dim layer drawn over the user's wallpaper, and every
 * contrast figure in the app is a figure about that stack.
 */

export interface Rgba {
  r: number;
  g: number;
  b: number;
  /** 0–1. An opaque colour is `1`, which is what `over` collapses to a no-op. */
  a: number;
}

const clamp255 = (n: number) => Math.min(255, Math.max(0, n));

/**
 * `#rgb`, `#rrggbb`, `rgb(r g b)` and `rgb(r g b / a)` — the four shapes
 * `theme.css` actually writes. Anything else throws rather than resolving to
 * black, because a token that silently measured as black would report a
 * contrast figure the product never has.
 */
export function parseColor(input: string): Rgba {
  const text = input.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text);
  if (hex) {
    const digits = hex[1];
    const wide =
      digits.length === 3
        ? digits
            .split("")
            .map((d) => d + d)
            .join("")
        : digits;
    return {
      r: parseInt(wide.slice(0, 2), 16),
      g: parseInt(wide.slice(2, 4), 16),
      b: parseInt(wide.slice(4, 6), 16),
      a: 1,
    };
  }
  const fn = /^rgba?\(([^)]+)\)$/i.exec(text);
  if (fn) {
    const [channels, alpha] = fn[1].split("/");
    const parts = channels.trim().split(/[\s,]+/).filter(Boolean);
    if (parts.length < 3) throw new Error(`not a colour: ${input}`);
    const [r, g, b] = parts.map(Number);
    // `rgba(r, g, b, a)` puts the alpha in the fourth slot; `rgb(r g b / a)`
    // puts it after the slash. Both are in `theme.css`.
    const raw = alpha !== undefined ? Number(alpha) : parts[3] !== undefined ? Number(parts[3]) : 1;
    if ([r, g, b, raw].some((n) => !Number.isFinite(n))) throw new Error(`not a colour: ${input}`);
    return { r: clamp255(r), g: clamp255(g), b: clamp255(b), a: Math.min(1, Math.max(0, raw)) };
  }
  throw new Error(`not a colour: ${input}`);
}

/** `fg` painted over `bg`, in the sRGB space a browser composites in. */
export function over(fg: Rgba, bg: Rgba): Rgba {
  if (fg.a >= 1) return { ...fg, a: 1 };
  return {
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
    // The stack always ends on an opaque wallpaper, so the result is opaque.
    a: 1,
  };
}

/** Bottom-to-top: `stack([wallpaper, dim, panel])` is what the eye receives. */
export function composite(layers: Rgba[]): Rgba {
  return layers.reduce((below, layer) => over(layer, below));
}

const channel = (value: number) => {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};

/** WCAG 2.x relative luminance. Alpha is ignored: composite first. */
export function relativeLuminance({ r, g, b }: Rgba): number {
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(a: Rgba, b: Rgba): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const [light, dark] = la >= lb ? [la, lb] : [lb, la];
  return (light + 0.05) / (dark + 0.05);
}

/** Two digits, the way the matrix and every note about it quote a figure. */
export const round2 = (n: number) => Math.round(n * 100) / 100;

/** The bars AX-4 measures against: 4.5 for body text, 3 for large text and for
 *  any non-text indicator that has to be distinguishable (WCAG 1.4.11). */
export const BARS = { text: 4.5, large: 3, nonText: 3 } as const;
