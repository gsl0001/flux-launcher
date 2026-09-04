import { score as matchScore, wordAnchoredMatcher } from "./fuzzy";
import { boost, type Usage } from "./frecency";
import {
  KIND_TIEBREAK,
  MAX_PER_KIND,
  WEB_KEY,
  kindPrior,
  type ResultKind,
  type RowGlyph,
} from "./kinds";
import { allCommands, matchCommands, parseSlash, type CustomCommand } from "./customCommands";
import { commandSource } from "./sources/customCommands";
import type { Alternates, AnySource, ResultRowSpec } from "./sources/types";

export { dirname } from "./paths";

/** One row of the search dropdown, whatever source it was built from. */
export interface Result {
  key: string;
  kind: ResultKind;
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
   *  avatar: `folder` for a recent folder, `command` for a `/command` row, or a
   *  `setting` row's category glyph (SI-11). */
  glyph?: RowGlyph;
  /** Set on apps only — the value stored in `config.pins`. */
  pinPath?: string;
  run: () => void | Promise<void>;
  /** The alternate verbs, named by the modifier that reaches them (KB-8): the
   *  matrix has "—" cells, so a named shape lets a kind leave one out rather
   *  than pad a list. T11 owns the full key model; this is the data it binds. */
  alternates?: Alternates;
  /** Flux Settings swaps the view instead of launching, so the overlay stays. */
  keepOpen?: boolean;
  /** A status row, not an action: picking it must do nothing at all. */
  hint?: boolean;
  /** SI-75: the thing this row points at is gone. Dimmed, kept in place, and
   *  reported rather than launched — removing it would shift every row below it
   *  under a cursor already sitting on one of them. */
  stale?: boolean;
  /** SI-70: an exact-name match that collapsed the list; how many candidates
   *  the query actually had, for the `1 of 14 — press → for all` footer. */
  collapsedOf?: number;
}

/** How many rows survive into the dropdown (SI-69, PS-6). */
export const LIMITS = { total: 8 };

/**
 * How many candidates a single source may contribute to the ranker (SI-69).
 *
 * Not the display cap: ranking needs material to work with and the quota needs
 * something to drop, so the pool is deep and the list is short.
 */
export const POOL_CANDIDATES = 50;

/** Turns what a source said about an item into the row the dropdown renders. */
export function rowFromSpec(spec: ResultRowSpec): Result {
  return {
    key: spec.key,
    kind: spec.kind,
    name: spec.title,
    detail: spec.subtitle ?? "",
    title: spec.meta?.tooltip,
    icon: spec.icon ?? null,
    glyph: spec.meta?.glyph,
    pinPath: spec.meta?.pinPath,
    run: spec.primary,
    alternates: spec.alternates,
    keepOpen: spec.meta?.keepOpen,
    hint: spec.meta?.hint,
  };
}

/**
 * The best of a row's search fields, or `null` when the query matches none.
 *
 * `max` rather than a sum, because a snippet that matches on its trigger has not
 * matched worse for failing to match on its name (SI-16, SI-23). One unweighted
 * field — the ordinary case — scores exactly what `fuzzyScored` scored.
 *
 * `spec.match` chooses which fields are eligible at all (SI-38); it never
 * changes what an eligible field scores, so a row that omits it behaves exactly
 * as it did before the mode existed.
 */
export function bestFieldScore(needle: string, spec: ResultRowSpec): number | null {
  if (!needle) return 0;
  // Tokenised once per row rather than once per field: a settings row carries a
  // title, its aliases and its keywords, so that is up to a dozen fields.
  const eligible =
    spec.match === "word-anchored" ? wordAnchoredMatcher(needle) : ALL_FIELDS_ELIGIBLE;

  let best: number | null = null;
  spec.searchText.forEach((field, i) => {
    if (!eligible(field)) return;
    const raw = matchScore(needle, field);
    if (raw === null) return;
    const weighted = weigh(raw, spec.weights?.[i] ?? 1);
    if (best === null || weighted > best) best = weighted;
  });
  return best;
}

const ALL_FIELDS_ELIGIBLE = () => true;

/**
 * A field's score after its weight, monotonically.
 *
 * `score()` can return a negative number — a long name whose length penalty
 * outweighs a thin match — and multiplying a negative by a sub-1 weight makes
 * it *larger*. That let a 0.7 keyword outrank a 1.0 title on identical text,
 * which is the exact inversion the weights exist to prevent. Below zero the
 * weight is skipped: a weight may lower a field's standing, never raise it.
 */
