import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import { currentMonitor } from "@tauri-apps/api/window";

import Card from "../components/Card";
import AppIcon from "../components/AppIcon";
import WindowTile, { exeName } from "../components/WindowTile";
import { resolveSelection } from "../lib/gridNav";
import { fuzzy } from "../lib/fuzzy";
import { captureWindow, focusWindow, getActiveApps, type ActiveApp } from "../lib/commands";
import { recall as recallShot, remember as rememberShot } from "../lib/shotCache";
import hide from "../lib/hide";
import { useRefresh, useVisibility } from "../lib/RefreshProvider";
import { useMotion } from "../lib/MotionProvider";
import { useNotify } from "../lib/notify";

/**
 * Every open window at a glance, laid out the way the desktop actually is.
 *
 * macOS-style: each tile sits where its window sits and is as big as its
 * window is, scaled down to fit the stage — a maximized browser is a huge
 * tile, a calculator is a small one, and both are exactly where your hand
 * already knows they are. The overlay opens on the monitor the cursor is on,
 * and the stage shows only that monitor's windows, so each screen gets its
 * own Mission Control the way each Mac display does. Minimized windows have
 * no place on screen, so they line up in a strip along the bottom instead.
 *
 * The stage does not wait for thumbnails. It draws from the window list the
 * moment that arrives — icon, size and position are enough to recognise a
 * window — and swaps captures in as they land, a few at a time.
 */

/** Wide enough to stay sharp at spatial size, small enough to encode quickly.
 *
 *  Spatial tiles are much bigger than the old grid's: a maximized window maps
 *  to most of the stage, which at 4K/183% scaling is ~2000 CSS px across.
 *  1280 is the compromise between that and the capture+encode cost per
 *  window; full-res would double both for sharpness nobody dwells on. */
const THUMB_WIDTH = 1280;

/** How many captures are in flight at once. Each one is tens of milliseconds of
 *  another process's window being copied; all of them at once buys nothing and
 *  makes the first tile arrive later. */
const CONCURRENCY = 4;

/** x, y, width, height — the shape both `rect` and `monitor` cross the bridge as. */
type Rect4 = [number, number, number, number];

/** Breathing room between the stage's edge and the outermost tiles. */
const STAGE_PAD = 16;

interface MissionControlProps {
  onBack: () => void;
}

