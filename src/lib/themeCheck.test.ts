// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { colorAlpha, searchUsable } from "./themeCheck";

function field(over: {
  visible?: boolean;
  rect?: Partial<DOMRect>;
  hit?: "self" | "other" | null;
  color?: string;
} = {}) {
  const input = document.createElement("input");
  const other = document.createElement("div");
  input.checkVisibility = () => over.visible ?? true;
  const rect = { left: 100, top: 50, right: 500, bottom: 90, width: 400, height: 40, ...over.rect };
  input.getBoundingClientRect = () => rect as DOMRect;
  const hit = over.hit === undefined ? "self" : over.hit;
  const doc = {
    documentElement: { clientWidth: 1000, clientHeight: 700 },
    elementFromPoint: () => (hit === "self" ? input : hit === "other" ? other : null),
  } as unknown as Document;
  vi.spyOn(window, "getComputedStyle").mockReturnValue({ color: over.color ?? "rgb(240, 240, 240)" } as CSSStyleDeclaration);
  return { input, doc };
}

afterEach(() => vi.restoreAllMocks());

describe("colorAlpha", () => {
  it.each([
    ["rgb(240, 240, 240)", 1],
    ["rgba(0, 0, 0, 0)", 0],
    ["rgba(10, 20, 30, 0.5)", 0.5],
    ["rgb(10 20 30 / 0)", 0],
    ["rgb(10 20 30 / 25%)", 0.25],
    ["color(srgb 1 1 1 / 0)", 0],
    ["color(srgb 1 1 1)", 1],
    ["oklab(0.5 0 0 / 0.4)", 0.4],
    ["transparent", 0],
  ])("%s has alpha %s", (color, alpha) => {
    expect(colorAlpha(color)).toBeCloseTo(alpha);
  });
});

describe("searchUsable", () => {
  it("accepts a visible, inked, on-screen field that takes the click", () => {
    const { input, doc } = field();
    expect(searchUsable(input, doc)).toBe(true);
  });

  it.each([
    ["not visible", { visible: false }],
    ["transparent ink", { color: "rgba(0, 0, 0, 0)" }],
    ["zero width", { rect: { width: 0, right: 100 } }],
    ["zero height", { rect: { height: 0, bottom: 50 } }],
    ["left of the viewport", { rect: { left: -500, right: -100 } }],
    ["above the viewport", { rect: { top: -90, bottom: -50 } }],
    ["right of the viewport", { rect: { left: 1000, right: 1400 } }],
    ["below the viewport", { rect: { top: 700, bottom: 740 } }],
    ["covered by another element", { hit: "other" as const }],
    ["nothing at its centre", { hit: null }],
  ])("rejects a field that is %s", (_name, over) => {
    const { input, doc } = field(over);
    expect(searchUsable(input, doc)).toBe(false);
  });
});
