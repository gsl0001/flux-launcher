import { BARS } from "../../lib/a11y/contrast";
import { COLOR_TOKENS, type BuilderState, type ColorToken } from "../state";
import { contrastNote, toHex } from "./colors";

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

export function Palette({
  colors,
  reported,
  onChange,
  tokens = COLOR_TOKENS,
  suffix = "",
  idPrefix = "fb-color",
  showToken = false,
}: {
  colors: BuilderState["colors"];
  /** What the card board says the base paints, for colours not set here. */
  reported: Record<ColorToken, string> | null;
  onChange: (next: BuilderState["colors"]) => void;
  /** Which tokens to list: all of them on the Theme tab, the matching ones for a picked part. */
  tokens?: readonly ColorToken[];
  /** Added to each label, so "Text" reads "Text colour" in a part's shared settings. */
  suffix?: string;
  idPrefix?: string;
  /** Show each row's custom property name. */
  showToken?: boolean;
}) {
  const effective = (t: ColorToken) => colors[t] ?? reported?.[t];

  return (
    <ul className="fb-palette">
      {tokens.map((t) => {
        const label = `${COLOR_LABELS[t]}${suffix}`;
        const id = `${idPrefix}-${t}`;
        const bar = AGAINST_FILL[t];
        const warn = bar === undefined ? null : contrastNote(effective(t), effective("--w-bg"), bar, COLOR_LABELS["--w-bg"]);
        return (
          <li key={t}>
            <label htmlFor={id}>{label}</label>
            <input
              id={id}
              type="color"
              value={toHex(effective(t))}
              aria-describedby={warn ? `${id}-warn` : undefined}
              onChange={(e) => onChange({ ...colors, [t]: e.target.value })}
            />
            {colors[t] !== undefined ? (
              <button
                type="button"
                className="fb-link"
                aria-label={`Use base for ${label}`}
                onClick={() => {
                  const next = { ...colors };
                  delete next[t];
                  onChange(next);
                }}
              >
                Use base
              </button>
            ) : (
              <span className="fb-help">From base</span>
            )}
            {showToken && <code className="fb-token">{t}</code>}
            {warn && (
              <span id={`${id}-warn`} className="fb-warn">
                {warn}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
