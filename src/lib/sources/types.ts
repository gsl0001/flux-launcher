import type { Result } from "../buildResults";
import type { ResultKind, RowGlyph } from "../kinds";

/**
 * The one interface a search source implements (SI-4).
 *
 * Adding a kind to the pool is meant to be additive and nothing else: write a
 * `ResultSource`, push it into the array in `./index.ts`, and the ranking,
 * cancellation, quota and stability machinery in `buildResults.ts` and
 * `resultList.ts` apply to it unchanged.
 *
 * A source supplies its items and says how one item becomes a row; scoring,
 * ranking, the kind prior, the quota, the caps and the freeze/append machine
 * are the pool's, never the source's.
 */

/** How a row's search fields are matched — see `ResultRowSpec.match` (SI-38). */
export type MatchMode = "fuzzy" | "word-anchored";

/** One alternate verb, per section 05's Enter matrix (KB-8). */
export interface SecondaryAction {
  label: string;
  run: () => Promise<void>;
}

/**
 * A row's alternates, named by the modifier that reaches them (KB-8).
 *
 * Named rather than positional because the matrix has holes: a `setting` row
 * has no `Shift+Enter` verb and an `action` row has neither, and a list indexed
 * by position would need a placeholder for every "—" cell — which is exactly
 * how a row ends up with an alternate that does nothing.
 */
export interface Alternates {
  /** `Shift+Enter`: launch a new instance, open-with…, copy without pasting. */
  shift?: SecondaryAction;
  /** `Ctrl+Enter`: reveal, place, copy the URI — the inspect-side verb. */
  ctrl?: SecondaryAction;
}

/**
 * The match-time face of a row: the fields the query is scored against, how
 * they are matched, and what each is worth.
 *
 * Separated from the rest of `ResultRowSpec` because it is the only part of a
 * row the pool needs in order to decide whether the item matched at all, and
 * it is the cheap part: strings a source already holds, with no verbs, no
 * formatted subtitle and no tooltip. SI-84 and SI-85 are budgets on a corpus
 * of five thousand, of which at most `POOL_CANDIDATES` become rows, so the
 * pool asks this of every item and `toResult` only of the survivors.
 *
 * `ResultRowSpec` extends it, so a source that supplies no cheap accessor is
 * still matched by building its row, exactly as the pool did before.
 */
export interface RowFields {
  /**
   * The fields the query is matched against; the best weighted one wins, which
   * is the `max`-of-fields shape SI-16 (snippet name vs trigger) and SI-23
   * (window title vs app name) both call for. One unweighted field is the
   * ordinary case and scores exactly what `fuzzyScored` scored.
   */
  searchText: readonly string[];
  /** Scales `searchText` one for one. A weight may lower a field's standing,
   *  never raise it — see `weigh`. */
  weights?: readonly number[];
  /**
   * How the query is matched against them (SI-38).
   *
   * `"fuzzy"` — the default, and what every kind but `setting` uses — is
   * ordinary subsequence matching. `"word-anchored"` requires every query token
   * to be a prefix of a whole word of the field, which is what stops ~325 rows
   * of short generic English out-scoring the app the user meant on a
   * three-character query.
   *
   * It is a row property rather than a source one because neither `toResult`
   * nor `fields` sees the query (SI-4), so a source cannot choose its
   * `searchText` per query. It decides *whether* a field matches, never how
   * well: a field that passes is scored by `score` at its ordinary weight.
   */
  match?: MatchMode;
}

/**
 * What a source says about one item, before ranking.
 *
 * `searchText` is the list of fields the query is matched against and `weights`
 * scales them one-for-one; the best weighted field wins, which is the `max`-of-
 * fields shape SI-16 (snippet name vs trigger) and SI-23 (window title vs app
 * name) both call for. One unweighted field is the ordinary case and scores
 * exactly what `fuzzyScored` scored before this interface existed.
 */
export interface ResultRowSpec extends RowFields {
  key: string;
  kind: ResultKind;
  title: string;
  subtitle?: string;
  icon?: string;
  /**
   * Extra strings that count as *typing this row's name in full* (SI-70).
   *
   * SI-70 collapses the list when exactly one row's name equals the query, and
   * a snippet has a second thing the user can type in full that means it
   * unambiguously: its trigger (SI-16). `;sig` is not the snippet's name, so
   * without this the query that most precisely names one row would be the one
   * query that failed to collapse to it.
   *
   * Only the collapse reads these. They are not search fields — `searchText`
   * already carries the trigger, at its own weight — and adding a string here
   * cannot make a row score better, only make an exact hit on it stand alone.
   */
  exact?: string[];
  primary: () => Promise<void>;
  alternates?: Alternates;
  /** Flux's own presentation extras. Optional, so a source that only fills the
   *  fields above still satisfies the interface. */
  meta?: RowMeta;
}

