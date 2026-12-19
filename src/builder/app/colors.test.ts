import { describe, expect, it } from "vitest";

import { alphaOf, contrastNote, readColor, toHex, withAlpha } from "./colors";

describe("colours", () => {
  it("reads what the board and the frames report, and what the state holds", () => {
    expect(toHex("rgb(16, 32, 48)")).toBe("#102030");
    expect(toHex("#10203080")).toBe("#102030");
    expect(toHex("color-mix(in srgb, red, blue)")).toBe("#000000");
    expect(toHex(undefined)).toBe("#000000");
    expect(readColor("nonsense")).toBeNull();
  });

  it("reads and writes alpha", () => {
    expect(alphaOf("#10203080")).toBeCloseTo(128 / 255);
    expect(alphaOf("rgba(0, 0, 0, 0)")).toBe(0);
    expect(alphaOf("#102030")).toBe(1);
    expect(alphaOf(null)).toBe(1);
    expect(withAlpha("#102030", 100)).toBe("#102030");
    expect(withAlpha("#102030", 50)).toBe("#10203080");
    expect(withAlpha("#102030", 0)).toBe("#10203000");
  });

  it("warns below the bar and stays quiet above it or without a colour", () => {
    expect(contrastNote("#777777", "#888888", 4.5, "Card fill")).toMatch(/^Contrast 1\.\d+:1 against Card fill — below 4\.5:1$/);
    expect(contrastNote("#000000", "#ffffff", 4.5, "Card fill")).toBeNull();
    expect(contrastNote("#000000", undefined, 4.5, "Card fill")).toBeNull();
  });
});