export const weigh = (raw: number, weight: number) => (raw <= 0 ? raw : raw * weight);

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
  key: WEB_KEY,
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
 *
 * Synchronous, unlike `buildResults`: every command is already in memory, and a
 * mode that answers from a config array has nothing to cancel.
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

  const source = commandSource(commands, parsed, run);
  // `matchCommands` has already ordered them, so every match scores 0 and
  // frecency alone decides — which puts the command you actually use at the top
  // of a bare `/`.
  const rows = matchCommands(parsed.name, allCommands(commands)).map((command) => ({
    row: rowFromSpec(source.toResult(command)),
    score: 0,
  }));

  return rank(rows, usage, now).slice(0, LIMITS.total);
}

interface Candidate {
  row: Result;
  score: number;
}

/**
 * Final ordering: match quality, plus a capped usage boost, plus the kind prior
 * (SI-65). Kind breaks a genuine tie and nothing more (SI-67).
 */
function rank(candidates: Candidate[], usage: Usage, now: number): Result[] {
  return candidates
    .map((candidate) => ({
      row: candidate.row,
      total:
        candidate.score + boost(usage[candidate.row.key], now) + kindPrior(candidate.row.kind),
    }))
    .sort(
      (a, b) =>
        b.total - a.total || KIND_TIEBREAK[a.row.kind] - KIND_TIEBREAK[b.row.kind],
    )
    .map((entry) => entry.row);
}

/**
 * The diversity quota (SI-68), applied after ranking by dropping the
 * lowest-ranked surplus, then the one shared cap (SI-69).
 *
 * The file cap lifts when the query carries a file filter token or when nothing
 * but files matched: a quota that hid the file index from a query that was
 * plainly about files would be the "files only when nothing else matched" rule
 * SI-68 rejects, wearing a cap.
 */
export function applyQuota(ranked: Result[], fileFilter = false): Result[] {
  const onlyFiles = ranked.every((row) => row.kind === "file");
  const lifted = fileFilter || onlyFiles;
  const seen = new Map<ResultKind, number>();
  const out: Result[] = [];
  for (const row of ranked) {
    if (out.length >= LIMITS.total) break;
    const cap = lifted && row.kind === "file" ? undefined : MAX_PER_KIND[row.kind];
    const used = seen.get(row.kind) ?? 0;
    if (cap !== undefined && used >= cap) continue;
    seen.set(row.kind, used + 1);
    out.push(row);
  }
  return out;
}

/**
 * The single-result collapse (SI-70).
 *
 * When exactly one candidate's display name equals the trimmed query, that row
 * is the whole list: typing `notepad` means the thing called Notepad. Ambiguity
 * is handled by not collapsing (SI-71) — two rows both named `Settings` produce
 * the ordinary list, because a collapse that guesses is worse than no collapse.
 */
export function collapseExact(
  ranked: Result[],
  query: string,
  fileFilter = false,
): Result[] | null {
  const needle = query.trim().toLowerCase();
  if (!needle) return null;
  const exact = ranked.filter((row) => row.name.trim().toLowerCase() === needle);
  if (exact.length !== 1) return null;
  // What `→` will actually show, not how deep the pool was: the footer promises
  // a list, and a promise of 41 rows that opens onto 8 is a lie the user can
  // see. The expansion runs the same quota and cap, so this counts it.
  return [{ ...exact[0], collapsedOf: applyQuota(ranked, fileFilter).length }];
}

export interface BuildResultsInput {
  query: string;
  /** Every source the pool asks — see `sources/index.ts` (SI-4). */
  sources: AnySource[];
  /** Launch history from `get_usage`; `{}` ranks by match score alone. */
  usage: Usage;
  now: number;
  /** While true, only apps are offered — the only thing that can be pinned. */
  addMode?: boolean;
  /** True until the app index has come back. An index in flight is not an index
   *  that matched nothing, so the fallbacks below must not treat it as one. */
  indexing?: boolean;
  /** SI-70: `→` has expanded a collapsed exact match, one-way for this query. */
  expanded?: boolean;
  /** SI-68: the query carries a file filter token, so the file quota lifts. */
  fileFilter?: boolean;
  /** Injected so this stays pure and testable without a Tauri bridge. */
  openPath: (path: string) => void | Promise<void>;
  /** PA-33/SI-76: aborted the moment a newer keystroke starts an epoch. */
  signal?: AbortSignal;
  /** Called with the ranked pool each time a source answers, so a slow source
   *  appends rather than holding back the rows that are already good (SI-73). */
  onPartial?: (rows: Result[]) => void;
}

