import {
  useEffect,
  useMemo,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";

import AppIcon from "./AppIcon";
import Card from "./Card";
import { fuzzy } from "../lib/fuzzy";
import hide from "../lib/hide";
import { useRefresh } from "../lib/RefreshProvider";
import { openPath, runAction, launchApp, type AppEntry, type RecentFile } from "../lib/commands";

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

/** How many of each kind survive into the dropdown, and the overall cap. */
const LIMITS = { app: 6, tool: 3, file: 4, total: 8 };

interface SearchBarProps {
  apps: AppEntry[];
  recents: RecentFile[];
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

    const appRows = fuzzy(query, apps, (a) => a.name)
      .slice(0, LIMITS.app)
      .map<Result>((app) => ({
        key: `app:${app.path}`,
        kind: "app",
        name: app.name,
        detail: app.target,
        icon: app.icon,
        pinPath: app.path,
        run: () => launchApp(app.path),
      }));

    // Add-mode can only pin apps, so the other kinds would be dead rows.
    if (addMode) return appRows.slice(0, LIMITS.total);

    const toolRows = fuzzy(query, tools, (t) => t.name).slice(0, LIMITS.tool);
    const fileRows = fuzzy(query, recents, (f) => f.name)
      .slice(0, LIMITS.file)
      .map<Result>((file) => ({
        key: `file:${file.path}`,
        kind: "file",
        name: file.name,
        detail: file.path,
        icon: null,
        run: () => openPath(file.path),
      }));

    return [...appRows, ...toolRows, ...fileRows].slice(0, LIMITS.total);
  }, [query, apps, recents, tools, addMode]);

  // A shrinking result list must not leave the highlight past the end, where
  // Enter would silently do nothing.
  useEffect(() => setActive(0), [query, addMode]);

  const pick = async (result: Result) => {
    if (addMode) {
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
    // Every Card is its own stacking context (backdrop-filter does that), so
    // without a z-index here the Pinned and Recent cards below would paint over
    // the dropdown no matter what z-index the dropdown itself carries.
    <Card title="Search" className="relative z-30">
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

      {open && (
        <ul
          id="flux-search-results"
          role="listbox"
          aria-label="Search results"
          className="absolute left-4 right-4 top-full z-20 mt-1 overflow-hidden rounded-xl border border-white/10 bg-[#0d0d10]/95 shadow-2xl backdrop-blur-xl"
        >
          {results.map((result, i) => (
            <li key={result.key} id={`flux-result-${i}`} role="option" aria-selected={i === active}>
              <button
                type="button"
                tabIndex={-1}
                // mousedown would blur the input before the click lands, and the
                // bar losing focus mid-launch reads as the overlay glitching.
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(i)}
                onClick={() => void pick(result)}
                className={`flex w-full items-center gap-3 px-3 py-2 text-left transition ${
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
        </ul>
      )}
    </Card>
  );
}

export default SearchBar;
