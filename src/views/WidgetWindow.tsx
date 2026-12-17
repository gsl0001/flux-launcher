import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { currentMonitor, getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { PhysicalPosition, PhysicalSize } from "@tauri-apps/api/dpi";

import {
  AudioCard,
  ClockCard,
  LaunchCard,
  RecentCard,
  SystemCard,
  TasksCard,
  ToolsCard,
  WeatherCard,
  WorkspaceCard,
} from "../components/WidgetCards";
import { startsADrag } from "../lib/dragRegion";
import { markRegions, widgetGrid } from "../lib/regions";
import { USER_THEME_PREFIX } from "../lib/widgetTheme";
import { themePaint } from "../lib/themePaint";
import { useThemeStatus } from "../lib/themeStatus";
import { useThemeWatchdog } from "../lib/themeWatchdog";
import { useUserTheme } from "../lib/useUserTheme";
import {
  GRIP,
  clampRadius,
  gripSpots,
  parseShape,
  readRadius,
  type WidgetShape,
} from "../lib/widgetShape";
import {
  WIDGETS_CHANGED_EVENT,
  getConfig,
  openWidgetSettings,
  setWidgetPosition,
  setWidgetScale,
  setWidgetShape,
  type FluxConfig,
} from "../lib/commands";

/**
 * One desktop widget, in one window.
 *
 * Each card the user switches on gets a window of its own — see `widgets.rs` —
 * so they can be placed apart: the clock in one corner, the meters in another.
 * This file is the frame around a single card: it works out which card it is,
 * makes the window fit that card exactly, and owns the three gestures a widget
 * has (drag to move, drag the corner to resize, right-click for settings).
 *
 * Nothing here draws a surface. The window is transparent and the card carries
 * the material, so what the user sees is the card's own rounded shape on their
 * wallpaper and nothing else.
 */

/** A card that has nothing to say is still a window the user has to be able to
 *  find and drag, so it never collapses below this. */
const MIN_HEIGHT = 96;

/** The screen's edge, less this, is the tallest a card may grow. */
const MARGIN = 24;

/** How far the corner can pull a card. Below the floor the text stops being
 *  readable at arm's length; above the ceiling one card owns a third of the
 *  screen, which is a window, not furniture. */
const MIN_SCALE = 0.8;
const MAX_SCALE = 1.8;

/** AX-8's keyboard steps: a pixel, ten pixels with Shift, and one step of size
 *  per Ctrl+arrow — twenty presses from the floor to the ceiling. */
const NUDGE = 1;
const NUDGE_FAR = 10;
const SCALE_STEP = 0.05;

/** How long the keys have to stop before the new place or size is written. The
 *  same debounce the drag uses, for the same reason: the config is a file. */
const SAVE_MS = 400;

/** The corner marks' colour, from the theme rather than from here.
 *
 *  It was a literal near-white until the themes gained light cards, which is
 *  exactly the shade you cannot see on one: on `paper` and `dawn` the grip and
 *  the resize corner were white on cream, so the two gestures a widget has had
 *  no visible handles at all. `--w-mark` is what each theme sets for this. */
const MARK = "var(--w-mark)";

/** A size the config can be trusted to hold. The file is hand-editable and the
 *  value is a bare number, so a typo would otherwise open a card at 40x. */
const clampScale = (n: number) =>
  Number.isFinite(n) ? Math.min(MAX_SCALE, Math.max(MIN_SCALE, n)) : 1;

/**
 * The window this card is in, or `null` outside Tauri.
 *
 * `npm run dev` runs this bundle in a plain browser — the same case `Overlay`
 * already handles for the version string — and there `getCurrentWindow` throws
 * on an internals lookup. Sizing and position are the two things that have no
 * meaning without a window, so both callers simply do nothing.
 */
const hostWindow = () => {
  try {
    return getCurrentWindow();
  } catch {
    return null;
  }
};

const params = new URLSearchParams(window.location.search);
/** Which card this window draws, and where it lands before it is ever moved. */
const CARD = params.get("card") ?? "clock";

export function WidgetWindow() {
  const [config, setConfig] = useState<FluxConfig | null>(null);
  /** How big the user has pulled this card; 1 until they pull it. */
  const [scale, setScale] = useState(1);
  /** Whether the card is open. Deliberately not saved: a card is opened to
   *  answer a question and closed again, and one that came back expanded after
   *  a restart would be a card that had quietly grown. */
  const [expanded, setExpanded] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  /** The card's shape and layout size in CSS pixels, before the scale; the
   *  grips are placed from it. Width 0 until the first fit has measured. */
  const [shape, setShape] = useState<{
    shape: WidgetShape;
    radius: number;
    width: number;
    height: number;
  }>({ shape: "rect", radius: 0, width: 0, height: 0 });
  /** What `fit` last sent, so an unchanged card neither crosses the bridge nor
   *  re-renders. */
  const sentShape = useRef("");
  /** The monitor, asked for once. */
  const screen = useRef<Awaited<ReturnType<typeof currentMonitor>> | null>(null);

  useEffect(() => {
    let live = true;
    getConfig().then(
      (cfg) => {
        if (!live) return;
        setConfig(cfg);
        setScale(clampScale(cfg.widget_scale?.[CARD] ?? 1));
      },
      // No config means the card draws whatever it can without one, rather than
      // a blank window the user cannot even drag out of the way.
      (e) => console.error("flux: widget config failed", e),
    );
    return () => {
      live = false;
    };
  }, []);

  // Settings, the pin picker and the row stepper all write the same file from
  // other windows, and a widget reads it only when it opens. Rust says so when
  // it happens, and the card re-reads — which is what makes a theme change
  // reach a widget that is already on the desktop.
  useEffect(() => {
    let live = true;
    const reread = () =>
      getConfig().then(
        (next) => live && setConfig(next),
        (e) => console.error("flux: widget config re-read failed", e),
      );

    let stop: (() => void) | undefined;
    // Outside Tauri there is no event bus, and the card simply keeps whatever
    // it first loaded.
    listen(WIDGETS_CHANGED_EVENT, reread)
      .then((off) => (live ? (stop = off) : off()))
      .catch((e) => console.error("flux: widget change listener failed", e));

    return () => {
      live = false;
      stop?.();
    };
  }, []);

  // A theme file, when one is picked (shared with the launcher, which can
  // wear the same theme).
  const themeFile = useUserTheme(config?.widget_theme);
  const themeStatus = useThemeStatus();
  const paint = themePaint(config?.widget_theme, themeFile, config?.high_contrast, themeStatus);
  useThemeWatchdog(paint, true);
  const theme = paint.base;

  // The window is sized to the card rather than to a guess in Rust: how tall a
  // card is depends on what it has to show, and Rust would have to duplicate
  // the layout to know.
  const fit = useCallback(async () => {
    const node = card.current;
    const host = hostWindow();
    if (!node || !host) return;

    // Physical pixels, converted with the webview's OWN ratio rather than
    // logical ones converted with the window manager's. The two disagree
    // here — this webview lays out about 1.22x finer than Windows reports —
    // and a logical size came back short enough to clip the card.
    const dpr = window.devicePixelRatio || 1;

    try {
      // Cached: the monitor does not change between two resizes, and asking
      // for it is a round trip to Rust the measurement must not wait behind.
      screen.current ??= await currentMonitor();
      const monitor = screen.current;

      const ceiling = monitor ? monitor.size.height / dpr - MARGIN * 2 : Infinity;
      // Measured AFTER the awaits, never before: two resizes can be in flight
      // at once, and a height read before the wait is stale by the time it is
      // applied — the later one would shrink the card back over content that
      // had just appeared.
      //
      // The rect rather than the layout box, because the user's size is a
      // transform: this is the card as drawn, which is what the window has to
      // be.
      const rect = node.getBoundingClientRect();
      const height = Math.max(MIN_HEIGHT, Math.min(ceiling, Math.ceil(rect.height)));
      const size = new PhysicalSize(Math.round(rect.width * dpr), Math.round(height * dpr));

      // Size only. Where a never-moved card lands is Rust's to decide — it
      // is the one that can see the other cards' heights, and stacking a
      // column from inside one of its windows is guesswork.
      await host.setSize(size);

      const cardEl = node.querySelector<HTMLElement>('[data-part~="card"]');
      if (!cardEl) return;
      const style = getComputedStyle(cardEl);
      const kind = parseShape(style.getPropertyValue("--w-shape"));
      const cardWidth = cardEl.offsetWidth;
      const cardHeight = cardEl.offsetHeight;
      const radius = readRadius(style.borderTopLeftRadius, cardWidth, cardHeight);
      const drawnBox = cardEl.getBoundingClientRect();
      // The card is drawn under the wrapper's scale transform. Measured rather
      // than read from state, so `fit` keeps no dependencies.
      const drawn = cardWidth > 0 ? drawnBox.width / cardWidth : 1;
      const physicalRadius = clampRadius(radius, cardWidth, cardHeight) * drawn * dpr;
      const physicalRect: [number, number, number, number] = [
        drawnBox.left * dpr,
        drawnBox.top * dpr,
        drawnBox.width * dpr,
        drawnBox.height * dpr,
      ];
      setShape((prev) =>
        prev.shape === kind &&
        prev.radius === radius &&
        prev.width === cardWidth &&
        prev.height === cardHeight
          ? prev
          : { shape: kind, radius, width: cardWidth, height: cardHeight },
      );
      // A rect has no region, so its size never needs to cross the bridge: a
      // scale drag would otherwise send one call per frame.
      const key = kind === "rect" ? "rect" : JSON.stringify([kind, physicalRadius, physicalRect]);
      if (key === sentShape.current) return;
      // Claimed before the await, so a second fit in flight does not send it too.
      sentShape.current = key;
      try {
        await setWidgetShape(kind, physicalRadius, physicalRect);
      } catch (e) {
        sentShape.current = "";
        throw e;
      }
    } catch (e) {
      console.error("flux: widget resize failed", e);
    }
  }, []);

  // `ResizeObserver` because the content fills in asynchronously — the launch
  // strip gains a row when the app index lands.
  useEffect(() => {
    const node = card.current;
    if (!node) return;
    const observer = new ResizeObserver(() => void fit());
    observer.observe(node);
    return () => observer.disconnect();
  }, [fit]);

  // A transform leaves the layout box alone, so the observer above never sees a
  // resize gesture. Scale asks for its own fit. So does the theme: a switch, a
  // file reload or high contrast can change the card's shape and not its size.
  // And the shape itself: the radius a fit reads under `data-shape="circle"` is
  // the 50% Flux draws, so leaving a circle needs one more read once it is gone.
  useEffect(() => {
    void fit();
  }, [fit, config, scale, theme, paint.css, shape.shape]);

  // A move to a monitor with another scale changes the physical size of
  // everything `fit` sent. The query matches one ratio, so it is re-armed with
  // the new one each time it fires.
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    let query: MediaQueryList | null = null;
    const changed = () => {
      void fit();
      arm();
    };
    const arm = () => {
      query?.removeEventListener("change", changed);
      query = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      query.addEventListener("change", changed);
    };
    arm();
    return () => query?.removeEventListener("change", changed);
  }, [fit]);

  // Theme contract: mark regions the theme's template leaves out (see
  // regions.ts). Again whenever the card's content changes (opened, loaded),
  // and whenever the theme does, since a theme changes the template without
  // touching the DOM. And on resize: a template set inside a media query
  // changes with the window and nothing else.
  useLayoutEffect(() => {
    const root = card.current;
    if (!root) return;
    const mark = () => {
      const grid = widgetGrid(root);
      if (grid) markRegions(grid);
    };
    mark();
    const watch = new MutationObserver(mark);
    watch.observe(root, { childList: true, subtree: true });
    window.addEventListener("resize", mark);
    return () => {
      watch.disconnect();
      window.removeEventListener("resize", mark);
    };
  }, [theme, paint.css, expanded]);

  // Where the user drags it is where it stays, across restarts. The write is
  // debounced to the moment the card stops moving, and it goes through a
  // command that touches only this card's entry — see `set_widget_position`.
  //
  // Only a *dragged* move counts. `onMoved` cannot tell a drag from the
  // placement Rust does when it stacks the column, so without the pointer check
  // every card saved the spot it had just been given, was then treated as
  // "placed", and dropped out of the stack — one card ended up marooned in the
  // middle of the screen. A move that no pointer started is not the user's.
  //
  // And not merely *a* pointer: one that came down on the grip. Any press at
  // all used to arm this, which left the same bug one step further back. The
  // launch strip's row stepper and its orientation button both change the
  // card's width; `reflow` places the column from the right edge, so a width
  // that changes moves the window, `onMoved` fired while the press was still
  // inside its window, and pressing a button on the strip quietly wrote a
  // position the user never chose — pinning it out of the stack for good, with
  // nothing in the UI to undo it. The grip is the only thing that can move this
  // window, so it is the only thing that may claim a move as the user's — see
  // `startsADrag`, which is a module of its own so that rule has a test.
  useEffect(() => {
    const host = hostWindow();
    if (!host) return;

    let dragging = false;
    let timer: number | undefined;
    let release: number | undefined;

    const down = (e: PointerEvent) => {
      dragging = startsADrag(e.target);
    };
    // Deferred, because the last `onMoved` of a drag lands after the button is
    // already up — clearing the flag synchronously would lose the final spot.
    // `pointercancel` counts as an up: a native window drag can swallow the
    // real one, and a flag left raised makes the next programmatic move look
    // like the user's.
    const up = () => {
      window.clearTimeout(release);
      release = window.setTimeout(() => (dragging = false), 500);
    };
    window.addEventListener("pointerdown", down);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);

    const unlisten = host.onMoved(({ payload }) => {
      if (!dragging) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        // Stored exactly as the event reports it — physical pixels — because
        // that is the unit the window manager and this webview agree on.
        setWidgetPosition(CARD, payload.x, payload.y).catch((e) =>
          console.error("flux: widget position save failed", e),
        );
      }, 400);
    });

    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(release);
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      void unlisten.then((off) => off());
    };
  }, []);

  /**
   * The resize gesture, run here rather than by the window manager.
   *
   * A native corner drag would fight the card: the card measures itself and
   * asks for that exact height whenever its content changes, so whatever the
   * user pulled would be taken back a moment later. Scaling the card instead
   * lets the two agree — the user says how big it is drawn, and the card still
   * decides how tall that drawing has to be.
   *
   * Pointer capture, so the gesture survives the pointer leaving the window,
   * which it does at once when the card is being made smaller.
   */
  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();

    const handle = event.currentTarget;
    const startX = event.clientX;
    const startY = event.clientY;
    const startScale = scale;
    // The card's own drawn width, measured now rather than assumed: cards are
    // no longer all the same width, and a drag has to mean the same fraction of
    // a 66px standing strip as of a 360px column.
    const startWidth = card.current?.getBoundingClientRect().width ?? 0;
    let latest = startScale;
    handle.setPointerCapture(event.pointerId);

    const move = (e: PointerEvent) => {
      // A corner, not an edge: the card keeps its proportions and follows
      // whichever axis the pointer has travelled furthest along, so pulling
      // downwards works as well as pulling sideways.
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      const delta = Math.abs(dx) >= Math.abs(dy) ? dx : dy;
      if (startWidth <= 0) return;
      latest = clampScale((startScale * (startWidth + delta)) / startWidth);
      setScale(latest);
    };

    const stop = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", stop);
      handle.removeEventListener("pointercancel", stop);
      // Written once, at the end: the config is a file, and a write per pointer
      // move would be a hundred of them for one gesture.
      if (latest === startScale) return;
      setWidgetScale(CARD, latest).catch((e) =>
        console.error("flux: widget size save failed", e),
      );
    };

    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", stop);
    handle.addEventListener("pointercancel", stop);
  };

  /**
   * AX-8: the same two gestures, from the keyboard, while the grip has focus.
   *
   * A widget is placed and sized by dragging two 22px marks with a pointer, and
   * AX-8 names "resizing and repositioning desktop widgets" as one of the five
   * things that must work without a mouse. Arrows move it a pixel, Shift moves
   * it ten — the step every drawing tool uses, so nothing has to be learned —
   * and Ctrl+arrows size it, which is the corner's gesture on the same keys.
   *
   * The position is read back from the window rather than tracked here: Rust
   * places a never-moved card, and a counter starting at zero would teleport it
   * to the corner on the first key. The save is the same debounce the drag uses,
   * so holding an arrow down writes the file once.
   */
  /**
   * One debounce per thing being written, not one between them.
   *
   * They shared a timer, and the two gestures are on the same keys: Ctrl+→ then
   * → within the debounce cleared the size's pending write and saved only the
   * position, so a card the user had just grown came back its old size. The
   * config has separate entries for the two (`set_widget_scale`,
   * `set_widget_position`); so does this.
   */
  const moveTimer = useRef<number | undefined>(undefined);
  const scaleTimer = useRef<number | undefined>(undefined);
  /**
   * Where the last key put it, which is not the same question as where the
   * window manager says it is.
   *
   * `outerPosition` is a round trip, and a held-down arrow fires faster than one
   * completes — five presses each read the same starting point and each set the
   * window one pixel along, so the card moved one pixel for five presses. The
   * running total is kept here and the window is asked only for the first move
   * of a run.
   */
  const nudgedTo = useRef<{ x: number; y: number } | null>(null);
  /**
   * The presses that have not been applied yet, as one delta.
   *
   * A chain of one promise per press was the first fix for the round trip being
   * slower than the key repeat, and it made the *positions* right at the cost
   * of making the queue unbounded: a second of a held arrow is thirty links
   * that all still have to be walked after the key comes up, so the card kept
   * crawling long after the user stopped. Coalescing keeps both — the run in
   * flight drains whatever has arrived since it started, so thirty presses are
   * one or two round trips and still land thirty pixels along.
   */
  const pendingNudge = useRef({ dx: 0, dy: 0 });
  const draining = useRef(false);
  /** Dropped rather than finished when the card goes away: every step of a
   *  drain touches a window that is closing. */
  const mounted = useRef(true);
  useEffect(() => {
    // Set on the way in as well as cleared on the way out. StrictMode runs
    // setup, cleanup, setup, so an effect that only ever cleared this left the
    // flag false for the life of the card and the arrow keys did nothing at all
    // under `npm run dev`.
    mounted.current = true;
    return () => {
      mounted.current = false;
      pendingNudge.current = { dx: 0, dy: 0 };
      window.clearTimeout(moveTimer.current);
      window.clearTimeout(scaleTimer.current);
    };
  }, []);

  const drainNudges = async (host: NonNullable<ReturnType<typeof hostWindow>>) => {
    if (draining.current) return;
    draining.current = true;
    try {
      while (mounted.current && (pendingNudge.current.dx || pendingNudge.current.dy)) {
        const { dx, dy } = pendingNudge.current;
        pendingNudge.current = { dx: 0, dy: 0 };
        try {
          const at = nudgedTo.current ?? (await host.outerPosition());
          const x = at.x + dx;
          const y = at.y + dy;
          nudgedTo.current = { x, y };
          await host.setPosition(new PhysicalPosition(x, y));
          window.clearTimeout(moveTimer.current);
          moveTimer.current = window.setTimeout(() => {
            // The run is over: the next key asks the window where it is, so a
            // drag or a placement in between is not overwritten by a stale total.
            nudgedTo.current = null;
            setWidgetPosition(CARD, x, y).catch((err) =>
              console.error("flux: widget position save failed", err),
            );
          }, SAVE_MS);
        } catch (err) {
          // Per step, not per run. A failure used to end the drain and take
          // the whole queue with it, so one refused move dropped every press
          // that had arrived while it was in flight — during a held arrow,
          // that is most of them. The running total goes too: the window is no
          // longer where this thought it was, so the next step asks it.
          console.error("flux: widget move failed", err);
          nudgedTo.current = null;
        }
      }
    } finally {
      draining.current = false;
    }
  };

  const onGripKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key === "Enter" || e.key === " ") {
      // The card's own click, from the one element that can hold focus. Without
      // it the expanded state is pointer-only (AX-9).
      e.preventDefault();
      setExpanded((open) => !open);
      return;
    }
    const axis =
      e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
    if (axis === 0) return;
    const horizontal = e.key === "ArrowLeft" || e.key === "ArrowRight";
    e.preventDefault();

    if (e.ctrlKey) {
      // Right and up grow it, left and down shrink it — the vertical axis is
      // inverted against the move, where down means further down the screen.
      const next = clampScale(scale + (horizontal ? axis : -axis) * SCALE_STEP);
      if (next === scale) return;
      setScale(next);
      window.clearTimeout(scaleTimer.current);
      scaleTimer.current = window.setTimeout(() => {
        setWidgetScale(CARD, next).catch((err) =>
          console.error("flux: widget size save failed", err),
        );
      }, SAVE_MS);
      return;
    }

    const host = hostWindow();
    if (!host) return;
    const step = (e.shiftKey ? NUDGE_FAR : NUDGE) * axis;
    const dx = horizontal ? step : 0;
    const dy = horizontal ? 0 : step;

    // Serialised, not fired in parallel. Five presses inside one round trip all
    // read the same starting point and all set the window one pixel along — the
    // card moves once for five keys. The delta accumulates and the drain below
    // applies whatever it finds, so each press still counts.
    pendingNudge.current = {
      dx: pendingNudge.current.dx + dx,
      dy: pendingNudge.current.dy + dy,
    };
    void drainNudges(host);
  };

  // The wrapper's box is the card's layout box, so these are CSS pixels before
  // the scale transform, as `gripSpots` expects. Set from the right and bottom
  // edges: the measured size is rounded to whole pixels, and a rect card's
  // grips then land exactly where the classes put them.
  const placed = shape.width > 0;
  const spots = gripSpots(
    shape.shape,
    shape.width,
    shape.height,
    clampRadius(shape.radius, shape.width, shape.height),
  );
  const moveAt = { right: shape.width - spots.move.left - GRIP, top: spots.move.top };
  const resizeAt = {
    right: shape.width - spots.resize.left - GRIP,
    bottom: shape.height - spots.resize.top - GRIP,
  };

  // The corner grip owns native dragging because Windows swallows mouseup
  // during a move. The rest of the card can then still open on click.
  return (
    <div
      onClick={(e) => {
        // The launch tiles, its search field, the recent rows and the
        // expanded card's own Settings button all live inside this; none of
        // them means "open" — and a click that lands in a text box least of
        // all, since collapsing the card would take the box with it.
        if ((e.target as HTMLElement).closest("button, input")) return;
        setExpanded((open) => !open);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        openWidgetSettings().catch((err) => console.error("flux: settings failed", err));
      }}
      ref={card}
      // AX-9: the body is clickable and deliberately not focusable — the grip
      // is the card's one tab stop, and Enter on it does this.
      data-flux-key-equivalent="Enter"
      // Every card's colours are custom properties; this is what decides which
      // set they resolve to. One attribute, and the whole layer is redressed.
      // A theme file sits on top of its `base`, so it only has to say what it
      // changes; its own stylesheet is the `<style>` below.
      data-widget-theme={theme}
      data-user-theme={paint.user?.id.slice(USER_THEME_PREFIX.length)}
      data-shape={shape.shape}
      className="group relative flex cursor-pointer flex-col"
      // A transform rather than a width: one number carries the whole card,
      // including the things a width alone would leave at their old size — the
      // type, the meter tracks, the icon tiles, the corner radius.
      //
      // No width of its own: the card sets that, because it is the only thing
      // that knows whether it is a full column or a single tile standing on
      // end. Shrinking to fit is what lets `fit` below measure the difference.
      style={{ width: "max-content", transform: `scale(${scale})`, transformOrigin: "0 0" }}
    >
      {paint.css !== null && <style>{paint.css}</style>}
      {CARD === "clock" && <ClockCard expanded={expanded} />}
      {CARD === "weather" && (
        <WeatherCard
          place={config?.weather_place ?? ""}
          connected={config?.weather_connect ?? false}
          expanded={expanded}
        />
      )}
      {CARD === "system" && <SystemCard expanded={expanded} />}
      {CARD === "launch" && (
        <LaunchCard
          pins={config?.pins ?? []}
          columns={config?.launch_columns ?? 5}
          vertical={config?.launch_vertical ?? false}
          expanded={expanded}
        />
      )}
      {CARD === "recent" && <RecentCard expanded={expanded} />}
      {CARD === "audio" && <AudioCard expanded={expanded} />}
      {CARD === "tools" && (
        <ToolsCard tools={config?.widget_tools ?? []} expanded={expanded} />
      )}
      {CARD === "tasks" && <TasksCard expanded={expanded} />}
      {CARD === "workspace" && (
        <WorkspaceCard workspaces={config?.workspaces ?? []} expanded={expanded} />
      )}

      {/* The grip at the head of the card and the resize corner at its foot,
          on the diagonal — a widget is picked up from the top and pulled bigger
          from the bottom, which is the way every window on the desktop behind
          it behaves. Both stay nearly invisible until the pointer is over the
          card, because a widget is meant to be looked past.

          "deep" on the grip rather than a bare attribute: bare means "only a
          press on this exact element", and the element under the pointer here
          is the SVG inside it. */}
      {/* A button rather than a span, and the card's one focusable thing: AX-8
          asks for move and resize from the keyboard, and a gesture handle
          nothing can focus has nowhere to put the keys. It keeps the drag
          region — a press still starts a native window drag — and its label is
          where the keys are written down, because a widget has no room for a
          hint strip and no menu to hide one in. */}
      <button
        type="button"
        data-tauri-drag-region="deep"
        title="Drag to move"
        aria-label={`Move the ${CARD} widget. Arrow keys move it, Shift for ten pixels, Ctrl and the arrows resize it, Enter opens it.`}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onGripKeyDown}
        className={`absolute ${placed ? "" : "top-2.5 right-2.5 "}flex h-[22px] w-[22px] cursor-grab items-start justify-end opacity-15 transition-opacity duration-200 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--w-mark)] group-hover:opacity-60 active:cursor-grabbing`}
        style={placed ? { color: MARK, ...moveAt } : { color: MARK }}
      >
        <svg aria-hidden="true" width="10" height="14" viewBox="0 0 10 14" fill="currentColor">
          <circle cx="2" cy="2" r="1.3" />
          <circle cx="8" cy="2" r="1.3" />
          <circle cx="2" cy="7" r="1.3" />
          <circle cx="8" cy="7" r="1.3" />
          <circle cx="2" cy="12" r="1.3" />
          <circle cx="8" cy="12" r="1.3" />
        </svg>
      </button>

      <div
        data-tauri-drag-region="false"
        title="Drag to resize"
        onPointerDown={startResize}
        // A gesture that ends on the card still ends in a click, and a click on
        // the card opens it. Sizing something is not asking to see more of it.
        onClick={(e) => e.stopPropagation()}
        // A bigger target than the mark it draws: 12px of glyph is not
        // something to aim at, and the extra room comes out of the card's
        // padding, where nothing else is.
        className={`absolute ${placed ? "" : "right-2.5 bottom-2.5 "}flex h-[22px] w-[22px] cursor-nwse-resize items-end justify-end opacity-20 transition-opacity duration-200 group-hover:opacity-70`}
        style={placed ? { color: MARK, ...resizeAt } : { color: MARK }}
      >
        <svg
          aria-hidden="true"
          width="12"
          height="12"
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        >
          <path d="M11 4 4 11M11 8.5 8.5 11" />
        </svg>
      </div>
    </div>
  );
}

export default WidgetWindow;
