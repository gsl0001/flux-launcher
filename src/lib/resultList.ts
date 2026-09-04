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
export function startEpoch(model: ListModel, epoch: number): ListModel {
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
    // The settle can fire before any source answered, which freezes an empty
    // list; the first rows to arrive then still need something selected.
    selectedKey: model.selectedKey ?? rows[0]?.key ?? null,
  };
}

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
 * A row's target disappeared — a window closed, a file deleted (SI-75).
 *
 * The row is dimmed, not removed. Removing it would shift every row below it
 * under a cursor that is already on one of them, which is the exact defect the
 * freeze exists to fix; activating it reports the failure instead of launching
 * something else.
 */
export function markStale(model: ListModel, keys: Iterable<string>): ListModel {
  const gone = new Set(keys);
  if (gone.size === 0) return model;
  return {
    ...model,
    rows: model.rows.map((row) => (gone.has(row.key) ? { ...row, stale: true } : row)),
  };
}
