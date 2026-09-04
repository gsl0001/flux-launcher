import { scoreLower, wordAnchoredWords, words } from "./fuzzy";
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
import { SYNCHRONOUS_KINDS, recordSourceLatency, recordSyncTotal } from "./perf/sources";
import { commandSource } from "./sources/customCommands";
import { copyRowText } from "./sources/shell";
import type {
  Alternates,
  AnySource,
  ClipRowFacts,
  Frecency,
  ResultRowSpec,
  RowFields,
  ScoredRow,
  WindowRowFacts,
} from "./sources/types";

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
  /** KB-6: what `Ctrl+C` copies, where the key is not it — a setting's URI,
   *  the web row's URL. `lib/resultName.ts` defines the rest per kind. */
  copyText?: string;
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
  /** SI-16: strings other than `name` that count as typing this row in full,
   *  which for a snippet is its trigger. Read only by the collapse. */
  exact?: string[];
  /** SI-10: where this row's usage boost comes from, when it is not its own
   *  key, and the key a launch from it is recorded under. */
  frecency?: Frecency;
  /** SI-25: window rows only — z, group, handle and the collapse's own state. */
  window?: WindowRowFacts;
  /** CL-17: clipboard rows only — the pinned / partial / unavailable badges. */
  clip?: ClipRowFacts;
  /** The score of the row's *first* search field alone, before its weight.
   *
   *  The pool computes it because only the pool has the query; SI-26 is the one
   *  rule that needs it, because a promotion has to be earned by the window's
   *  own title rather than by the app name every sibling shares. */
  leadFieldScore?: number;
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
    copyText: spec.meta?.copyText,
    run: spec.primary,
    alternates: spec.alternates,
    keepOpen: spec.meta?.keepOpen,
    hint: spec.meta?.hint,
    frecency: spec.meta?.frecency,
    window: spec.meta?.window,
    clip: spec.meta?.clip,
    exact: spec.exact,
  };
}

/**
 * The usage key a row's boost is read from and its launch recorded under.
 *
 * Its own key for everything but a window: SI-7 is explicit that no `win:` key
 * ever reaches `record_launch`, because handles recycle within minutes and the
 * store would be write-only garbage. `null` means there is nothing to inherit
 * and nothing to write.
 */
export const usageKeyOf = (row: Result): string | null =>
  row.frecency ? row.frecency.key : row.key;

/** SI-10: the inherited boost, damped and topped up, or the ordinary one. */
function rowBoost(row: Result, usage: Usage, now: number): number {
  const key = usageKeyOf(row);
  const base = key ? boost(usage[key], now) : 0;
  return base * (row.frecency?.scale ?? 1) + (row.frecency?.bonus ?? 0);
}

/**
 * The best of a row's search fields, or `null` when the query matches none.
 *
 * `max` rather than a sum, because a snippet that matches on its trigger has not
 * matched worse for failing to match on its name (SI-16, SI-23). One unweighted
 * field — the ordinary case — scores exactly what `fuzzyScored` scored.
 *
 * `match` chooses which fields are eligible at all (SI-38); it never changes
 * what an eligible field scores, so a row that omits it behaves exactly as it
 * did before the mode existed.
 */
export function bestFieldScore(needle: string, fields: RowFields): FieldScore | null {
  const prepared = prepareFields(fields);
  const score = scorePrepared(needle, words(needle), prepared);
  if (score === null) return null;
  const lead = prepared.text.length > 0 ? (scoreLower(needle, prepared.text[0]) ?? 0) : 0;
  return { score, lead };
}

/**
 * One row's search fields, in the shape the scorer actually reads them.
 *
 * Lower-cased once, and tokenised once for the word-anchored fields (SI-38),
 * because neither depends on the query: a source's corpus is the same five
 * thousand strings on every keystroke, and re-deriving both per keystroke was
 * most of what SI-84's app and settings rows were being spent on.
 */
interface PreparedFields {
  text: readonly string[];
  weights?: readonly number[];
  /** Present only for `match: "word-anchored"` fields, in `text` order. */
  words?: readonly (readonly string[])[];
}

