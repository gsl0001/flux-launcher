import { useEffect, useId, useRef } from "react";
import { motion } from "framer-motion";

import { useMotion } from "../lib/MotionProvider";
import { formatHotkey } from "../lib/hotkey";
import type { Result } from "../lib/buildResults";

/**
 * KB-6's actions menu: what `Tab` opens on the highlighted result row.
 *
 * The verbs are exactly KB-8's three columns for that row's kind — `Enter`,
 * `Shift+Enter`, `Ctrl+Enter` — read off the row itself rather than re-derived
 * from its kind here. `Result.alternates` is a named shape precisely because
 * KB-8's matrix has holes: a `setting` row has no `Shift+Enter` verb and an
 * `action` row has neither, so a menu built from a positional list would offer
 * an entry that does nothing.
 *
 * It exists to make the alternates *discoverable*. Every one of them already
 * has a key, and the menu shows that key beside the verb, so a user who opens
 * it once learns the chord and never needs it again — which is the only honest
 * reason for a launcher to have a menu at all.
 *
 * Keyboard contract, per KB-10's first layer: `Esc` closes the menu and nothing
 * else; `↑`/`↓` move within it; `Enter` runs the highlighted verb. Focus moves
 * into the menu on open and returns to the search field on close, because a
 * menu the search field still owns the keyboard for is a menu arrow keys would
 * scroll the results behind.
 */

export interface RowAction {
  /** The verb, in the words KB-8 uses for it. */
  label: string;
  /** The chord that reaches it without the menu, or null for the primary. */
  chord: string | null;
  run: () => void | Promise<void>;
}

/**
 * The verbs for one row, in KB-8's column order.
 *
 * Pure, and exported, because "which verbs does this kind offer" is the whole
 * of KB-6 and it is worth a test that does not need a DOM. A hint row (SI-75's
 * status lines) offers nothing: picking it does nothing, so a menu over it
 * would be a menu of one entry that lies.
 */
export function actionsFor(row: Result | undefined): RowAction[] {
  if (!row || row.hint) return [];
  const actions: RowAction[] = [{ label: primaryLabel(row), chord: null, run: row.run }];
  if (row.alternates?.shift) {
    actions.push({
      label: row.alternates.shift.label,
      chord: "Shift+Enter",
      run: row.alternates.shift.run,
    });
  }
  if (row.alternates?.ctrl) {
    actions.push({
      label: row.alternates.ctrl.label,
      chord: "Ctrl+Enter",
      run: row.alternates.ctrl.run,
    });
  }
  return actions;
}

/**
 * What `Enter` is called for each kind (KB-8's first column).
 *
 * A verb rather than the row's name: the row's name is already on screen an
 * inch above the menu, and "Chrome" as a menu entry says nothing about what
 * pressing it will do.
 */
function primaryLabel(row: Result): string {
  switch (row.kind) {
    case "window":
      return "Switch to this window";
    case "app":
      return "Launch";
    case "setting":
      return "Open this settings page";
    case "file":
      return "Open";
    case "clip":
      return "Paste";
    case "snippet":
      return "Insert";
    case "action":
    case "tool":
      return "Run";
    default:
      return "Open";
  }
}

export function RowActions({
  actions,
  active,
  onActive,
  onRun,
  onClose,
  subject,
}: {
  actions: RowAction[];
  active: number;
  onActive: (index: number) => void;
  onRun: (action: RowAction) => void;
  onClose: () => void;
  /**
   * The row this menu belongs to, folded into its own name.
   *
   * A string rather than an `aria-labelledby` pointing at the row: the row's
   * label is its whole AX-7 name, kind and detail and all, and pointing at it
   * would *replace* "Actions" with that sentence rather than adding to it —
   * leaving a menu whose name says nothing about it being a menu.
   */
  subject?: string;
}) {
  const { dropdown } = useMotion();
  const root = useRef<HTMLDivElement>(null);
  // Stable across renders and unique per mounted menu, so two menus in one
  // document cannot both point at `item-0`.
  const menuId = useId();

  // Focus moves in on open. Without it the search input keeps the keyboard and
  // the arrow keys below would be fighting the result list for every press.
  useEffect(() => {
    root.current?.focus();
  }, []);

  return (
    <motion.div
      ref={root}
      tabIndex={-1}
      role="menu"
      aria-label={subject ? `Actions for ${subject}` : "Actions"}
      // AX-3/KB-6: focus stays on the menu container, so the active entry has
      // to be named rather than merely styled. `aria-current` was that attempt
      // and announces nothing here — a screen reader reads the item the menu
      // points at, and it can only point by id.
      aria-activedescendant={actions[active] ? `${menuId}-item-${active}` : undefined}
      data-flux-surface=""
      initial={dropdown.initial}
      animate={dropdown.animate}
      exit={dropdown.exit}
      transition={dropdown.transition}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          // KB-10's innermost layer: this closes, and the overlay stays.
          e.preventDefault();
          e.stopPropagation();
          onClose();
          return;
        }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          e.stopPropagation();
          const step = e.key === "ArrowDown" ? 1 : -1;
          onActive((active + step + actions.length) % actions.length);
          return;
        }
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          e.stopPropagation();
          const chosen = actions[active];
          if (chosen) onRun(chosen);
          return;
        }
        if (e.key === "Tab") {
          // A second Tab closes rather than walking out of the menu into the
          // overlay behind it — AX-2's containment, at menu scale.
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) onClose();
      }}
      className="absolute right-4 top-full z-30 mt-1 w-60 overflow-hidden rounded-xl border border-white/10 bg-[var(--popover)] p-1 shadow-2xl focus-visible:outline-none"
    >
      {actions.map((action, i) => (
        <button
          key={action.label}
          id={`${menuId}-item-${i}`}
          type="button"
          role="menuitem"
          tabIndex={-1}
          // AX-9: focus stays on the menu container, which is what
          // `aria-activedescendant` is for, so the entries are deliberately out
          // of the tab order. Enter on the active one runs it.
          data-flux-key-equivalent="Enter"
          onMouseEnter={() => onActive(i)}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onRun(action)}
          className={`flex min-h-[2rem] w-full items-center justify-between gap-3 rounded-lg px-3 py-1.5 text-left text-sm transition ${
            i === active
              ? "bg-white/10 text-[var(--text-primary)]"
              : "text-[var(--text-secondary)] hover:bg-white/5"
          }`}
        >
          <span className="min-w-0 truncate">{action.label}</span>
          {action.chord && (
            <kbd
              aria-hidden="true"
              data-lpart="kbd"
              className="shrink-0 rounded border border-white/10 bg-black/25 px-1.5 font-mono text-xs text-[var(--text-tertiary)]"
            >
              {formatHotkey(action.chord)}
            </kbd>
          )}
        </button>
      ))}
    </motion.div>
  );
}

export default RowActions;
