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

/**
 * Which tile the selection is on, given the list currently on screen.
 *
 * The selection is held as an identity — a window handle — rather than as a
 * position, and this is where the two are reconciled. It has to be an identity
 * because the fuzzy filter ranks by score: a keystroke that leaves the number of
 * results unchanged still reorders them, so an index would quietly come to mean
 * a different window and Enter would switch to one the user is not looking at.
 *
 * A handle the filter has since dropped falls back to the first tile rather than
 * to nothing. The ring is drawn wherever this points, so the fallback is visible
 * before it is acted on, and Enter is never a surprise. `-1` only for an empty
 * grid, where there is nothing to point at.
 */
export function resolveSelection(ids: number[], selected: number | null): number {
  if (ids.length === 0) return -1;
  const at = selected === null ? -1 : ids.indexOf(selected);
  return at === -1 ? 0 : at;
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