function prepareFields(fields: RowFields): PreparedFields {
  const text = fields.searchText.map((field) => field.toLowerCase());
  return {
    text,
    weights: fields.weights,
    words: fields.match === "word-anchored" ? text.map((field) => words(field)) : undefined,
  };
}

/**
 * What a row scored, and what its first field scored on its own.
 *
 * The lead field comes back from the same pass rather than from a second call
 * to `score`: it is a field this pass has already scored, and scoring it twice
 * was a second walk of every surviving row's title per keystroke.
 */
export interface FieldScore {
  /** The best weighted field, which is the row's match score. */
  score: number;
  /** The first field alone, before its weight — SI-26's promotion measure. */
  lead: number;
}

/**
 * `bestFieldScore` over prepared fields, with the query tokenised once.
 *
 * `queryWords` is the query's own words, which the word-anchored fields are
 * tested against. It is the same for every item in the pool, so the pool
 * computes it once per epoch rather than once per row.
 */
function scorePrepared(
  needle: string,
  queryWords: readonly string[],
  fields: PreparedFields,
): number | null {
  if (!needle) return 0;
  const { text } = fields;
  let best: number | null = null;
  for (let i = 0; i < text.length; i += 1) {
    if (fields.words && queryWords.length > 0 && !wordAnchoredWords(queryWords, fields.words[i])) {
      continue;
    }
    const raw = scoreLower(needle, text[i]);
    if (raw === null) continue;
    const weighted = weigh(raw, fields.weights?.[i] ?? 1);
    if (best === null || weighted > best) best = weighted;
  }
  return best;
}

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
  run: () => openPath(webSearchUrl(query)),
  // KB-8's web row: `Ctrl+Enter` copies the link. The `Shift+Enter` cell —
  // "search in a private window" — has no verb here, because opening one means
  // naming the user's browser and its private-window flag, which is a Rust
  // command this horizon does not have. An absent alternate does nothing, which
  // is the honest state; a cell that pretended would open an ordinary window.
  copyText: webSearchUrl(query),
  alternates: {
    ctrl: { label: "Copy the search link", run: () => copyRowText(webSearchUrl(query)) },
  },
});

/** The one place the query becomes a URL, so the row's verb and the text it
 *  copies cannot drift apart. */
export const webSearchUrl = (query: string) =>
  `https://www.google.com/search?q=${encodeURIComponent(query.trim())}`;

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

type Candidate = ScoredRow;

/**
 * Final ordering: match quality, plus a capped usage boost, plus the kind prior
 * (SI-65). Kind breaks a genuine tie and nothing more (SI-67).
 *
 * The suppression pass runs *inside* the ranking rather than after it, because
 * SI-20's margin is stated in the same units — a window row that is within six
 * points of its own app row takes that row's place.
 */
function rank(candidates: Candidate[], usage: Usage, now: number): Result[] {
  const totals = candidates.map((candidate) => ({
    row: candidate.row,
    score: candidate.score,
    total: candidate.score + rowBoost(candidate.row, usage, now) + kindPrior(candidate.row.kind),
  }));
  return suppressLaunchable(totals)
    .sort(
      (a, b) =>
        b.total - a.total || KIND_TIEBREAK[a.row.kind] - KIND_TIEBREAK[b.row.kind],
    )
    .map((entry) => entry.row);
}

/** SI-20: how far behind its app row a window may be and still take its place. */
export const SWITCH_MARGIN = 6;

/**
 * Switch, don't launch (SI-20, SI-21).
 *
 * When a query matches both an installed app and one or more of its open
 * windows, the window wins and the app row is *suppressed* — one Chrome row,
 * of kind `window`, whose Enter focuses the window you already have rather
 * than starting a second copy. `Shift+Enter` on that row is how you launch
 * anyway (SI-28).
 *
 * The margin exists for the case where the app name matches well and the
 * window title does not; at six — a little less than one word-boundary bonus —
 * an app row survives only when it is matching something its windows genuinely
 * are not. Suppression is per-app, never global: an app with no open window
 * keeps its ordinary row at its ordinary rank (SI-21).
 */
