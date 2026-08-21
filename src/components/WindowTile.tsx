import { memo } from "react";
import { motion } from "framer-motion";

import AppIcon from "./AppIcon";
import { useMotion } from "../lib/MotionProvider";
import type { ActiveApp } from "../lib/commands";

/** "C:\\Program Files\\…\\msedge.exe" → "msedge" */
export const exeName = (path: string) =>
  path.split(/[\\/]/).pop()?.replace(/\.exe$/i, "") || path;

interface WindowTileProps {
  window: ActiveApp;
  /** A data URL, or null while it is still being captured or if it never will be. */
  shot: string | null;
  selected: boolean;
  /** Handed the window rather than closing over it, so the grid can pass the
   *  same two functions to every tile and let `memo` do its job. */
  onFocus: (target: ActiveApp) => void;
  onHover: (target: ActiveApp) => void;
}

/**
 * One window in the grid.
 *
 * The icon is not a loading state. A minimized window is never captured, and
 * protected content comes back blank, so for some windows the icon is the final
 * answer — which is why there is no spinner anywhere in here.
 *
 * A `gridcell` rather than a plain button, and only the selected one is a tab
 * stop: the grid is one control with an internal cursor, so Tab moves past it
 * the way it moves past a listbox, and the arrow keys move inside it. Memoized
 * because thumbnails land one at a time — twenty windows would otherwise
 * re-render every tile twenty times over as the grid fills in.
 */
function Tile({ window, shot, selected, onFocus, onHover }: WindowTileProps) {
  // Called here rather than passed in as a prop: the vocabulary's identity
  // changes when the preset changes, which is exactly when this memoised tile
  // should re-render, and a prop would have to be added to the comparison.
  const { hoverLift, hoverTransition, tapPress } = useMotion();

  return (
    <motion.button
      type="button"
      data-flux-surface=""
      // The grid finds the selected tile through this to move focus onto it.
      data-flux-tile={window.hwnd}
      role="gridcell"
      aria-selected={selected}
      tabIndex={selected ? 0 : -1}
      whileHover={hoverLift}
      whileTap={tapPress}
      transition={hoverTransition}
      onClick={() => onFocus(window)}
      onMouseEnter={() => onHover(window)}
      title={window.title}
      // The executable is searchable, so it is worth speaking: "Code" and
      // "Notepad" are the difference between two windows called "notes.md".
      aria-label={`Switch to ${window.title}, ${exeName(window.exe)}${
        window.minimized ? ", minimized" : ""
      }`}
      // `transition-colors` rather than Tailwind's blanket `transition`, which
      // would put a CSS easing on the transform framer is already animating.
      className={`group flex flex-col overflow-hidden rounded-xl border text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
        selected
          ? "border-[var(--accent)] ring-2 ring-[var(--accent)]"
          : "border-white/10 hover:border-white/25"
      }`}
    >
      {/* `shrink-0` is a guard, not the mechanism: the grid's `max-content`
          rows are what actually keep this 16:9. It stays because as a flex
          child this box is shrinkable by default and `overflow-hidden` drops
          its automatic minimum size to zero, so any future change that
          constrains a tile's height would collapse the thumbnail to nothing
          rather than overflowing — which is the bug this view already had once. */}
      <div className="relative flex aspect-video w-full shrink-0 items-center justify-center overflow-hidden bg-black/40">
        {shot ? (
          <img src={shot} alt="" draggable={false} className="h-full w-full object-cover" />
        ) : (
          <AppIcon name={window.title} icon={window.icon} size={48} />
        )}
        {window.minimized && (
          <span className="absolute right-1.5 top-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-white/70">
            Minimized
          </span>
        )}
      </div>

      <div className="flex items-center gap-2 px-2.5 py-2">
        <AppIcon name={window.title} icon={window.icon} size={16} />
        <span className="min-w-0 flex-1 truncate text-xs text-white/80">{window.title}</span>
      </div>
    </motion.button>
  );
}

export const WindowTile = memo(Tile);

export default WindowTile;
