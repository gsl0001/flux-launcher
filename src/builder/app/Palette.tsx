import { BARS, contrastRatio, over, parseColor, type Rgba } from "../../lib/a11y/contrast";
import { COLOR_TOKENS, type BuilderState, type ColorToken } from "../state";

export const COLOR_LABELS: Record<ColorToken, string> = {
  "--w-bg": "Card fill",
  "--w-text": "Text",
  "--w-text-2": "Secondary text",
  "--w-text-3": "Quiet text",
  "--w-line": "Lines",
  "--w-tile": "Tiles",
  "--w-field": "Fields",
  "--accent": "Accent",
  "--w-live": "OK",
  "--w-warn": "Caution",
  "--w-alert": "Alert",
  "--w-mark": "Marks",
};

/** The bar each foreground token is held to against the card fill. */
const AGAINST_FILL: Partial<Record<ColorToken, number>> = {
  "--w-text": BARS.text,
  "--w-text-2": BARS.text,
  "--w-text-3": BARS.large,
  "--accent": BARS.nonText,
  "--w-mark": BARS.nonText,
};

/** A colour the board reports or the state holds, or null when it is not one
 *  `parseColor` reads (`color-mix(…)`, a keyword). */
function read(value: string | undefined): Rgba | null {
  if (!value) return null;
  const eight = /^(#[0-9a-f]{6})[0-9a-f]{2}$/i.exec(value.trim());
  try {
    return parseColor(eight ? eight[1] : value);
  } catch {
    return null;
  }
}

/** `<input type="color">` takes `#rrggbb` only; alpha is dropped. */
function toHex(value: string | undefined): string {
  const c = read(value);
  if (!c) return "#000000";
  return `#${[c.r, c.g, c.b].map((n) => Math.round(n).toString(16).padStart(2, "0")).join("")}`;
}

const floor2 = (n: number) => Math.floor(n * 100) / 100;

export function Palette({
  colors,
  reported,
  onChange,
}: {
  colors: BuilderState["colors"];
  /** What the card board says the base paints, for colours not set here. */
  reported: Record<ColorToken, string> | null;
  onChange: (next: BuilderState["colors"]) => void;
}) {
  const effective = (t: ColorToken) => colors[t] ?? reported?.[t];

  const warning = (t: ColorToken): string | null => {
    const bar = AGAINST_FILL[t];
    const fg = read(effective(t));
    const bg = read(effective("--w-bg"));
    if (bar === undefined || !fg || !bg) return null;
    const ratio = contrastRatio(over(fg, bg), bg);
    return ratio < bar ? `Contrast ${floor2(ratio)}:1 against ${COLOR_LABELS["--w-bg"]} — below ${bar}:1` : null;
  };

  return (
    <ul className="fb-palette">
      {COLOR_TOKENS.map((t) => {
        const label = COLOR_LABELS[t];
        const warn = warning(t);
        const set = colors[t] !== undefined;
        return (
          <li key={t}>
            <label htmlFor={`fb-color-${t}`}>{label}</label>
            <input
              id={`fb-color-${t}`}
              type="color"
              value={toHex(effective(t))}
              aria-describedby={warn ? `fb-warn-${t}` : undefined}
              onChange={(e) => onChange({ ...colors, [t]: e.target.value })}
            />
            {set ? (
              <button
                type="button"
                className="fb-link"
                aria-label={`Use base for ${label}`}
                onClick={() => {
                  const { [t]: _dropped, ...rest } = colors;
                  onChange(rest);
                }}
              >
                Use base
              </button>
            ) : (
              <span className="fb-help">From base</span>
            )}
            {warn && (
              <span id={`fb-warn-${t}`} className="fb-warn">
                {warn}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
