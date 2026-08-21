import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";

import AppIcon from "./AppIcon";
import Card from "./Card";
import hide from "../lib/hide";
import { launchApp, type AppEntry } from "../lib/commands";

/** Everything a tile needs; `app` is null when the pinned path left the index. */
interface Tile {
  path: string;
  name: string;
  icon: string | null;
  app: AppEntry | null;
}

/** "…\Start Menu\Programs\Foo.lnk" → "Foo", for pins that no longer resolve. */
const basename = (path: string) =>
  path.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, "") || path;

interface PinnedGridProps {
  apps: AppEntry[];
  pins: string[];
  /** Persists through useConfig; rejected writes roll the UI back there. */
  onPinsChange: (pins: string[]) => void;
  /** Digit shortcuts stay off while the user is composing a search. */
  searchQuery: string;
  addMode: boolean;
  onStartAdd: () => void;
}

export function PinnedGrid({
  apps,
  pins,
  onPinsChange,
  searchQuery,
  addMode,
  onStartAdd,
}: PinnedGridProps) {
  const [menuAt, setMenuAt] = useState<number | null>(null);
  const tileRefs = useRef(new Map<number, HTMLButtonElement>());

  const byPath = useMemo(() => new Map(apps.map((app) => [app.path, app])), [apps]);

  const tiles = useMemo<Tile[]>(
    () =>
      pins.map((path) => {
        const app = byPath.get(path) ?? null;
        return { path, app, name: app?.name ?? basename(path), icon: app?.icon ?? null };
      }),
    [pins, byPath],
  );

  const launch = useCallback(async (path: string) => {
    try {
      await launchApp(path);
    } catch (e) {
      console.error("flux: could not launch pin", path, e);
      return;
    }
    hide();
  }, []);

  /**
   * 1-9 launches by position. Deliberately inert while any text field has
   * focus — the search bar is autofocused on every show, so without that guard
   * typing "1Password" would launch pin 1 on the first keystroke.
   */
  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey || searchQuery) return;
      if (!/^[1-9]$/.test(e.key)) return;
      const target = e.target;
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
      if (target instanceof HTMLElement && target.isContentEditable) return;

      const tile = tiles[Number(e.key) - 1];
      if (!tile?.app) return; // an unresolved pin has nothing to launch
      e.preventDefault();
      void launch(tile.path);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [tiles, searchQuery, launch]);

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
  };

  const onTileKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    // The two standard keyboard routes to a context menu.
    if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
      e.preventDefault();
      setMenuAt(index);
    }
  };

  return (
    <Card
      title="Pinned"
      className="shrink-0"
      action={<span className="text-xs text-white/30">Right-click a tile to reorder</span>}
    >
      <div className="grid grid-cols-6 gap-3">
        {tiles.map((tile, index) => (
          <div key={tile.path} className="relative">
            <button
              type="button"
              ref={(el) => {
                if (el) tileRefs.current.set(index, el);
                else tileRefs.current.delete(index);
              }}
              // Not `disabled`: a disabled button swallows contextmenu, and the
              // popover is the only way to unpin something that went missing.
              aria-disabled={!tile.app}
              aria-label={
                tile.app
                  ? `Launch ${tile.name}`
                  : `${tile.name} — no longer installed, open pin options`
              }
              onClick={() => (tile.app ? void launch(tile.path) : setMenuAt(index))}
              onContextMenu={(e) => {
                e.preventDefault();
                setMenuAt(index);
              }}
              onKeyDown={(e) => onTileKeyDown(e, index)}
              className={`flex aspect-square w-full flex-col items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/5 p-2 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                tile.app ? "hover:border-white/20 hover:bg-white/10" : "opacity-40"
              }`}
            >
              <AppIcon name={tile.name} icon={tile.icon} size={32} />
              <span className="w-full truncate text-center text-[11px] text-white/70">
                {tile.name}
              </span>
              {!tile.app && <span className="text-[9px] uppercase text-white/40">missing</span>}
            </button>

            {index < 9 && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute left-1.5 top-1.5 rounded bg-black/50 px-1 text-[9px] text-white/50"
              >
                {index + 1}
              </span>
            )}

            {menuAt === index && (
              <TileMenu
                index={index}
                last={pins.length - 1}
                onUnpin={() => unpin(index)}
                onMove={(step) => move(index, step)}
                onClose={() => closeMenu(index)}
              />
            )}
          </div>
        ))}

        <button
          type="button"
          aria-label="Pin an app"
          aria-pressed={addMode}
          onClick={onStartAdd}
          className={`flex aspect-square w-full flex-col items-center justify-center gap-1 rounded-xl border border-dashed text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
            addMode
              ? "border-[var(--accent)] bg-[var(--accent-soft)] text-white/80"
              : "border-white/15 text-white/35 hover:border-white/30 hover:text-white/60"
          }`}
        >
          <span className="text-lg leading-none">+</span>
          Add
        </button>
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
  const first = useRef<HTMLButtonElement>(null);

  useEffect(() => first.current?.focus(), []);

  const items: [string, () => void, boolean][] = [
    ["Unpin", onUnpin, false],
    ["Move left", () => onMove(-1), index === 0],
    ["Move right", () => onMove(1), index === last],
  ];

  return (
    <div
      data-flux-pin-menu=""
      role="menu"
      aria-label="Pin options"
      // Esc must not reach App's window listener, or dismissing the menu would
      // take the whole overlay with it.
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        onClose();
      }}
      className="absolute left-1 top-full z-30 mt-1 w-32 overflow-hidden rounded-lg border border-white/10 bg-[#0d0d10]/95 py-1 shadow-2xl backdrop-blur-xl"
    >
      {items.map(([label, run, disabled], i) => (
        <button
          key={label}
          type="button"
          role="menuitem"
          ref={i === 0 ? first : undefined}
          disabled={disabled}
          onClick={run}
          className="block w-full px-3 py-1.5 text-left text-xs text-white/75 transition hover:bg-white/10 focus-visible:bg-white/10 focus-visible:outline-none disabled:opacity-30 disabled:hover:bg-transparent"
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export default PinnedGrid;
