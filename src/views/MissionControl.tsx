import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";

import WindowTile, { exeName } from "../components/WindowTile";
import { moveSelection, type ArrowKey } from "../lib/gridNav";
import { fuzzy } from "../lib/fuzzy";
import { captureWindow, focusWindow, getActiveApps, type ActiveApp } from "../lib/commands";
import hide from "../lib/hide";
import { useRefresh } from "../lib/RefreshProvider";
import { section } from "../lib/motion";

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
  const [windows, setWindows] = useState<ActiveApp[]>([]);
  const [shots, setShots] = useState<Map<number, string>>(new Map());
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const refreshKey = useRefresh();

  const load = useCallback(async () => {
    const list = await getActiveApps();
    setWindows(list);
    setSelected(0);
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

  // Captures, a few at a time, in the order the grid renders them. The map is
  // emptied first so a new showing never paints the previous one's desktop, and
  // it dies with the view rather than being held for a reopen that would find
  // every thumbnail stale anyway.
  useEffect(() => {
    let live = true;
    setShots(new Map());
    const targets = windows.filter((w) => !w.minimized).map((w) => w.hwnd);
    let cursor = 0;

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

  // The filter can shrink the list out from under the selection.
  useEffect(() => {
    setSelected((prev) => (prev < shown.length ? prev : 0));
  }, [shown.length]);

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

  // Read by the keyboard listener, which is registered once and so must not
  // close over a render-old list, selection or query.
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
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
      const list = shownRef.current;
      // A focused button owns Enter and Space, because those are how it is
      // pressed. Without this, tabbing to "Back to launcher" and hitting Enter
      // would switch to the selected *window* instead, and Space would type a
      // space into the filter rather than activate anything.
      const onControl =
        e.target instanceof HTMLElement && e.target.closest("button") !== null;

      if (e.key.startsWith("Arrow") && list.length > 0) {
        e.preventDefault();
        setSelected((prev) =>
          moveSelection(prev, { count: list.length, columns: COLUMNS }, e.key as ArrowKey),
        );
        return;
      }
      if (e.key === "Enter") {
        if (onControl) return;
        const target = list[selectedRef.current];
        if (target) {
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
      if (e.key === "Backspace") {
        setQuery((prev) => prev.slice(0, -1));
        return;
      }
      // Typing anywhere filters, with no input to click into first.
      if (e.key === " " && onControl) return;
      if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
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
        {query && (
          <span className="rounded bg-white/10 px-2 py-0.5 text-xs text-white/70">{query}</span>
        )}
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
        <p data-flux-surface="" className="text-sm text-white/40">
          {windows.length === 0 ? "No open windows." : "No window matches that."}
        </p>
      ) : (
        <div
          className="flux-scroll grid flex-1 content-start gap-4 overflow-y-auto pt-1"
          style={{ gridTemplateColumns: `repeat(${COLUMNS}, minmax(0, 1fr))` }}
        >
          {shown.map((w, i) => (
            <WindowTile
              key={w.hwnd}
              window={w}
              shot={shots.get(w.hwnd) ?? null}
              selected={i === selected}
              onFocus={() => void focus(w)}
              onHover={() => setSelected(i)}
            />
          ))}
        </div>
      )}
    </motion.div>
  );
}

export default MissionControl;
