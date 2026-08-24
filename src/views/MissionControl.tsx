import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";

import Card from "../components/Card";
import WindowTile, { exeName } from "../components/WindowTile";
import { moveSelection, resolveSelection, type ArrowKey } from "../lib/gridNav";
import { fuzzy } from "../lib/fuzzy";
import { captureWindow, focusWindow, getActiveApps, type ActiveApp } from "../lib/commands";
import { recall as recallShot, remember as rememberShot } from "../lib/shotCache";
import hide from "../lib/hide";
import { useRefresh, useVisibility } from "../lib/RefreshProvider";
import { useMotion } from "../lib/MotionProvider";
import { useNotify } from "../lib/notify";

/**
 * Every open window at a glance: pick one and Flux gets out of the way.
 *
 * The grid does not wait for thumbnails. It draws from the window list the
 * moment that arrives — icon and title are enough to recognise a window — and
 * swaps captures in as they land, a few at a time. A twenty-window desktop would
 * otherwise stall on the captures before showing anything at all.
 */

/** Wide enough to recognise a window, small enough to encode quickly.
 *
 *  480 rather than 400 because a tile is up to 360 CSS px wide and this display
 *  is at 183% scaling: 400 was already being upscaled to a visibly soft image
 *  before the tiles were capped, and worse when they were ~483px each. */
const THUMB_WIDTH = 640;

/** How many captures are in flight at once. Each one is tens of milliseconds of
 *  another process's window being copied; all of them at once buys nothing and
 *  makes the first tile arrive later. */
const CONCURRENCY = 4;

/** Tile width: never narrower than a window is recognisable at, never wider
 *  than the capture can fill without going soft. Raised from 280/360 together
 *  with THUMB_WIDTH (480 → 640, the same upscale ratio at 183% display
 *  scaling), so the bigger tiles cost sharpness nothing. How many fit is the
 *  screen's business, not a constant's — see `columns` below. */
const TILE_MIN = 360;
const TILE_MAX = 480;

/** What the grid is assumed to be until it has been measured once, on the very
 *  first paint. Only the accessibility row grouping and the arrow keys read it,
 *  and both are corrected in the same frame. */
