import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { motion } from "framer-motion";

import AppIcon from "./AppIcon";
import Card from "./Card";
import hide from "../lib/hide";
import { useMotion } from "../lib/MotionProvider";
import { useNotify } from "../lib/notify";
import { useRefresh } from "../lib/RefreshProvider";
import { launchApp, type AppEntry } from "../lib/commands";

/** Everything a tile needs; `app` is null when the pinned path left the index. */
interface Tile {
  path: string;
  name: string;
  icon: string | null;
  app: AppEntry | null;
  /**
   * Whether the pin is known not to be installed, which is a narrower thing than
   * `app === null`: an index that has not come back yet resolves nothing, and
   * calling every pin missing for the length of the Start Menu scan — greyed
   * out, shortcut dead, click opening the unpin menu — was the first thing a
   * user saw on every single showing.
   */
  missing: boolean;
}

/**
 * "…\Start Menu\Programs\Foo.lnk" → "Foo", for pins that no longer resolve.
 *
 * Only a real path gets the extension stripped. A pinned Store app's path is its
 * AUMID — `Microsoft.WindowsCalculator_8wekyb3d8bbwe!App` — and the dots in that
 * are package-name separators, so stripping past the last one displayed it as
 * "Microsoft".
 */
const basename = (path: string) => {
  if (!/[\\/]/.test(path)) return path;
  return path.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, "") || path;
};

interface PinnedGridProps {
  apps: AppEntry[];
  /** True while the app index is still being read; see `Tile.missing`. */
  indexing: boolean;
  pins: string[];
  /** Persists through useConfig; rejected writes roll the UI back there. */
  onPinsChange: (pins: string[]) => void;
  addMode: boolean;
  /** Toggles add-mode, so a second press on "+ Add" backs out of it. */
  onToggleAdd: () => void;
}

