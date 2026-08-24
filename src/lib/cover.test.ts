import { describe, expect, it } from "vitest";
import { coverGradient, dominantPair, luminance } from "./cover";

/** RGBA bytes for a picture made of the given colours, `n` pixels each. */
const pixels = (...runs: Array<[number, number, number, number]>) => {
  const out: number[] = [];
  for (const [r, g, b, n] of runs) {
    for (let i = 0; i < n; i += 1) out.push(r, g, b, 255);
  }
  return out;
};

describe("dominant colours", () => {
  it("finds nothing in nothing", () => {
    expect(dominantPair([])).toEqual([]);
  });

  it("takes the two most common, most common first", () => {
    // Blue is the ground, red the subject, a little green in the corner.
    const [first, second] = dominantPair(
      pixels([20, 40, 200, 60], [220, 30, 30, 30], [30, 200, 60, 5]),
    );
    expect(first.b).toBeGreaterThan(150);
    expect(first.r).toBeLessThan(80);
    expect(second.r).toBeGreaterThan(150);
    expect(second.g).toBeLessThan(80);
  });

  /// The whole reason this is not an average: a black and hot-pink sleeve
  /// averaged comes back a mauve that is nowhere in the picture.
  it("returns colours that are actually in the picture", () => {
    const pair = dominantPair(pixels([0, 0, 0, 50], [255, 20, 147, 50]));
    expect(pair).toHaveLength(2);
    for (const c of pair) {
      const black = c.r < 40 && c.g < 40 && c.b < 40;
      const pink = c.r > 200 && c.b > 100;
      expect(black || pink).toBe(true);
    }
  });

  /// A second stop that is the first one a shade darker is a flat fill that
  /// took twice the work.
  it("refuses a second colour too close to the first", () => {
    // Two neighbouring shades of the same blue and nothing else.
    expect(dominantPair(pixels([40, 60, 200, 40], [46, 66, 206, 30]))).toHaveLength(1);
  });

  it("ignores fully transparent pixels", () => {
    // A red subject on a transparent ground: the ground must not vote.
    const data = [...pixels([200, 30, 30, 10])];
    for (let i = 0; i < 90; i += 1) data.push(0, 0, 0, 0);
    const pair = dominantPair(data);
    expect(pair).toHaveLength(1);
    expect(pair[0].r).toBeGreaterThan(150);
  });

  /// Buckets answer with their own centre, not with whichever pixel landed in
  /// one first, so two pictures whose colours fall in the same buckets give the
  /// same answer however those pixels are spelled. The offsets below stay
  /// inside a bucket on every channel; a channel that crossed a boundary would
  /// be a genuinely different colour and is meant to answer differently.
  it("answers with the bucket rather than the pixel that found it", () => {
    const a = dominantPair(pixels([20, 40, 200, 30], [220, 30, 30, 20]));
    const b = dominantPair(pixels([23, 43, 207, 30], [223, 31, 31, 20]));
    expect(a).toEqual(b);
  });
});

describe("the wash", () => {
  it("draws nothing when there is nothing to draw", () => {
    expect(coverGradient([])).toBeNull();
  });

  it("falls back to a single soft wash for a one-colour cover", () => {
    const css = coverGradient([{ r: 10, g: 20, b: 200 }]);
    expect(css).toMatch(/radial-gradient/);
    expect(css).toMatch(/rgb\(10 20 200/);
  });

  /// The lighter colour leads. A wash that brightens towards the foot of a card
  /// reads as a light leak rather than as the artwork.
  it("puts the lighter colour first", () => {
    const dark = { r: 10, g: 10, b: 30 };
    const light = { r: 240, g: 200, b: 120 };
    const css = coverGradient([dark, light]) ?? "";
    expect(css.indexOf("240 200 120")).toBeLessThan(css.indexOf("10 10 30"));
    // And the order it was handed them in must not change that.
    expect(coverGradient([light, dark])).toBe(css);
  });

  it("weights luminance the usual way", () => {
    expect(luminance({ r: 255, g: 255, b: 255 })).toBeCloseTo(1, 5);
    expect(luminance({ r: 0, g: 0, b: 0 })).toBe(0);
    // Green carries most of the perceived brightness, blue the least.
    expect(luminance({ r: 0, g: 255, b: 0 })).toBeGreaterThan(luminance({ r: 0, g: 0, b: 255 }));
  });
});
