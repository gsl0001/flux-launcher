import { describe, expect, it } from "vitest";
import { parseRegion } from "./liquidGlass";

function region(width: number, height: number, extra = 0) {
  const buf = new ArrayBuffer(8 + width * height * 4 + extra);
  const head = new DataView(buf);
  head.setUint32(0, width, true);
  head.setUint32(4, height, true);
  new Uint8Array(buf, 8).fill(200);
  return buf;
}

describe("the wallpaper region Rust sends the lens", () => {
  it("reads the size from the little-endian header and the pixels after it", () => {
    const { width, height, pixels } = parseRegion(region(3, 2));
    expect([width, height]).toEqual([3, 2]);
    expect(pixels.length).toBe(24);
    expect(pixels[0]).toBe(200);
  });

  it("refuses a body that does not match its header", () => {
    // A short or padded answer would upload a texture sheared by a row.
    expect(() => parseRegion(region(3, 2, 4))).toThrow();
  });
});