export function PinnedGrid({
  apps,
  indexing,
  pins,
  onPinsChange,
  addMode,
  onToggleAdd,
}: PinnedGridProps) {
  const { hoverLift, hoverTransition, layoutTransition, tapPress, tapTransition } = useMotion();
  const notify = useNotify();
  const [menuAt, setMenuAt] = useState<number | null>(null);
  const tileRefs = useRef(new Map<number, HTMLButtonElement>());
  const addRef = useRef<HTMLButtonElement>(null);
  const refreshKey = useRefresh();

  const byPath = useMemo(() => new Map(apps.map((app) => [app.path, app])), [apps]);

  /**
   * The pins hover on scale alone, unlike every other tile in the overlay.
   *
   * This is the one dense grid, and each tile carries a digit badge fixed to a
   * corner — a 2px rise against that reference reads as a twitch rather than as
   * a lift. Scale plus the border-brighten says "under the pointer" without the
   * jitter. The sparser surfaces (Tools, Workspaces, Active Apps) keep the rise:
   * a tile with room around it has somewhere to go.
   */
  const pinHover = useMemo(
    () => ("scale" in hoverLift ? { scale: hoverLift.scale } : {}),
    [hoverLift],
  );

  const tiles = useMemo<Tile[]>(
    () =>
      pins.map((path) => {
        const app = byPath.get(path) ?? null;
        return {
          path,
          app,
          // `basename` was written for pins the index had dropped; mid-scan it
          // is also a perfectly good name for a pin the index has not reached.
          name: app?.name ?? basename(path),
          icon: app?.icon ?? null,
          missing: app === null && !indexing,
        };
      }),
    [pins, byPath, indexing],
  );

  // Takes the tile rather than the path, because the message has to name the
  // app the user pressed — a path in a strip at the top of the screen is not
  // something anyone reads back to themselves.
  const launch = useCallback(
    async (tile: Tile) => {
      try {
        await launchApp(tile.path);
      } catch (e) {
        // Staying open is right — hiding would look like the launch worked —
        // but on its own it is also what a dead click looks like.
        console.error("flux: could not launch pin", tile.path, e);
        notify(`${tile.name} could not be launched.`);
        return;
      }
      hide();
    },
    [notify],
  );

  /**
   * Alt+1-9 launches by position. The modifier is what makes this safe to leave
   * armed everywhere: a bare digit would be swallowed by the search bar (which
   * is autofocused on every show), and guarding on "no input focused" instead
   * would make the shortcut unreachable in the one state users are always in.
   */
  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      if (menuAt !== null) return; // the popover owns the keyboard while open

      // `code` is the physical key the badge names, so it is preferred, but it
      // arrives empty from input that carries no scan code (remapping tools,
      // on-screen keyboards, automation). Falling back to `key` keeps the
      // shortcut working for those rather than silently doing nothing.
      const digit = /^Digit([1-9])$/.exec(e.code)?.[1] ?? (/^[1-9]$/.test(e.key) ? e.key : null);
      if (!digit) return;

      const tile = tiles[Number(digit) - 1];
      // A pin that is known to be gone has nothing to launch. One the index has
      // simply not reached yet does: launching is by path, and the path is what
      // the config stores, so the shortcut works from the first frame rather
      // than doing nothing for the length of the scan.
      if (!tile || tile.missing) return;
      e.preventDefault();
      void launch(tile);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [tiles, menuAt, launch]);

  // Showing the overlay is a fresh invocation; a popover left open when it was
  // dismissed should not still be hanging there on the way back in.
  useEffect(() => setMenuAt(null), [refreshKey]);

  // A click anywhere else dismisses the popover, the way a native one behaves.
  useEffect(() => {
    if (menuAt === null) return;
    const onDown = (e: globalThis.MouseEvent) => {
      if (!(e.target as HTMLElement).closest("[data-flux-pin-menu]")) setMenuAt(null);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [menuAt]);

  const closeMenu = (index: number) => {
    setMenuAt(null);
    tileRefs.current.get(index)?.focus();
  };

  const move = (index: number, step: number) => {
    const to = index + step;
    if (to < 0 || to >= pins.length) return;
    const next = [...pins];
    [next[index], next[to]] = [next[to], next[index]];
    onPinsChange(next);
    setMenuAt(null);
    // Follow the tile to its new slot rather than leaving focus on a stranger.
    requestAnimationFrame(() => tileRefs.current.get(to)?.focus());
  };

  const unpin = (index: number) => {
    onPinsChange(pins.filter((_, i) => i !== index));
    setMenuAt(null);
    // The tile that had focus is gone. Land on whatever slid into its slot, or
    // on "+ Add" when the removed tile was the last one, rather than dropping
    // focus to the body and stranding keyboard users.
    requestAnimationFrame(() => {
      const next = tileRefs.current.get(index);
      (next ?? addRef.current)?.focus();
    });
  };

  const onTileKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    // The two standard keyboard routes to a context menu.
    if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
      e.preventDefault();
      setMenuAt(index);
    }
  };

  return (
    // Each Card is its own stacking context (backdrop-filter does that), so a
    // z-index on the tile popover alone could never get it out from under the
    // Recent card below. Lifting the whole card is Overlay's section wrapper's
    // job, and it keeps this one under the search dropdown.
    <Card
      title="Pinned"
      padding="roomy"
      action={
        <span
          style={{ fontSize: "var(--text-label)" }}
          className="text-[var(--text-tertiary)]"
        >
          Right-click a tile to reorder
        </span>
      }
    >
      {/* Tiles sized in pixels rather than in columns.
        *
        * A hard `grid-cols-6` sized the tile off the card: at 4K each one was a
        * 154px square around a 32px icon — about four fifths empty — and at a
        * 1093px viewport the same six columns squeezed the labels down to two
        * characters. `auto-fill` at a 96px floor lets the column count follow
        * the width instead: nine columns on this display, and fewer rather
        * than narrower as the card shrinks.
        *
        * The 130px cap is on each tile wrapper below, not on the track: capping
        * the track would leave dead space in the grid, while a capped tile in a
        * `1fr` track stays centred in its share. Without it, three pins on a
        * wide card would each become a 300px square.
        */}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-3">
        {tiles.map((tile, index) => (
          // `layout` so a reorder slides the tiles past each other instead of
          // teleporting them — with the digit badges on, a swap that snapped
          // would be hard to read as a swap at all. It sits on the wrapper and
          // not on the button because the button is the one that scales on
          // hover, and a layout element that scales distorts its own children.
          <motion.div
            key={tile.path}
            layout
            transition={layoutTransition}
            className="relative mx-auto w-full max-w-[130px]"
          >
            <motion.button
              whileHover={pinHover}
              // The press carries its own timing: a press is feedback about the
              // user's own action, so it must not inherit the hover spring.
              whileTap={{ ...tapPress, transition: tapTransition }}
              transition={hoverTransition}
              type="button"
              ref={(el) => {
                if (el) tileRefs.current.set(index, el);
                else tileRefs.current.delete(index);
              }}
              // Not `disabled`: a disabled button swallows contextmenu, and the
              // popover is the only way to unpin something that went missing.
              aria-disabled={tile.missing}
              // Every tile gets one, not just the shortcut-bearing ones: the
              // name truncates in a six-column grid whether or not the pin has
              // a digit, and a missing pin's name is the only clue to what it
              // used to be.
              title={
                tile.missing
                  ? `${tile.name} — no longer installed`
                  : index < 9
                    ? `${tile.name} (Alt+${index + 1})`
                    : tile.name
              }
              aria-label={
                tile.missing
                  ? `${tile.name} — no longer installed, open pin options`
                  : `Launch ${tile.name}${index < 9 ? `, Alt+${index + 1}` : ""}`
              }
              onClick={() => (tile.missing ? setMenuAt(index) : void launch(tile))}
              onContextMenu={(e) => {
                e.preventDefault();
                setMenuAt(index);
              }}
              onKeyDown={(e) => onTileKeyDown(e, index)}
              // `transition-colors`, not Tailwind's blanket `transition`:
              // that one includes `transform`, which would put a CSS easing on
              // top of the hover lift framer is already animating.
              className={`relative flex aspect-square w-full flex-col items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/5 p-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                tile.missing ? "" : "hover:border-white/20 hover:bg-white/10"
              }`}
            >
              {/* Inside the button rather than beside it, so the badge scales
                  with the tile instead of staying pinned to the empty slot.
                  This digit is the discovery mechanism for Alt+1-9, the thing
                  the footer advertises as the fastest path in the app, so it
                  was the wrong place in the product to spend the smallest type
                  in it. `tabular-nums` keeps the badge one width at 1 and 9,
                  and the data face is what makes it read as the key you press
                  rather than as a count of something. */}
              {index < 9 && (
                <span
                  aria-hidden="true"
                  style={{ fontSize: "var(--text-badge)" }}
                  className="pointer-events-none absolute left-1.5 top-1.5 rounded bg-black/50 px-1 font-mono font-semibold tabular-nums text-[var(--text-secondary)]"
                >
                  {index + 1}
                </span>
              )}
              {/* The dimming that says "not installed" sits on the icon and the
                  name rather than on the whole button, because it used to drag
                  the warning badge below down with it — a warning at 40% of a
                  warning colour is not a warning. */}
              <span
                className={`flex w-full flex-col items-center gap-1.5 ${
                  tile.missing ? "opacity-40" : ""
                }`}
              >
                {/* 44px, not 32. The tile is a square between 96 and 130px and
                    the only thing in it that identifies the app; at 32 it was a
                    stamp in the middle of a lot of empty glass, and this is the
                    grid the user aims at without reading. */}
                <AppIcon name={tile.name} icon={tile.icon} size={44} />
                <span
                  style={{ fontSize: "var(--text-label)" }}
                  className="flux-title w-full truncate text-center text-[var(--text-secondary)]"
                >
                  {tile.name}
                </span>
              </span>
              {/* `--danger-text`, not `--danger`: the fill colour measures
                  ~3.2:1 on the panel, and a warning that is a word has to be
                  readable as text. */}
              {tile.missing && (
                <span
                  style={{ fontSize: "var(--text-badge)" }}
                  className="font-semibold uppercase text-[var(--danger-text)]"
                >
                  missing
                </span>
              )}
            </motion.button>

            {menuAt === index && (
              <TileMenu
                index={index}
                last={pins.length - 1}
                onUnpin={() => unpin(index)}
                onMove={(step) => move(index, step)}
                onClose={() => closeMenu(index)}
              />
            )}
          </motion.div>
        ))}

        {/* Same wrapper split as the tiles: `layout` here, `scale` on the
            button, never both on one element. */}
        <motion.div layout transition={layoutTransition} className="mx-auto w-full max-w-[130px]">
          {/* The dashed plus is reserved for this one control, the only
              affordance in the overlay that creates a thing on the surface you
              are looking at. Workspaces and Active Apps used to wear the same
              costume while navigating away and moving the caret respectively;
              they now carry a chevron instead. */}
          <motion.button
            whileHover={pinHover}
            whileTap={{ ...tapPress, transition: tapTransition }}
            transition={hoverTransition}
            type="button"
            ref={addRef}
            aria-label="Pin an app"
            aria-pressed={addMode}
            onClick={onToggleAdd}
            style={{ fontSize: "var(--text-label)" }}
            className={`flex aspect-square w-full flex-col items-center justify-center gap-1 rounded-xl border border-dashed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
              addMode
                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                : "border-white/15 text-[var(--text-tertiary)] hover:border-white/30 hover:text-[var(--text-secondary)]"
            }`}
          >
            {/* Body size, not `text-lg`: at 18px this `+` was the largest glyph
                in the resting overlay, above the search field it sits next to. */}
            <span style={{ fontSize: "var(--text-body)" }} className="leading-none">
              +
            </span>
            Add
          </motion.button>
        </motion.div>
      </div>
    </Card>
  );
}

