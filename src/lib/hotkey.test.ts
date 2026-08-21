import { describe, expect, it } from "vitest";

import { chordFromEvent, formatHotkey, type Chord } from "./hotkey";

const press = (code: string, mods: Partial<Chord> = {}): Chord => ({
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  code,
  ...mods,
});

describe("chordFromEvent", () => {
  it("orders modifiers before the key", () => {
    expect(chordFromEvent(press("Space", { ctrlKey: true, altKey: true }))).toEqual({
      kind: "ok",
      hotkey: "Ctrl+Alt+Space",
    });
    expect(
      chordFromEvent(press("KeyK", { shiftKey: true, metaKey: true, ctrlKey: true })),
    ).toEqual({ kind: "ok", hotkey: "Ctrl+Shift+Super+K" });
  });

  it("shortens the letter and digit families the way the plugin accepts", () => {
    expect(chordFromEvent(press("KeyA", { altKey: true }))).toEqual({
      kind: "ok",
      hotkey: "Alt+A",
    });
    expect(chordFromEvent(press("Digit7", { altKey: true }))).toEqual({
      kind: "ok",
      hotkey: "Alt+7",
    });
    // Function and named keys keep their `code` spelling.
    expect(chordFromEvent(press("F5", { ctrlKey: true }))).toEqual({
      kind: "ok",
      hotkey: "Ctrl+F5",
    });
    expect(chordFromEvent(press("ArrowUp", { ctrlKey: true }))).toEqual({
      kind: "ok",
      hotkey: "Ctrl+ArrowUp",
    });
  });

  it("waits while only modifiers are down", () => {
    for (const code of ["ControlLeft", "AltRight", "ShiftLeft", "MetaLeft"]) {
      expect(chordFromEvent(press(code, { ctrlKey: true }))).toEqual({ kind: "pending" });
    }
  });

  it("refuses a chord with no modifier", () => {
    expect(chordFromEvent(press("KeyA")).kind).toBe("rejected");
    expect(chordFromEvent(press("F5")).kind).toBe("rejected");
  });

  it("falls back to `key` when the input carries no scan code", () => {
    expect(chordFromEvent({ ...press(""), key: " ", ctrlKey: true, altKey: true })).toEqual({
      kind: "ok",
      hotkey: "Ctrl+Alt+Space",
    });
    expect(chordFromEvent({ ...press(""), key: "k", ctrlKey: true })).toEqual({
      kind: "ok",
      hotkey: "Ctrl+K",
    });
    expect(chordFromEvent({ ...press(""), key: "F6", ctrlKey: true })).toEqual({
      kind: "ok",
      hotkey: "Ctrl+F6",
    });
    expect(chordFromEvent({ ...press(""), key: "Control", ctrlKey: true })).toEqual({
      kind: "pending",
    });
    expect(chordFromEvent({ ...press(""), key: "", ctrlKey: true }).kind).toBe("rejected");
  });

  it("prefers `code` over `key` when both are present", () => {
    // Shift+2 reports key "@" on a US layout; the chord is still the 2 key.
    expect(
      chordFromEvent({ ...press("Digit2"), key: "@", ctrlKey: true, shiftKey: true }),
    ).toEqual({ kind: "ok", hotkey: "Ctrl+Shift+2" });
  });

  it("refuses keys the plugin cannot parse", () => {
    expect(chordFromEvent(press("IntlBackslash", { ctrlKey: true })).kind).toBe("rejected");
    expect(chordFromEvent(press("ContextMenu", { ctrlKey: true })).kind).toBe("rejected");
  });
});

describe("formatHotkey", () => {
  it("spaces the tokens out and capitalises them", () => {
    expect(formatHotkey("Ctrl+Space")).toBe("Ctrl + Space");
    expect(formatHotkey("ctrl+alt+a")).toBe("Ctrl + Alt + A");
  });

  it("survives a config with a malformed hotkey in it", () => {
    expect(formatHotkey("")).toBe("");
    expect(formatHotkey("Ctrl+")).toBe("Ctrl");
  });
});
