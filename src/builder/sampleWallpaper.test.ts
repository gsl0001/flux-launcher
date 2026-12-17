import { describe, expect, it } from "vitest";

import { WALLPAPER, wallpaperCrop } from "./sampleWallpaper";

const header = (buf: ArrayBuffer) => {
  const v = new DataView(buf);
  return { revision: v.getUint32(0, true), width: v.getUint32(4, true), height: v.getUint32(8, true) };
};

describe("sample wallpaper", () => {
  it("answers in wallpaper_backdrop's format: revision, width, height, then RGBA", () => {
    const buf = wallpaperCrop({ x: 100, y: 50, width: 320, height: 200 });
    const h = header(buf);
    expect(h).toEqual({ revision: 1, width: 320, height: 200 });
    expect(buf.byteLength).toBe(12 + 320 * 200 * 4);
  });

  it("is opaque and not one flat colour", () => {
    const px = new Uint8Array(wallpaperCrop({ x: 0, y: 0, width: 512, height: 2 }), 12);
    for (let i = 3; i < px.length; i += 4) expect(px[i]).toBe(255);
    expect(new Set(Array.from({ length: 512 }, (_, i) => px[i * 4])).size).toBeGreaterThan(1);
  });

  it("clamps a crop to the wallpaper and answers empty for an empty one", () => {
    const h = header(wallpaperCrop({ x: WALLPAPER.width - 10, y: -5, width: 100, height: 20 }));
    expect(h.width).toBe(10);
    expect(h.height).toBe(15);
    expect(wallpaperCrop({ x: 0, y: 0, width: 0, height: 10 }).byteLength).toBe(0);
  });

  it("answers empty when the caller already has this revision for this geometry", () => {
    expect(wallpaperCrop({ x: 0, y: 0, width: 8, height: 8, knownRevision: 1 }).byteLength).toBe(0);
  });
});
