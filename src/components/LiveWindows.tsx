import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";

import AppIcon from "./AppIcon";
import Card from "./Card";
import hide from "../lib/hide";
import { useNotify } from "../lib/notify";
import useVisiblePoll from "../lib/useVisiblePoll";
import { useRefresh, useVisibility } from "../lib/RefreshProvider";
import { captureWindow, switchToWindow, type WindowInfo } from "../lib/commands";
import { switchMessage } from "../lib/sources/windows";
import {
  asked,
  markAsked,
  recall as recallShot,
  remember as rememberShot,
  shotKey,
  RECAPTURE_FLOOR_MS,
} from "../lib/shotCache";

/** Wide enough to recognise a window by its content, small enough that a
 *  full strip of captures stays cheap. */
const THUMB_WIDTH = 280;

/** This strip shares an opening with the rest of the overlay, so it keeps a
 *  worker in reserve. Four is the ceiling a showing may issue (PA-24). */
const CONCURRENCY = 3;

/** How often the tiles on screen are re-captured while "Live window previews"
 *  is on (PA-24, WS-27). */
const REFRESH_MS = 1000;

/** How long a clicked tile's lock-on plays before the switch. Matches the
 *  `flux-lock` keyframes in theme.css. */
const LOCK_MS = 260;

/** Re-exported for the strip's own tests. The floor lives with the timestamps
 *  it guards, in `shotCache`, because the background sweep answers to it too. */
export { RECAPTURE_FLOOR_MS };

/**
 * Which windows this pass should photograph.
 *
 * Pure, and separated from the component, because the rules are the product
 * decision and everything around them is plumbing:
 *
 * - a minimized window is never captured. There is nothing on screen to
 *   photograph, and its tile shows the remembered still instead (WS-28);
 * - a tile scrolled out of view is never captured, so a strip of thirty
 *   windows showing six tiles issues six captures, not thirty (WS-27);
 * - no window is asked again within `RECAPTURE_FLOOR_MS`, ever. The floor
 *   outlives a showing, so hiding and reopening the overlay inside two seconds
 *   does not flash a capture border across the desktop a second time (PA-24);
 * - with live previews off, which is the default, a tile is captured once per
 *   showing and again only when its window comes to the front (PA-24, WS-27);
 * - with them on, everything on screen refreshes every pass.
 *
 * The last two rules are separate on purpose: eligibility is per showing and
 * the floor is not, so a new showing makes a tile eligible again while the
 * floor may still hold it back.
 */
export function dueForCapture(args: {
  windows: readonly (Pick<WindowInfo, "hwnd" | "minimized"> & { key: string })[];
  /** Handles whose tile is currently scrolled into view. */
  onScreen: ReadonlySet<number>;
  /** When each window was last asked for a picture, keyed by shot key and
   *  carried across showings — see `shotCache.asked`. */
  askedAt: ReadonlyMap<string, number>;
  /** Handles already photographed during this showing. */
  shotThisShowing: ReadonlySet<number>;
  /** Handles that have come to the front since their last shot. */
  needsRefresh: ReadonlySet<number>;
  live: boolean;
  now: number;
}): number[] {
  const { windows, onScreen, askedAt, shotThisShowing, needsRefresh, live, now } = args;
  return windows
    .filter((w) => {
      if (w.minimized) return false;
      if (!onScreen.has(w.hwnd)) return false;
      const last = askedAt.get(w.key);
      if (last !== undefined && now - last < RECAPTURE_FLOOR_MS) return false;
      return live || !shotThisShowing.has(w.hwnd) || needsRefresh.has(w.hwnd);
    })
    .map((w) => w.hwnd);
}

interface LiveWindowsProps {
  windows: WindowInfo[];
  /** Re-reads the list; used when a handle turns out to be stale. */
  onRefresh: () => void;
  /** The "Live window previews" setting. Off by default (PA-24). */
  live?: boolean;
}

/**
 * The open windows as a strip of stills.
 *
 * Every tile paints from the remembered shot immediately, before anything is
 * captured (WS-27), so the strip is never a row of icons waiting for pictures.
 * What is captured after that is `dueForCapture`'s decision.
 *
 * The stills are stills on purpose. A DWM live thumbnail renders *above* the
 * destination window, so no label, badge or selection ring could be drawn over
 * it; and Windows.Graphics.Capture paints a yellow border on whatever it has a
 * session open on, which cannot be suppressed without package identity. One
 * short session per capture makes that border a flash rather than a frame
 * (WS-24, WS-25).
 */
