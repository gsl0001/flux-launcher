import { useEffect, useRef } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

export default function LiquidBackdrop({ shown }: { shown: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const refresh = useRef<(() => void) | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !isTauri()) return;
    const host = getCurrentWindow();
    const solid = window.matchMedia("(forced-colors: active), (prefers-reduced-transparency: reduce)");
    let active = true;
    let running = false;
    let pending = false;
    let frame = 0;
    let painted: { geometry: string; revision: number } | undefined;

    const draw = async () => {
      if (running || solid.matches) return;
      running = true;
      try {
        while (pending && active && !solid.matches) {
          pending = false;
          const [at, size] = await Promise.all([host.innerPosition(), host.innerSize()]);
          if (!active || solid.matches || size.width < 2 || size.height < 2) break;
          const geometry = `${at.x},${at.y},${size.width},${size.height}`;
          const buf = await invoke<ArrayBuffer>("wallpaper_backdrop", {
            x: at.x, y: at.y, width: size.width, height: size.height,
            knownRevision: painted?.geometry === geometry ? painted.revision : null,
          });
          if (!active || solid.matches || buf.byteLength === 0) continue;
          const header = new DataView(buf);
          const revision = header.getUint32(0, true);
          const width = header.getUint32(4, true);
          const height = header.getUint32(8, true);
          const pixels = new ImageData(new Uint8ClampedArray(buf, 12), width, height);
          const ctx = canvas.getContext("2d");
          if (!ctx) break;
          canvas.width = width;
          canvas.height = height;
          ctx.putImageData(pixels, 0, 0);
          painted = { geometry, revision };
        }
      } catch (error) {
        if (active) console.error("flux: liquid wallpaper unavailable", error);
      } finally {
        running = false;
      }
    };

    const schedule = () => {
      pending = true;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        void draw();
      });
    };
    refresh.current = schedule;
    const listeners = [host.onMoved(schedule), host.onResized(schedule)];
    solid.addEventListener("change", schedule);
    // Prepare the first backdrop while the launcher is hidden.
    pending = true;
    void draw();

    return () => {
      active = false;
      refresh.current = null;
      cancelAnimationFrame(frame);
      solid.removeEventListener("change", schedule);
      for (const listener of listeners) void listener.then((unlisten) => unlisten());
    };
  }, []);

  useEffect(() => {
    if (shown) refresh.current?.();
  }, [shown]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-flux-liquid-ground=""
      data-lpart="backdrop"
      className="pointer-events-none absolute inset-0 h-full w-full"
    />
  );
}
