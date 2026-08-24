import { fuzzyScored, type Scored } from "./fuzzy";
import { rankByFrecency, type Usage, appKey } from "./frecency";
import {
  allCommands,
  expand,
  matchCommands,
  parseSlash,
  takesArguments,
  FLUX_SETTINGS,
  type CustomCommand,
} from "./customCommands";
import type { AppEntry, RecentFile } from "./commands";

/** One row of the search dropdown, whatever source it was built from. */
export interface Result {
  key: string;
  kind: "app" | "file" | "tool";
  name: string;
  /** Dim second line: a containing folder for apps and files, a category for
   *  tools. Never the full path — the row above it already names the file, so a
   *  full path is mostly a longer copy of it, and the truncation then hides the
   *  one part that tells two deep paths apart. */
  detail: string;
  /** Tooltip: the full path the `detail` line abbreviates. Tools have none. */
  title?: string;
  icon: string | null;
  /** Rows that are not apps and have no image draw this instead of a letter
   *  avatar: `folder` for a recent folder (still `kind: "file"` for ranking —
   *  see `KIND_ORDER`), `command` for a `/command` row. */
  glyph?: "folder" | "command";
  /** Set on apps only — the value stored in `config.pins`. */
  pinPath?: string;
  run: () => void | Promise<void>;
  /** Flux Settings swaps the view instead of launching, so the overlay stays. */
  keepOpen?: boolean;
  /** A status row, not an action: picking it must do nothing at all. */
  hint?: boolean;
}

/**
 * "D:\vids\gola\mini-ready\foo.m4v" → "D:\vids\gola\mini-ready".
 *
 * A path with no separator — a Store app's AUMID — is its own answer, and a file
 * sitting in a drive root keeps the trailing slash so it reads as "C:\" and not
 * as the drive letter on its own.
 */
export const dirname = (path: string) => {
  const cut = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  if (cut <= 0) return path;
  const dir = path.slice(0, cut);
  return dir.endsWith(":") ? `${dir}\\` : dir;
};

/** How many rows survive into the dropdown. One pool, so one cap: per-kind
 *  limits would re-impose the grouping the frecency merge exists to remove. */
export const LIMITS = { total: 8 };

/**
 * The web-search fallback row.
 *
 * ponytail: Google, hardcoded. A config field is the upgrade if it ever matters.
 *
 * The URL is percent-encoded, so `openPath` must not route it through `cmd` —
 * see `apps::needs_shell_open` on the Rust side, which is what makes a
 * multi-word query work at all.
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

/**
 * The stand-in for the web fallback while the Start Menu scan is still running.
 *
 * Without it the first few hundred milliseconds of every showing answer "chrome"
 * with "Search the web for chrome" — an empty index matches nothing, so the
 * fallback fires on a search that was never actually performed. This row says so
 * instead, and it is inert: there is nothing to run yet.
 */
export const indexingRow = (): Result => ({
  key: "indexing",
  kind: "tool",
  name: "Indexing apps…",
  detail: "Reading the Start Menu",
  icon: null,
  hint: true,
  run: () => {},
});

export interface BuildCommandResultsInput {
  query: string;
  /** The user's own commands. Built-ins are added here, not by the caller. */
  commands: CustomCommand[];
  usage: Usage;
  now: number;
  /** Injected so this stays pure: performing a command needs Tauri, and
   *  deciding which rows to show does not. */
  run: (command: CustomCommand, args: string) => Promise<void>;
}

/**
 * The rows a `/` query offers, or `null` when the query is not one.
 *
 * `null` and `[]` say different things and the caller depends on both: `null`
 * means "this is an ordinary search, rank it normally", while an empty array
 * means "this *is* a command query and nothing matched" — which must show an
 * empty list rather than falling back to searching apps for the word after the
 * slash.
 *
 * Slash mode is exclusive on purpose. A mode that also offered apps and files
 * would make `/` a hint rather than a switch, and the value of a command prefix
 * is that you know exactly what you are looking at before you finish typing.
 */