/** Thrown, not returned, so a superseded epoch cannot be mistaken for "nothing
 *  matched" and render an empty list or a web fallback. */
export class QueryAborted extends Error {
  constructor() {
    super("query aborted");
    this.name = "AbortError";
  }
}

/**
 * Turns the query and the registered sources into the ranked rows the dropdown
 * shows.
 *
 * One pool, ranked by match score plus a capped usage boost plus the one kind
 * prior: the old apps-then-tools-then-files order was an artifact of the sources
 * being built separately, not a decision about what you meant. Adding a source
 * means pushing it into the array in `sources/index.ts` and nothing else.
 */
export async function buildResults({
  query,
  sources,
  usage,
  now,
  addMode = false,
  indexing = false,
  expanded = false,
  fileFilter = false,
  openPath,
  signal,
  onPartial,
}: BuildResultsInput): Promise<Result[]> {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];

  // Add-mode can only pin apps, so every other kind would be a dead row.
  const asked = sources.filter(
    (source) =>
      (!addMode || source.kind === "app") && needle.length >= (source.minQueryLength ?? 0),
  );

  const gathered = new Map<AnySource, Candidate[]>();

  const compose = () => {
    // Source order, not arrival order, so a slow source cannot change the
    // ordering of the rows a fast one already produced.
    const pool: Candidate[] = [];
    for (const source of asked) pool.push(...(gathered.get(source) ?? []));
    return rank(pool, usage, now);
  };

  // `allSettled`, not `all`: a source that throws is one source's problem. Every
  // source but the tools reaches out of process — `settingsSource.load` is a
  // Tauri `invoke` — and one rejecting `invoke` used to take the whole epoch
  // down, so a settings backend that failed to start meant no apps either.
  const settled = await Promise.allSettled(
    asked.map(async (source) => {
      const items = await source.load(signal, POOL_CANDIDATES);
      if (signal?.aborted) return;
      const candidates: Candidate[] = [];
      for (const item of items) {
        const spec = source.toResult(item);
        const score = bestFieldScore(needle, spec);
        if (score === null) continue;
        candidates.push({ row: rowFromSpec(spec), score });
      }
      // Best-first within the source, then capped: the ranker gets the material
      // it can use and not a million rows it cannot.
      candidates.sort((a, b) => b.score - a.score);
      gathered.set(source, candidates.slice(0, POOL_CANDIDATES));

      // A partial pool with nothing in it is not an answer — the web fallback
      // and the indexing row belong to the finished list, not to a source that
      // has not spoken yet.
      if (!onPartial || signal?.aborted) return;
      const partial = compose();
      if (partial.length > 0) onPartial(finish(partial, query, { expanded, fileFilter }));
    }),
  );

  // A superseded epoch is not a failure and has nothing to report: the sources
  // that rejected did so because they were told to stop, and logging them
  // would print one error per source on every keystroke.
  if (signal?.aborted) throw new QueryAborted();

  // Named, and named once per failure: a source that is quietly contributing
  // nothing looks exactly like a source that matched nothing, and the two need
  // to be told apart from a log.
  settled.forEach((outcome, i) => {
    if (outcome.status === "rejected") {
      console.error("flux: search source failed", asked[i].kind, outcome.reason);
    }
  });

  const ranked = compose();

  if (addMode) {
    const pinnable = ranked.slice(0, LIMITS.total);
    // An empty list mid-scan reads as "you own no apps by that name", which is
    // a lie.
    if (pinnable.length === 0 && indexing) return [indexingRow()];
    return pinnable;
  }

  // Only when nothing else matched: a permanent row at the bottom of every
  // result list would be clutter, and this is a fallback, not a feature. And
  // only once the index has genuinely answered — offering the web while the
  // scan is still running sends people off to Google for an app they have.
  if (ranked.length === 0) {
    return [indexing ? indexingRow() : webSearch(query, openPath)];
  }
  return finish(ranked, query, { expanded, fileFilter });
}

/** Collapse, then quota, then the shared cap — the order SI-68/SI-70 specify. */
function finish(
  ranked: Result[],
  query: string,
  { expanded, fileFilter }: { expanded: boolean; fileFilter: boolean },
): Result[] {
  if (!expanded) {
    const collapsed = collapseExact(ranked, query, fileFilter);
    if (collapsed) return collapsed;
  }
  return applyQuota(ranked, fileFilter);
}