/** The reorder popover. Small enough to live here; only PinnedGrid opens it. */
function TileMenu({
  index,
  last,
  onUnpin,
  onMove,
  onClose,
}: {
  index: number;
  last: number;
  onUnpin: () => void;
  onMove: (step: number) => void;
  onClose: () => void;
}) {
  const itemRefs = useRef(new Map<number, HTMLButtonElement>());

  // "Remove", not "Unpin": the Settings pin editor calls the identical action on
  // the identical list "Remove", and one action with two verbs reads as two
  // actions. With a single pin there is nowhere to move it, and two permanently
  // greyed items explain nothing — the menu is just shorter instead.
  const items: { label: string; run: () => void; disabled: boolean }[] = [
    { label: "Remove", run: onUnpin, disabled: false },
    ...(last > 0
      ? [
          { label: "Move left", run: () => onMove(-1), disabled: index === 0 },
          { label: "Move right", run: () => onMove(1), disabled: index === last },
        ]
      : []),
  ];

  useEffect(() => itemRefs.current.get(0)?.focus(), []);

  const focusItem = (at: number) => {
    const wrapped = (at + items.length) % items.length;
    itemRefs.current.get(wrapped)?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, at: number) => {
    if (e.key === "Escape") {
      // Esc must not reach App's window listener, or dismissing the menu would
      // take the whole overlay with it.
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      focusItem(at + (e.key === "ArrowDown" ? 1 : -1));
    }
  };

  return (
    <div
      data-flux-pin-menu=""
      role="menu"
      aria-label="Pin options"
      // Tabbing out is a dismissal like any other. `relatedTarget` is the
      // element about to receive focus, so a move *within* the menu is ignored.
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) onClose();
      }}
      // Opaque, unlike the Card it sits on. At 95% the tile behind it, the dim
      // and the wallpaper all came through, and "Move left" over a bright
      // desktop was hard to read; `--popover` is the shared opaque surface, and
      // with nothing left to see through, the backdrop blur went with it.
      className="absolute left-1 top-full z-30 mt-1 w-32 overflow-hidden rounded-lg border border-white/10 bg-[var(--popover)] py-1 shadow-2xl"
    >
      {items.map(({ label, run, disabled }, i) => (
        <button
          key={label}
          type="button"
          role="menuitem"
          ref={(el) => {
            if (el) itemRefs.current.set(i, el);
            else itemRefs.current.delete(i);
          }}
          // Roving focus, per the ARIA menu pattern: arrows move between items,
          // and because no item is in the tab order, Tab leaves the menu
          // entirely — which the blur handler above reads as a dismissal.
          tabIndex={-1}
          // `aria-disabled` rather than `disabled`: a disabled button is skipped
          // by focus() and never announced, so the option would silently vanish
          // instead of being presented as unavailable.
          aria-disabled={disabled}
          onClick={disabled ? undefined : run}
          onKeyDown={(e) => onKeyDown(e, i)}
          style={{ fontSize: "var(--text-label)" }}
          className={`block w-full px-3 py-1.5 text-left transition focus-visible:bg-white/10 focus-visible:outline-none ${
            disabled
              ? "text-[var(--text-tertiary)]"
              : "text-[var(--text-primary)] hover:bg-white/10"
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export default PinnedGrid;