const COLUMNS_FALLBACK = 4;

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
  // The selection is a window, not a position in the grid. See `resolveSelection`.
  const [selectedHwnd, setSelectedHwnd] = useState<number | null>(null);
  // Measured, not chosen — the grid's track count is now the browser's answer.
  const [columns, setColumns] = useState(COLUMNS_FALLBACK);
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
    setPending(new Set());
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
    // Minimized windows cannot be captured, but their last picture from an
    // earlier capture still identifies them — seed those from the session
    // cache; the tile's "Minimized" badge marks the picture as a memory.
    setShots(
      new Map(
        windows.flatMap((w) => {
          const cached = w.minimized ? recallShot(w.hwnd) : null;
          return cached ? [[w.hwnd, cached] as const] : [];
        }),
      ),
    );
    const targets = windows.filter((w) => !w.minimized).map((w) => w.hwnd);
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
            rememberShot(hwnd, shot);
            setShots((prev) => new Map(prev).set(hwnd, shot));
          }
        } catch (e) {
          // A window that closed mid-capture is ordinary too, and routine while
          // the grid fills in. Never left to reject unhandled.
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
    for (let i = 0; i < shown.length; i += columns) out.push(shown.slice(i, i + columns));
    return out;
  }, [shown, columns]);

  const gridRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  /**
   * How many columns the grid actually rendered.
   *
   * The track count is the browser's answer now, not ours — `auto-fit` decides
   * it from the width — and two things downstream have to agree with it or the
   * view breaks in ways nothing would catch: `moveSelection` needs the real
   * column count or Down jumps the wrong distance, and the `row` grouping above
   * would describe a shape the screen reader's user is not looking at.
   *
   * Read back off `getComputedStyle` rather than recomputed from the width,
   * because gaps, padding and the scrollbar are all in the browser's arithmetic
   * and none of them are in ours. Collapsed `auto-fit` tracks report `0px`, and
   * dropping them is what makes this the number of columns in *use* — six
   * windows in a grid eight tracks wide is a six-column grid, and Down from the
   * first tile should stay put.
   */
  const measure = useCallback(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const tracks = getComputedStyle(grid)
      .gridTemplateColumns.split(" ")
      .filter((t) => parseFloat(t) > 0);
    setColumns(Math.max(1, tracks.length));
  }, []);

  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    measure();
    // The window is full-screen and does not resize in normal use, but the
    // display can change scaling underneath it and a second monitor can arrive.
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    return () => observer.disconnect();
    // `shown.length` because `auto-fit` collapses the tracks nothing is in: the
    // grid's own width never changes when the filter drops half the windows, so
    // a ResizeObserver alone would never hear about it.
  }, [measure, shown.length]);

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
   *
   * The filter input is the one thing this will not take focus from, and it has
   * to be: pulling focus onto a tile on the keystroke that filtered the grid
   * would make the field impossible to type a second character into. While it
   * holds focus the cursor is still one thing — the input carries it as
   * `aria-activedescendant`, and the scroll below still happens — so the arrow
   * keys reach a tile below the fold exactly as they did before.
   */
  useEffect(() => {
    if (activeHwnd === null) return;
    const tile = gridRef.current?.querySelector<HTMLElement>(
      `[data-flux-tile="${activeHwnd}"]`,
    );
    if (!tile) return;
    if (document.activeElement !== inputRef.current) tile.focus({ preventScroll: true });
    tile.scrollIntoView({ block: "nearest" });
    // `rows` is a dependency because a filter keystroke that changes which
    // window leads a row remounts that row's tiles. The held window can survive
    // the filter and still lose DOM focus to `<body>` that way, splitting the
    // two cursors again. Re-asserting is free: `focus()` on an already-focused
    // element fires nothing, and `nearest` no-ops when the tile is on screen.
  }, [activeHwnd, rows]);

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
  // close over a render-old list, selection, query or column count.
  const selectedRef = useRef(selectedHwnd);
  selectedRef.current = selectedHwnd;
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const queryRef = useRef(query);
  queryRef.current = query;
  const columnsRef = useRef(columns);
  columnsRef.current = columns;

  /**
   * The grid's keyboard, live only while the grid is on screen.
   *
   * Mounted with the view and torn down with it, deliberately: a listener that
   * outlived this branch would eat every keystroke the launcher's search bar is
   * waiting for. Capture phase because Esc has to be decided before App's
   * bubble-phase dismissal sees it — same reason as Overlay's add-mode Esc.
   *
   * Only three keys now. The filter used to be assembled here out of raw
   * `keydown` — character by character, Backspace included — because there was
   * no field to type into; there is one now, and a real `<input>` does all of
   * that better than this ever could, IME and dead keys and AltGr and all.
   * What is left is what belongs to the grid rather than to the text.
   */
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Mid-composition every key belongs to the IME, which will send the
      // finished text as one event. 229 is the same signal in its older
      // spelling, still what some Windows IMEs report.
      if (e.isComposing || e.keyCode === 229) return;

      const list = shownRef.current;
      const at = () => resolveSelection(list.map((w) => w.hwnd), selectedRef.current);

      if (e.key.startsWith("Arrow") && list.length > 0) {
        // Unconditional, and that is the point: the arrows move the grid from
        // wherever focus happens to be, including from inside the filter, which
        // is where it usually is. `preventDefault` is what stops the input
        // swallowing them into caret movement.
        e.preventDefault();
        const next = moveSelection(
          at(),
          { count: list.length, columns: columnsRef.current },
          e.key as ArrowKey,
        );
        setSelectedHwnd(list[next].hwnd);
        return;
      }
      if (e.key === "Enter") {
        const el = e.target instanceof HTMLElement ? e.target : null;
        // A tile is this grid's own cursor, not chrome, and so is the filter:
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

        {/* A real field, with a caret and a placeholder, because the grid is
            typeable and nothing else on screen says so. It used to be a 10px
            grey chip beside the count, built out of raw keystrokes: a stray
            key dropped most of the desktop and left that chip to explain it.
            A live region is no longer needed alongside it — the input is its
            own accessible name and value — but the count below is one, so the
            result of typing is spoken rather than only shown. */}
        <div className="relative w-64 min-w-0 shrink">
          <input
            ref={inputRef}
            type="text"
            // Not a combobox: there is no popup and no list of options, just a
            // grid that shrinks. `aria-activedescendant` alone is what keeps the
            // selected tile spoken while the field holds focus and the arrows
            // move the ring somewhere else on screen.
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
            `tabular-nums` rather than reflowing the row as it counts down. */}
        <span
          role="status"
          aria-live="polite"
          className="shrink-0 font-mono text-xs tabular-nums text-[var(--text-tertiary)]"
        >
          {shown.length} {shown.length === 1 ? "window" : "windows"}
        </span>

        <button
          type="button"
          onClick={onBack}
          data-flux-surface=""
          aria-label="Back to launcher"
          // `ml-auto` rather than letting the field grow into the gap: a filter
          // box as wide as a 4K screen is a worse target than a short one, and
          // the way out of the view belongs at the far edge where it has always
          // been.
          className="ml-auto shrink-0 rounded-lg px-2 py-1 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          Back to launcher
        </button>
      </header>

      {shown.length === 0 ? (
        // Nothing at all until the list is in: an enumeration in flight is not
        // an empty desktop, and saying so for a third of a second every time
        // reads as a bug.
        loaded && <EmptyState query={query} />
      ) : (
        <div
          ref={gridRef}
          id="flux-mission-grid"
          role="grid"
          aria-label="Open windows"
          className="flux-scroll grid flex-1 gap-4 overflow-y-auto pt-1"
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
          //
          // The columns, by contrast, are no longer ours to fix. Four of them
          // with no cap made each tile ~483 CSS px at 4K — upscaled from a
          // 400px capture and visibly soft — while six windows filled two rows
          // and left the bottom 45% of the screen bare. A track range lets the
          // screen decide how many fit and refuses to grow any of them past the
          // width their capture can actually fill.
          //
          // `auto-fit` rather than `auto-fill`, because centring is the other
          // half of this: `auto-fill` keeps the tracks nothing is in, at full
          // width, so three windows would sit in a ten-track grid with no free
          // space left to centre and would strand themselves at the left edge
          // anyway. `auto-fit` collapses the empty ones, and what is left
          // centres.
          //
          // `safe center` on both axes rather than plain `center`: safe
          // alignment falls back to start the moment the content overflows its
          // box, which is the difference between a full grid scrolling normally
          // and one whose first row is centred off the top edge where no amount
          // of scrolling reaches it.
          style={{
            gridTemplateColumns: `repeat(auto-fit, minmax(${TILE_MIN}px, ${TILE_MAX}px))`,
            gridAutoRows: "max-content",
            justifyContent: "safe center",
            alignContent: "safe center",
          }}
        >
          {rows.map((row) => (
            <div key={row[0].hwnd} role="row" style={{ display: "contents" }}>
              {row.map((w) => (
                <WindowTile
                  key={w.hwnd}
                  window={w}
                  shot={shots.get(w.hwnd) ?? null}
                  pending={pending.has(w.hwnd)}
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

/**
 * What the grid area says when it has nothing to draw.
 *
 * It was one grey sentence in a flex column, which on a 4K screen is a line of
 * 14px text alone against the desktop showing straight through — indistinguishable
 * from the app having crashed, and a state a demo reaches by mistyping. A panel
 * makes it look like an answer rather than a failure, and the recovery is spelled
 * out in words because this view has no footer to document its Esc the way the
 * launcher does.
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

        {/* Secondary heading, primary query: the emphasis used to be /80 against
            plain white, which the opaque tiers have no equivalent of, so the
            contrast between the two tiers carries it instead. */}
        <h3 className="text-sm font-medium text-[var(--text-secondary)]">
          {filtered ? (
            <>
              No window matches{" "}
              {/* The word they typed, given back to them: the difference between
                  "nothing matched" and "nothing matched *this*" is whether the
                  user knows a filter is on at all. */}
              <span className="font-mono text-[var(--text-primary)]">{query.trim()}</span>
            </>
          ) : (
            "Nothing is open yet"
          )}
        </h3>

        <p className="mt-1.5 text-sm text-[var(--text-tertiary)]">
          {filtered
            ? "Press Esc to clear the filter and see every open window."
            : "Mission Control shows every open window. Open something, or head back to the launcher."}
        </p>
      </Card>
    </div>
  );
}

export default MissionControl;