function suppressLaunchable<T extends { row: Result; score: number }>(entries: T[]): T[] {
  const bestWindow = new Map<string, number>();
  for (const entry of entries) {
    if (entry.row.kind !== "window") continue;
    const key = entry.row.frecency?.key;
    if (!key) continue;
    bestWindow.set(key, Math.max(bestWindow.get(key) ?? -Infinity, entry.score));
  }
  if (bestWindow.size === 0) return entries;
  return entries.filter((entry) => {
    if (entry.row.kind !== "app") return true;
    const window = bestWindow.get(entry.row.key);
    return window === undefined || window < entry.score - SWITCH_MARGIN;
  });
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
  // SI-70's "the query is exactly this row's name", widened by SI-16 to the
  // other strings a row says name it in full — a snippet's trigger. Still one
  // row or nothing: two rows claiming the same string is an ambiguity, and
  // collapsing to either of them would be picking one at random.
  const matchesExactly = (row: Result) =>
    row.name.trim().toLowerCase() === needle ||
    (row.exact ?? []).some((alias) => alias.trim().toLowerCase() === needle);
  const exact = ranked.filter(matchesExactly);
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
  /**
   * ST-4 §4.2's web-fallback switch.
   *
   * It cannot live in `defaultSources` with the other four, because the web row
   * is not a source: it is the one row offered when the pool came back empty.
   * Off, an empty pool stays empty — which is the honest answer to "nothing on
   * this machine matched" for a user who said they did not want the web offered.
   */
  webFallback?: boolean;
  /** Injected so this stays pure and testable without a Tauri bridge. */
  openPath: (path: string) => void | Promise<void>;
  /**
   * CL-16's single clipboard row, or `null` when there is nothing to offer.
   *
   * Injected rather than built here for two reasons: counting the matches is a
   * round trip to the clipboard store, and the row is absent entirely while
   * capture is off (SI-13) — a disabled source is not registered at all rather
   * than registered and returning nothing. It is asked only on the path below
   * where every other source returned nothing, so an ordinary query never pays
   * for it.
   */
  clipFallback?: (query: string) => Promise<Result | null>;
  /** PA-33/SI-76: aborted the moment a newer keystroke starts an epoch. */
  signal?: AbortSignal;
  /** Called with the ranked pool each time a source answers, so a slow source
   *  appends rather than holding back the rows that are already good (SI-73). */
  onPartial?: (rows: Result[]) => void;
}

/** What `withDeadline` resolves to when the source did not answer in time. */
const PAST_DEADLINE = Symbol("past deadline");

/**
 * SI-84's per-source deadline.
 *
 * `Promise.race` subscribes to `work`, so a rejection that arrives after the
 * deadline is still handled and does not surface as an unhandled rejection.
 * A source with no deadline is returned unchanged rather than wrapped: a source
 * that answers from memory has nothing to time out of, and a timer per source
 * per keystroke is a cost the pool should not pay for nothing.
 */
