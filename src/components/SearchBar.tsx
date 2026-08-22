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
import { buildResults, type Result } from "../lib/buildResults";
import hide from "../lib/hide";
import { useMotion } from "../lib/MotionProvider";
import { useNotify } from "../lib/notify";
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

interface SearchBarProps {
  apps: AppEntry[];
  recents: RecentFile[];
  /** Launch history from `get_usage`; `{}` ranks by match score alone. */
  usage: Usage;
  /** True while the app index is still being read, so an empty result pool is
   *  "not yet" rather than "nothing" — see `buildResults`. */
  indexing: boolean;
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
  indexing,
  query,
  onQueryChange,
  addMode,
  onPin,
  onOpenSettings,
  inputRef,
}: SearchBarProps) {
  const { dropdown } = useMotion();
  const notify = useNotify();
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

  // The ranking itself lives in `buildResults`, where it can be tested without a
  // rendered component — three more sub-projects are about to add sources to it.
  const results = useMemo<Result[]>(
    () =>
      buildResults({
        query,
        apps,
        recents,
        tools,
        usage,
        addMode,
        indexing,
        now: Date.now(),
        launchApp,
        openPath,
      }),
    [query, apps, recents, tools, addMode, indexing, usage],
  );

  // A shrinking result list must not leave the highlight past the end, where
  // Enter would silently do nothing.
  useEffect(() => setActive(0), [query, addMode]);

  const pick = async (result: Result) => {
    // "Indexing apps…" is a status line that happens to be shaped like a row.
    // Falling through would clear the query the user is waiting on an answer to
    // and then hide the overlay on a `run` that does nothing.
    if (result.hint) return;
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
      // Staying open is not enough on its own, though — an overlay that sits
      // there is also what a click that never registered looks like — so the
      // failure is named. The result's own name, because "a file" and "an app"
      // fail for different reasons and the user knows which one they picked.
      console.error("flux: could not run search result", result.key, e);
      notify(`${result.name} could not be opened.`);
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
    //
    // No `title`: the placeholder below already says "Search apps, files and
    // tools…", so a "SEARCH" eyebrow above it was a duplicate — and a caps
    // heading over a panel is precisely what made the one thing the hotkey
    // exists to reach read as one of eight equal shelves.
    <Card padding="roomy" className="relative">
      {addMode && (
        <p
          style={{ fontSize: "var(--text-label)" }}
          className="mb-2 rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-3 py-1.5 text-[var(--text-secondary)]"
        >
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
        // The type-in target is the reason the hotkey was pressed, so it is the
        // largest thing in the resting overlay — at 14px it tied with a filename
        // and lost the top of the scale to the `+` on the Add tile.
        // `leading-none` because an 18px line box in a 56px field would
        // otherwise sit the caret low; the field grew with the type.
        style={{ fontSize: "var(--text-input)" }}
        className="h-14 w-full rounded-xl border border-white/10 bg-black/25 px-4 leading-none text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus-visible:border-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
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
                  // Both lines truncate, and for two files deep in the same tree
                  // the truncated part is the only part that tells them apart.
                  title={result.title ?? result.name}
                  // mousedown would blur the input before the click lands, and
                  // the bar losing focus mid-launch reads as the overlay
                  // glitching.
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => void pick(result)}
                  // The active row is the only answer to "what will Enter
                  // open", and `--accent-soft` alone is a 15% tint measuring
                  // 1.26:1 on the popover — under the slate accent it is
                  // grey on grey and effectively invisible. So the cue is a
                  // shape, not a hue: a 3px accent bar plus a white wash that
                  // reads at any accent luminance. The border is on every row,
                  // transparent when inactive, so the highlight does not shove
                  // the row 3px sideways.
                  className={`flex w-full items-center gap-3 border-l-[3px] px-3 py-2 text-left transition-colors ${
                    i === active
                      ? "border-l-[var(--accent)] bg-white/8"
                      : "border-l-transparent hover:bg-white/5"
                  }`}
                >
                  <AppIcon name={result.name} icon={result.icon} size={28} />
                  <span className="min-w-0 flex-1">
                    {/* An app or file name is a long title — arbitrary text,
                        truncating, and not ours — so it keeps Inter. */}
                    <span
                      style={{ fontSize: "var(--text-body)" }}
                      className="flux-title block truncate text-[var(--text-primary)]"
                    >
                      {result.name}
                    </span>
                    {/* The second line is a folder for most rows and a category
                        for the rest — "Tool", "Store app", a domain — so the
                        face follows the content rather than the row's kind: a
                        path is machine data, a category is a label. Kind is the
                        wrong axis for it, because a packaged app is `kind:
                        "app"` and its detail is the words "Store app". */}
                    <span
                      style={{ fontSize: "var(--text-label)" }}
                      className={`block truncate text-[var(--text-tertiary)] ${
                        /[\\/]/.test(result.detail) ? "font-mono" : ""
                      }`}
                    >
                      {result.detail}
                    </span>
                  </span>
                  {addMode && (
                    <span
                      style={{ fontSize: "var(--text-label)" }}
                      className="text-[var(--accent-text)]"
                    >
                      Pin
                    </span>
                  )}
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
