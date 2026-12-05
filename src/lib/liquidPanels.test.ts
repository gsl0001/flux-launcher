import { describe, expect, it } from "vitest";

import { CHANNEL_SPREAD, PANEL_BEZEL, bend, displacementMap, filterMarkup } from "./liquidPanels";

const at = (data: Uint8ClampedArray, w: number, x: number, y: number) => {
  const i = (y * w + x) * 4;
  return [data[i], data[i + 1], data[i + 2], data[i + 3]];
};

describe("the launcher's Liquid displacement map", () => {
  it("bends hardest at the rim and not at all across the flat middle", () => {
    expect(bend(0.05, 1.5)).toBeGreaterThan(bend(0.5, 1.5));
    expect(bend(0.99, 1.5)).toBeCloseTo(0, 2);
  });

  it("leaves the middle of a pane where it is, soft and unmoved", () => {
    const { data } = displacementMap(200, 120, 24);
    expect(at(data, 200, 100, 60)).toEqual([128, 128, 0, 255]);
  });

  it("draws the rim from further in, so it never asks for picture beyond the pane", () => {
    const w = 200;
    const { data } = displacementMap(w, 120, 24);
    // Left edge, halfway down: the picture comes from the right (x up).
    const [lx] = at(data, w, 1, 60);
    expect(lx).toBeGreaterThan(128);
    // Top edge: from below (y up).
    const [, ty] = at(data, w, 100, 1);
    expect(ty).toBeGreaterThan(128);
    // Right edge: from the left.
    const [rx] = at(data, w, w - 2, 60);
    expect(rx).toBeLessThan(128);
  });

  it("is sharp at the rim and soft past the bezel", () => {
    const { data } = displacementMap(200, 120, 24);
    expect(at(data, 200, 100, 1)[2]).toBeGreaterThan(200);
    expect(at(data, 200, 100, PANEL_BEZEL + 2)[2]).toBe(0);
  });

  it("fringes blue the most and red the least", () => {
    expect(CHANNEL_SPREAD.r).toBeLessThan(1);
    expect(CHANNEL_SPREAD.b).toBeGreaterThan(1);
  });

  it("scales the filter to the map's reach", () => {
    const markup = filterMarkup(200, 120, "data:image/png;base64,", 10);
    expect(markup).toContain('scale="20.00"');
    expect(markup.match(/feDisplacementMap/g)).toHaveLength(3);
  });
});
