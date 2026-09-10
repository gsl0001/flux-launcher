import { motion } from "framer-motion";

import Card from "./Card";
import hide from "../lib/hide";
import { useMotion } from "../lib/MotionProvider";
import { useNotify } from "../lib/notify";
import { runAction, type ActionId } from "../lib/commands";

/**
 * The six Windows utilities the mockup's right panel offers.
 *
 * Every tile but Settings launches something and then dismisses Flux: the point
 * of the launcher is to get out of the way. Settings is the exception because
 * it swaps the view inside this same window.
 */

interface Tool {
  key: string;
  label: string;
  /** `null` for the tile that opens the in-app Settings view. */
  action: ActionId | null;
  /** Inline stroke path, matching the icon rail's glyph style. */
  d: string;
}

const TOOLS: Tool[] = [
  { key: "terminal", label: "Terminal", action: "terminal", d: "M4 5h16v14H4zM7.5 9.5 10 12l-2.5 2.5M12.5 15H16" },
  { key: "snipping", label: "Snipping", action: "snipping", d: "M6 4v11a3 3 0 1 0 3 3M18 4v11a3 3 0 1 1-3 3M8 12h8" },
  { key: "calculator", label: "Calculator", action: "calculator", d: "M6 3h12v18H6zM9 7h6M9 12h.01M12 12h.01M15 12h.01M9 16h.01M12 16h.01M15 16h.01" },
  // `action: null` — a view swap, like Settings below it (CL-21).
  { key: "clipboard", label: "Clipboard", action: null, d: "M9 4h6v3H9zM7 5H6a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-1M9 12h6M9 16h4" },
  { key: "screen_record", label: "Record", action: "screen_record", d: "M3 7a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM14 10.5 21 7v10l-7-3.5z" },
  { key: "settings_app", label: "Settings", action: null, d: "M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Zm0-6 1.4 2.3 2.7-.4.5 2.7 2.3 1.4-1.4 2.5 1.4 2.5-2.3 1.4-.5 2.7-2.7-.4L12 20.5l-1.4-2.3-2.7.4-.5-2.7L5.1 14.5 6.5 12 5.1 9.5l2.3-1.4.5-2.7 2.7.4L12 3.5Z" },
];

/**
 * CL-21: the Clipboard tile opens *Flux's* clipboard view.
 *
 * It used to hide the overlay, wait 150 ms and send Win+V — a fixed guess at
 * how long Windows takes to hand focus back, unverified, and a shortcut to
 * someone else's 25-item ceiling besides. `CLIPBOARD_FOCUS_HANDOVER_MS` is gone
 * from here and from `QuickActions`; FR-2 replaced the guess with section 03's
 * verified chain, and this tile no longer needs even that, because a view swap
 * takes no foreground at all.
 *
 * `Action::WinChord(VK_V)` stays in `actions.rs` for a user who wants Win+V as
 * a `/command` — it is only this tile that stopped pointing at it.
 */
export function ToolsGrid({
  onOpenSettings,
  onOpenClipboard,
}: {
  onOpenSettings: () => void;
  onOpenClipboard: () => void;
}) {
  const { hoverLift, hoverTransition, tapPress, tapTransition } = useMotion();
  const notify = useNotify();

  const run = async (id: ActionId, label: string) => {
    try {
      await runAction(id);
    } catch (e) {
      // Staying open on a failed launch: hiding would look like it worked.
      // And an overlay that just sits there is what a dead tile looks like, so
      // the tile that failed names itself.
      console.error("flux: tool failed", id, e);
      notify(`${label} could not be opened.`);
      return;
    }
    hide();
  };

  return (
    <Card title="Tools" tone="quiet" className="shrink-0">
      <div className="grid grid-cols-3 gap-2">
        {TOOLS.map((tool) => (
          // The lift used to be a CSS `hover:-translate-y-0.5`; it moved to
          // framer so every tile in the overlay lifts by the same amount over
          // the same curve, and so the OS reduced-motion setting reaches it.
          // `transition-colors` because Tailwind's blanket `transition` covers
          // `transform` too, which would ease the lift a second time.
          <motion.button
            key={tool.key}
            whileHover={hoverLift}
            // A press is feedback about the user's own action, so it runs on
            // its own fixed 60ms rather than on the hover spring.
            whileTap={{ ...tapPress, transition: tapTransition }}
            transition={hoverTransition}
            type="button"
            // The two view-swapping tiles name the view they open. Both used to
            // read "Open Flux settings", because both carry `action: null` —
            // so a screen-reader user pressing Clipboard was told they were
            // opening Settings (CL-21).
            aria-label={
              tool.action
                ? `Open ${tool.label}`
                : tool.key === "clipboard"
                  ? "Open Flux clipboard history"
                  : "Open Flux settings"
            }
            // The label truncates in a three-column grid — "Calculator" already
            // sits close to the edge at label size.
            title={tool.label}
            onClick={() =>
              tool.action
                ? void run(tool.action, tool.label)
                : tool.key === "clipboard"
                  ? onOpenClipboard()
                  : onOpenSettings()
            }
            // Not aspect-square: in a 300px column that made each tile a 90px
            // block of mostly empty glass, and the column's height budget is
            // the scarce thing on this screen.
            className="flex w-full flex-col items-center justify-center gap-1 rounded-lg border border-white/10 bg-white/5 py-2 text-[var(--text-secondary)] transition-colors hover:border-white/20 hover:bg-white/10 hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="h-5 w-5"
            >
              <path d={tool.d} />
            </svg>
            <span
              style={{ fontSize: "var(--text-label)" }}
              className="w-full truncate px-1 text-center"
            >
              {tool.label}
            </span>
          </motion.button>
        ))}
      </div>
    </Card>
  );
}

export default ToolsGrid;
