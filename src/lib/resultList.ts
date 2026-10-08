import { LIMITS, type Result } from "./buildResults";

/**
 * The result-stability state machine (PA-34, SI-72–SI-75).
 *
 * "Don't reorder" is ambiguous and the ambiguity is where the bug lives, so the
 * rule is written as a two-state machine over an explicit committed prefix and
 * kept pure: no React, no timers, no clock. The component owns when the settle
 * fires; this module owns what happens when it does.
 */

export type ListState = "fluid" | "frozen";

export interface ListModel {
  /** Monotonically increasing, one per query (SI-72). */
  epoch: number;
  state: ListState;
  rows: Result[];
  /** Rows `[0, committed)` are the committed prefix: they keep their identity,
   *  their order and their index until the epoch ends. */
  committed: number;
  /** Selection is tracked by key, never by index, so an append can never shift
   *  what is selected and a merge-in-place cannot move the highlight. */
  selectedKey: string | null;
}

/** How long after the last keystroke the list freezes on its own (SI-74). */
export const SETTLE_MS = 250;

export const emptyList = (epoch = 0): ListModel => ({
  epoch,
  state: "fluid",
  rows: [],
  committed: 0,
  selectedKey: null,
});

/**
 * A keystroke. The freeze is released and the prefix cleared, because the
 * question changed and the old answer's order is no longer a commitment to
 * anything (PA-34).
 */
export function startEpoch(
  model: ListModel,
  epoch: number,
  /**
   * Keep the rows and the freeze — for an epoch the *query* did not start.
   *
   * `→` expanding a collapsed row (SI-70) is a new epoch for the same question,
   * and so is a source list or a usage map arriving as a new prop. Neither is a
   * keystroke, so neither may drop a commitment the user has already made: the
   * expansion's extra rows append below the row under the cursor, exactly as a
   * late arrival does. Clearing here is only right when the question changed.
   */
  { keepList = false }: { keepList?: boolean } = {},
): ListModel {
  if (keepList) return { ...model, epoch };
  return { epoch, state: "fluid", rows: [], committed: 0, selectedKey: model.selectedKey };
}

/**
 * Rows arriving for `epoch`, already ranked.
 *
 * A stale epoch is discarded without rendering (SI-72) — not merged, not
 * queued, not "rendered but ignored".
 */
export function receive(model: ListModel, epoch: number, ranked: Result[]): ListModel {
  if (epoch !== model.epoch) return model;

  if (model.state === "fluid") {
    const rows = ranked.slice(0, LIMITS.total);
    // Nothing has been committed to, so the selection is pinned at the top and
    // a better answer arriving is allowed to take index 0.
    return { ...model, rows, selectedKey: rows[0]?.key ?? null };
  }

  const prefix = model.rows.slice(0, model.committed);
  const fresh = new Map(ranked.map((row) => [row.key, row]));
  // A late row whose key is already displayed is merged in place: its metadata
  // may update, its position may not.
  const merged = prefix.map((row) => fresh.get(row.key) ?? row);
  const displayed = new Set(prefix.map((row) => row.key));
  // Everything else appends below the prefix in its own rank order — even when
  // it outranks a row inside the prefix. It is never promoted into it.
  const appended = ranked.filter((row) => !displayed.has(row.key));

  const rows = [...merged, ...appended].slice(0, LIMITS.total);
  return {
    ...model,
    rows,
    // Everything now rendered is committed, so the *next* arrival appends below
    // it rather than re-ranking among the rows the user is already reading.
    // SI-73's words are "appended below the last rendered row, in their own
    // ranked order among themselves": the rows of one batch rank against each
    // other, and the batch after that goes below them. Without this, a second
    // late source could slot itself between two rows already on screen — which
    // is the defect this module exists to prevent, one paint later.
    committed: rows.length,
    selectedKey: anchor(model.selectedKey, rows),
  };
}

