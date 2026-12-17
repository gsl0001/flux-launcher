import {
  MAX_COLUMNS, MAX_ROWS, addColumn, addRow, defaultGrid, gridProblem, regionsOf, removeColumn, removeRow, setCell,
  type GridKey,
} from "../grid";
import type { Grid } from "../state";

const NAMES: Partial<Record<GridKey, string>> = { workbench: "Workbench", sheet: "Sheet" };
export const gridName = (key: GridKey) => NAMES[key] ?? `${key} card`;

/** A tint per region, so a template can be read at a glance. */
function tint(name: string): string | undefined {
  if (name === ".") return undefined;
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `hsl(${h} 70% 50% / 0.22)`;
}

/**
 * One template, edited cell by cell. Every cell is a native `<select>`, which is
 * the keyboard and screen-reader way in and the source of truth; dragging a
 * region chip onto a cell is the pointer shortcut for the same edit.
 */
export function GridEditor({
  gridKey,
  grid,
  onChange,
}: {
  gridKey: GridKey;
  /** The author's template, or null for Flux's own. */
  grid: Grid | null;
  onChange: (next: Grid | null) => void;
}) {
  const shown = grid ?? defaultGrid(gridKey);
  const regions = regionsOf(gridKey);
  const tracks = gridKey !== "workbench";
  const problem = gridProblem(shown);
  const placed = new Set(shown.flat());
  const unplaced = regions.filter((r) => !placed.has(r));

  // Pointer events rather than the HTML5 drag API: the same code serves a mouse,
  // a pen and a finger, and a test can drive it.
  const startDrag = (region: string) => {
    const finish = (e: PointerEvent) => {
      document.removeEventListener("pointerup", finish);
      document.removeEventListener("pointercancel", cancel);
      const cell = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-cell]");
      const at = cell?.dataset.cell?.split(",").map(Number);
      if (at?.length === 2 && at.every(Number.isInteger)) onChange(setCell(shown, at[0], at[1], region));
    };
    const cancel = () => {
      document.removeEventListener("pointerup", finish);
      document.removeEventListener("pointercancel", cancel);
    };
    document.addEventListener("pointerup", finish);
    document.addEventListener("pointercancel", cancel);
  };

  return (
    <div role="group" aria-label={`${gridName(gridKey)} layout`} className="fb-grid">
      <div className="fb-chips">
        {regions.map((r) => (
          <span
            key={r}
            data-region-chip={r}
            aria-hidden="true"
            className="fb-chip"
            style={{ background: tint(r) }}
            onPointerDown={() => startDrag(r)}
          >
            {r}
          </span>
        ))}
      </div>

      <div className="fb-cells" style={{ gridTemplateColumns: `repeat(${shown[0].length}, minmax(0, 1fr))` }}>
        {shown.map((row, y) =>
          row.map((name, x) => (
            <select
              key={`${y},${x}`}
              data-cell={`${y},${x}`}
              aria-label={`Row ${y + 1}, column ${x + 1}`}
              value={name}
              style={{ background: tint(name) }}
              onChange={(e) => onChange(setCell(shown, y, x, e.target.value))}
            >
              <option value=".">empty</option>
              {regions.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          )),
        )}
      </div>

      <div className="fb-buttons">
        {tracks && (
          <>
            <button type="button" className="fb-button" disabled={shown.length >= MAX_ROWS} onClick={() => onChange(addRow(shown))}>
              Add row
            </button>
            <button
              type="button"
              className="fb-button"
              disabled={shown.length <= 1}
              onClick={() => onChange(removeRow(shown, shown.length - 1))}
            >
              Remove last row
            </button>
            <button type="button" className="fb-button" disabled={shown[0].length >= MAX_COLUMNS} onClick={() => onChange(addColumn(shown))}>
              Add column
            </button>
            <button
              type="button"
              className="fb-button"
              disabled={shown[0].length <= 1}
              onClick={() => onChange(removeColumn(shown, shown[0].length - 1))}
            >
              Remove last column
            </button>
          </>
        )}
        <button type="button" className="fb-button" onClick={() => onChange(null)}>
          Reset to Flux's
        </button>
      </div>

      {problem && (
        <p role="alert" className="fb-warn">
          {problem}. This layout is not written until it is fixed.
        </p>
      )}
      {grid !== null && unplaced.length > 0 && (
        <p className="fb-help">Not placed: {unplaced.join(", ")} — each gets a full-width row of its own.</p>
      )}
    </div>
  );
}
