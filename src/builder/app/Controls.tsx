import { WIDGET_THEMES, WIDGET_THEME_LABELS } from "../../lib/widgetTheme";
import { BACKDROPS, EDGES, FONT_SLOTS, type BuilderState, type ColorToken, type FontSlot } from "../state";
import { Palette } from "./Palette";
import { Field, FontSelect, RadiusControl } from "./sharedControls";

const FONT_LABELS: Record<FontSlot, string> = { text: "Text face", num: "Readout face", label: "Label face" };
const EDGE_LABELS: Record<(typeof EDGES)[number], string> = {
  theme: "From base", none: "None", hairline: "Hairline", double: "Double", glow: "Glow",
};
const BACKDROP_LABELS: Record<(typeof BACKDROPS)[number], string> = {
  theme: "From base", deep: "Deep", soft: "Soft", tint: "Accent tint",
};

/** The Theme tab: what the theme is called and how the whole of it is painted. */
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
          <FontSelect
            key={slot}
            id={`fb-font-${slot}`}
            label={FONT_LABELS[slot]}
            slot={slot}
            fonts={state.fonts}
            onChange={(fonts) => onChange({ ...state, fonts })}
          />
        ))}
      </fieldset>

      <fieldset className="fb-fieldset">
        <legend>Shape</legend>
        <RadiusControl radius={state.radius} onChange={(radius) => onChange({ ...state, radius })} />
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
    </>
  );
}
