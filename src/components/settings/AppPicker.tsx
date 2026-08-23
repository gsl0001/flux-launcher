import { useMemo, useState, type KeyboardEvent } from "react";

import AppIcon from "../AppIcon";
import { fuzzy } from "../../lib/fuzzy";
import type { AppEntry } from "../../lib/commands";

/**
 * The add-an-app box, shared by the pins editor and every workspace editor:
 * type, and the matching apps from the index appear underneath.
 *
 * Apps already in the list it is adding to stay visible but marked, rather than
 * being filtered out — an app vanishing from the results is indistinguishable
 * from it not being installed, and "Added" answers the question the user is
 * actually asking.
 */

/** Rows shown at once. Enough to recognise the right one, short enough to scan. */
const LIMIT = 6;

interface AppPickerProps {
  apps: AppEntry[];
  /** Paths already in the target list; those rows are marked and inert. */
  chosen: string[];
  onAdd: (path: string) => void;
  label: string;
  placeholder?: string;
  /**
   * Set when the target list is at its limit: the box is replaced by this note
   * rather than left to accept an entry the caller would have to refuse.
   */
  full?: string;
}

export function AppPicker({
  apps,
  chosen,
  onAdd,
  label,
  placeholder = "Search installed apps…",
  full,
}: AppPickerProps) {
  const [query, setQuery] = useState("");

  const already = useMemo(() => new Set(chosen), [chosen]);

  const results = useMemo(
    () => (query.trim() ? fuzzy(query, apps, (app) => app.name).slice(0, LIMIT) : []),
    [query, apps],
  );

  const add = (app: AppEntry) => {
    if (already.has(app.path)) return;
    onAdd(app.path);
    setQuery("");
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      // The top match is what the list is highlighting, so Enter takes it.
      const first = results.find((app) => !already.has(app.path));
      if (!first) return;
      e.preventDefault();
      add(first);
      return;
    }
    if (e.key === "Escape" && query) {
      // Clear the box rather than walking out of Settings, the way the
      // overlay's search bar treats a non-empty query.
      e.stopPropagation();
      setQuery("");
    }
  };

  if (full) {
    return <p className="text-xs text-[var(--text-secondary)]">{full}</p>;
  }

  return (
    <div>
      <input
        type="text"
        aria-label={label}
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={onKeyDown}
        className="h-9 w-full rounded-lg border border-white/10 bg-black/25 px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus-visible:border-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
      />

      {query.trim() && (
        <ul className="mt-2 overflow-hidden rounded-lg border border-white/10 bg-black/25">
          {results.length === 0 && (
            <li className="px-3 py-2 text-xs text-[var(--text-secondary)]">No app matches that.</li>
          )}
          {results.map((app) => {
            const added = already.has(app.path);
            return (
              <li key={app.path}>
                <button
                  type="button"
                  aria-disabled={added}
                  aria-label={added ? `${app.name} is already added` : `Add ${app.name}`}
                  onClick={() => add(app)}
                  className={`flex w-full items-center gap-3 px-3 py-2 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)] ${
                    added ? "opacity-40" : "hover:bg-white/5"
                  }`}
                >
                  <AppIcon name={app.name} icon={app.icon} size={22} />
                  <span className="flux-title min-w-0 flex-1 truncate text-sm text-[var(--text-primary)]">
                    {app.name}
                  </span>
                  <span className="shrink-0 text-xs text-[var(--text-tertiary)]">
                    {added ? "Added" : "Add"}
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

export default AppPicker;
