import { motion } from "framer-motion";

import AppIcon from "./AppIcon";
import { hoverLift, hoverTransition, tapPress } from "../lib/motion";
import type { ActiveApp } from "../lib/commands";

/** "C:\\Program Files\\…\\msedge.exe" → "msedge" */
export const exeName = (path: string) =>
  path.split(/[\\/]/).pop()?.replace(/\.exe$/i, "") || path;

interface WindowTileProps {
  window: ActiveApp;
  /** A data URL, or null while it is still being captured or if it never will be. */
  shot: string | null;
  selected: boolean;
  onFocus: () => void;
  onHover: () => void;
}

/**
 * One window in the grid.
 *
 * The icon is not a loading state. A minimized window is never captured, and
 * protected content comes back blank, so for some windows the icon is the final
 * answer — which is why there is no spinner anywhere in here.
 */
export function WindowTile({ window, shot, selected, onFocus, onHover }: WindowTileProps) {
  return (
    <motion.button
      type="button"
      data-flux-surface=""
      whileHover={hoverLift}
      whileTap={tapPress}
      transition={hoverTransition}
      onClick={onFocus}
      onMouseEnter={onHover}
      title={window.title}
      aria-label={`Switch to ${window.title}${window.minimized ? ", minimized" : ""}`}
      // `transition-colors` rather than Tailwind's blanket `transition`, which
      // would put a CSS easing on the transform framer is already animating.
      className={`group flex flex-col overflow-hidden rounded-xl border text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
        selected
          ? "border-[var(--accent)] ring-2 ring-[var(--accent)]"
          : "border-white/10 hover:border-white/25"
      }`}
    >
      <div className="relative flex aspect-video w-full items-center justify-center overflow-hidden bg-black/40">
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

export default WindowTile;
