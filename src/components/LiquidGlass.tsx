import { useEffect, useRef, type RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Window } from "@tauri-apps/api/window";

import { LENS_MARGIN, LiquidLens, parseRegion } from "../lib/liquidGlass";

/** How wide the rounded-over rim of the slab is, in CSS pixels at scale 1. */
const BEZEL = 18;
/** How soft the flat middle of the slab is, in CSS pixels. */
const BLUR = 6;
/** The wallpaper can change under a card that never moves; this is how often
 *  the card looks again. A crop and one draw — nothing while it is the same. */
const RECHECK_MS = 30_000;

/**
 * The Liquid theme's glass, behind the card.
 *
 * A canvas the size of the window, under the card. It asks Rust for the
 * wallpaper beneath the window (plus a margin, so the rim has something beyond
 * the edge to bend in), and draws the card's shape as a lens over it — see
 * `liquidGlass.ts`. It draws when it appears and when the window moves, is
 * resized or rescaled; between those it is a still picture and costs nothing.
 *
 * While it has drawn, the card root carries `data-liquid="live"` and the
 * theme's CSS stops painting a fill of its own. Outside Tauri, without WebGL2,
 * or if the wallpaper cannot be read, it never sets that, and the theme's
 * painted fallback stays.
 */
export function LiquidGlass({
  host,
  cardRef,
  scale,
}: {
  host: Window | null;
  cardRef: RefObject<HTMLDivElement | null>;
  scale: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const redraw = useRef<(() => void) | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const root = cardRef.current;
    if (!canvas || !root || !host) return;

    let lens: LiquidLens;
    try {
      lens = new LiquidLens(canvas);
    } catch (e) {
      console.error("flux: liquid glass unavailable", e);
      return;
    }

    let live = true;
    let running = false;
    let again = false;

    const draw = async () => {
      // One at a time; a move during a draw asks for exactly one more.
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        do {
          again = false;
          const [at, size] = await Promise.all([host.innerPosition(), host.innerSize()]);
          if (!live || size.width < 2 || size.height < 2) return;
          const buf = await invoke<ArrayBuffer>("wallpaper_region", {
            x: at.x - LENS_MARGIN,
            y: at.y - LENS_MARGIN,
            width: size.width + LENS_MARGIN * 2,
            height: size.height + LENS_MARGIN * 2,
          });
          if (!live) return;

          canvas.width = size.width;
          canvas.height = size.height;
          // Canvas pixels per CSS pixel. Measured, not `devicePixelRatio`: this
          // webview lays out finer than Windows reports (see `fit` in
          // WidgetWindow), and the canvas has to line up with the card exactly.
          const px = size.width / Math.max(window.innerWidth, 1);

          const card = root.querySelector<HTMLElement>('[data-part="card"]') ?? root;
          const rect = card.getBoundingClientRect();
          const drawn = rect.width / Math.max(card.offsetWidth, 1);
          const radius = parseFloat(getComputedStyle(card).borderTopLeftRadius) || 0;

          const { width, height, pixels } = parseRegion(buf);
          lens.setPicture(width, height, pixels, BLUR * px * drawn);
          lens.draw(
            {
              x: rect.left * px,
              y: rect.top * px,
              width: rect.width * px,
              height: rect.height * px,
              radius: radius * drawn * px,
              bezel: BEZEL * drawn * px,
            },
            px * drawn,
          );
          root.dataset.liquid = "live";
        } while (again && live);
      } catch (e) {
        console.error("flux: liquid glass draw failed", e);
        delete root.dataset.liquid;
      } finally {
        running = false;
      }
    };

    void draw();

    let frame = 0;
    const soon = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => void draw());
    };
    const moved = host.onMoved(soon);
    const resized = host.onResized(soon);
    const observer = new ResizeObserver(soon);
    observer.observe(root);
    const timer = window.setInterval(soon, RECHECK_MS);
    redraw.current = soon;

    return () => {
      live = false;
      redraw.current = null;
      cancelAnimationFrame(frame);
      window.clearInterval(timer);
      observer.disconnect();
      void moved.then((off) => off());
      void resized.then((off) => off());
      delete root.dataset.liquid;
      lens.dispose();
    };
  }, [host, cardRef]);

  // The user's size is a transform, which no observer sees; it usually resizes
  // the window too, but not always by a pixel, so a new scale draws again.
  useEffect(() => {
    redraw.current?.();
  }, [scale]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-part="liquid-glass"
      className="pointer-events-none fixed inset-0 -z-10 h-full w-full"
    />
  );
}
