import { useState } from "react";

import { gridIn, withGrid } from "../grid";
import { partLabel, rootCard, setPart } from "../parts";
import type { Selection } from "../selectMessages";
import type { BuilderState, ColorToken } from "../state";
import { GridEditor } from "./GridEditor";
import { PartInspector } from "./PartInspector";
import { SharedSettings } from "./SharedSettings";
import { Choice, ShapeSelect } from "./sharedControls";

type Scope = "shared" | "part";
const SCOPES = [
  { value: "shared", label: "Shared" },
  { value: "part", label: "Just this part" },
] as const;

/** A picked part. Rendered with `key={selection.key}`, so the switch starts
 *  afresh for each part: on Just this part when it already has settings. */
export function PartPanel({
  state,
  onChange,
  reported,
  selection,
  onBack,
}: {
  state: BuilderState;
  onChange: (next: BuilderState) => void;
  reported: Record<ColorToken, string> | null;
  selection: Selection;
  onBack: () => void;
}) {
  const { key, shared, painted } = selection;
  const [scope, setScope] = useState<Scope>(state.parts[key] ? "part" : "shared");
  const card = rootCard(key);

  return (
    <section aria-labelledby="fb-part-h" className="fb-part">
      <div className="fb-part-head">
        <button type="button" className="fb-link" onClick={onBack}>
          <span aria-hidden="true">← </span>Back to theme
        </button>
        <h2 id="fb-part-h">{partLabel(key)}</h2>
      </div>

      <Choice legend="Change" name="fb-scope" value={scope} options={SCOPES} onChange={setScope} />

      {scope === "shared" ? (
        <SharedSettings rows={shared} state={state} onChange={onChange} reported={reported} onJustThis={() => setScope("part")} />
      ) : (
        <PartInspector
          partKey={key}
          style={state.parts[key]}
          painted={painted}
          onChange={(next) => onChange({ ...state, parts: setPart(state.parts, key, next) })}
        />
      )}

      {card && (
        <fieldset className="fb-fieldset">
          <legend>The {card} card</legend>
          <ShapeSelect card={card} shapes={state.shapes} onChange={(shapes) => onChange({ ...state, shapes })} />
          <GridEditor gridKey={card} grid={gridIn(state, card)} onChange={(grid) => onChange(withGrid(state, card, grid))} />
        </fieldset>
      )}
    </section>
  );
}
