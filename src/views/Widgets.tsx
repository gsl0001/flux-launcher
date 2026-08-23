import { useEffect, useRef, useState } from "react";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";

import { ClockCard, LaunchCard, RecentCard, SystemCard, WeatherCard } from "../components/WidgetCards";
import { getConfig, setWidgetPosition, type FluxConfig } from "../lib/commands";

/**
 * The desktop widget layer.
 *
 * Its own window, sitting at the bottom of the z-order — see `widgets.rs`. That
 * makes it the one part of Flux that is on screen when nothing is happening, so
 * everything here is written for the glance you give it in passing: no
 * interaction it demands, nothing that moves for attention.
 *
 * This file owns three things and delegates the rest: which cards are on, where
 * the window sits, and how tall it needs to be. The cards themselves are in
 * `WidgetCards` and know nothing about any of that.
 */

/**
 * The window this panel is in, or `null` outside Tauri.
 *
 * `npm run dev` runs this bundle in a plain browser — the same case `Overlay`
 * already handles for the version string — and there `getCurrentWindow` throws
 * on an internals lookup rather than returning anything. Sizing and position
 * are the two things that have no meaning without a window, so both callers
 * simply do nothing.
 */
const hostWindow = () => {
  try {
    return getCurrentWindow();
  } catch {
    return null;
  }
};

/** Panel width, matching `widgets.rs`. The cards lay out to one column. */
const WIDTH = 300;

/** Bounds for the self-measured height. The floor keeps a panel with every card
 *  switched off from collapsing to an invisible sliver you cannot find to drag;
 *  the ceiling keeps five cards on a short screen from running off the bottom. */
const MIN_HEIGHT = 120;
const MAX_HEIGHT = 900;

/** How long the panel sits still before its new position is written. Dragging
 *  fires `onMoved` for every pixel, and a config file rewritten a hundred times
 *  a second is a config file that will eventually be caught half-written. */
const SETTLE_MS = 400;

/** Every card, in the order the panel stacks them. The config stores *which*
 *  are on; this decides the order, so switching one on never rearranges the
 *  others. */
const CARDS = ["clock", "weather", "system", "launch", "recent"] as const;

export function Widgets() {
  const [config, setConfig] = useState<FluxConfig | null>(null);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    getConfig().then(
      (cfg) => live && setConfig(cfg),
      // No config means no cards and no crash: the panel draws its empty state,
      // which is still something the user can drag out of the way or switch off.
      (e) => console.error("flux: widget config failed", e),
    );
    return () => {
      live = false;
    };
  }, []);

  // The window is sized to its content rather than to a guess in Rust: how tall
  // the panel is depends on which cards are on, and Rust would have to
  // duplicate the layout to know. `ResizeObserver` rather than a one-shot
  // measurement because the cards fill in asynchronously — the launch strip
  // gains a row when the app index lands, and the weather card grows when the
  // forecast does.
  useEffect(() => {
    const node = panel.current;
    if (!node) return;

    const fit = () => {
      const height = Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.ceil(node.scrollHeight)));
      hostWindow()
        ?.setSize(new LogicalSize(WIDTH, height))
        .catch((e) => console.error("flux: widget resize failed", e));
    };

    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    return () => observer.disconnect();
  }, [config]);

  // Where the user drags it is where it stays, across restarts. The write is
  // debounced to the moment the panel stops moving, and it goes through a
  // command that touches only these two fields — see `set_widget_position`.
  useEffect(() => {
    const host = hostWindow();
    if (!host) return;

    let timer: number | undefined;
    const unlisten = host.onMoved(({ payload }) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        // Physical pixels come off the event; the config stores logical ones so
        // the panel lands in the same place on a display with another scale.
        const scale = window.devicePixelRatio || 1;
        setWidgetPosition(payload.x / scale, payload.y / scale).catch((e) =>
          console.error("flux: widget position save failed", e),
        );
      }, SETTLE_MS);
    });

    return () => {
      window.clearTimeout(timer);
      void unlisten.then((off) => off());
    };
  }, []);

  const enabled = CARDS.filter((card) => config?.widget_cards.includes(card));

  return (
    // `h-screen` and not `h-full`: this is the whole window, and the window is
    // sized to this element's content by the effect above. The panel draws its
    // own rounded surface because the window itself is transparent and
    // undecorated.
    <div
      ref={panel}
      className="flex h-screen flex-col gap-4 rounded-2xl border px-5 pb-5 pt-2"
      style={{
        background: "var(--panel-bg)",
        borderColor: "var(--panel-border)",
        backdropFilter: "blur(var(--panel-blur))",
      }}
    >
      {/* The drag handle, and the only part of the panel that moves the window.
          A whole-panel drag region would swallow the clicks the launch strip and
          the recent list are made of; a strip at the top is the same bargain
          every floating palette makes, and the grabber says which part it is. */}
      <div
        data-tauri-drag-region
        title="Drag to move"
        className="flex h-4 shrink-0 cursor-grab items-center justify-center active:cursor-grabbing"
      >
        <span aria-hidden="true" className="h-1 w-8 rounded-full bg-white/15" />
      </div>

      {config && enabled.length === 0 ? (
        <p className="text-xs text-[var(--text-tertiary)]">
          No widgets are switched on. Pick some in Settings → General → Desktop.
        </p>
      ) : (
        enabled.map((card) => (
          <div key={card}>
            {card === "clock" && <ClockCard />}
            {card === "weather" && <WeatherCard place={config?.weather_place ?? ""} />}
            {card === "system" && <SystemCard />}
            {card === "launch" && <LaunchCard pins={config?.pins ?? []} />}
            {card === "recent" && <RecentCard />}
          </div>
        ))
      )}
    </div>
  );
}

export default Widgets;
