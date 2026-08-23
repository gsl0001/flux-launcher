import { useEffect, useRef, useState } from "react";
import { currentMonitor, getCurrentWindow } from "@tauri-apps/api/window";
import { PhysicalPosition, PhysicalSize } from "@tauri-apps/api/dpi";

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

/** Panel width, matching `widgets.rs`. The cards lay out to one column, and
 *  360 is what the widget language needs: a 52px launch tile times four, plus
 *  its gaps and the 24px card padding, comes to exactly this. */
const WIDTH = 360;

/** The floor keeps a panel with every card switched off from collapsing to an
 *  invisible sliver you cannot find to drag. There is no constant ceiling: the
 *  screen is the ceiling, measured below — a fixed one clipped the last card
 *  off the moment all five were switched on. */
const MIN_HEIGHT = 120;

/** How far the panel sits from the top-right corner on its first run, in the
 *  panel's own CSS pixels. After that it is wherever the user dragged it. */
const MARGIN = 24;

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
  /** True once the panel has parked itself, so a later re-measure never moves
   *  a panel the user has since dragged somewhere they want it. */
  const parked = useRef(false);
  /** The monitor, asked for once. */
  const screen = useRef<Awaited<ReturnType<typeof currentMonitor>> | null>(null);
  /** Whether the config already carries a position. Null while unknown, which
   *  is why parking waits for the config rather than racing it. */
  const placed = config !== null && config.widget_x === null && config.widget_y === null;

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

    const fit = async () => {
      const host = hostWindow();
      if (!host) return;

      // Physical pixels, converted with the webview's OWN ratio rather than
      // logical ones converted with the window manager's. The two disagree
      // here — this webview lays out about 1.22x finer than Windows reports —
      // and a logical size came back short enough to clip the last card.
      const dpr = window.devicePixelRatio || 1;

      try {
        // Cached: the monitor does not change between two resizes, and asking
        // for it is a round trip to Rust that the measurement below must not
        // wait behind.
        screen.current ??= await currentMonitor();
        const monitor = screen.current;

        // The screen is the ceiling, less a margin at each end. Without this a
        // fixed cap decided how many cards could ever be switched on.
        const ceiling = monitor ? monitor.size.height / dpr - MARGIN * 2 : Infinity;
        // Measured AFTER the awaits, never before: two resizes can be in
        // flight at once — the cards fill in one after another — and a height
        // read before the wait is stale by the time it is applied. The last
        // one to arrive would then shrink the panel back and clip the card
        // that had just appeared.
        const wanted = Math.ceil(node.getBoundingClientRect().height);
        const height = Math.max(MIN_HEIGHT, Math.min(ceiling, wanted));
        const size = new PhysicalSize(Math.round(WIDTH * dpr), Math.round(height * dpr));

        await host.setSize(size);

        // First run only: put it where a widget panel belongs. Afterwards the
        // saved position wins, and Rust has already applied it — moving the
        // panel out from under the user would be worse than a poor default.
        if (!parked.current && placed && monitor) {
          parked.current = true;
          await host.setPosition(
            new PhysicalPosition(
              monitor.position.x + monitor.size.width - size.width - Math.round(MARGIN * dpr),
              monitor.position.y + Math.round(MARGIN * dpr),
            ),
          );
        }
      } catch (e) {
        console.error("flux: widget resize failed", e);
      }
    };

    void fit();
    const observer = new ResizeObserver(() => void fit());
    observer.observe(node);
    return () => observer.disconnect();
  }, [config, placed]);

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
        // Stored exactly as the event reports it — physical pixels — because
        // that is the unit the window manager and this webview agree on.
        setWidgetPosition(payload.x, payload.y).catch((e) =>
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
    // No surface of its own: every card draws the material, so a panel behind
    // them would be a second pane of glass behind five panes of glass. What is
    // left here is spacing — which is the whole of the stack's design.
    //
    // Height is the content's, never the viewport's: the window is sized to
    // this element by the effect above, so anything that pins the element to
    // the window makes that measurement circular.
    <div ref={panel} className="flex flex-col gap-3.5 pt-1">
      {/* The drag handle, and the only part of the panel that moves the window.
          A whole-panel drag region would swallow the clicks the launch strip and
          the recent list are made of; a grabber at the top is the same bargain
          every floating palette makes, and its shape says which part it is. */}
      <div
        data-tauri-drag-region
        title="Drag to move"
        className="flex h-5 shrink-0 cursor-grab items-center justify-center active:cursor-grabbing"
      >
        <span
          aria-hidden="true"
          className="h-[5px] w-9 rounded-full"
          style={{ background: "rgb(235 235 245 / 0.3)" }}
        />
      </div>

      {config && enabled.length === 0 ? (
        <p
          className="rounded-[26px] px-6 py-5 text-[13px]"
          style={{
            background: "rgb(28 28 30 / 0.72)",
            backdropFilter: "blur(28px)",
            boxShadow: "0 12px 34px rgb(0 0 0 / 0.34)",
            color: "rgb(235 235 245 / 0.6)",
          }}
        >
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
