import { describe, expect, it } from "vitest";

import { changedPath, HISTORY_LIMIT, historyReducer, startHistory, type History } from "./history";

type S = { a: number; b: number };
const edit = (h: History<S>, next: S, at: number) => historyReducer(h, { type: "edit", next, at });

describe("changedPath", () => {
  it("names the setting an edit changed, down to a part's property", () => {
    expect(changedPath({ name: "a", hint: "x" }, { name: "b", hint: "x" })).toBe("name");
    expect(
      changedPath({ parts: { "clock/time": { color: "#000000" } } }, { parts: { "clock/time": { color: "#ffffff" } } }),
    ).toBe("parts.clock/time.color");
    expect(changedPath({ cards: { clock: [["time"]] } }, { cards: { clock: [["date"]] } })).toBe("cards.clock");
    expect(changedPath({ a: 1, b: 1 }, { a: 2, b: 2 })).toBe("a|b");
    expect(changedPath({ a: 1 }, { a: 1 })).toBe("");
  });

  it("names the same setting when an edit first gives a part its own settings", () => {
    const first = changedPath({ parts: {} }, { parts: { "clock/time": { color: "#000001" } } });
    const next = changedPath({ parts: { "clock/time": { color: "#000001" } } }, { parts: { "clock/time": { color: "#000002" } } });
    expect(first).toBe("parts.clock/time.color");
    expect(next).toBe(first);
  });
});

describe("historyReducer, a fresh part", () => {
  it("undoes a drag that first gave a part its own colour in one step", () => {
    type P = { parts: Record<string, { color: string }> };
    let h = startHistory<P>({ parts: {} });
    h = historyReducer(h, { type: "edit", next: { parts: { "clock/time": { color: "#000001" } } }, at: 1000 });
    h = historyReducer(h, { type: "edit", next: { parts: { "clock/time": { color: "#000002" } } }, at: 1050 });
    h = historyReducer(h, { type: "undo" });
    expect(h.present).toEqual({ parts: {} });
  });
});

describe("historyReducer", () => {
  it("undoes and redoes", () => {
    let h = startHistory<S>({ a: 0, b: 0 });
    h = edit(h, { a: 1, b: 0 }, 1000);
    h = edit(h, { a: 1, b: 1 }, 1100);
    h = historyReducer(h, { type: "undo" });
    expect(h.present).toEqual({ a: 1, b: 0 });
    h = historyReducer(h, { type: "undo" });
    expect(h.present).toEqual({ a: 0, b: 0 });
    expect(historyReducer(h, { type: "undo" })).toBe(h);
    h = historyReducer(h, { type: "redo" });
    expect(h.present).toEqual({ a: 1, b: 0 });
  });

  it("merges edits to the same setting within 400 ms of each other", () => {
    let h = startHistory<S>({ a: 0, b: 0 });
    h = edit(h, { a: 1, b: 0 }, 1000);
    h = edit(h, { a: 2, b: 0 }, 1300);
    h = edit(h, { a: 3, b: 0 }, 1650);
    expect(h.past).toEqual([{ a: 0, b: 0 }]);
    expect(h.present).toEqual({ a: 3, b: 0 });
    h = edit(h, { a: 4, b: 0 }, 2100);
    expect(h.past).toEqual([{ a: 0, b: 0 }, { a: 3, b: 0 }]);
  });

  it("does not merge edits to different settings, or across an undo", () => {
    let h = startHistory<S>({ a: 0, b: 0 });
    h = edit(h, { a: 1, b: 0 }, 1000);
    h = edit(h, { a: 1, b: 1 }, 1050);
    expect(h.past).toHaveLength(2);
    h = historyReducer(h, { type: "undo" });
    h = edit(h, { a: 2, b: 0 }, 1100);
    expect(h.past).toEqual([{ a: 0, b: 0 }, { a: 1, b: 0 }]);
  });

  it("drops the redo steps on a new edit", () => {
    let h = startHistory<S>({ a: 0, b: 0 });
    h = edit(h, { a: 1, b: 0 }, 1000);
    h = historyReducer(h, { type: "undo" });
    h = edit(h, { a: 0, b: 5 }, 3000);
    expect(h.future).toEqual([]);
  });

  it("ignores an edit that changes nothing", () => {
    const h = startHistory<S>({ a: 0, b: 0 });
    expect(edit(h, { a: 0, b: 0 }, 1000)).toBe(h);
  });

  it(`keeps at most ${HISTORY_LIMIT} steps`, () => {
    let h = startHistory<S>({ a: 0, b: 0 });
    for (let i = 1; i <= 150; i++) h = edit(h, { a: i, b: 0 }, i * 1000);
    expect(h.past).toHaveLength(HISTORY_LIMIT);
    expect(h.past[0]).toEqual({ a: 50, b: 0 });
  });

  it("forgets everything on reset", () => {
    let h = startHistory<S>({ a: 0, b: 0 });
    h = edit(h, { a: 1, b: 0 }, 1000);
    h = historyReducer(h, { type: "reset", present: { a: 9, b: 9 } });
    expect(h).toEqual(startHistory({ a: 9, b: 9 }));
  });
});
