import { fuzzyScored, type Scored } from "./fuzzy";
import { rankByFrecency, type Usage } from "./frecency";
import type { AppEntry, RecentFile } from "./commands";

/** One row of the search dropdown, whatever source it was built from. */
export interface Result {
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
export const LIMITS = { total: 8 };

/**
 * The web-search fallback row.
 *
 * ponytail: Google, hardcoded. A config field is the upgrade if it ever matters.
 *
 * The URL is percent-encoded, so `openPath` must not route it through `cmd` —
 * see `apps::needs_explorer` on the Rust side, which is what makes a multi-word
 * query work at all.
 */
export const webSearch = (
  query: string,
  openPath: (path: string) => void | Promise<void>,
): Result => ({
  key: "web",
  kind: "tool",
  name: `Search the web for "${query.trim()}"`,
  detail: "google.com",
  icon: null,
  run: () => openPath(`https://www.google.com/search?q=${encodeURIComponent(query.trim())}`),
});

export interface BuildResultsInput {
  query: string;
  apps: AppEntry[];
  recents: RecentFile[];
  /** Already-built rows, because a tool's `run` is a closure the component owns. */
  tools: Result[];
  /** Launch history from `get_usage`; `{}` ranks by match score alone. */
  usage: Usage;
  /** While true, only apps are offered — the only thing that can be pinned. */
  addMode: boolean;
  now: number;
  /** Injected so this stays pure and testable without a Tauri bridge. */
  launchApp: (path: string) => void | Promise<void>;
  openPath: (path: string) => void | Promise<void>;
}

/**
 * Turns the query and the three sources into the ranked rows the dropdown shows.
 *
 * One pool, ranked by match score plus a capped usage boost: the old
 * apps-then-tools-then-files order was an artifact of the three sources being
 * built separately, not a decision about what you meant. Adding a fourth source
 * means adding its `Scored<Result>[]` to the merge and nothing else.
 */
export function buildResults({
  query,
  apps,
  recents,
  tools,
  usage,
  addMode,
  now,
  launchApp,
  openPath,
}: BuildResultsInput): Result[] {
  if (!query.trim()) return [];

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
    rankByFrecency(rows, (result) => result.key, usage, now).slice(0, LIMITS.total);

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
  if (merged.length === 0) return [webSearch(query, openPath)];
  return merged;
}
