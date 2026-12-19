import { WIDGET_CARDS } from "../../lib/themeContract";
import { gridIn, withGrid, type GridKey } from "../grid";
import type { BuilderState } from "../state";
import { GridEditor, gridName } from "./GridEditor";
import { ShapeSelect } from "./sharedControls";

/** The grids, in the order they are listed. */
const GRIDS: readonly GridKey[] = ["workbench", "sheet", ...WIDGET_CARDS];

/** The Layout tab: the launcher's and each card's grid, then each card's outline. */
export function LayoutTab({ state, onChange }: { state: BuilderState; onChange: (next: BuilderState) => void }) {
  return (
    <>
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
              {gridIn(state, key) ? " (edited)" : ""}
            </summary>
            <GridEditor gridKey={key} grid={gridIn(state, key)} onChange={(grid) => onChange(withGrid(state, key, grid))} />
          </details>
        ))}
      </fieldset>

      <fieldset className="fb-fieldset">
        <legend>Cards</legend>
        <p className="fb-help">The outline each widget card is drawn in.</p>
        {WIDGET_CARDS.map((card) => (
          <ShapeSelect key={card} card={card} shapes={state.shapes} onChange={(shapes) => onChange({ ...state, shapes })} />
        ))}
      </fieldset>
    </>
  );
}
