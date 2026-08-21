import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";

import WindowTile, { exeName } from "../components/WindowTile";
import { moveSelection, resolveSelection, type ArrowKey } from "../lib/gridNav";
import { fuzzy } from "../lib/fuzzy";
import { captureWindow, focusWindow, getActiveApps, type ActiveApp } from "../lib/commands";
import hide from "../lib/hide";
import { useRefresh, useVisibility } from "../lib/RefreshProvider";
import { useMotion } from "../lib/MotionProvider";

/**
 * Every open window at a glance: pick one and Flux gets out of the way.
 *
 * The grid does not wait for thumbnails. It draws from the window list the
 * moment that arrives — icon and title are enough to recognise a window — and
 * swaps captures in as they land, a few at a time. A twenty-window desktop would
 * otherwise stall on the captures before showing anything at all.
 */

/** Wide enough to recognise a window, small enough to encode quickly. */
const THUMB_WIDTH = 400;

/** How many captures are in flight at once. Each one is tens of milliseconds of
 *  another process's window being copied; all of them at once buys nothing and
 *  makes the first tile arrive later. */
const CONCURRENCY = 4;

const COLUMNS = 4;

interface MissionControlProps {
  onBack: () => void;
}

export function MissionControl({ onBack }: MissionControlProps) {
  const { section } = useMotion();
  const [windows, setWindows] = useState<ActiveApp[]>([]);
  const [shots, setShots] = useState<Map<number, string>>(new Map());
  const [query, setQuery] = useState("");
  // Whether the window list has come back at all, as opposed to having come back
  // empty. Without it "No open windows." is on screen for the third of a second
  // the enumeration takes, on every single showing.
  const [loaded, setLoaded] = useState(false);
  // The selection is a window, not a position in the grid. See `resolveSelection`.
  const [selectedHwnd, setSelectedHwnd] = useState<number | null>(null);
  const refreshKey = useRefresh();
  const visible = useVisibility();

  const load = useCallback(async () => {
    const list = await getActiveApps();
    setWindows(list);
    setLoaded(true);
    setSelectedHwnd(list[0]?.hwnd ?? null);
    return list;
  }, []);

  // Re-read on every showing: the desktop moves on while Flux is down.
  useEffect(() => {
    let live = true;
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
  // fresh invocation of Flux, not a resumed session. It also stops roughly a
  // megabyte of base64 and up to twenty live <img> elements being pinned for the
  // rest of the session behind a window nobody can see.
  useEffect(() => {
    if (visible) return;
    setShots(new Map());
    setWindows([]);
    setQuery("");
    setSelectedHwnd(null);
    setLoaded(false);
  }, [visible]);

  // Captures, a few at a time, in the order the grid renders them. They die with
  // the view rather than being held for a reopen that would find every thumbnail
  // stale anyway.
  //
  // ponytail: a refetch — after a stale handle, say — empties the map and
  // re-captures every window, including the ones that did not change. Upgrade
  // path: keep the shots whose hwnd survived into the new list and only capture
  // the arrivals.
  useEffect(() => {
    let live = true;
    setShots(new Map());
    const targets = windows.filter((w) => !w.minimized).map((w) => w.hwnd);
    let cursor = 0;

    // ponytail: a hung window parks its worker for the rest of the showing —
    // `captureWindow` has no deadline, so three quarters of the grid fills in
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
            setShots((prev) => new Map(prev).set(hwnd, shot));
          }
        } catch (e) {
          // A window that closed mid-capture is ordinary too, and routine while
          // the grid fills in. Never left to reject unhandled.
          console.error("flux: capture failed", e);
        }
      }
    };

    void Promise.all(Array.from({ length: CONCURRENCY }, worker));
    return () => {
      live = false;
    };
  }, [windows]);

  const shown = useMemo(() => {
    if (!query.trim()) return windows;
    return fuzzy(query, windows, (w) => `${w.title} ${exeName(w.exe)}`);
  }, [query, windows]);

  const selected = useMemo(
    () => resolveSelection(shown.map((w) => w.hwnd), selectedHwnd),
    [shown, selectedHwnd],
  );
  // What the ring is actually drawn on, which is not always what is held: the
  // filter can drop the held window, and then the selection resolves to the top
  // result instead. The focus below has to follow the resolved answer.
  const activeHwnd = shown[selected]?.hwnd ?? null;

  // Rows exist for the accessibility tree, not for the layout — `display:
  // contents` leaves the tiles as the CSS grid's own children, so a `grid`
  // containing `row`s containing `gridcell`s costs nothing on screen.
  const rows = useMemo(() => {
    const out: ActiveApp[][] = [];
    for (let i = 0; i < shown.length; i += COLUMNS) out.push(shown.slice(i, i + COLUMNS));
    return out;
  }, [shown]);

  const gridRef = useRef<HTMLDivElement>(null);

  /**
   * The selection and the keyboard focus are one cursor, not two.
   *
   * The tiles are real buttons, so Tab reaches them, and until this existed the
   * browser's focus and the accent ring could sit on different windows — two
   * rings on screen, and Enter obeying the invisible one. Moving real focus with
   * the selection is also what gets a tile below the fold onto the screen: the
   * arrow keys are `preventDefault`ed so the browser will not scroll for them.
   *
   * `preventScroll` with an explicit `nearest` afterwards rather than letting
   * `focus()` scroll: `nearest` does nothing at all when the tile is already
   * fully visible, which matters because the pointer moves this cursor too and a
   * grid that shifted under the mouse would be unusable.
   */
  useEffect(() => {
    if (activeHwnd === null) return;
    const tile = gridRef.current?.querySelector<HTMLElement>(
      `[data-flux-tile="${activeHwnd}"]`,
    );
    if (!tile) return;
    tile.focus({ preventScroll: true });
    tile.scrollIntoView({ block: "nearest" });
    // `rows` is a dependency because a filter keystroke that changes which
    // window leads a row remounts that row's tiles. The held window can survive
    // the filter and still lose DOM focus to `<body>` that way, splitting the
    // two cursors again. Re-asserting is free: `focus()` on an already-focused
    // element fires nothing, and `nearest` no-ops when the tile is on screen.
  }, [activeHwnd, rows]);

  const focus = useCallback(
    async (target: ActiveApp) => {
      try {
        await focusWindow(target.hwnd);
      } catch (e) {
        // A stale handle means the list is out of date, not that Flux should go
        // away: refetch and let the user pick again.
        console.error("flux: could not focus that window", e);
        void load().catch((err) => console.error("flux: could not list windows", err));
        return;
      }
      hide();
    },
    [load],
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
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const queryRef = useRef(query);
  queryRef.current = query;

  /**
   * The grid's keyboard, live only while the grid is on screen.
   *
   * Mounted with the view and torn down with it, deliberately: a listener that
   * outlived this branch would eat every keystroke the launcher's search bar is
   * waiting for. Capture phase because Esc has to be decided before App's
   * bubble-phase dismissal sees it — same reason as Overlay's add-mode Esc.
   */
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Mid-composition every key belongs to the IME, which will send the
      // finished text as one event. 229 is the same signal in its older
      // spelling, still what some Windows IMEs report.
      if (e.isComposing || e.keyCode === 229) return;

      const list = shownRef.current;
      const at = () => resolveSelection(list.map((w) => w.hwnd), selectedRef.current);

      const el = e.target instanceof HTMLElement ? e.target : null;
      // A tile is this grid's own cursor, not chrome. The keys below act on the
      // selection, which the focused tile *is*, so letting the browser press it
      // as well would activate it twice.
      const onTile = el?.closest("[data-flux-tile]") != null;
      // Anything else focusable owns the keys that press or edit it — without
      // this, tabbing to "Back to launcher" and hitting Enter would switch to
      // the selected *window* instead. There is no text field in this view yet;
      // when one arrives, every keystroke would otherwise land in it and in the
      // filter both.
      const onControl =
        !onTile && el?.closest("button, input, textarea, [contenteditable]") != null;

      if (e.key.startsWith("Arrow") && list.length > 0) {
        e.preventDefault();
        const next = moveSelection(
          at(),
          { count: list.length, columns: COLUMNS },
          e.key as ArrowKey,
        );
        setSelectedHwnd(list[next].hwnd);
        return;
      }
      if (e.key === "Enter") {
        if (onControl) return;
        const target = list[at()];
        if (target) {
          // Also what stops the focused tile activating natively underneath.
          e.preventDefault();
          void focus(target);
        }
        return;
      }
      if (e.key === "Escape") {
        // Two-stage, the way the launcher's search box behaves: clear what you
        // typed first, leave only when there is nothing left to clear. With an
        // empty filter the key falls through to App, which hides.
        if (queryRef.current) {
          e.stopPropagation();
          setQuery("");
        }
        return;
      }
      // Everything below edits the filter, so a focused control gets first
      // refusal on all of it — not just on Enter and Space. Backspace typed
      // while "Back to launcher" has focus should not quietly eat a filter
      // character, and a text field added here later must not see every
      // keystroke twice.
      if (onControl) return;
      if (e.key === "Backspace") {
        setQuery((prev) => prev.slice(0, -1));
        return;
      }
      // AltGr is Ctrl+Alt on Windows, so a plain `!ctrlKey && !altKey` test
      // silently drops `@` and `€` on German and Polish layouts. Both modifiers
      // together is a character; one of them on its own is a shortcut.
      const altGraph = e.getModifierState("AltGraph") || (e.ctrlKey && e.altKey);
      const shortcut = e.metaKey || (!altGraph && (e.ctrlKey || e.altKey));
      if (e.key.length === 1 && !shortcut) {
        // Space scrolls the grid, and it is a perfectly ordinary character to
        // want in a window title.
        e.preventDefault();
        setQuery((prev) => prev + e.key);
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [focus]);

  return (
    <motion.div variants={section} className="flex h-full w-full flex-col gap-4 p-10">
      <header data-flux-surface="" className="flex items-baseline gap-3">
        <h2 className="text-lg font-medium text-white/90">Mission Control</h2>
        <span className="text-xs text-white/40">
          {shown.length} {shown.length === 1 ? "window" : "windows"}
        </span>
        {/* Always in the tree, empty or not: a live region announces changes to
            its own contents, so one that appears along with the first keystroke
            has nothing to announce. There is no visible input in this view, so
            without this the filter is invisible to a screen reader — the grid
            would simply lose most of its windows with no explanation. */}
        <span role="status" aria-live="polite" className="text-xs">
          {query && (
            <span className="rounded bg-white/10 px-2 py-0.5 text-white/70">
              <span className="sr-only">Filtering by </span>
              {query}
            </span>
          )}
        </span>
        <button
          type="button"
          onClick={onBack}
          data-flux-surface=""
          aria-label="Back to launcher"
          className="ml-auto rounded-lg px-2 py-1 text-xs text-white/50 hover:text-white/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          Back to launcher
        </button>
      </header>

      {shown.length === 0 ? (
        // Nothing at all until the list is in: an enumeration in flight is not
        // an empty desktop, and saying so for a third of a second every time
        // reads as a bug.
        loaded && (
          <p data-flux-surface="" className="text-sm text-white/40">
            {windows.length === 0 ? "No open windows." : "No window matches that."}
          </p>
        )
      ) : (
        <div
          ref={gridRef}
          role="grid"
          aria-label="Open windows"
          className="flux-scroll grid flex-1 content-start gap-4 overflow-y-auto pt-1"
          // `max-content` rather than `auto` or a `minmax()` floor, and the
          // difference is the whole reason this view is usable when full.
          //
          // The grid has a definite height, and a `minmax(min, max)` track only
          // grows from its base toward the max by taking a share of the
          // container's LEFTOVER free space. Once the rows fill the viewport
          // there is no leftover, so every row stays pinned at its base and the
          // tiles get cropped — a floor of 9rem produced 3.4:1 letterboxed
          // slivers with the titles pushed out of the tile entirely. Plain
          // `auto` is worse: its base is the content-based minimum, which
          // `overflow-hidden` drops to nearly zero, so the thumbnails vanished
          // and left a grid of bare labels.
          //
          // A single keyword sets base and growth limit alike, so the row is
          // simply its natural height, no free-space step involved: the tiles
          // stay 16:9 at any window count and the grid overflows and scrolls,
          // which is what it should have been doing all along.
          style={{
            gridTemplateColumns: `repeat(${COLUMNS}, minmax(0, 1fr))`,
            gridAutoRows: "max-content",
          }}
        >
          {rows.map((row) => (
            <div key={row[0].hwnd} role="row" style={{ display: "contents" }}>
              {row.map((w) => (
                <WindowTile
                  key={w.hwnd}
                  window={w}
                  shot={shots.get(w.hwnd) ?? null}
                  selected={w.hwnd === activeHwnd}
                  onFocus={activate}
                  onHover={select}
                />
              ))}
            </div>
          ))}
        </div>
      )}
    </motion.div>
  );
}

export default MissionControl;
