import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { parseRegion } from "../lib/liquidGlass";
import { attachLiquidPanels } from "../lib/liquidPanels";

/**
 * The Liquid launcher's ground: the wallpaper under the overlay, and the
 * lenses on its panes.
 *
 * The overlay is a transparent window, and a page's `backdrop-filter` only
 * ever sees the page: through it, the desktop is not there to bend. So the
 * overlay paints the wallpaper itself — the same composite of every monitor
 * the widgets read (`wallpaper_region`), cropped to this window — under the
 * dim, and each pane's filter (`liquidPanels.ts`) refracts that. Windows open
 * on the desktop are behind the wallpaper while the launcher is up, as apps are
 * behind the home screen.
 *
 * It looks again each time the overlay is shown; Rust caches the composite, so
 * an unchanged wallpaper costs one crop. If it cannot be read the canvas stays
 * empty and the panes still blur what the page has.
 */
export function LiquidBackdrop({ shown }: { shown: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // The first picture is taken at once, hidden or not, so the first showing
  // already has it; after that, on each showing.
  const painted = useRef(false);

  useEffect(() => attachLiquidPanels(), []);

  useEffect(() => {
    if (!shown && painted.current) return;
    painted.current = true;
    const canvas = canvasRef.current;
    if (!canvas) return;
    let live = true;
    void (async () => {
      try {
        const host = getCurrentWindow();
        const [at, size] = await Promise.all([host.innerPosition(), host.innerSize()]);
        if (!live || size.width < 2 || size.height < 2) return;
        const buf = await invoke<ArrayBuffer>("wallpaper_region", {
          x: at.x,
          y: at.y,
          width: size.width,
          height: size.height,
        });
        if (!live) return;
        const picture = parseRegion(buf);
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        canvas.width = picture.width;
        canvas.height = picture.height;
        const px = new Uint8ClampedArray(picture.pixels.buffer, picture.pixels.byteOffset, picture.pixels.length);
        ctx.putImageData(new ImageData(px, picture.width, picture.height), 0, 0);
        canvas.dataset.ready = "";
      } catch (e) {
        console.error("flux: liquid wallpaper unavailable", e);
      }
    })();
    return () => {
      live = false;
    };
  }, [shown]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-flux-liquid-ground=""
      className="pointer-events-none absolute inset-0 h-full w-full"
    />
  );
}

export default LiquidBackdrop;