export function MissionControl({ onBack }: MissionControlProps) {
  const { section } = useMotion();
  const notify = useNotify();
  const [windows, setWindows] = useState<ActiveApp[]>([]);
  const [shots, setShots] = useState<Map<number, string>>(new Map());
  // The hwnds whose capture is queued or running. A tile with neither a shot nor
  // a place in here has settled without one, and says so by sitting still.
  const [pending, setPending] = useState<Set<number>>(new Set());
  const [query, setQuery] = useState("");
  // Whether the window list has come back at all, as opposed to having come back
  // empty. Without it "No open windows." is on screen for the third of a second
  // the enumeration takes, on every single showing.
  const [loaded, setLoaded] = useState(false);
  // The selection is a window, not a position in the layout. See `resolveSelection`.
  const [selectedHwnd, setSelectedHwnd] = useState<number | null>(null);
  // Which monitor the overlay is on, in the same physical-pixel space the Rust
  // side reports each window's monitor in. Null until the (fast) query answers,
  // or if it fails — the stage then shows every window rather than none.
  const [mon, setMon] = useState<Rect4 | null>(null);
  const refreshKey = useRefresh();
  const visible = useVisibility();

  const load = useCallback(async () => {
    const list = await getActiveApps();
    setWindows(list);
    setLoaded(true);
    setSelectedHwnd(list[0]?.hwnd ?? null);
    return list;
  }, []);

  // Re-read on every showing: the desktop moves on while Flux is down, and the
  // overlay may have opened on a different monitor this time.
  useEffect(() => {
    let live = true;
    void currentMonitor()
      .then((m) => {
        if (live && m) setMon([m.position.x, m.position.y, m.size.width, m.size.height]);
      })
      .catch((e) => console.error("flux: could not read the current monitor", e));
    void load().catch((e) => {
      if (live) console.error("flux: could not list windows", e);
    });
    return () => {
      live = false;
    };
  }, [load, refreshKey]);

  // Dropped on the way down rather than on the way back up, and the edge is the
  // point. Clearing when the next showing's data arrives is too late: the window
  // list takes about a third of a second to come back and the entrance fade is
  // under a fifth of it, so a reopen would paint the *previous* desktop —
  // thumbnails, filter, badge and all — for long enough to read. A showing is a
  // fresh invocation of Flux, not a resumed session. It also stops several
  // megabytes of base64 being pinned for the rest of the session behind a
  // window nobody can see.
  useEffect(() => {
    if (visible) return;
    setShots(new Map());
    setPending(new Set());
    setWindows([]);
    setQuery("");
    setSelectedHwnd(null);
    setMon(null);
    setLoaded(false);
  }, [visible]);

  /** Whether a window lives on the monitor the overlay is on. With no monitor
   *  answer yet, everything qualifies — a stage showing too much beats one
   *  showing nothing. */
  const onThisMonitor = useCallback(
    (w: ActiveApp) => !mon || (w.monitor[0] === mon[0] && w.monitor[1] === mon[1]),
    [mon],
  );

  // Captures, a few at a time. Only this monitor's windows: the others are not
  // drawn, and their captures would be pure cost. They die with the view rather
  // than being held for a reopen that would find every thumbnail stale anyway.
  //
  // ponytail: a refetch — after a stale handle, say — empties the map and
  // re-captures every window, including the ones that did not change. Upgrade
  // path: keep the shots whose hwnd survived into the new list and only capture
  // the arrivals.
  useEffect(() => {
    let live = true;
    // Every window seeds from the cache, not just the minimized ones: a
    // reopening view paints its last pictures instantly and the fresh captures
    // replace them as they land. For minimized windows — which cannot be
    // captured at all — the cached picture is the preview, persisted across
    // sessions; the tile's "Minimized" badge marks it as a memory.
    setShots(
      new Map(
        windows.flatMap((w) => {
          const cached = recallShot(w.hwnd);
          return cached ? [[w.hwnd, cached] as const] : [];
        }),
      ),
    );
    const targets = windows.filter((w) => !w.minimized && onThisMonitor(w)).map((w) => w.hwnd);
    // Every target is pending before a single worker starts, so no tile spends
    // its first frame claiming to have settled.
    setPending(new Set(targets));
    let cursor = 0;

    const settle = (hwnd: number) =>
      setPending((prev) => {
        const next = new Set(prev);
        next.delete(hwnd);
        return next;
      });

    // ponytail: a hung window parks its worker for the rest of the showing —
    // `captureWindow` has no deadline, so three quarters of the stage fills in
    // and the remainder waits on a process that is not answering. Upgrade path:
    // race each capture against a timeout and move on.
    const worker = async () => {
      while (live && cursor < targets.length) {
        const hwnd = targets[cursor++];
        try {
          const shot = await captureWindow(hwnd, THUMB_WIDTH);
          // A null shot is an ordinary answer — protected content, or a blank
          // frame — and the tile keeps its icon, which is its final state.
          if (live && shot) {
            rememberShot(hwnd, shot);
            setShots((prev) => new Map(prev).set(hwnd, shot));
          }
        } catch (e) {
          // A window that closed mid-capture is ordinary too, and routine while
          // the stage fills in. Never left to reject unhandled.
          console.error("flux: capture failed", e);
        } finally {
          // Settled either way: a failed capture is as final as a blank one, and
          // a tile that kept pulsing after it would be the same lie in reverse.
          if (live) settle(hwnd);
        }
      }
    };

    void Promise.all(Array.from({ length: CONCURRENCY }, worker));
    return () => {
      live = false;
    };
  }, [windows, onThisMonitor]);

  const shown = useMemo(() => {
    if (!query.trim()) return windows;
    return fuzzy(query, windows, (w) => `${w.title} ${exeName(w.exe)}`);
  }, [query, windows]);

  // The stage's windows: on screen, on this monitor, in left-to-right reading
  // order so the arrow keys walk them the way the eye does. Minimized windows
  // follow at the end — they are the bottom strip, on every monitor, because a
  // minimized window is nowhere and so belongs to no screen in particular.
  const spatial = useMemo(
    () =>
      shown
        .filter((w) => !w.minimized && onThisMonitor(w))
        .sort((a, b) => a.rect[0] - b.rect[0] || a.rect[1] - b.rect[1]),
    [shown, onThisMonitor],
  );
  const minimized = useMemo(() => shown.filter((w) => w.minimized), [shown]);
  const ordered = useMemo(() => [...spatial, ...minimized], [spatial, minimized]);

  const selected = useMemo(
    () => resolveSelection(ordered.map((w) => w.hwnd), selectedHwnd),
    [ordered, selectedHwnd],
  );
  // What the ring is actually drawn on, which is not always what is held: the
  // filter can drop the held window, and then the selection resolves to the top
  // result instead. The focus below has to follow the resolved answer.
  const activeHwnd = ordered[selected]?.hwnd ?? null;

  // The stage's own size, measured, because the mapping below is a projection
  // from monitor pixels to stage pixels and needs both ends of it.
  const stageRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [stage, setStage] = useState({ w: 0, h: 0 });

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => setStage({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
    // Remeasure when the stage first mounts after an empty state, too — the
    // observer is (re)attached because the element itself is new.
  }, [spatial.length > 0, minimized.length > 0]);

  /**
   * The projection: monitor space → stage space, uniform scale, centred.
   *
   * The reference space is the monitor's own rect, so a maximized window fills
   * the stage the way it fills the screen and everything else keeps its size
   * *relative to the screen*, which is what makes the layout legible as "my
   * desktop, smaller". When the monitor is unknown the union of the windows
   * stands in — everything still lands somewhere sensible, just unanchored.
   *
   * ponytail: overlapping windows overlap here too, exactly as they do on the
   * desktop — hover and selection raise a tile above its neighbours. Upgrade
   * path: macOS-style de-overlap packing, if buried windows prove hard to hit.
   */
  const place = useMemo(() => {
    const space: Rect4 = mon ??
      (spatial.length
        ? [
            Math.min(...spatial.map((w) => w.rect[0])),
            Math.min(...spatial.map((w) => w.rect[1])),
            Math.max(...spatial.map((w) => w.rect[0] + w.rect[2])) -
              Math.min(...spatial.map((w) => w.rect[0])),
            Math.max(...spatial.map((w) => w.rect[1] + w.rect[3])) -
              Math.min(...spatial.map((w) => w.rect[1])),
          ]
        : [0, 0, 1, 1]);
    const availW = Math.max(0, stage.w - STAGE_PAD * 2);
    const availH = Math.max(0, stage.h - STAGE_PAD * 2);
    if (!availW || !availH || !space[2] || !space[3]) return null;
    const scale = Math.min(availW / space[2], availH / space[3]);
    const offX = STAGE_PAD + (availW - space[2] * scale) / 2;
    const offY = STAGE_PAD + (availH - space[3] * scale) / 2;
    return (w: ActiveApp) => ({
      left: offX + (w.rect[0] - space[0]) * scale,
      top: offY + (w.rect[1] - space[1]) * scale,
      width: Math.max(24, w.rect[2] * scale),
      height: Math.max(16, w.rect[3] * scale),
    });
  }, [mon, spatial, stage]);

  /**
   * The selection and the keyboard focus are one cursor, not two.
   *
   * The tiles are real buttons, so Tab reaches them, and until this existed the
   * browser's focus and the accent ring could sit on different windows — two
   * rings on screen, and Enter obeying the invisible one.
   *
   * The filter input is the one thing this will not take focus from, and it has
   * to be: pulling focus onto a tile on the keystroke that filtered the layout
   * would make the field impossible to type a second character into. While it
   * holds focus the cursor is still one thing — the input carries it as
   * `aria-activedescendant`.
   */
  useEffect(() => {
    if (activeHwnd === null) return;
    const tile = listRef.current?.querySelector<HTMLElement>(
      `[data-flux-tile="${activeHwnd}"]`,
    );
    if (!tile) return;
    if (document.activeElement !== inputRef.current) tile.focus({ preventScroll: true });
    tile.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeHwnd, ordered]);

  // Declared after the effect above so it wins the first commit: on a showing
  // the filter is where the keyboard should land, and the tile effect steps
  // aside for it from then on.
  useEffect(() => {
    inputRef.current?.focus();
  }, [refreshKey]);

  const focus = useCallback(
    async (target: ActiveApp) => {
      try {
        await focusWindow(target.hwnd);
      } catch (e) {
        // A stale handle means the list is out of date, not that Flux should go
        // away: refetch and let the user pick again. The tile then disappears
        // under the cursor, which with nothing said about it reads as the click
        // having thrown the window away rather than as it having already gone.
        console.error("flux: could not focus that window", e);
        notify(`${target.title} could not be brought to the front — that window has closed.`);
        void load().catch((err) => console.error("flux: could not list windows", err));
        return;
      }
      hide();
    },
    [load, notify],
  );

  // Stable for the life of the view, so every tile gets the same two functions
  // and `memo` can hold. A fresh closure per tile per render would re-render all
  // of them on every thumbnail that lands.
  const select = useCallback((target: ActiveApp) => setSelectedHwnd(target.hwnd), []);
  const activate = useCallback((target: ActiveApp) => void focus(target), [focus]);

  // Read by the keyboard listener, which is registered once and so must not
  // close over a render-old list, selection or query.
  const selectedRef = useRef(selectedHwnd);
  selectedRef.current = selectedHwnd;
  const orderedRef = useRef(ordered);
  orderedRef.current = ordered;
  const queryRef = useRef(query);
  queryRef.current = query;

  /**
   * The view's keyboard, live only while it is on screen.
   *
   * Mounted with the view and torn down with it, deliberately: a listener that
   * outlived this branch would eat every keystroke the launcher's search bar is
   * waiting for. Capture phase because Esc has to be decided before App's
   * bubble-phase dismissal sees it — same reason as Overlay's add-mode Esc.
   *
   * The arrows walk the windows in reading order rather than by grid geometry —
   * the layout is the desktop's now, not a lattice, so "the next window over"
   * is the honest meaning all four keys can share.
   */
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Mid-composition every key belongs to the IME, which will send the
      // finished text as one event. 229 is the same signal in its older
      // spelling, still what some Windows IMEs report.
      if (e.isComposing || e.keyCode === 229) return;

      const list = orderedRef.current;
      const at = () => resolveSelection(list.map((w) => w.hwnd), selectedRef.current);

      if (e.key.startsWith("Arrow") && list.length > 0) {
        // Unconditional, and that is the point: the arrows move the cursor from
        // wherever focus happens to be, including from inside the filter, which
        // is where it usually is. `preventDefault` is what stops the input
        // swallowing them into caret movement.
        e.preventDefault();
        const dir = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : -1;
        const next = (at() + dir + list.length) % list.length;
        setSelectedHwnd(list[next].hwnd);
        return;
      }
      if (e.key === "Enter") {
        const el = e.target instanceof HTMLElement ? e.target : null;
        // A tile is this view's own cursor, not chrome, and so is the filter:
        // Enter in either means "switch to the selected window". Any other
        // focusable owns the key that presses it — without this, tabbing to
        // "Back to launcher" and pressing Enter would switch windows instead of
        // going back. On a tile the `preventDefault` below is also what stops
        // the browser pressing it natively underneath, activating it twice.
        const onControl =
          el !== inputRef.current &&
          el?.closest("[data-flux-tile]") == null &&
          el?.closest("button, input, textarea, [contenteditable]") != null;
        if (onControl) return;
        const target = list[at()];
        if (target) {
          e.preventDefault();
          void focus(target);
        }
        return;
      }
      if (e.key === "Escape") {
        // Two-stage, the way the launcher's search box behaves: clear what you
        // typed first, leave only when there is nothing left to clear. With an
        // empty filter the key falls through to App, which hides. Handled here
        // rather than on the input so it works with focus on a tile too, which
        // is where Tab and a click both leave it.
        if (queryRef.current) {
          e.stopPropagation();
          setQuery("");
          inputRef.current?.focus();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [focus]);

  return (
    <motion.div variants={section} className="flex h-full w-full flex-col gap-4 p-6">
      <header data-flux-surface="" className="flex items-center gap-4">
        <h2 className="shrink-0 text-lg font-medium text-[var(--text-primary)]">Mission Control</h2>

        {/* A real field, with a caret and a placeholder, because the view is
            typeable and nothing else on screen says so. */}
        <div className="relative w-64 min-w-0 shrink">
          <input
            ref={inputRef}
            type="text"
            // Not a combobox: there is no popup and no list of options, just a
            // layout that shrinks. `aria-activedescendant` alone is what keeps
            // the selected tile spoken while the field holds focus and the
            // arrows move the ring somewhere else on screen.
            aria-label="Filter windows"
            aria-controls="flux-mission-grid"
            aria-activedescendant={activeHwnd === null ? undefined : `flux-tile-${activeHwnd}`}
            autoComplete="off"
            spellCheck={false}
            placeholder="Type to filter windows"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="h-9 w-full rounded-lg border border-white/10 bg-black/25 pl-3 pr-8 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus-visible:border-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          />
          {query && (
            <button
              type="button"
              // Focus goes back to the field rather than staying on a button
              // that has just vanished, which would drop it to <body> and leave
              // the next keystroke nowhere.
              onClick={() => {
                setQuery("");
                inputRef.current?.focus();
              }}
              aria-label="Clear the filter"
              className="absolute right-1 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-[var(--text-tertiary)] transition hover:bg-white/10 hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            >
              ×
            </button>
          )}
        </div>

        {/* A count of open windows is machine data, and this one changes on
            every keystroke of the filter, so it takes the data face and
            `tabular-nums` rather than reflowing the row as it counts down.
            It counts what this monitor is showing, strip included — a window
            on the other screen is the other screen's business. */}
        <span
          role="status"
          aria-live="polite"
          className="shrink-0 font-mono text-xs tabular-nums text-[var(--text-tertiary)]"
        >
          {ordered.length} {ordered.length === 1 ? "window" : "windows"}
        </span>

        <button
          type="button"
          onClick={onBack}
          data-flux-surface=""
          aria-label="Back to launcher"
          className="ml-auto shrink-0 rounded-lg px-2 py-1 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          Back to launcher
        </button>
      </header>

      {ordered.length === 0 ? (
        // Nothing at all until the list is in: an enumeration in flight is not
        // an empty desktop, and saying so for a third of a second every time
        // reads as a bug.
        loaded && <EmptyState query={query} />
      ) : (
        <div
          ref={listRef}
          id="flux-mission-grid"
          role="listbox"
          aria-label="Open windows"
          className="flex min-h-0 flex-1 flex-col gap-3"
        >
          {/* The stage: this monitor's desktop, scaled down. */}
          <div ref={stageRef} role="presentation" className="relative min-h-0 flex-1">
            {place &&
              spatial.map((w, i) => (
                <SpatialTile
                  key={w.hwnd}
                  window={w}
                  shot={shots.get(w.hwnd) ?? null}
                  pending={pending.has(w.hwnd)}
                  selected={w.hwnd === activeHwnd}
                  // Later in the list = further right on screen; the desktop's
                  // own stacking is unknowable from here, so reading order
                  // stands in. Hover and selection out-rank it either way.
                  z={i + 1}
                  {...place(w)}
                  onFocus={activate}
                  onHover={select}
                />
              ))}
          </div>

          {/* Minimized windows have no place on the desktop, so they get the
              macOS treatment: a row of small cards along the bottom, on every
              monitor. */}
          {minimized.length > 0 && (
            <div
              role="presentation"
              className="flux-scroll flex shrink-0 justify-center gap-3 overflow-x-auto border-t border-white/10 pt-3"
            >
              {minimized.map((w) => (
                <div key={w.hwnd} role="presentation" className="w-44 shrink-0">
                  <WindowTile
                    window={w}
                    shot={shots.get(w.hwnd) ?? null}
                    pending={pending.has(w.hwnd)}
                    selected={w.hwnd === activeHwnd}
                    onFocus={activate}
                    onHover={select}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </motion.div>
  );
}

interface SpatialTileProps {
  window: ActiveApp;
  /** A data URL, or null while it is still being captured or if it never will be. */
  shot: string | null;
  pending: boolean;
  selected: boolean;
  left: number;
  top: number;
  width: number;
  height: number;
  z: number;
  onFocus: (target: ActiveApp) => void;
  onHover: (target: ActiveApp) => void;
}

/**
 * One window on the stage, at its window's own (scaled) size and place.
 *
 * The icon is not a loading state — a capture that never lands leaves the icon
 * as the final answer, which is why the waiting state is a wash *over* it.
 * The title is a chip that appears on hover and selection, macOS-style,
 * because twenty always-on labels over a spatial layout is a map with every
 * street name turned on. Memoized on primitive geometry so a thumbnail
 * landing elsewhere re-renders only its own tile.
 */
const SpatialTile = memo(function SpatialTile({
  window: w,
  shot,
  pending,
  selected,
  left,
  top,
  width,
  height,
  z,
  onFocus,
  onHover,
}: SpatialTileProps) {
  const { hoverTransition } = useMotion();

  return (
    <motion.button
      type="button"
      data-flux-surface=""
      data-flux-tile={w.hwnd}
      id={`flux-tile-${w.hwnd}`}
      role="option"
      aria-selected={selected}
      tabIndex={selected ? 0 : -1}
      whileHover={{ scale: 1.02 }}
      transition={hoverTransition}
      onClick={() => onFocus(w)}
      onMouseEnter={() => onHover(w)}
      title={w.title}
      aria-label={`Switch to ${w.title}, ${exeName(w.exe)}`}
      style={{ left, top, width, height, zIndex: selected ? 50 : z }}
      className={`group absolute overflow-hidden rounded-lg border bg-black/40 shadow-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] hover:z-40 ${
        selected
          ? "border-[var(--accent)] ring-2 ring-[var(--accent)]"
          : "border-white/15 hover:border-white/30"
      }`}
    >
      {/* The icon is never swapped out, only covered — a capture that fails
          after all has nothing to fall back *to*: it is already there. */}
      <span className="absolute inset-0 flex items-center justify-center">
        <AppIcon name={w.title} icon={w.icon} size={Math.min(48, Math.round(height / 3))} />
      </span>

      {!shot && pending && (
        <motion.span
          aria-hidden
          className="absolute inset-0 bg-white/10"
          initial={{ opacity: 0.25 }}
          animate={{ opacity: [0.25, 0.6, 0.25] }}
          transition={{ duration: 1.2, repeat: Infinity, ease: "easeInOut" }}
        />
      )}

      {shot && (
        // `object-cover`: the capture is this very window, so its aspect
        // matches the tile's up to a rounding pixel and cover just swallows
        // the seam a contain-fit would letterbox.
        <motion.img
          src={shot}
          alt=""
          draggable={false}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.16, ease: "easeOut" }}
          className="absolute inset-0 h-full w-full object-cover"
        />
      )}

      {/* macOS's hover label: the name floats up only when asked for. */}
      <span
        className={`pointer-events-none absolute bottom-1.5 left-1/2 max-w-[92%] -translate-x-1/2 truncate rounded bg-black/70 px-2 py-0.5 text-[11px] text-[var(--text-secondary)] transition-opacity ${
          selected ? "opacity-100" : "opacity-0 group-hover:opacity-100"
        }`}
      >
        {w.title}
      </span>
    </motion.button>
  );
});

/**
 * What the stage says when it has nothing to draw.
 */
function EmptyState({ query }: { query: string }) {
  const filtered = query.trim().length > 0;

  return (
    <div className="flex flex-1 items-center justify-center">
      <Card className="max-w-sm text-center">
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="mx-auto mb-3 h-8 w-8 text-[var(--text-tertiary)]"
        >
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M3 9h18" />
          {filtered && <path d="M9 13.5h6" />}
        </svg>

        <h3 className="text-sm font-medium text-[var(--text-secondary)]">
          {filtered ? (
            <>
              No window matches{" "}
              <span className="font-mono text-[var(--text-primary)]">{query.trim()}</span>
            </>
          ) : (
            "Nothing is open on this screen"
          )}
        </h3>

        <p className="mt-1.5 text-sm text-[var(--text-tertiary)]">
          {filtered
            ? "Press Esc to clear the filter and see every open window."
            : "Mission Control shows each monitor its own windows. Open something here, or summon Flux on the other screen."}
        </p>
      </Card>
    </div>
  );
}

export default MissionControl;