function withDeadline<T>(
  work: Promise<T>,
  deadlineMs?: number,
): Promise<T | typeof PAST_DEADLINE> {
  if (deadlineMs === undefined) return work;
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    work,
    new Promise<typeof PAST_DEADLINE>((resolve) => {
      timer = setTimeout(() => resolve(PAST_DEADLINE), deadlineMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * SI-87's warm-before-the-first-hotkey, over every source that declares one.
 *
 * Called from `RefreshProvider` when a showing is announced, so the round trips
 * a source needs — the action source's two COM calls (SI-19), the file index
 * when it lands — happen while the overlay is drawing rather than under the
 * first keystroke. `allSettled`, because one source that will not warm is that
 * source's problem: the pool asks it anyway and it answers with what it has.
 */
export async function warmSources(sources: AnySource[]): Promise<void> {
  await Promise.allSettled(
    sources.map(async (source) => {
      if (!source.warm) return;
      try {
        await source.warm();
      } catch (e) {
        console.error("flux: could not warm a search source", source.kind, e);
      }
    }),
  );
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
 * What one item cost the pool to prepare, kept for as long as the item lives.
 *
 * Keyed by the item object and guarded by the `fields` function that derived
 * it: `fields` is required to depend on nothing but its item, and a source
 * whose fields depend on anything else — `windowSource` reads the app index —
 * hands the pool a fresh closure whenever those dependencies change, which is
 * what invalidates this.
 */
const preparedItems = new WeakMap<object, { by: unknown; fields: PreparedFields }>();

/**
 * The same, per corpus rather than per item: one lookup an epoch, not five
 * thousand.
 *
 * A hash lookup per corpus item per keystroke is itself a millisecond at
 * SI-85's corpus sizes, and a source's array is the same object from one
 * keystroke to the next. When it is not — a source that answers from a store
 * round trip hands back a new array each epoch — this misses and the per-item
 * cache above is what keeps the preparation from being redone.
 */
const preparedCorpora = new WeakMap<object, { by: unknown; fields: PreparedFields[] }>();

/**
 * The previous epoch's survivors for one corpus, as positions in it, for a
 * query that is still growing.
 *
 * Keyed by the array the source returned from `load`, so the entry dies with
 * the corpus it describes and a source that answers with a fresh array — a
 * store round trip — is simply never narrowed. The rule it rests on: neither a
 * subsequence match nor SI-38's word anchoring can start succeeding when the
 * query grows, so an item that failed for `chr` cannot match `chrom`, and the
 * epoch that typed the `m` need only re-score what `chr` kept.
 *
 * Any query that is not an extension of the previous one — a backspace, a
 * different word, a paste — drops the entry and the next epoch scans the whole
 * corpus again.
 */
const narrowed = new WeakMap<
  object,
  { by: unknown; needle: string; survivors: readonly number[] }
>();

/**
 * Every item of one corpus, prepared, in corpus order.
 *
 * Rebuilt when the array is new or when the source's `fields` closure is, and
 * item by item out of `preparedItems` either way, so a new array over familiar
 * items re-prepares none of them.
 */
function prepareCorpus(
  items: readonly unknown[],
  fields: (item: unknown) => RowFields,
  by: unknown,
): PreparedFields[] {
  const cached = preparedCorpora.get(items);
  if (cached !== undefined && cached.by === by && cached.fields.length === items.length) {
    return cached.fields;
  }
  const out: PreparedFields[] = new Array(items.length);
  for (let at = 0; at < items.length; at += 1) {
    const item = items[at];
    if (typeof item !== "object" || item === null) {
      out[at] = prepareFields(fields(item));
      continue;
    }
    const known = preparedItems.get(item);
    if (known !== undefined && known.by === by) {
      out[at] = known.fields;
      continue;
    }
    out[at] = prepareFields(fields(item));
    preparedItems.set(item, { by, fields: out[at] });
  }
  preparedCorpora.set(items, { by, fields: out });
  return out;
}

/**
 * One source's survivors, before any of them is a row.
 *
 * Parallel arrays rather than an object per survivor: at five thousand corpus
 * items a keystroke, the object is the cost. `specs` is filled only for a
 * source with no `fields` accessor, whose row had to be built to be matched at
 * all and is therefore not built a second time.
 */
interface Matched {
  /** Positions in the source's own `items`, which is what the narrowing hands
   *  back and what `materialise` indexes. Numbers rather than references, so
   *  pushing a survivor costs no write barrier. */
  at: number[];
  scores: number[];
  /** Parallel to `at`, and only for a source with no `fields` accessor. */
  specs?: ResultRowSpec[];
  prepared?: PreparedFields[];
}

/**
 * The source's items, scored, and the survivors turned into rows (SI-84).
 *
 * Score first and materialise second. `toResult` allocates a row, its two
 * alternates and their closures, a `dirname` and a formatted tooltip, and the
 * pool keeps at most `POOL_CANDIDATES` of them — so building one per corpus
 * item was five thousand rows and fifteen thousand closures per keystroke to
 * keep fifty. A source with a `fields` accessor pays for a row only where a row
 * survives; one without is matched by building the row, as every source was
 * before the accessor existed.
 *
 * The ordering is the one the pool has always applied: `refine` sees the source
 * in item order, then best-first, then the cap.
 */
function scoreItems(
  source: AnySource,
  items: readonly unknown[],
  needle: string,
  queryWords: readonly string[],
): Candidate[] {
  const fieldsOf = source.fields?.bind(source);
  const corpus = fieldsOf ? prepareCorpus(items, fieldsOf, source.fields) : undefined;
  const previous = corpus ? narrowed.get(items) : undefined;
  const base =
    previous !== undefined &&
    previous.by === source.fields &&
    needle.startsWith(previous.needle)
      ? previous.survivors
      : items;

  const matched: Matched = {
    at: [],
    scores: [],
    specs: corpus ? undefined : [],
    prepared: corpus ? undefined : [],
  };
  for (let n = 0; n < base.length; n += 1) {
    const at = base === items ? n : (base[n] as number);
    let prepared: PreparedFields;
    let spec: ResultRowSpec | undefined;
    if (corpus) {
      prepared = corpus[at];
    } else {
      spec = source.toResult(items[at]);
      prepared = prepareFields(spec);
    }
    const score = scorePrepared(needle, queryWords, prepared);
    if (score === null) continue;
    matched.at.push(at);
    matched.scores.push(score);
    if (spec !== undefined) {
      matched.specs?.push(spec);
      matched.prepared?.push(prepared);
    }
  }

  if (corpus) narrowed.set(items, { by: source.fields, needle, survivors: matched.at });

  const materialise = (n: number): Candidate => {
    // SI-26's promotion measure: the first field alone, before its weight. It
    // is taken here rather than in the scoring pass because it is wanted for
    // the rows that survive and not for the corpus they were drawn from.
    const text = (matched.prepared?.[n] ?? corpus![matched.at[n]]).text;
    return {
      row: {
        ...rowFromSpec(matched.specs?.[n] ?? source.toResult(items[matched.at[n]])),
        leadFieldScore: text.length > 0 ? (scoreLower(needle, text[0]) ?? 0) : 0,
      },
      score: matched.scores[n],
    };
  };

  // The one hook a source has on its own scored set (SI-25): the window
  // collapse compares siblings, which `toResult` cannot see. It compares rows,
  // so a source that declares it gets a row per survivor rather than only per
  // survivor the cap would have kept.
  if (source.refine) {
    const refined = source.refine(matched.at.map((_, n) => materialise(n)));
    refined.sort((a, b) => b.score - a.score);
    return refined;
  }
  // Best-first within the source, then capped: the ranker gets the material it
  // can use and not a million rows it cannot. Only `POOL_CANDIDATES` of them
  // can reach it, so the pool selects those rather than ordering every survivor
  // — a one-character query leaves thousands of them and keeps fifty. Positions
  // are taken in corpus order and inserted only on a strict improvement, which
  // is the order a stable sort would have left them in.
  const top: number[] = [];
  for (let n = 0; n < matched.scores.length; n += 1) {
    const score = matched.scores[n];
    if (top.length === POOL_CANDIDATES && score <= matched.scores[top[POOL_CANDIDATES - 1]]) {
      continue;
    }
    let i = top.length;
    while (i > 0 && matched.scores[top[i - 1]] < score) i -= 1;
    top.splice(i, 0, n);
    if (top.length > POOL_CANDIDATES) top.pop();
  }
  return top.map(materialise);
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
  webFallback = true,
  openPath,
  clipFallback,
  signal,
  onPartial,
}: BuildResultsInput): Promise<Result[]> {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  // Tokenised once per epoch rather than once per row: the word-anchored
  // settings source tests every one of ~700 rows against these (SI-38).
  const queryWords = words(needle);

  // Add-mode can only pin apps, so every other kind would be a dead row.
  const asked = sources.filter(
    (source) =>
      (!addMode || source.kind === "app") && needle.length >= (source.minQueryLength ?? 0),
  );

  const gathered = new Map<AnySource, Candidate[]>();
  // SI-88: this epoch's per-source `load()` cost, so SI-85's sum is one frame's
  // total rather than three different queries' worst cases added together.
  const elapsed = new Map<AnySource, number>();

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
      // SI-88's sample is the time this source itself occupied the thread, not
      // the wall clock from its dispatch to its result. The pool dispatches
      // every source into one epoch at once and they all run on the webview's
      // single thread, so wall clock per source is the *epoch's* wall clock
      // reported once per source: a tool source with one row would be recorded
      // at the same 5 ms as the 5,000-app source it was queued behind, and
      // SI-84's per-source table would say nothing about any source. So the
      // clock runs across this source's own synchronous stretches — the
      // prologue of `load` and the scoring below — and stops while it is
      // suspended.
      const dispatched = performance.now();
      const pending = source.load(signal, POOL_CANDIDATES);
      const prologue = performance.now() - dispatched;
      const items = await withDeadline(pending, source.deadlineMs);
      // The round trip, for the sources that make one. An in-memory source's
      // wall clock is everybody else's work and says nothing about it; an
      // out-of-process one's is the thing SI-84 budgets at 25 ms, and its own
      // CPU cost is nearly nil. So the sample is the larger of the two, chosen
      // by kind rather than by which happened to be bigger this epoch.
      const wall = performance.now() - dispatched;
      const mark = performance.now();
      // Recorded even when this epoch is already superseded or the source is
      // past its deadline: a source that answered and was then abandoned still
      // paid for the answer, and dropping the sample would hide exactly the
      // slow source that caused the supersession. `record` runs on every exit.
      const record = () => {
        const cpu = prologue + (performance.now() - mark);
        const took = SYNCHRONOUS_KINDS.includes(source.kind) ? cpu : Math.max(cpu, wall);
        elapsed.set(source, took);
        recordSourceLatency(source.kind, took);
      };
      // SI-84: past its deadline, the source is painted without. Its own answer
      // is not cancelled — the abort signal is what does that — it is simply
      // not waited for, so one slow source cannot hold back eight good rows.
      if (items === PAST_DEADLINE || signal?.aborted) {
        record();
        return;
      }
      const candidates = scoreItems(source, items, needle, queryWords);
      gathered.set(source, candidates.slice(0, POOL_CANDIDATES));
      // SI-84 measures a source "from the keystroke that starts the epoch", so
      // the sample is the whole of what this source cost the epoch — its load,
      // its rows, their scoring and its `refine` — not just the call that
      // fetched the items. For an in-memory source the fetch is a return
      // statement, and a ring full of those would report every synchronous
      // source at zero and SI-85's frame budget as permanently met.
      record();

      // A partial pool with nothing in it is not an answer — the web fallback
      // and the indexing row belong to the finished list, not to a source that
      // has not spoken yet.
      if (!onPartial || signal?.aborted) return;
      const partial = compose();
      if (partial.length > 0) onPartial(finish(partial, query, { expanded, fileFilter }));
    }),
  );

  // SI-85: the synchronous sources' total for this epoch, which is the number
  // the 16 ms budget is about. The asynchronous ones are excluded by kind, not
  // by how long they took — a fast helper round trip is still not on the
  // keystroke path.
  let syncTotal = 0;
  for (const source of asked) {
    if (SYNCHRONOUS_KINDS.includes(source.kind)) syncTotal += elapsed.get(source) ?? 0;
  }
  recordSyncTotal(syncTotal);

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
    if (indexing) return [indexingRow()];
    // CL-16: exactly one clipboard row, above the web row and on the same
    // shown-only-when-empty rule. It is asked here and nowhere else, so a
    // history of every string the user has copied never dilutes a query that
    // matched something. A failure is not worth losing the web row over.
    const clip = clipFallback
      ? await clipFallback(query).catch((e) => {
          console.error("flux: the clipboard fallback row failed", e);
          return null;
        })
      : null;
    if (signal?.aborted) throw new QueryAborted();
    // ST-4 §4.2's web switch applies to the web row alone. The clipboard row
    // is CL-16's and follows the capture flag, so a user who turned the web
    // fallback off still gets the row that is about their own machine —
    // dropping both would make one switch govern two unrelated sources.
    const web = webFallback ? [webSearch(query, openPath)] : [];
    return clip ? [clip, ...web] : web;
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
