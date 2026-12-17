import { describe, expect, it } from "vitest";
import { GRIP, gripSpots, inShape, parseShape, clampRadius, readRadius } from "./widgetShape";

describe("readRadius", () => {
  it.each([
    ["16px", 16],
    ["0px", 0],
    ["10px 20px", 10],
    ["50%", 50],
    ["25% 10%", 25],
    ["", 0],
    ["auto", 0],
    ["-4px", 0],
  ])("reads %j on a 200x100 card as %d", (value, expected) => {
    expect(readRadius(value, 200, 100)).toBe(expected);
  });
});

describe("parseShape", () => {
  it("reads the three shapes and treats anything else as rect", () => {
    expect(parseShape(" circle ")).toBe("circle");
    expect(parseShape("rounded")).toBe("rounded");
    expect(parseShape("rect")).toBe("rect");
    expect(parseShape("")).toBe("rect");
    expect(parseShape("hexagon")).toBe("rect");
    expect(parseShape("CIRCLE")).toBe("circle");
  });
});

describe("clampRadius", () => {
  it("keeps a radius between zero and half the smaller side", () => {
    expect(clampRadius(26, 360, 200)).toBe(26);
    expect(clampRadius(999, 100, 60)).toBe(30);
    expect(clampRadius(-4, 100, 60)).toBe(0);
    expect(clampRadius(Number.NaN, 100, 60)).toBe(0);
  });
});

const SIZES: Array<[number, number]> = [
  [180, 180],
  [240, 160],
  [160, 240],
  [360, 220],
  [120, 120],
];

const corners = (box: { left: number; top: number }) => [
  [box.left, box.top],
  [box.left + GRIP, box.top],
  [box.left, box.top + GRIP],
  [box.left + GRIP, box.top + GRIP],
];

describe("gripSpots", () => {
  for (const shape of ["rect", "rounded", "circle"] as const) {
    for (const radius of [0, 26, 60, 999]) {
      for (const [w, h] of SIZES) {
        it(`keeps both grips inside a ${shape} ${w}x${h} card with radius ${radius}`, () => {
          const r = clampRadius(radius, w, h);
          const spots = gripSpots(shape, w, h, r);
          for (const box of [spots.move, spots.resize]) {
            for (const [x, y] of corners(box)) {
              expect(inShape(shape, w, h, r, x, y), `${x},${y}`).toBe(true);
            }
          }
        });
      }
    }
  }

  it("leaves a rect card's grips where they always were", () => {
    const spots = gripSpots("rect", 360, 200, 26);
    expect(spots.move).toEqual({ left: 360 - 10 - GRIP, top: 10 });
    expect(spots.resize).toEqual({ left: 360 - 10 - GRIP, top: 200 - 10 - GRIP });
  });
});
