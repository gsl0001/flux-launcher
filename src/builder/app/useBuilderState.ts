import { useCallback, useEffect, useReducer } from "react";

import { historyReducer, startHistory, type History, type HistoryAction } from "../history";
import { shellKey } from "../selectMessages";
import { DEFAULT_STATE, fitsState, type BuilderState } from "../state";
import { CUSTOM_CSS_ID } from "./CssPanel";

const reduce = (h: History<BuilderState>, a: HistoryAction<BuilderState>) => historyReducer(h, a);

/**
 * The builder's state with its undo history. Ctrl+Z undoes, Ctrl+Shift+Z and
 * Ctrl+Y redo, except in the custom CSS box. An edit whose state comment would
 * be too big to read back is refused (`edit` returns false).
 */
export function useBuilderState() {
  const [history, dispatch] = useReducer(reduce, DEFAULT_STATE, (s: BuilderState) => startHistory(s));

  const edit = useCallback((next: BuilderState): boolean => {
    if (!fitsState(next)) return false;
    dispatch({ type: "edit", next, at: Date.now() });
    return true;
  }, []);
  const undo = useCallback(() => dispatch({ type: "undo" }), []);
  const redo = useCallback(() => dispatch({ type: "redo" }), []);
  const open = useCallback((state: BuilderState) => dispatch({ type: "reset", present: state }), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const key = shellKey(e);
      if (key !== "undo" && key !== "redo") return;
      if (e.target instanceof HTMLElement && e.target.id === CUSTOM_CSS_ID) return;
      if (key === "undo") undo();
      else redo();
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo]);

  return {
    state: history.present,
    edit,
    undo,
    redo,
    open,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
  };
}
