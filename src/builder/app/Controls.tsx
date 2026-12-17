import type { ReactNode } from "react";

import { WIDGET_CARDS } from "../../lib/themeContract";
import { WIDGET_THEMES, WIDGET_THEME_LABELS } from "../../lib/widgetTheme";
import {
  BACKDROPS, EDGES, FONTS, FONT_SLOTS, RADIUS_MAX, SHAPES,
  type BuilderState, type ColorToken, type FontSlot, type Grid,
} from "../state";
import type { GridKey } from "../grid";
import { GridEditor, gridName } from "./GridEditor";
import { Palette } from "./Palette";

const FONT_LABELS: Record<FontSlot, string> = { text: "Text face", num: "Readout face", label: "Label face" };
const EDGE_LABELS: Record<(typeof EDGES)[number], string> = {
  theme: "From base", none: "None", hairline: "Hairline", double: "Double", glow: "Glow",
};
const BACKDROP_LABELS: Record<(typeof BACKDROPS)[number], string> = {
  theme: "From base", deep: "Deep", soft: "Soft", tint: "Accent tint",
};
const SHAPE_LABELS = { rect: "Rectangle", rounded: "Rounded", circle: "Circle" } as const;

/** What the radius slider starts from when "From base" is turned off. */
const START_RADIUS = 12;

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="fb-field">
      <label htmlFor={id}>{label}</label>
      {children}
    </div>
  );
}

/** The Layouts fieldset's grids, in the order they are listed. */
const GRIDS: readonly GridKey[] = ["workbench", "sheet", ...WIDGET_CARDS];

export function Controls({
  state,
  onChange,
  reported,
}: {
  state: BuilderState;
  onChange: (next: BuilderState) => void;
  /** The card board's resolved tokens, for colours not set here. */
  reported: Record<ColorToken, string> | null;
}) {
  const gridOf = (key: GridKey) =>
    key === "workbench" ? state.workbench : key === "sheet" ? state.sheet : (state.cards[key] ?? null);
  const setGrid = (key: GridKey, grid: Grid | null) => {
    if (key === "workbench") return onChange({ ...state, workbench: grid });
    if (key === "sheet") return onChange({ ...state, sheet: grid });
    const { [key]: _dropped, ...rest } = state.cards;
    onChange({ ...state, cards: grid ? { ...rest, [key]: grid } : rest });
  };

  return (
    <>
      <fieldset className="fb-fieldset">
        <legend>Theme</legend>
        <Field id="fb-name" label="Name">
          <input id="fb-name" type="text" maxLength={80} value={state.name} onChange={(e) => onChange({ ...state, name: e.target.value })} />
        </Field>
        <Field id="fb-hint" label="Hint">
          <input id="fb-hint" type="text" maxLength={120} value={state.hint} onChange={(e) => onChange({ ...state, hint: e.target.value })} />
        </Field>
        <Field id="fb-base" label="Base theme">
          <select id="fb-base" value={state.base} onChange={(e) => onChange({ ...state, base: e.target.value as BuilderState["base"] })}>
            {WIDGET_THEMES.map((t) => (
              <option key={t} value={t}>
                {WIDGET_THEME_LABELS[t]}
              </option>
            ))}
          </select>
        </Field>
      </fieldset>

      <fieldset className="fb-fieldset">
        <legend>Palette</legend>
        <p className="fb-help">Colours you leave on the base follow it. The pickers start from what the base paints.</p>
        <Palette colors={state.colors} reported={reported} onChange={(colors) => onChange({ ...state, colors })} />
      </fieldset>

      <fieldset className="fb-fieldset">
        <legend>Type</legend>
        {FONT_SLOTS.map((slot) => (
          <Field key={slot} id={`fb-font-${slot}`} label={FONT_LABELS[slot]}>
            <select
              id={`fb-font-${slot}`}
              value={state.fonts[slot] ?? ""}
              onChange={(e) => {
                const { [slot]: _dropped, ...rest } = state.fonts;
                onChange({ ...state, fonts: e.target.value ? { ...rest, [slot]: e.target.value } : rest });
              }}
            >
              <option value="">From base</option>
              {FONTS.map((f) => (
                <option key={f} value={f} style={{ fontFamily: `"${f}"` }}>
                  {f.replace(" Variable", "")}
                </option>
              ))}
            </select>
          </Field>
        ))}
      </fieldset>

      <fieldset className="fb-fieldset">
        <legend>Shape</legend>
        <div className="fb-field">
          <label htmlFor="fb-radius">Corner radius</label>
          <div className="fb-inline">
            <input
              id="fb-radius"
              type="range"
              min={0}
              max={RADIUS_MAX}
              step={1}
              disabled={state.radius === null}
              value={state.radius ?? START_RADIUS}
              onChange={(e) => onChange({ ...state, radius: Number(e.target.value) })}
            />
            <span aria-hidden="true" className="fb-value">{state.radius === null ? "—" : `${state.radius} px`}</span>
            <label className="fb-check">
              <input
                type="checkbox"
                aria-label="Corner radius from base"
                checked={state.radius === null}
                onChange={(e) => onChange({ ...state, radius: e.target.checked ? null : START_RADIUS })}
              />
              From base
            </label>
          </div>
        </div>
        <Field id="fb-edge" label="Edge">
          <select id="fb-edge" value={state.edge} onChange={(e) => onChange({ ...state, edge: e.target.value as BuilderState["edge"] })}>
            {EDGES.map((v) => (
              <option key={v} value={v}>
                {EDGE_LABELS[v]}
              </option>
            ))}
          </select>
        </Field>
        <Field id="fb-backdrop" label="Backdrop">
          <select
            id="fb-backdrop"
            value={state.backdrop}
            onChange={(e) => onChange({ ...state, backdrop: e.target.value as BuilderState["backdrop"] })}
          >
            {BACKDROPS.map((v) => (
              <option key={v} value={v}>
                {BACKDROP_LABELS[v]}
              </option>
            ))}
          </select>
        </Field>
      </fieldset>

      <fieldset className="fb-fieldset">
        <legend>Cards</legend>
        <p className="fb-help">The outline each widget card is drawn in.</p>
        {WIDGET_CARDS.map((card) => (
          <Field key={card} id={`fb-shape-${card}`} label={`${card} shape`}>
            <select
              id={`fb-shape-${card}`}
              value={state.shapes[card] ?? ""}
              onChange={(e) => {
                const { [card]: _dropped, ...rest } = state.shapes;
                onChange({ ...state, shapes: e.target.value ? { ...rest, [card]: e.target.value as (typeof SHAPES)[number] } : rest });
              }}
            >
              <option value="">From base</option>
              {SHAPES.map((s) => (
                <option key={s} value={s}>
                  {SHAPE_LABELS[s]}
                </option>
              ))}
            </select>
          </Field>
        ))}
      </fieldset>

      <fieldset className="fb-fieldset">
        <legend>Layouts</legend>
        <p className="fb-help">
          Move the parts of the launcher and of each card around its grid. Each cell is a menu; you can also drag a part
          from the chips onto a cell.
        </p>
        {GRIDS.map((key) => (
          <details key={key} className="fb-details">
            <summary>
              {gridName(key)}
              {gridOf(key) ? " (edited)" : ""}
            </summary>
            <GridEditor gridKey={key} grid={gridOf(key)} onChange={(g) => setGrid(key, g)} />
          </details>
        ))}
      </fieldset>
    </>
  );
}