/**
 * The key the cursor should sit on, given the rows that now exist.
 *
 * A frozen list can hold a key that no row carries: the settle fires before any
 * source answers, freezing an empty list with `committed: 0`, and the first
 * arrival then appends under a selection that points at nothing. Left alone,
 * `selectedIndex` returns -1, the reticle falls back to row 0, and the next
 * `↓` jumps to row 1 — the cursor skips a row on its first move, which is the
 * defect the freeze exists to prevent wearing a different hat.
 *
 * Re-anchoring to the first row is safe precisely because it only fires when
 * the key is absent: a selection that still exists is never moved, which is the
 * guarantee PA-34 actually makes.
 */
const anchor = (selectedKey: string | null, rows: Result[]): string | null => {
  if (selectedKey !== null && rows.some((row) => row.key === selectedKey)) return selectedKey;
  return rows[0]?.key ?? null;
};

/**
 * Commitment or settle, whichever came first (SI-74). The entire currently
 * rendered list becomes the committed prefix, in its current order.
 */
export function freeze(model: ListModel): ListModel {
  if (model.state === "frozen") return model;
  return { ...model, state: "frozen", committed: model.rows.length };
}

export const selectedIndex = (model: ListModel) =>
  model.selectedKey === null
    ? -1
    : model.rows.findIndex((row) => row.key === model.selectedKey);

export const selectedRow = (model: ListModel): Result | undefined => {
  const i = selectedIndex(model);
  return i === -1 ? undefined : model.rows[i];
};

/** Pointer hover. Setting the selection is a commitment (PA-34). */
export function selectKey(model: ListModel, key: string): ListModel {
  return { ...freeze(model), selectedKey: key };
}

/**
 * `↓` / `↑` and friends. The key press is the commitment, whether or not the
 * index actually moves — a one-row list still means "I am reading this".
 */
export function moveSelection(model: ListModel, delta: number, { wrap = true } = {}): ListModel {
  const frozen = freeze(model);
  if (frozen.rows.length === 0) return frozen;
  const from = selectedIndex(frozen);
  const raw = (from === -1 ? 0 : from) + delta;
  const last = frozen.rows.length - 1;
  const next = wrap
    ? ((raw % frozen.rows.length) + frozen.rows.length) % frozen.rows.length
    : Math.min(last, Math.max(0, raw));
  return { ...frozen, selectedKey: frozen.rows[next].key };
}

/** `Home` / `End`. Also a commitment. */
export function selectEdge(model: ListModel, edge: "first" | "last"): ListModel {
  const frozen = freeze(model);
  if (frozen.rows.length === 0) return frozen;
  const row = edge === "first" ? frozen.rows[0] : frozen.rows[frozen.rows.length - 1];
  return { ...frozen, selectedKey: row.key };
}

/**
 * Rows the *user* just deleted (CL-17's Delete, clear-all). Unlike `markStale`
 * they go: the user asked for exactly this, and a frozen list otherwise kept
 * them on screen through every later arrival, so a second Delete hit the same
 * id. The cursor takes the row that slid into the deleted one's place.
 */
export function removeRows(model: ListModel, keys: Iterable<string>): ListModel {
  const gone = new Set(keys);
  const at = selectedIndex(model);
  const rows = model.rows.filter((row) => !gone.has(row.key));
  if (rows.length === model.rows.length) return model;
  const removedBefore = model.rows.slice(0, model.committed).filter((r) => gone.has(r.key)).length;
  const selectedKey =
    model.selectedKey !== null && !gone.has(model.selectedKey)
      ? model.selectedKey
      : (rows[Math.min(Math.max(at, 0), rows.length - 1)]?.key ?? null);
  return { ...model, rows, committed: model.committed - removedBefore, selectedKey };
}

/**
 * A row's target disappeared — a window closed, a file deleted (SI-75).
 *
 * The row is dimmed, not removed. Removing it would shift every row below it
 * under a cursor that is already on one of them, which is the exact defect the
 * freeze exists to fix; activating it reports the failure instead of launching
 * something else.
 */
export function markStale(model: ListModel, keys: Iterable<string>): ListModel {
  const gone = new Set(keys);
  // A window closing somewhere else on the desktop is not news to a list that
  // is not showing it, and a new model object would repaint every row.
  if (!model.rows.some((row) => gone.has(row.key) && !row.stale)) return model;
  return {
    ...model,
    rows: model.rows.map((row) => (gone.has(row.key) ? { ...row, stale: true } : row)),
  };
}
