import { describe, expect, it } from "vitest";

import { alphaOf, contrastNote, readColor, shownOver, toHex, withAlpha } from "./colors";

describe("colours", () => {
  it("reads what the board and the frames report, and what the state holds", () => {
    expect(toHex("rgb(16, 32, 48)")).toBe("#102030");
    expect(toHex("#10203080")).toBe("#102030");
    expect(toHex("color-mix(in srgb, red, blue)")).toBe("#000000");
    expect(toHex(undefined)).toBe("#000000");
    expect(readColor("nonsense")).toBeNull();
  });

  it("reads the color(srgb …) a browser computes for color-mix()", () => {
    const mixed = "color(srgb 0.0392157 0.784314 0.117647 / 0.16)";
    expect(toHex(mixed)).toBe("#0ac81e");
    expect(alphaOf(mixed)).toBeCloseTo(0.16);
    expect(toHex("color(srgb 0.5 0 0.5)")).toBe("#800080");
    expect(alphaOf("color(srgb 0.5 0 0.5)")).toBe(1);
    expect(readColor("color(display-p3 1 0 0)")).toBeNull();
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

  it("shows a see-through fill over what is behind it", () => {
    expect(shownOver("#00000033", "rgb(255, 255, 255)")).toBe("rgb(204, 204, 204)");
    expect(shownOver("#112233", "rgb(255, 255, 255)")).toBe("#112233");
    expect(shownOver("#00000033", null)).toBe("#00000033");
  });

  it("warns below the bar and stays quiet above it or without a colour", () => {
    expect(contrastNote("#777777", "#888888", 4.5, "Card fill")).toMatch(/^Contrast 1\.\d+:1 against Card fill — below 4\.5:1$/);
    expect(contrastNote("#000000", "#ffffff", 4.5, "Card fill")).toBeNull();
    expect(contrastNote("#000000", undefined, 4.5, "Card fill")).toBeNull();
  });
});
