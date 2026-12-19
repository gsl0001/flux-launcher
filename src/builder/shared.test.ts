import { describe, expect, it } from "vitest";

import { cornerPx, firstFamily, matchShared, type Painted, type Resolved } from "./shared";

describe("cornerPx", () => {
  it("reads px corners as they are", () => {
    expect(cornerPx("12px", 200, 100)).toBe(12);
  });

  it("turns a percentage into the px drawn on the box", () => {
    // A circle card: 50% of an 80 × 80 box is 40px, not 50.
    expect(cornerPx("50%", 80, 80)).toBe(40);
    expect(cornerPx("10%", 200, 100)).toBe(10);
  });

  it("uses the smaller radius of an elliptical corner", () => {
    expect(cornerPx("10px 20%", 200, 200)).toBe(10);
  });

  it("never draws a corner past half the shorter side", () => {
    expect(cornerPx("9999px", 120, 40)).toBe(20);
  });

  it("reads nothing as 0", () => {
    expect(cornerPx("0px", 50, 50)).toBe(0);
    expect(cornerPx("", 50, 50)).toBe(0);
  });
});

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
  behind: null,
  font: "Arial",
  size: 16,
  weight: 400,
  radius: 0,
  opacity: 1,
  ...p,
});

describe("matchShared", () => {
  it("finds every token an element's text colour comes from", () => {
    expect(matchShared(painted({ color: "rgb(20, 20, 20)" }), RESOLVED, false)).toEqual([
      { kind: "color", token: "--w-text" },
      { kind: "color", token: "--w-text-2" },
    ]);
  });

  it("finds the fill and border tokens, each once", () => {
    const p = painted({ background: "rgb(250, 250, 250)", border: "rgb(200, 200, 200)", color: "rgb(200, 200, 200)" });
    expect(matchShared(p, RESOLVED, false)).toEqual([
      { kind: "color", token: "--w-line" },
      { kind: "color", token: "--w-bg" },
    ]);
  });

  it("never matches a transparent colour", () => {
    expect(matchShared(painted({ background: "rgba(0, 0, 0, 0)" }), RESOLVED, false)).toEqual([]);
  });

  it("names the font slots by the first family", () => {
    expect(matchShared(painted({ font: "Geist Mono Variable" }), RESOLVED, false)).toEqual([{ kind: "font", slot: "num" }]);
    expect(matchShared(painted({ font: "inter variable" }), RESOLVED, false)).toEqual([
      { kind: "font", slot: "text" },
      { kind: "font", slot: "label" },
    ]);
  });

  it("offers the corner radius when the part's corners follow the radius token", () => {
    expect(matchShared(painted({ radius: 12 }), RESOLVED, true)).toEqual([{ kind: "radius" }]);
    // A launcher tile: `calc(var(--w-radius) * 0.55)`.
    expect(matchShared(painted({ radius: 6.6 }), RESOLVED, true)).toEqual([{ kind: "radius" }]);
  });

  it("never offers the corner radius for corners the token does not set, whatever they measure", () => {
    // `rounded-full`, as `audio/record` is drawn.
    expect(matchShared(painted({ radius: 9999 }), RESOLVED, false)).toEqual([]);
    // A literal that happens to equal the token.
    expect(matchShared(painted({ radius: 12 }), RESOLVED, false)).toEqual([]);
  });

  it("never offers the corner radius when the theme root declares no radius token", () => {
    expect(matchShared(painted({ radius: 12 }), { ...RESOLVED, radius: undefined }, true)).toEqual([]);
  });

  it("is empty for an element no shared setting paints", () => {
    expect(matchShared(painted({}), RESOLVED, false)).toEqual([]);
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
