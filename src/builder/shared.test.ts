import { describe, expect, it } from "vitest";

import { firstFamily, matchShared, type Painted, type Resolved } from "./shared";

// Computed-style strings, as getComputedStyle reports them.
const RESOLVED: Resolved = {
  colors: {
    "--w-bg": "rgb(250, 250, 250)",
    "--w-text": "rgb(20, 20, 20)",
    "--w-text-2": "rgb(20, 20, 20)",
    "--w-line": "rgb(200, 200, 200)",
    "--w-tile": "rgba(0, 0, 0, 0)",
  },
  fonts: { text: "Inter Variable", num: "Geist Mono Variable", label: "Inter Variable" },
  radius: 12,
};

const painted = (p: Partial<Painted>): Painted => ({
  color: "rgb(1, 1, 1)",
  background: "rgba(0, 0, 0, 0)",
  border: "rgb(1, 1, 1)",
  backdrop: null,
  font: "Arial",
  size: 16,
  weight: 400,
  radius: 0,
  opacity: 1,
  ...p,
});

describe("matchShared", () => {
  it("finds every token an element's text colour comes from", () => {
    expect(matchShared(painted({ color: "rgb(20, 20, 20)" }), RESOLVED)).toEqual([
      { kind: "color", token: "--w-text" },
      { kind: "color", token: "--w-text-2" },
    ]);
  });

  it("finds the fill and border tokens, each once", () => {
    const p = painted({ background: "rgb(250, 250, 250)", border: "rgb(200, 200, 200)", color: "rgb(200, 200, 200)" });
    expect(matchShared(p, RESOLVED)).toEqual([
      { kind: "color", token: "--w-line" },
      { kind: "color", token: "--w-bg" },
    ]);
  });

  it("never matches a transparent colour", () => {
    expect(matchShared(painted({ background: "rgba(0, 0, 0, 0)" }), RESOLVED)).toEqual([]);
  });

  it("names the font slots by the first family", () => {
    expect(matchShared(painted({ font: "Geist Mono Variable" }), RESOLVED)).toEqual([{ kind: "font", slot: "num" }]);
    expect(matchShared(painted({ font: "inter variable" }), RESOLVED)).toEqual([
      { kind: "font", slot: "text" },
      { kind: "font", slot: "label" },
    ]);
  });

  it("offers the corner radius when a corner is rounded by the radius token", () => {
    expect(matchShared(painted({ radius: 12 }), RESOLVED)).toEqual([{ kind: "radius" }]);
    expect(matchShared(painted({ radius: 12.4 }), RESOLVED)).toEqual([{ kind: "radius" }]);
    expect(matchShared(painted({ radius: 0 }), RESOLVED)).toEqual([]);
  });

  it("never offers the corner radius for a radius the token does not set", () => {
    // `rounded-full`, as `audio/record` is drawn.
    expect(matchShared(painted({ radius: 9999 }), RESOLVED)).toEqual([]);
    expect(matchShared(painted({ radius: 13 }), RESOLVED)).toEqual([]);
  });

  it("never offers the corner radius when the theme root declares no radius token", () => {
    expect(matchShared(painted({ radius: 12 }), { ...RESOLVED, radius: undefined })).toEqual([]);
  });

  it("is empty for an element no shared setting paints", () => {
    expect(matchShared(painted({}), RESOLVED)).toEqual([]);
  });
});

describe("firstFamily", () => {
  it.each([
    ['"Geist Mono Variable", ui-monospace, monospace', "Geist Mono Variable"],
    ["'Inter Variable', sans-serif", "Inter Variable"],
    ["system-ui, sans-serif", "system-ui"],
    ["", ""],
  ])("%j → %j", (list, family) => expect(firstFamily(list)).toBe(family));
});
