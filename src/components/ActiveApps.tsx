import { motion } from "framer-motion";

import AppIcon from "./AppIcon";
import Card from "./Card";
import hide from "../lib/hide";
import { useMotion } from "../lib/MotionProvider";
import { useNotify } from "../lib/notify";
import { switchToWindow, type WindowInfo } from "../lib/commands";
import { switchMessage } from "../lib/sources/windows";

interface ActiveAppsProps {
  apps: WindowInfo[];
  /** Re-reads the list; used when a handle turns out to be stale. */
  onRefresh: () => void;
  /** Puts the caret in the search bar, so "Search apps ›" starts a search. */
  onFocusSearch: () => void;
}

/**
 * The windows that are open right now, as a strip you can switch to.
 *
 * The list arrives as a prop from Overlay, which subscribes to the window
 * store's `flux:windows-changed` (WS-21) — WorkspaceBar reads the same list, and
 * one subscription for both is the point of the store. The 1 Hz poll that used
 * to feed this walked every top-level window on a clock whether or not anything
 * had changed and was up to a second stale; the strip now follows a window as it
 * is dragged, because the store emits on the event and not on a timer.
 *
 * No DWM thumbnails: an icon and a title identify a window well enough to click,
 * and live previews would mean a second render target per window for a strip
 * this size.
 */
export function ActiveApps({ apps, onRefresh, onFocusSearch }: ActiveAppsProps) {
  const { hoverLift, hoverTransition, tapPress, tapTransition } = useMotion();
  const notify = useNotify();

  const focus = async (app: WindowInfo) => {
    try {
      // WS-5: the verified chain, and WS-13's re-resolution by identity — a
      // window that was closed and reopened between the last refresh and this
      // click is the same window as far as the user is concerned.
      const outcome = await switchToWindow(app.hwnd, app.identity_key);
      // WS-8: a switch that did not change the desktop is a failure, not a
      // degraded success, and it is named rather than left as a card that did
      // nothing when clicked.
      const message = switchMessage(app.title, outcome);
      if (message) {
        notify(message);
        return;
      }
    } catch (e) {
      // WindowGone, with no window of the same identity to fall back on. Hiding
      // would dismiss Flux for nothing, so the strip is refreshed instead and
      // the dead card disappears under the cursor — which on its own looks like
      // the card was never there, so the reason is said out loud too.
      console.error("flux: could not focus window", app.title, e);
      notify(`${app.title} could not be brought to the front — that window has closed.`);
      onRefresh();
      return;
    }
    // WS-7: the overlay hides *after* the switch verified, never before. Flux's
    // ownership of the foreground is what makes step 4 of the chain work.
    hide();
  };

  return (
    <Card
      title="Active Apps"
      tone="quiet"
      action={
        apps.length > 0 && (
          <span
            style={{ fontSize: "var(--text-label)" }}
            className="font-mono tabular-nums text-[var(--text-tertiary)]"
          >
            {apps.length}
          </span>
        )
      }
    >
      {/* The strip is the one place in the overlay that scrolls sideways, and
          Chromium's default scrollbar landed on the glass as a bright white
          slab — louder than the window titles above it. `flux-scroll` is the
          thin translucent recipe; `pb-1` keeps it clear of the cards.
          Hidden outright was the other option, but the strip runs off the edge
          with a dozen windows open and the bar is the only thing that says so.

          `pt-1` is headroom for the hover lift: `overflow-x: auto` forces
          `overflow-y` to compute to `auto` as well, so a card rising 2px out of
          the top of a flush box would raise a vertical scrollbar on hover. */}
      <div className="flux-scroll flex items-center gap-2 overflow-x-auto pb-1 pt-1">
        {apps.map((app) => (
          <motion.button
            key={app.hwnd}
            whileHover={hoverLift}
            // Presses keep their own fixed timing rather than the hover spring.
            whileTap={{ ...tapPress, transition: tapTransition }}
            transition={hoverTransition}
            type="button"
            title={app.title}
            aria-label={`Switch to ${app.title}`}
            onClick={() => void focus(app)}
            className="flex h-10 min-w-0 max-w-[11rem] shrink-0 items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3 text-left transition-colors hover:border-white/20 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
          >
            <AppIcon name={app.title} icon={app.icon} size={20} />
            {/* A window title is whatever the app decided to put in its title
                bar — a sentence, a path, a document name — and it truncates in
                an 11rem chip. Inter, where readability outranks flavour. */}
            <span
              style={{ fontSize: "var(--text-label)" }}
              data-lpart="item-title" className="flux-title truncate text-[var(--text-secondary)]"
            >
              {app.title}
            </span>
          </motion.button>
        ))}

        {apps.length === 0 && (
          // Secondary: with no windows open this line is the card's only
          // content, so it is a statement rather than ambient chrome.
          <span
            style={{ fontSize: "var(--text-label)" }}
            className="text-[var(--text-secondary)]"
          >
            No open windows.
          </span>
        )}

        {/* "+ Add app" promised a tile would appear here; what it actually does
            is move the caret to the search bar on the other side of the screen.
            It is named for that now, and the chevron marks it as the same class
            of control as "Manage in Settings ›" — one that sends you elsewhere —
            leaving the dashed plus to the pin grid, which does create in place. */}
        <button
          type="button"
          aria-label="Search for an app to open"
          title="Search for an app"
          onClick={onFocusSearch}
          style={{ fontSize: "var(--text-label)" }}
          className="flex h-10 shrink-0 items-center gap-1 rounded-xl border border-white/10 px-3 text-[var(--text-tertiary)] transition hover:border-white/25 hover:text-[var(--text-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
        >
          Search apps
          <span aria-hidden="true">›</span>
        </button>
      </div>
    </Card>
  );
}

export default ActiveApps;