/**
 * Where a row's usage boost comes from, when it is not the row's own key.
 *
 * A window has no launch history of its own and never accrues one (SI-7): it
 * inherits its owning app's, damped, plus an MRU bonus from its z-order
 * (SI-10), and a launch from the row is recorded under the app's key rather
 * than under a `win:` key that will not exist in ten minutes.
 */
export interface Frecency {
  /** The key whose history this row inherits and records under. `null` means
   *  there is none — a portable exe, or an elevated process whose path could
   *  not be read (SI-22) — so nothing is inherited and nothing is written. */
  key: string | null;
  /** Multiplies the inherited boost. `WINDOW_INHERIT` is 0.85, which keeps a
   *  window from outranking its own app row on inherited history alone. */
  scale?: number;
  /** Added after the scale: the z-order bonus in SI-10. */
  bonus?: number;
}

/**
 * What the window rules need about a row after it has been scored (SI-25).
 *
 * Set only on `window` rows. The pool carries it without interpreting it; the
 * collapse, the promotion and the expand key are all `sources/windows.ts`.
 */
export interface WindowRowFacts {
  hwnd: number;
  /** 0 = frontmost. The collapsed row represents the lowest z of its group. */
  z: number;
  /** The app several windows collapse under — the resolved `app:` key, falling
   *  back to the lowercased exe path (SI-27). */
  group: string;
  /** Re-resolves a handle that went stale under the user (WS-13). */
  identityKey: string;
  minimized: boolean;
  /** WS-10 / SI-34: the owning process is elevated, so Flux can see the window
   *  but cannot move or focus it. AX-7 announces it as ", elevated". */
  restricted?: boolean;
  /** SI-32: the window's rectangle does not intersect any attached monitor.
   *  AX-7 announces it as ", off-screen". */
  offScreen?: boolean;
  /** Set on a collapsed row: how many windows it stands for (SI-25). */
  groupSize?: number;
  /** Rendered under its collapsed row once the group has been expanded. */
  indented?: boolean;
}

/**
 * What a clipboard row shows beside its title (CL-17).
 *
 * Declared here rather than in `clips.ts` for the same reason `WindowRowFacts`
 * is: the pool carries it without interpreting it, and the row renderer needs
 * the type without importing a source.
 */
export interface ClipRowFacts {
  pinned: boolean;
  /** CL-14: the payload went missing or will not decrypt. The row's *title* is
   *  "content unavailable" — there is nothing left to name it by — and paste is
   *  refused. */
  unavailable: boolean;
  /** CL-11: a size cap threw part of the payload away. The row still shows what
   *  was kept, and paste is refused because it is not what was copied. A
   *  separate fact from `unavailable`: one item is damaged, the other is gone. */
  truncated: boolean;
  /** The capture deadline skipped a later class. Paste is still allowed. */
  partial: boolean;
  /** Whether `Ctrl+Enter` (paste as plain text, CL-19) has anything to do. */
  hasText: boolean;
  /** CL-17: the stored thumbnail, for Quick Look on an image clip whose full
   *  blob was over CL-11's cap. Not the row's icon — SI-14 gives that to the
   *  source app. */
  thumb?: string | null;
}

/** One scored candidate, which is what a source's `refine` rearranges. */
export interface ScoredRow {
  row: Result;
  score: number;
}

export interface RowMeta {
  /** Tooltip: the full path the subtitle abbreviates. */
  tooltip?: string;
  /** Drawn instead of a letter avatar when there is no icon: `folder` for a
   *  folder row, `command` for a `/command`, or one of the fourteen category
   *  glyphs a `setting` row carries (SI-11). */
  glyph?: RowGlyph;
  /** Apps only — the value stored in `config.pins`. */
  pinPath?: string;
  /** KB-6: what `Ctrl+C` copies, where the row's key is not it. A `setting`
   *  row's URI and the web row's URL are the two: both are held by the source
   *  and neither is derivable from the key (`lib/resultName.ts`). */
  copyText?: string;
  /** The row swaps the view instead of launching, so the overlay stays. */
  keepOpen?: boolean;
  /** A status row, not an action: picking it must do nothing at all. */
  hint?: boolean;
  /** Where this row's usage boost comes from, when it is not its own key. */
  frecency?: Frecency;
  /** Window rows only — what the SI-25 collapse needs after scoring. */
  window?: WindowRowFacts;
  /** Clipboard rows only — the badges CL-17 puts on the row. */
  clip?: ClipRowFacts;
}

