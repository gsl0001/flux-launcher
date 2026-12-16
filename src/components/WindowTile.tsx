import { memo } from "react";
import { motion } from "framer-motion";

import AppIcon from "./AppIcon";
import { useMotion } from "../lib/MotionProvider";
import type { WindowInfo } from "../lib/commands";

interface WindowTileProps {
  window: WindowInfo;
  /** A data URL, or null while it is still being captured or if it never will be. */
  shot: string | null;
  /** Whether a capture for this window is still in flight. The two `shot: null`
   *  states look identical otherwise — a queued window and one that will never
   *  produce a shot — and with more windows than workers most of the grid sits
   *  in the first state for a second. */
  pending: boolean;
  selected: boolean;
  /** Handed the window rather than closing over it, so the grid can pass the
   *  same two functions to every tile and let `memo` do its job. */
  onFocus: (target: WindowInfo) => void;
  onHover: (target: WindowInfo) => void;
}

/** One state token over a tile's thumbnail. Uniform, because two badges of
 *  different weights read as one badge and one error. */
const Badge = ({ children }: { children: string }) => (
  <span className="rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
    {children}
  </span>
);

/**
 * One window in the grid.
 *
 * The icon is not a loading state. A minimized window is never captured, and
 * protected content comes back blank, so for some windows the icon is the final
 * answer — which is why the waiting state is a wash *over* the icon rather than
 * a spinner instead of it, and why it is driven by `pending` rather than by the
 * absence of a shot. A bare icon means settled.
 *
 * An `option` rather than a plain button, and only the selected one is a tab
 * stop: the listbox is one control with an internal cursor, so Tab moves past
 * it the way it moves past any listbox, and the arrow keys move inside it.
 * Memoized because thumbnails land one at a time — twenty windows would
 * otherwise re-render every tile twenty times over as the grid fills in.
 */
function Tile({ window, shot, pending, selected, onFocus, onHover }: WindowTileProps) {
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
      data-lpart="tile"
      data-kind="window"
      // The filter input keeps DOM focus while the arrows move the selection, so
      // it points at this through `aria-activedescendant` — which needs a real id.
      id={`flux-tile-${window.hwnd}`}
      role="option"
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
      // `exe_name` comes off the window (WS-1) rather than being re-derived from
      // the path here — it is the same base name, and a UWP window's is a
      // display name no path split could have produced.
      aria-label={`Switch to ${window.title}, ${window.exe_name}${
        window.minimized ? ", minimized" : ""
      }${window.restricted ? ", elevated" : ""}${
        window.on_current_desktop === false ? ", on another desktop" : ""
      }`}
      // `transition-colors` rather than Tailwind's blanket `transition`, which
      // would put a CSS easing on the transform framer is already animating.
      // `w-full` because the tile does not always live in a grid whose tracks
      // size it: in a fixed-width wrapper, without an own width the button
      // shrink-wraps its title row — every tile a different width.
      className={`flux-tile group relative flex w-full flex-col overflow-hidden rounded-xl border text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] ${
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
      <div data-flux-thumb="" className="relative flex aspect-video w-full shrink-0 items-center justify-center overflow-hidden bg-black/40">
        {/* The icon is never swapped out, only covered. Captures land one at a
            time across about a second, and replacing twenty icons with twenty
            images the instant each arrives is twenty separate flickers — the
            first thing anyone sees of this view. Keeping the icon underneath
            also means a capture that fails after all has nothing to fall back
            *to*: it is already there. */}
        <AppIcon name={window.title} icon={window.icon} size={48} />

        {/* A capture still queued, distinguished from one that settled with
            nothing. Only ever drawn over the icon, so it disappears the moment
            the shot lands rather than pulsing under it. */}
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
          // `object-contain`, not `cover`: a portrait or square window — a
          // calculator, a character map, anything on a rotated monitor — is
          // cropped by `cover` to a middle slice with its title bar and chrome
          // gone, which is exactly what identifies it. The box is already
          // `bg-black/40`, so the letterboxing reads as deliberate.
          //
          // Absolute rather than in flow so it lies over the icon and can fade
          // in. Opacity is the one thing reduced motion leaves alone, so this
          // cross-fade improves that path rather than being suppressed on it.
          <motion.img
            src={shot}
            alt=""
            draggable={false}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.16, ease: "easeOut" }}
            className="absolute inset-0 h-full w-full object-contain"
          />
        )}

        {/* The states a picture cannot show (SI-30, SI-34, WS-11/WS-12). An
            elevated window is listed and switched to like any other — the
            refusal, when it comes, is named by the red strip — and a window on
            another virtual desktop is a real window, not a UWP ghost, which is
            why it is here to be badged at all. */}
        <span className="absolute right-1.5 top-1.5 flex gap-1">
          {window.minimized && <Badge>Minimized</Badge>}
          {window.restricted && <Badge>Elevated</Badge>}
          {window.on_current_desktop === false && <Badge>Another desktop</Badge>}
        </span>
      </div>

      <div className="flex items-center gap-2 px-2.5 py-2">
        <AppIcon name={window.title} icon={window.icon} size={16} />
        {/* Inter, not the grotesk: this is the one screen in Flux that shows
            twenty arbitrary window titles at once at 12px, and it is the case
            the direction singles out as readability over flavour. */}
        <span data-lpart="item-title" className="flux-title min-w-0 flex-1 truncate text-xs text-[var(--text-secondary)]">
          {window.title}
        </span>
      </div>
    </motion.button>
  );
}

export const WindowTile = memo(Tile);

export default WindowTile;
