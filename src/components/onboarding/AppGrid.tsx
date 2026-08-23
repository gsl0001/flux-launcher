import { useMemo, useState, type KeyboardEvent } from "react";

import AppIcon from "../AppIcon";
import { toggleSelection } from "./selection";
import { fuzzy } from "../../lib/fuzzy";
import type { AppEntry } from "../../lib/commands";

/**
 * The wizard's app picker: type to narrow, click a tile to take it or drop it.
 *
 * Not Settings' `AppPicker`, which is a one-at-a-time row list that adds to a
 * list rendered somewhere else. Here the selection *is* the list — the user has
 * to see all of it, in the order it will be saved in, and be able to undo a
 * suggestion — so it is tiles, with the chosen ones held at the front. Selected
 * tiles stay on screen whatever the query says: a preselected app the user
 * never searched for could otherwise not be deselected.
 */

/**
 * Tiles on screen at a time — enough to browse, few enough to scan, and an
 * exact multiple of the six columns below.
 *
 * A *total*, not a limit on the unselected ones. Chosen apps are held at the
 * front of the same grid, so a fixed number of suggestions meant the grid grew
 * by one tile with every pick: harmless four times out of six, and then the
 * fifth pick wrapped a new row into existence and the whole wizard card jumped
 * under the pointer that was still clicking. Holding the total constant keeps
 * the card exactly three rows tall from the first pick to the ninth.
 */
const TILE_TOTAL = 18;

interface AppGridProps {
  apps: AppEntry[];
  /** Paths, in the order they were chosen, which is the order they are saved in. */
  selected: string[];
  onChange: (next: string[]) => void;
  /** Hard cap; past it the unselected tiles go inert rather than disappearing. */
  max: number;
  label: string;
  /** Reads as "3 of 9 pinned". */
  noun: string;
}

export function AppGrid({ apps, selected, onChange, max, label, noun }: AppGridProps) {
  const [query, setQuery] = useState("");
  const byPath = useMemo(() => new Map(apps.map((app) => [app.path, app])), [apps]);
  const chosen = useMemo(() => new Set(selected), [selected]);
  const full = selected.length >= max;

  // Anything chosen that is no longer in the index is dropped from the display
  // but kept in `selected`; the wizard only ever selects from this index, so
  // that is a defensive branch rather than a state a user can reach.
  const front = useMemo(
    () =>
      selected
        .map((path) => byPath.get(path))
        .filter((app): app is AppEntry => Boolean(app)),
    [selected, byPath],
  );

  // The suggestions make up whatever the chosen tiles left of the budget, so
  // the grid is the same size however many are picked.
  const results = useMemo(() => {
    const q = query.trim();
    const pool = q ? fuzzy(q, apps, (app) => app.name) : apps;
    return pool
      .filter((app) => !chosen.has(app.path))
      .slice(0, Math.max(0, TILE_TOTAL - front.length));
  }, [query, apps, chosen, front.length]);

  const toggle = (app: AppEntry) => {
    const next = toggleSelection(selected, app.path, max);
    // Identical list means the cap turned the click away; not reporting it
    // keeps a dead click from looking like a state change upstream.
    if (next !== selected) onChange(next);
  };

  return (
    <div>
      <div className="flex items-center gap-3">
        <input
          type="text"
          aria-label={label}
          autoComplete="off"
          spellCheck={false}
          placeholder="Search installed apps…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
            // Clear the box rather than letting Esc reach App and hide the
            // window out from under a search in progress.
            if (e.key === "Escape" && query) {
              e.stopPropagation();
              setQuery("");
            }
          }}
          className="h-9 flex-1 rounded-lg border border-white/10 bg-black/25 px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus-visible:border-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        />
        <span
          // Polite, not an alert: it changes on every click, and the button's
          // own label already says what the click did.
          role="status"
          // "3 of 9 pinned" is a count, so it takes the data face and holds its
          // width as the number climbs — the row beside it is a text field, and
          // a counter that reflows the input on every click is worse than one
          // that is a pixel wider.
          className={`shrink-0 font-mono text-xs tabular-nums ${
            full ? "text-[var(--accent-text)]" : "text-[var(--text-tertiary)]"
          }`}
        >
          {selected.length} of {max} {noun}
        </span>
      </div>

      {/* Secondary, not tertiary: an empty grid is the one moment the user is
          reading this area rather than clicking in it, so the only text on
          screen must not also be the quietest. */}
      {apps.length === 0 ? (
        <p className="mt-3 text-sm text-[var(--text-secondary)]">
          Still going through your Start menu…
        </p>
      ) : front.length + results.length === 0 ? (
        <p className="mt-3 text-sm text-[var(--text-secondary)]">No app matches that.</p>
      ) : (
        <ul className="mt-3 grid grid-cols-6 gap-2">
          {[...front, ...results].map((app) => {
            const on = chosen.has(app.path);
            const order = on ? selected.indexOf(app.path) + 1 : 0;
            return (
              <li key={app.path}>
                <button
                  type="button"
                  aria-pressed={on}
                  // `aria-disabled`, not `disabled`: a capped grid still has to
                  // be reachable by Tab, because the way out of the cap is to
                  // deselect one of the tiles beside it.
                  aria-disabled={!on && full}
                  aria-label={on ? `${app.name}, choice ${order} — remove` : `Choose ${app.name}`}
                  onClick={() => toggle(app)}
                  className={`relative flex w-full flex-col items-center gap-2 rounded-xl border px-1.5 py-3 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                    on
                      ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                      : full
                        ? "border-white/10 opacity-40"
                        : "border-white/10 bg-white/5 hover:border-white/25 hover:bg-white/10"
                  }`}
                >
                  {on && (
                    <span
                      aria-hidden="true"
                      className="absolute left-1 top-1 flex h-4 w-4 items-center justify-center rounded-full bg-[var(--accent)] font-mono text-[10px] font-semibold tabular-nums text-black"
                    >
                      {order}
                    </span>
                  )}
                  <AppIcon name={app.name} icon={app.icon} size={30} />
                  <span className="flux-title w-full truncate text-center text-[11px] text-[var(--text-secondary)]">
                    {app.name}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export default AppGrid;
