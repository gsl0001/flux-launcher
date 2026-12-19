/**
 * The shell's undo history. Edits to the same setting within `MERGE_MS` of
 * each other are one step, so a slider dragged across its range undoes in one
 * go. The setting an edit touched is worked out by comparing the two states,
 * so no control has to name itself.
 */

export const HISTORY_LIMIT = 100;
export const MERGE_MS = 400;

export interface History<T> {
  past: T[];
  present: T;
  future: T[];
  /** The setting the last edit changed, while it can still merge. */
  mergeKey: string | null;
  /** When the last edit happened, in ms. */
  at: number;
}

export type HistoryAction<T> =
  | { type: "edit"; next: T; at: number }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "reset"; present: T };

export function startHistory<T>(present: T): History<T> {
  return { past: [], present, future: [], mergeKey: null, at: 0 };
}

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The paths that differ between two plain objects, `|`-joined, at most
 *  `depth` keys deep (`parts.clock/time.color`); "" when they are equal. A
 *  missing side counts as `{}`, so the edit that first gives a part its own
 *  colour names the same path as the edits after it, and they merge. */
export function changedPath(a: unknown, b: unknown, depth = 3): string {
  if (a === undefined && isPlain(b)) a = {};
  if (b === undefined && isPlain(a)) b = {};
  if (depth === 0 || !isPlain(a) || !isPlain(b)) return "";
  const keys = Array.from(new Set([...Object.keys(a), ...Object.keys(b)])).sort();
  return keys
    .filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]))
    .map((k) => {
      const sub = changedPath(a[k], b[k], depth - 1);
      return sub ? `${k}.${sub}` : k;
    })
    .join("|");
}

export function historyReducer<T>(h: History<T>, action: HistoryAction<T>): History<T> {
  switch (action.type) {
    case "edit": {
      const key = changedPath(h.present, action.next);
      if (key === "") return h;
      if (key === h.mergeKey && action.at - h.at < MERGE_MS) return { ...h, present: action.next, future: [], at: action.at };
      return {
        past: [...h.past, h.present].slice(-HISTORY_LIMIT),
        present: action.next,
        future: [],
        mergeKey: key,
        at: action.at,
      };
    }
    case "undo": {
      if (h.past.length === 0) return h;
      return {
        past: h.past.slice(0, -1),
        present: h.past[h.past.length - 1],
        future: [h.present, ...h.future],
        mergeKey: null,
        at: 0,
      };
    }
    case "redo": {
      if (h.future.length === 0) return h;
      return {
        past: [...h.past, h.present].slice(-HISTORY_LIMIT),
        present: h.future[0],
        future: h.future.slice(1),
        mergeKey: null,
        at: 0,
      };
    }
    case "reset":
      return startHistory(action.present);
  }
}