export function buildCommandResults({
  query,
  commands,
  usage,
  now,
  run,
}: BuildCommandResultsInput): Result[] | null {
  const parsed = parseSlash(query);
  if (!parsed) return null;

  const rows = matchCommands(parsed.name, allCommands(commands)).map<Scored<Result>>(
    (command) => {
      const wanted = takesArguments(command);
      const detail = wanted || !parsed.args
        ? (command.description ?? expand(command.target, parsed.args, { encode: false }))
        : // Typing arguments at a command with nowhere to put them would
          // otherwise look like it was working.
          "Takes no arguments";

      return {
        // Every match is equally good — `matchCommands` has already ordered
        // them — so frecency alone decides, which puts the command you actually
        // use at the top of a bare `/`.
        score: 0,
        item: {
          key: `cmd:${command.id}`,
          kind: "tool",
          name: wanted && parsed.args ? `/${command.name} ${parsed.args}` : `/${command.name}`,
          detail,
          icon: null,
          glyph: "command" as const,
          // Settings swaps the view; hiding would close the overlay it opens in.
          keepOpen: command.kind === "action" && command.target === FLUX_SETTINGS,
          run: () => run(command, parsed.args),
        },
      };
    },
  );

  return rankByFrecency(rows, (result) => result.key, usage, now).slice(0, LIMITS.total);
}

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
  /** True until the app index has come back. An index in flight is not an index
   *  that matched nothing, so the fallbacks below must not treat it as one. */
  indexing: boolean;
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
  indexing,
  now,
  launchApp,
  openPath,
}: BuildResultsInput): Result[] {
  if (!query.trim()) return [];

  const appRows = fuzzyScored(query, apps, (a) => a.name).map<Scored<Result>>((scored) => ({
    score: scored.score,
    item: {
      key: appKey(scored.item.path),
      kind: "app",
      name: scored.item.name,
      // A packaged app's target is just its AUMID again, so it says nothing.
      detail:
        scored.item.kind === "packaged" ? "Store app" : dirname(scored.item.target),
      title:
        scored.item.kind === "packaged"
          ? scored.item.name
          : `${scored.item.name}\n${scored.item.target}`,
      icon: scored.item.icon,
      pinPath: scored.item.path,
      run: () => launchApp(scored.item.path),
    },
  }));

  /** Kind is the only tiebreak outside the scorer, and deliberately the weakest
   *  signal in the stack.
   *
   *  The single-pool merge here replaced an apps-then-tools-then-files order
   *  that was an artifact of three sources being built separately. A hard tier
   *  would put that back. Applying kind only when score and boost are level
   *  gives apps-first without letting a barely-matching app beat a file the
   *  user plainly meant. */
  const KIND_ORDER: Record<Result["kind"], number> = { app: 0, tool: 1, file: 2 };

  const rank = (rows: Scored<Result>[]) =>
    rankByFrecency(
      rows,
      (result) => result.key,
      usage,
      now,
      (result) => KIND_ORDER[result.kind],
    ).slice(0, LIMITS.total);

  // Add-mode can only pin apps, so the other kinds would be dead rows. An empty
  // list mid-scan reads as "you own no apps by that name", which is a lie.
  if (addMode) {
    const pinnable = rank(appRows);
    if (pinnable.length === 0 && indexing) return [indexingRow()];
    return pinnable;
  }

  const toolRows = fuzzyScored(query, tools, (t) => t.name);

  const fileRows = fuzzyScored(query, recents, (f) => f.name).map<Scored<Result>>((scored) => ({
    score: scored.score,
    item: {
      key: `file:${scored.item.path}`,
      kind: "file",
      name: scored.item.name,
      detail: dirname(scored.item.path),
      title: `${scored.item.name}\n${scored.item.path}`,
      // The scan already cached the type icon; dropping it here was why every
      // file in the dropdown wore a letter avatar.
      icon: scored.item.icon,
      glyph: scored.item.kind === "folder" ? ("folder" as const) : undefined,
      run: () => openPath(scored.item.path),
    },
  }));

  const merged = rank([...appRows, ...toolRows, ...fileRows]);

  // Only when nothing else matched: a permanent row at the bottom of every
  // result list would be clutter, and this is a fallback, not a feature. And
  // only once the index has genuinely answered — offering the web while the
  // scan is still running sends people off to Google for an app they have.
  if (merged.length === 0) {
    return [indexing ? indexingRow() : webSearch(query, openPath)];
  }
  return merged;
}
