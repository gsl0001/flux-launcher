// @vitest-environment jsdom
import { act, cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { WIDGET_CARDS, WIDGET_PARTS } from "../../lib/themeContract";
import { DEFAULT_STATE, type BuilderState } from "../state";
import { CUSTOM_CSS_ID } from "./CssPanel";
import { useBuilderState } from "./useBuilderState";

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

describe("useBuilderState", () => {
  it("edits, undoes and redoes", () => {
    const { result } = renderHook(() => useBuilderState());
    expect(result.current.canUndo).toBe(false);
    act(() => {
      result.current.edit({ ...DEFAULT_STATE, name: "A" });
    });
    act(() => {
      result.current.edit({ ...result.current.state, hint: "h" });
    });
    act(() => result.current.undo());
    expect(result.current.state.hint).toBe(DEFAULT_STATE.hint);
    expect(result.current.state.name).toBe("A");
    expect(result.current.canRedo).toBe(true);
    act(() => result.current.redo());
    expect(result.current.state.hint).toBe("h");
  });

  it("merges quick edits to one field into one step", () => {
    const { result } = renderHook(() => useBuilderState());
    act(() => {
      result.current.edit({ ...DEFAULT_STATE, name: "A" });
    });
    act(() => {
      result.current.edit({ ...result.current.state, name: "AB" });
    });
    act(() => result.current.undo());
    expect(result.current.state.name).toBe("My theme");
  });

  it("refuses an edit the state comment could not hold", () => {
    const { result } = renderHook(() => useBuilderState());
    const every = {
      color: "#102030", background: "#10203080", border: "#405060", font: "Geist Mono Variable",
      size: 150, weight: 700, radius: 40, opacity: 20,
    };
    const keys = WIDGET_CARDS.flatMap((c) => WIDGET_PARTS.map((p) => `${c}/${p}`)).slice(0, 200);
    const big = { ...DEFAULT_STATE, parts: Object.fromEntries(keys.map((k) => [k, every])) } as BuilderState;
    let accepted = true;
    act(() => {
      accepted = result.current.edit(big);
    });
    expect(accepted).toBe(false);
    expect(result.current.state).toBe(DEFAULT_STATE);
    expect(result.current.canUndo).toBe(false);
  });

  it("answers Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y on the page", () => {
    const { result } = renderHook(() => useBuilderState());
    act(() => {
      result.current.edit({ ...DEFAULT_STATE, name: "A" });
    });
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(result.current.state.name).toBe("My theme");
    fireEvent.keyDown(window, { key: "Z", ctrlKey: true, shiftKey: true });
    expect(result.current.state.name).toBe("A");
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    fireEvent.keyDown(window, { key: "y", ctrlKey: true });
    expect(result.current.state.name).toBe("A");
  });

  it("leaves Ctrl+Z to the custom CSS box", () => {
    const { result } = renderHook(() => useBuilderState());
    const box = document.createElement("textarea");
    box.id = CUSTOM_CSS_ID;
    document.body.append(box);
    act(() => {
      result.current.edit({ ...DEFAULT_STATE, name: "A" });
    });
    fireEvent.keyDown(box, { key: "z", ctrlKey: true });
    expect(result.current.state.name).toBe("A");
  });

  it("starts a fresh history when a file is opened", () => {
    const { result } = renderHook(() => useBuilderState());
    act(() => {
      result.current.edit({ ...DEFAULT_STATE, name: "A" });
    });
    act(() => result.current.open({ ...DEFAULT_STATE, name: "Ember" }));
    expect(result.current.canUndo).toBe(false);
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(result.current.state.name).toBe("Ember");
  });
});
