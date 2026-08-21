/**
 * Where the selection lands after an arrow key.
 *
 * Left and right walk the whole list and wrap, so holding one direction always
 * reaches every tile. Up and down move a full row and refuse to move rather than
 * wrap, because a ragged last row makes vertical wrapping unpredictable — the
 * tile you land on would depend on how many windows happen to be open.
 */
export type ArrowKey = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown";

export interface Grid {
  count: number;
  columns: number;
}

export function moveSelection(index: number, { count, columns }: Grid, key: ArrowKey): number {
  if (count <= 0) return 0;
  const cols = Math.max(1, columns);
  // The caller's index can outlive the list it indexed — filtering shrinks the
  // grid, and the selection is only clamped afterwards, in an effect. Landing
  // somewhere valid is this function's whole job, so it clamps on the way in
  // rather than trusting that the caller got there first.
  const from = Math.min(Math.max(0, index), count - 1);

  switch (key) {
    case "ArrowRight":
      return (from + 1) % count;
    case "ArrowLeft":
      return (from - 1 + count) % count;
    case "ArrowDown": {
      const next = from + cols;
      return next < count ? next : from;
    }
    case "ArrowUp": {
      const next = from - cols;
      return next >= 0 ? next : from;
    }
  }
}
