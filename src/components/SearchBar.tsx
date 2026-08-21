import {
  useEffect,
  useMemo,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { AnimatePresence, motion } from "framer-motion";

import AppIcon from "./AppIcon";
import Card from "./Card";
import { fuzzyScored, type Scored } from "../lib/fuzzy";
import { rankByFrecency } from "../lib/frecency";
import hide from "../lib/hide";
import { dropdown } from "../lib/motion";
import { useRefresh } from "../lib/RefreshProvider";
import {
  openPath,
  recordLaunch,
  runAction,
  launchApp,
  type AppEntry,
  type RecentFile,
  type Usage,
} from "../lib/commands";

/** One row of the dropdown, whatever it was built from. */
interface Result {
  key: string;
  kind: "app" | "file" | "tool";
  name: string;
  /** Dim second line: a path for apps and files, a category for tools. */
  detail: string;
  icon: string | null;
  /** Set on apps only — the value stored in `config.pins`. */
  pinPath?: string;
  run: () => void | Promise<void>;
  /** Flux Settings swaps the view instead of launching, so the overlay stays. */
  keepOpen?: boolean;
}

/** How many rows survive into the dropdown. One pool, so one cap: per-kind
 *  limits would re-impose the grouping the frecency merge exists to remove. */
const LIMITS = { total: 8 };

/** ponytail: Google, hardcoded. A config field is the upgrade if it ever matters. */
const webSearch = (query: string): Result => ({
  key: "web",
  kind: "tool",
  name: `Search the web for "${query.trim()}"`,
  detail: "google.com",
  icon: null,
  run: () => openPath(`https://www.google.com/search?q=${encodeURIComponent(query.trim())}`),
});

interface SearchBarProps {
  apps: AppEntry[];
  recents: RecentFile[];
  /** Launch history from `get_usage`; `{}` ranks by match score alone. */
  usage: Usage;
  query: string;
  onQueryChange: (query: string) => void;
  /** While true, picking an app pins it instead of launching it. */
  addMode: boolean;
  onPin: (path: string) => void;
  onOpenSettings: () => void;
  /** Owned by Overlay so the "+ Add" pin tile can focus the bar. */
  inputRef: RefObject<HTMLInputElement | null>;
}

export function SearchBar({
  apps,
  recents,
  usage,
  query,
  onQueryChange,
  addMode,
  onPin,
  onOpenSettings,
  inputRef,
}: SearchBarProps) {
  const [active, setActive] = useState(0);
  const refreshKey = useRefresh();

  // The bar is the overlay's entry point, so every showing lands in it.
  useEffect(() => {
    inputRef.current?.focus();
  }, [refreshKey, inputRef]);

  const tools: Result[] = useMemo(
    () => [
      { label: "Terminal", run: () => runAction("terminal") },
      { label: "Calculator", run: () => runAction("calculator") },
      { label: "Settings", run: () => runAction("settings_app") },
      { label: "Snipping Tool", run: () => runAction("snipping") },
    ].map<Result>(({ label, run }) => ({
      key: `tool:${label}`,
      kind: "tool",
      name: label,
      detail: "Tool",
      icon: null,
      run,
    })).concat({
      key: "tool:flux-settings",
      kind: "tool",
      name: "Flux Settings",
      detail: "Flux",
      icon: null,
      run: onOpenSettings,
      keepOpen: true,
    }),
    [onOpenSettings],
  );

  const results = useMemo<Result[]>(() => {
    if (!query.trim()) return [];

    // One pool, ranked by match score plus a capped usage boost: the old
    // apps-then-tools-then-files order was an artifact of the three sources
    // being built separately, not a decision about what you meant.
    const appRows = fuzzyScored(query, apps, (a) => a.name).map<Scored<Result>>((scored) => ({
      score: scored.score,
      item: {
        key: `app:${scored.item.path}`,
        kind: "app",
        name: scored.item.name,
        // A packaged app's target is just its AUMID again, so it says nothing.
        detail: scored.item.kind === "packaged" ? "Store app" : scored.item.target,
        icon: scored.item.icon,
        pinPath: scored.item.path,
        run: () => launchApp(scored.item.path),
      },
    }));

    const rank = (rows: Scored<Result>[]) =>
      rankByFrecency(rows, (result) => result.key, usage, Date.now()).slice(0, LIMITS.total);

    // Add-mode can only pin apps, so the other kinds would be dead rows.
    if (addMode) return rank(appRows);

    const toolRows = fuzzyScored(query, tools, (t) => t.name);

    const fileRows = fuzzyScored(query, recents, (f) => f.name).map<Scored<Result>>((scored) => ({
      score: scored.score,
      item: {
        key: `file:${scored.item.path}`,
        kind: "file",
        name: scored.item.name,
        detail: scored.item.path,
        icon: null,
        run: () => openPath(scored.item.path),
      },
    }));

    const merged = rank([...appRows, ...toolRows, ...fileRows]);

    // Only when nothing else matched: a permanent row at the bottom of every
    // result list would be clutter, and this is a fallback, not a feature.
    if (merged.length === 0) return [webSearch(query)];
    return merged;
  }, [query, apps, recents, tools, addMode, usage]);

  // A shrinking result list must not leave the highlight past the end, where
  // Enter would silently do nothing.
  useEffect(() => setActive(0), [query, addMode]);

  const pick = async (result: Result) => {
    if (addMode) {
      // Pinning is not launching, so it must not colour the ranking.
      if (result.pinPath) onPin(result.pinPath);
      return;
    }
    onQueryChange("");
    try {
      await result.run();
    } catch (e) {
      // Staying open is the honest response: the overlay is the only place
      // this could ever be reported, and hiding would look like success.
      console.error("flux: could not run search result", result.key, e);
      return;
    }
    // Deliberately not awaited: a ranking hint is never worth delaying — or
    // failing — a launch that already succeeded.
    void recordLaunch(result.key).catch((e) =>
      console.error("flux: could not record launch", result.key, e),
    );
    if (!result.keepOpen) hide();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (results.length === 0) return;
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((i) => (i + step + results.length) % results.length);
      return;
    }
    if (e.key === "Enter") {
      const result = results[active];
      if (!result) return;
      e.preventDefault();
      void pick(result);
      return;
    }
    if (e.key === "Escape" && query) {
      // Add-mode Esc never reaches here: Overlay swallows it in the capture
      // phase, so cancelling works even when focus has left the bar. What is
      // left is the plain case — clear the text. Only an already-empty bar
      // falls through to App's window listener, which hides the overlay.
      e.stopPropagation();
      onQueryChange("");
    }
  };

  const open = results.length > 0;

  return (
    // `relative` anchors the dropdown to the card. What lifts the whole thing
    // above the Pinned and Recent cards is the section wrapper in Overlay: every
    // Card is its own stacking context (backdrop-filter does that), so a z-index
    // on the dropdown alone could never climb out of this one.
    <Card title="Search" className="relative">
      {addMode && (
        <p className="mb-2 rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-3 py-1.5 text-xs text-white/80">
          Pick an app to pin it — press Esc to cancel.
        </p>
      )}
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-label={addMode ? "Search for an app to pin" : "Search apps, files and tools"}
        aria-expanded={open}
        aria-autocomplete="list"
        aria-controls="flux-search-results"
        aria-activedescendant={open ? `flux-result-${active}` : undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder={addMode ? "Search for an app to pin…" : "Search apps, files and tools…"}
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
        onKeyDown={onKeyDown}
        className="h-12 w-full rounded-xl border border-white/10 bg-black/25 px-4 text-sm text-white placeholder:text-white/30 focus-visible:border-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
      />

      {/* Fast and small: the dropdown appears and disappears as fast as the user
          types, so anything longer than a blink would lag behind the query it is
          answering. It exits rather than snapping out so a cleared box does not
          look like the results were yanked away. */}
      <AnimatePresence>
        {open && (
          <motion.ul
            initial={dropdown.initial}
            animate={dropdown.animate}
            exit={dropdown.exit}
            transition={dropdown.transition}
            id="flux-search-results"
            role="listbox"
            aria-label="Search results"
            // Opaque: this is a layer over the Pinned card, and at 95% the
            // card, the dim and the wallpaper all read through the result
            // names. `--popover` is the shared surface for anything that
            // floats above a panel.
            className="absolute left-4 right-4 top-full z-20 mt-1 overflow-hidden rounded-xl border border-white/10 bg-[var(--popover)] shadow-2xl"
          >
            {results.map((result, i) => (
              <li
                key={result.key}
                id={`flux-result-${i}`}
                role="option"
                aria-selected={i === active}
              >
                <button
                  type="button"
                  tabIndex={-1}
                  // mousedown would blur the input before the click lands, and
                  // the bar losing focus mid-launch reads as the overlay
                  // glitching.
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => void pick(result)}
                  className={`flex w-full items-center gap-3 px-3 py-2 text-left transition-colors ${
                    i === active ? "bg-[var(--accent-soft)]" : "hover:bg-white/5"
                  }`}
                >
                  <AppIcon name={result.name} icon={result.icon} size={28} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-white/90">{result.name}</span>
                    <span className="block truncate text-xs text-white/35">{result.detail}</span>
                  </span>
                  {addMode && <span className="text-xs text-[var(--accent)]">Pin</span>}
                </button>
              </li>
            ))}
          </motion.ul>
        )}
      </AnimatePresence>
    </Card>
  );
}

export default SearchBar;