export function LiveWindows({ windows, onRefresh, live = false }: LiveWindowsProps) {
  const notify = useNotify();
  const visible = useVisibility();
  const refreshKey = useRefresh();
  // A capture that lands changes nothing this component owns — it goes into
  // `shotCache`, which is where the tiles read from and which already bounds
  // itself to sixty pictures. Holding a second copy in state made an unbounded
  // duplicate of a bounded cache inside a process that never exits, so this is
  // a bare "something changed, paint again" instead.
  const [, repaint] = useReducer((n: number) => n + 1, 0);
  // Read through a ref: Overlay hands an inline arrow, and letting it into
  // `capturePass`'s deps would re-run the pass effect on every keystroke.
  const refresh = useRef(onRefresh);
  refresh.current = onRefresh;
  // Which tiles are scrolled into view. State rather than a ref: a tile
  // arriving on screen must trigger a pass, not merely be eligible for the next.
  const [onScreen, setOnScreen] = useState<ReadonlySet<number>>(new Set());
  // One pass at a time: a slow capture must queue behind itself, not overlap.
  const capturing = useRef(false);
  // What has been photographed this showing, and which windows want
  // photographing again. Refs, because a pass reads and writes them without
  // needing a render. The two-second floor is *not* here: it outlives a
  // showing, so `shotCache` holds it (PA-24).
  const shotThisShowing = useRef(new Set<number>());
  const needsRefresh = useRef(new Set<number>());

  // EnumWindows yields the z-order, so the first window Flux keeps is the one
  // in front. That is the only foreground signal available today.
  //
  // ponytail: WS-21's window store maintains `last_focused_at` from
  // EVENT_SYSTEM_FOREGROUND and announces `flux:windows-changed` (WS-22). Read
  // the front window from that event when it lands, instead of inferring it
  // from the order of a list that is refetched on a timer.
  const foreground = windows[0]?.hwnd ?? null;

  // Every showing is a fresh set of stills: a window photographed during the
  // last showing may have been doing something else since. Declared ahead of
  // the foreground effect so a showing clears the slate before that showing's
  // front window is marked on it, because effects run in declaration order.
  useEffect(() => {
    shotThisShowing.current.clear();
    needsRefresh.current.clear();
  }, [refreshKey]);

  useEffect(() => {
    if (foreground !== null) needsRefresh.current.add(foreground);
  }, [foreground]);

  const keyed = useMemo(
    () => windows.map((w) => ({ hwnd: w.hwnd, minimized: w.minimized, key: shotKey(w) })),
    [windows],
  );
  const keys = useMemo(() => new Map(keyed.map((w) => [w.hwnd, w.key])), [keyed]);

  // A trigger that lands while a pass is running is owed one more pass, not
  // dropped: a tile scrolled into view mid-pass otherwise waited for some
  // unrelated input before it was ever captured.
  const again = useRef(false);
  const latestPass = useRef<() => Promise<void>>(async () => {});
  const capturePass = useCallback(async () => {
    if (capturing.current) {
      again.current = true;
      return;
    }
    const queue = dueForCapture({
      windows: keyed,
      onScreen,
      askedAt: asked(),
      shotThisShowing: shotThisShowing.current,
      needsRefresh: needsRefresh.current,
      live,
      now: Date.now(),
    });
    if (queue.length === 0) return;

    capturing.current = true;
    // `capture_window` rejects for exactly one reason: the handle is not a
    // window at all, which means this list is stale (PA-26). Collected across
    // the pass and acted on once, because a closed app can take several tiles
    // with it and one re-read answers all of them.
    let stale = false;
    try {
      const worker = async () => {
        for (let hwnd = queue.shift(); hwnd !== undefined; hwnd = queue.shift()) {
          const key = keys.get(hwnd);
          // Stamped before the call, not after: the floor is about how often a
          // window is asked, and a capture that times out took its 250 ms too.
          if (key) markAsked(key, Date.now());
          shotThisShowing.current.add(hwnd);
          needsRefresh.current.delete(hwnd);
          try {
            const shot = await captureWindow(hwnd, THUMB_WIDTH);
            if (shot && key) {
              rememberShot(key, shot);
              // Painted as each shot lands, not once per pass: on a first
              // showing with an empty cache the strip fills in tile by tile.
              repaint();
            }
          } catch {
            // Ordinary while a window is closing, and the icon tile stands
            // meanwhile. Not logged: with live previews on this would be once a
            // second per closing window, which buries the console.
            stale = true;
          }
        }
      };
      await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    } finally {
      capturing.current = false;
    }
    if (stale) refresh.current();
    if (again.current) {
      again.current = false;
      void latestPass.current();
    }
  }, [keyed, onScreen, live, keys]);
  latestPass.current = capturePass;

  // One pass when the overlay appears, and — only with the setting on — once a
  // second after that (PA-24, WS-27). A null interval is the still default: one
  // pass per showing and no clock at all.
  useVisiblePoll(capturePass, live ? REFRESH_MS : null);

  // And a pass whenever an input to the decision changes: a tile scrolled into
  // view, a new window, the front window moving. This is what "on demand"
  // means with the setting off, and no clock is involved in it.
  useEffect(() => {
    if (visible) void capturePass();
  }, [visible, capturePass]);

  // Which tiles are on screen. The strip scrolls sideways and usually holds
  // more windows than fit, and capturing the ones nobody can see would flash a
  // yellow border across the whole desktop for nothing.
  const strip = useRef<HTMLUListElement | null>(null);
  // The list is refetched on a timer and arrives as a fresh array each time, so
  // the observer is rebuilt on which windows there are rather than on the
  // identity of the array holding them.
  const tiles = windows.map((w) => w.hwnd).join(",");
  useEffect(() => {
    const root = strip.current;
    // jsdom and very old webviews have no observer; treating every tile as on
    // screen there is the behaviour this strip had before it had one.
    if (!root || typeof IntersectionObserver === "undefined") {
      setOnScreen(new Set(tiles === "" ? [] : tiles.split(",").map(Number)));
      return;
    }
    const seen = new Set<number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const hwnd = Number((entry.target as HTMLElement).dataset.hwnd);
          if (entry.isIntersecting) seen.add(hwnd);
          else seen.delete(hwnd);
        }
        setOnScreen(new Set(seen));
      },
      { root, threshold: 0.1 },
    );
    for (const tile of root.querySelectorAll<HTMLElement>("[data-hwnd]")) {
      observer.observe(tile);
    }
    return () => observer.disconnect();
  }, [tiles]);

  // The wheel slides the strip sideways. A native listener because React's
  // wheel handler is passive and cannot stop the page from scrolling instead;
  // only a vertical wheel over a strip that can still move is taken, so the
  // page keeps its scroll at either end and a trackpad's own sideways swipe
  // passes straight through.
  useEffect(() => {
    const root = strip.current;
    if (!root) return;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      const max = root.scrollWidth - root.clientWidth;
      if (max <= 0) return;
      const atEnd = e.deltaY > 0 ? root.scrollLeft >= max - 1 : root.scrollLeft <= 0;
      if (atEnd) return;
      e.preventDefault();
      // A notch is a pixel, line or page delta depending on the device; a
      // pixel or line notch moves about one tile, a page notch a strip's width.
      const step =
        e.deltaMode === 2
          ? e.deltaY * root.clientWidth * 0.8
          : e.deltaMode === 1
            ? e.deltaY * 52
            : e.deltaY * 1.6;
      root.scrollBy({ left: step, behavior: "smooth" });
    };
    root.addEventListener("wheel", onWheel, { passive: false });
    return () => root.removeEventListener("wheel", onWheel);
  }, [tiles]);

  // The tile being launched, for its lock-on animation (see theme.css). The
  // refs guard a second click during it, and record the overlay hiding.
  const [launching, setLaunching] = useState<number | null>(null);
  const lockOn = useRef(false);
  const cancelled = useRef(false);
  useEffect(() => {
    if (!visible) cancelled.current = true;
  }, [visible]);

  // Whether the strip can move either way, for the header's arrows.
  const [edges, setEdges] = useState({ back: false, on: false });
  const measureEdges = useCallback(() => {
    const root = strip.current;
    if (!root) return;
    const max = root.scrollWidth - root.clientWidth;
    const next = { back: root.scrollLeft > 1, on: root.scrollLeft < max - 1 };
    setEdges((prev) => (prev.back === next.back && prev.on === next.on ? prev : next));
  }, []);
  useEffect(() => {
    measureEdges();
    const root = strip.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measureEdges);
    observer.observe(root);
    return () => observer.disconnect();
  }, [tiles, measureEdges]);
  const slide = (direction: 1 | -1) => {
    const root = strip.current;
    root?.scrollBy({ left: direction * root.clientWidth * 0.8, behavior: "smooth" });
  };

  const focus = async (target: WindowInfo) => {
    // The lock-on plays before the switch, because the switch hides the
    // overlay. Skipped outright when motion is off, so it never costs a wait.
    const still =
      document.documentElement.dataset.motion === "instant" ||
      (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches);
    if (lockOn.current) return;
    if (!still) {
      lockOn.current = true;
      cancelled.current = false;
      setLaunching(target.hwnd);
      await new Promise((r) => setTimeout(r, LOCK_MS));
      lockOn.current = false;
      setLaunching(null);
      // Esc, or a click away, during the lock-on is a cancel: the overlay is
      // gone and the window the user walked away from must not come forward.
      if (cancelled.current) return;
    }
    try {
      // WS-5's verified chain, with WS-13's re-resolution by identity.
      const outcome = await switchToWindow(target.hwnd, target.identity_key);
      // WS-8: a tile that was clicked and did nothing must say why.
      const message = switchMessage(target.title, outcome);
      if (message) {
        notify(message);
        return;
      }
    } catch (e) {
      console.error("flux: could not focus window", target.title, e);
      notify(`${target.title} could not be brought to the front — that window has closed.`);
      onRefresh();
      return;
    }
    // WS-7: hidden after the switch verified, never before — the overlay's hold
    // on the foreground is what makes the chain's fourth step work.
    hide();
  };

  return (
    <Card
      title="Active Apps"
      tone="quiet"
      action={
        windows.length > 0 && (
          <span className="flex items-center gap-1">
            <span
              style={{ fontSize: "var(--text-label)" }}
              className="mr-1 font-mono tabular-nums text-[var(--text-tertiary)]"
            >
              {windows.length}
            </span>
            {(edges.back || edges.on) && (
              <>
                <StripStep label="Scroll back" back disabled={!edges.back} onClick={() => slide(-1)} />
                <StripStep label="Scroll on" disabled={!edges.on} onClick={() => slide(1)} />
              </>
            )}
          </span>
        )
      }
    >
      {windows.length === 0 ? (
        <p style={{ fontSize: "var(--text-label)" }} className="text-[var(--text-secondary)]">
          Nothing is open.
        </p>
      ) : (
        <ul
          ref={strip}
          onScroll={measureEdges}
          className="flux-scroll flex gap-2 overflow-x-auto pb-1"
        >
          {windows.map((w) => {
            // The remembered still first, so the tile has a picture before this
            // showing has captured anything (WS-27). A fresh shot replaces it
            // the moment one lands.
            const key = keys.get(w.hwnd);
            const shot = key ? recallShot(key) : null;
            return (
              <li key={w.hwnd} data-hwnd={w.hwnd} className="shrink-0">
                <button
                  type="button"
                  onClick={() => void focus(w)}
                  aria-label={`Focus ${w.title}`}
                  title={`${w.title} · ${w.exe_name}`}
                  data-flux-launching={launching === w.hwnd ? "" : undefined}
                  data-lpart="tile"
                  data-kind="live"
                  className="flux-tile relative flex w-[148px] flex-col gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] p-1.5 text-left transition hover:border-white/20 hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
                >
                  <span data-flux-thumb="" className="relative flex h-[82px] w-full [@media(max-height:900px)]:h-[60px] items-center justify-center overflow-hidden rounded-lg bg-black/40">
                    {w.minimized && shot && (
                      <span data-lpart="tag" className="flux-tag absolute right-1 top-1 z-10">Min</span>
                    )}
                    {/* The lock-on: brackets close on the picture, a scan line
                        crosses it, and the tag says what is happening. */}
                    {launching === w.hwnd && (
                      <>
                        <span aria-hidden="true" data-flux-lock="brackets" className="absolute z-20" />
                        <span aria-hidden="true" data-flux-lock="scan" className="absolute inset-0 z-20" />
                        <span aria-hidden="true" data-lpart="tag" className="flux-tag absolute bottom-1 left-1 z-20" data-tone="hot" data-flux-lock="tag">
                          Switch
                        </span>
                      </>
                    )}
                    {shot ? (
                      /* object-contain rather than cover: cover crops the
                         window's edges, and a preview that hides part of a
                         window misidentifies it. */
                      <img src={shot} alt="" className="h-full w-full object-contain" draggable={false} />
                    ) : (
                      <AppIcon name={w.title} icon={w.icon} size={26} />
                    )}
                  </span>
                  <span className="flex w-full min-w-0 items-center gap-2">
                    <AppIcon name={w.title} icon={w.icon} size={16} />
                    <span
                      style={{ fontSize: "var(--text-label)" }}
                      className="min-w-0 truncate text-[var(--text-primary)]"
                    >
                      {w.title}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

/** A header arrow that slides the strip a page either way. */
function StripStep({
  label,
  back = false,
  disabled,
  onClick,
}: {
  label: string;
  back?: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="flux-cut-6 flex h-5 w-6 items-center justify-center bg-[var(--seam)] text-[var(--text-secondary)] transition hover:text-[var(--text-primary)] disabled:opacity-30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
    >
      <svg viewBox="0 0 12 12" aria-hidden="true" className="h-2.5 w-2.5">
        <path d={back ? "M7.5 2.5 4 6l3.5 3.5" : "M4.5 2.5 8 6 4.5 9.5"} fill="none" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    </button>
  );
}

export default LiveWindows;
