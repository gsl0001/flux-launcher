/**
 * A wallpaper for the builder's Liquid preview, generated rather than bundled:
 * a fixed diagonal gradient with three soft blobs, so the glass has something
 * to bend. Answers `wallpaper_backdrop`'s binary format (LiquidBackdrop.tsx):
 * u32 revision, u32 width, u32 height (little-endian), then RGBA rows.
 */
export const WALLPAPER = { width: 2560, height: 1600, revision: 1 } as const;

const BLOBS = [
  { x: 0.22, y: 0.3, r: 0.28, rgb: [255, 140, 90] },
  { x: 0.7, y: 0.25, r: 0.3, rgb: [90, 170, 255] },
  { x: 0.55, y: 0.78, r: 0.32, rgb: [190, 110, 255] },
] as const;

function pixel(x: number, y: number): [number, number, number] {
  const u = x / WALLPAPER.width;
  const v = y / WALLPAPER.height;
  let r = 18 + 40 * u;
  let g = 22 + 30 * v;
  let b = 48 + 60 * (1 - u);
  for (const blob of BLOBS) {
    const d = Math.hypot(u - blob.x, (v - blob.y) * (WALLPAPER.height / WALLPAPER.width));
    const k = Math.max(0, 1 - d / blob.r) ** 2;
    r += (blob.rgb[0] - r) * k;
    g += (blob.rgb[1] - g) * k;
    b += (blob.rgb[2] - b) * k;
  }
  return [r, g, b];
}

export function wallpaperCrop(a: { x: number; y: number; width: number; height: number; knownRevision?: number | null }): ArrayBuffer {
  if (a.knownRevision === WALLPAPER.revision) return new ArrayBuffer(0);
  const x0 = Math.max(0, Math.floor(a.x));
  const y0 = Math.max(0, Math.floor(a.y));
  const x1 = Math.min(WALLPAPER.width, Math.floor(a.x + a.width));
  const y1 = Math.min(WALLPAPER.height, Math.floor(a.y + a.height));
  const width = x1 - x0;
  const height = y1 - y0;
  if (width <= 0 || height <= 0) return new ArrayBuffer(0);
  const buf = new ArrayBuffer(12 + width * height * 4);
  const head = new DataView(buf);
  head.setUint32(0, WALLPAPER.revision, true);
  head.setUint32(4, width, true);
  head.setUint32(8, height, true);
  const px = new Uint8ClampedArray(buf, 12);
  let i = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const [r, g, b] = pixel(x, y);
      px[i++] = r;
      px[i++] = g;
      px[i++] = b;
      px[i++] = 255;
    }
  }
  return buf;
}