export interface ResultSource<T> {
  /** The `ResultKind` every row from this source carries. */
  kind: ResultKind;
  /**
   * This epoch's candidate items. Asynchronous for every source, including the
   * in-memory ones, so the pool has one call shape rather than two.
   *
   * `signal` is aborted the moment a newer keystroke starts an epoch (PA-33,
   * SI-76): a source that reaches out of process must stop, not finish and
   * discard. A source that answers from memory may ignore it. A synchronous,
   * pure, in-memory source must still resolve within SYNC_BUDGET_MS (SI-85).
   *
   * `limit` is `POOL_CANDIDATES` (SI-69) — the depth the ranker can use, not
   * the display cap. A source that queries out of process passes it down so
   * "each source was asked for at most 50" is true of the query and not merely
   * of what the pool kept; a source answering from an in-memory array may
   * ignore it, since the pool truncates either way.
   *
   * **The array and its items are never mutated after they are returned.** The
   * pool keeps what it derived from both — the prepared fields per item, and
   * the previous epoch's survivors as positions in the array — keyed by their
   * identity, so a source that rewrites an item in place, or splices its own
   * corpus between epochs, gets stale fields and positions that point at the
   * wrong items. A source with changing data answers with a new array.
   */
  load(signal?: AbortSignal, limit?: number): Promise<T[]>;
  /** One item as a row: its key, kind, title, search fields and per-field
   *  weights, its primary verb and its KB-8 alternates. */
  toResult(item: T): ResultRowSpec;
  /**
   * What this item matches on, without building its row (SI-84, SI-85).
   *
   * The pool asks this of every corpus item and `toResult` only of the ones
   * that survived the match and the `POOL_CANDIDATES` cap: building a row per
   * item — its verbs, its closures, its `dirname` and its formatted tooltip —
   * to keep fifty of them is what put the app, settings, snippet and clip
   * sources over their budgets. Required, and required rather than optional
   * because the fallback — match by building the row — is the behaviour those
   * budgets were breached under, and a source that quietly omitted this would
   * be opting back into it with nothing to say so.
   *
   * Two properties the pool relies on, both of them checkable by reading the
   * function rather than by trusting a comment:
   *
   *   - It must depend on nothing but `item`, because the pool caches what it
   *     derived from it for as long as the item object lives. A source whose
   *     fields depend on anything else — `windowSource`, whose app-name field
   *     comes from the app index — hands over a closure built with those
   *     dependencies, and the pool re-derives whenever that closure changes.
   *   - It must be cheap. It runs once per corpus item per keystroke.
   */
  fields(item: T): RowFields;
  /** Below this many characters the source is not asked at all (SI-15, SI-61). */
  minQueryLength?: number;

  /**
   * SI-84's "in-process, pure": this source answers from memory, on the
   * webview's own thread, and is therefore on the keystroke path.
   *
   * It is what SI-85 sums into one frame and what chooses which of the two
   * budget tables the source's p99 is held to (`sourceBudgetMs`). A property of
   * the source rather than of its kind, because it is a fact about the
   * implementation: the recents ledger and the file index SI-45–SI-59 will
   * build both produce `file` rows, and one of them is an array in memory while
   * the other is a helper round trip.
   *
   * Unset means asynchronous, which is the safe default for a source that
   * reaches out of process and the one the file index will leave in place.
   */
  synchronous?: boolean;

  /**
   * This source's own scored rows, rearranged before they join the pool.
   *
   * The one hook for a rule that needs the whole scored set rather than one
   * item: SI-25's multi-window collapse and SI-26's title-distinct promotion
   * both compare a window against its siblings, which `toResult` — handed one
   * item at a time and no query — cannot see. Optional, and every existing
   * source omits it.
   *
   * It may drop rows and rewrite them; it may not invent a kind, and ranking,
   * the kind prior, the quota and the caps still happen afterwards and are
   * still the pool's.
   */
  refine?(scored: ScoredRow[]): ScoredRow[];

  /**
   * Called before the first query of a showing; resolves when the source can
   * answer (SI-87).
   *
   * `warmSources` in `buildResults.ts` is the caller, and `RefreshProvider`
   * invokes it the moment the overlay is announced visible. A source that does
   * not implement it is skipped, so this stays additive.
   *
   * A source whose work is a round trip — the action source's two COM calls
   * (SI-19), and the file index when it lands — does that work here and serves
   * `load` from what it found. Nothing that reaches out of process belongs on
   * the keystroke path (SI-85).
   */
  warm?(): Promise<void>;
  /**
   * Deadline after which this source is left out of the epoch (SI-84).
   *
   * Honoured by `buildResults`: when the deadline passes before `load`
   * resolves, the pool composes and paints without this source rather than
   * holding every other row behind it. The source's own answer is not
   * cancelled — the abort signal is what does that — it is simply not waited
   * for. A source that omits this is waited for, which is right for one that
   * answers from memory.
   */
  deadlineMs?: number;
}

/**
 * A source of unknown item type, which is what a heterogeneous registry holds.
 *
 * `toResult` is declared as a method, so TypeScript relates it bivariantly and a
 * `ResultSource<AppEntry>` is assignable here without a cast at the call site.
 */
export type AnySource = ResultSource<unknown>;
