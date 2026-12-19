import { describe, expect, it } from "vitest";

import {
  HIGHLIGHT_MESSAGE, KEY_MESSAGE, MODE_MESSAGE, PARTS_MESSAGE, SELECT_MESSAGE, readHighlight, readKey, readMode, readParts,
  readSelect, shellKey,
} from "./selectMessages";
import type { Painted } from "./shared";

const PAINTED: Painted = {
  color: "rgb(16, 32, 48)", background: "rgba(0, 0, 0, 0)", border: "rgb(0, 0, 0)", backdrop: "rgb(250, 250, 250)", behind: "rgb(250, 250, 250)",
  font: "Inter Variable", size: 16, weight: 600, radius: 6, opacity: 1,
};

describe("readSelect", () => {
  it("accepts a well-formed pick and drops the rows it cannot read", () => {
    const m = readSelect({
      type: SELECT_MESSAGE,
      key: "clock/time",
      shared: [{ kind: "color", token: "--w-text" }, { kind: "color", token: "--nope" }, { kind: "font", slot: "num" }, { kind: "radius" }, 7],
      painted: PAINTED,
    });
    expect(m).toEqual({
      type: SELECT_MESSAGE,
      key: "clock/time",
      shared: [{ kind: "color", token: "--w-text" }, { kind: "font", slot: "num" }, { kind: "radius" }],
      painted: PAINTED,
    });
  });

  it.each([
    ["another type", { type: "x", key: "clock/time", shared: [], painted: PAINTED }],
    ["a key outside the contract", { type: SELECT_MESSAGE, key: "clock/nope", shared: [], painted: PAINTED }],
    ["no rows", { type: SELECT_MESSAGE, key: "clock/time", painted: PAINTED }],
    ["a malformed reading", { type: SELECT_MESSAGE, key: "clock/time", shared: [], painted: { ...PAINTED, weight: "bold" } }],
    ["a reading with no size", { type: SELECT_MESSAGE, key: "clock/time", shared: [], painted: { ...PAINTED, size: undefined } }],
    ["a backdrop that is neither a colour nor null", { type: SELECT_MESSAGE, key: "clock/time", shared: [], painted: { ...PAINTED, backdrop: 3 } }],
    ["what is behind that is neither a colour nor null", { type: SELECT_MESSAGE, key: "clock/time", shared: [], painted: { ...PAINTED, behind: 3 } }],
    ["a reading with nothing for what is behind", { type: SELECT_MESSAGE, key: "clock/time", shared: [], painted: { ...PAINTED, behind: undefined } }],
    ["nothing", null],
  ])("refuses %s", (_, data) => expect(readSelect(data)).toBeNull());
});

describe("readParts", () => {
  it("keeps only contract keys", () => {
    expect(readParts({ type: PARTS_MESSAGE, keys: ["clock/time", "nope", 3, "launcher/field"] })).toEqual({
      type: PARTS_MESSAGE,
      keys: ["clock/time", "launcher/field"],
    });
    expect(readParts({ type: PARTS_MESSAGE, keys: "clock/time" })).toBeNull();
    expect(readParts({ type: MODE_MESSAGE, keys: [] })).toBeNull();
  });
});

describe("readMode", () => {
  it("reads the two modes and nothing else", () => {
    expect(readMode({ type: MODE_MESSAGE, mode: "select" })).toBe("select");
    expect(readMode({ type: MODE_MESSAGE, mode: "interact" })).toBe("interact");
    expect(readMode({ type: MODE_MESSAGE, mode: "drag" })).toBeNull();
    expect(readMode({ type: PARTS_MESSAGE, mode: "select" })).toBeNull();
  });
});

describe("readHighlight", () => {
  it("reads a key or null, and whether to pick it", () => {
    expect(readHighlight({ type: HIGHLIGHT_MESSAGE, key: "clock/time" })).toEqual({ type: HIGHLIGHT_MESSAGE, key: "clock/time", select: false });
    expect(readHighlight({ type: HIGHLIGHT_MESSAGE, key: null })).toEqual({ type: HIGHLIGHT_MESSAGE, key: null, select: false });
    expect(readHighlight({ type: HIGHLIGHT_MESSAGE, key: "clock/time", select: true })?.select).toBe(true);
    expect(readHighlight({ type: HIGHLIGHT_MESSAGE, key: "clock/time", select: "yes" })?.select).toBe(false);
    expect(readHighlight({ type: HIGHLIGHT_MESSAGE, key: "clock/time", select: true, refresh: true })?.refresh).toBe(true);
    expect(readHighlight({ type: HIGHLIGHT_MESSAGE, key: "clock/time", select: true, refresh: 1 })?.refresh).toBeUndefined();
    expect(readHighlight({ type: HIGHLIGHT_MESSAGE, key: "clock/nope" })).toBeNull();
  });
});

describe("readKey and shellKey", () => {
  it("reads the three shell keys and nothing else", () => {
    expect(readKey({ type: KEY_MESSAGE, key: "escape" })).toBe("escape");
    expect(readKey({ type: KEY_MESSAGE, key: "redo" })).toBe("redo");
    expect(readKey({ type: KEY_MESSAGE, key: "Escape" })).toBeNull();
    expect(readKey({ type: KEY_MESSAGE })).toBeNull();
    expect(readKey({ type: MODE_MESSAGE, key: "undo" })).toBeNull();
  });

  it("maps Escape, Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y", () => {
    const k = (key: string, mods: Partial<Record<"ctrlKey" | "metaKey" | "shiftKey" | "altKey", boolean>> = {}) =>
      shellKey({ key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods });
    expect(k("Escape")).toBe("escape");
    expect(k("z", { ctrlKey: true })).toBe("undo");
    expect(k("Z", { ctrlKey: true, shiftKey: true })).toBe("redo");
    expect(k("y", { metaKey: true })).toBe("redo");
    expect(k("z")).toBeNull();
    expect(k("z", { ctrlKey: true, altKey: true })).toBeNull();
    expect(k("a", { ctrlKey: true })).toBeNull();
  });
});
