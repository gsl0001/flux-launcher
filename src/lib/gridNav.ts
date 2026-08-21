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

  switch (key) {
    case "ArrowRight":
      return (index + 1) % count;
    case "ArrowLeft":
      return (index - 1 + count) % count;
    case "ArrowDown": {
      const next = index + cols;
      return next < count ? next : index;
    }
    case "ArrowUp": {
      const next = index - cols;
      return next >= 0 ? next : index;
    }
  }
}
