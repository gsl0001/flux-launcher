import type { SharedRow } from "../shared";
import type { BuilderState, ColorToken, FontSlot } from "../state";
import { Palette } from "./Palette";
import { FontSelect, RadiusControl } from "./sharedControls";

const FONT_ROW_LABELS: Record<FontSlot, string> = { text: "Text font", num: "Number font", label: "Label font" };

/** "Shared": the theme settings that paint the picked part, each the same
 *  control as on the Theme tab, so a change applies everywhere it is used. */
export function SharedSettings({
  rows,
  state,
  onChange,
  reported,
  onJustThis,
}: {
  rows: readonly SharedRow[];
  state: BuilderState;
  onChange: (next: BuilderState) => void;
  reported: Record<ColorToken, string> | null;
  onJustThis: () => void;
}) {
  if (rows.length === 0)
    return (
      <div className="fb-shared">
        <p className="fb-help">This part has no shared setting: nothing in the theme's palette, type or corners paints it.</p>
        <button type="button" className="fb-button" onClick={onJustThis}>
          Just this part
        </button>
      </div>
    );

  const tokens = rows.flatMap((r) => (r.kind === "color" ? [r.token] : []));
  const slots = rows.flatMap((r) => (r.kind === "font" ? [r.slot] : []));
  const radius = rows.some((r) => r.kind === "radius");
  return (
    <div className="fb-shared">
      <p className="fb-help">These paint this part and everything else that uses them.</p>
      {tokens.length > 0 && (
        <Palette
          colors={state.colors}
          reported={reported}
          tokens={tokens}
          suffix=" colour"
          idPrefix="fb-shared-color"
          showToken
          onChange={(colors) => onChange({ ...state, colors })}
        />
      )}
      {slots.map((slot) => (
        <FontSelect
          key={slot}
          id={`fb-shared-font-${slot}`}
          label={FONT_ROW_LABELS[slot]}
          slot={slot}
          fonts={state.fonts}
          onChange={(fonts) => onChange({ ...state, fonts })}
        />
      ))}
      {radius && <RadiusControl id="fb-shared-radius" radius={state.radius} onChange={(r) => onChange({ ...state, radius: r })} />}
    </div>
  );
}
