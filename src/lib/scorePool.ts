/**
 * The pool's scoring half: a source's corpus in, its best candidates out.
 *
 * Separated from `buildResults.ts` because the two halves answer different
 * questions and only one of them is where SI-84's milliseconds are spent. This
 * file is what a keystroke costs — preparing a corpus item's match fields,
 * scoring one against the query, narrowing the next epoch to the survivors of
 * this one, and building a row only for the candidates that got that far.
 * `buildResults.ts` is what a keystroke means: dispatch, deadlines, ranking,
 * the quota and the fallbacks.
 *
 * Three caches live here, all keyed on identity and all resting on
 * `ResultSource.load`'s never-mutate rule. `resetSearchCaches` is their one
 * test seam.
 */

import { scoreLower, wordAnchoredWords, words } from "./fuzzy";
import type { Result } from "./buildResults";
import type { AnySource, ResultRowSpec, RowFields, ScoredRow } from "./sources/types";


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
 * What one item cost the pool to prepare, kept for as long as the item lives.
 *
 * Keyed by the item object and guarded by the `fields` function that derived
 * it: `fields` is required to depend on nothing but its item, and a source
 * whose fields depend on anything else — `windowSource` reads the app index —
 * hands the pool a fresh closure whenever those dependencies change, which is
 * what invalidates this.
 */
let preparedItems = new WeakMap<object, { by: unknown; fields: PreparedFields }>();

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
let preparedCorpora = new WeakMap<object, { by: unknown; fields: PreparedFields[] }>();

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
 *
 * `length` is `prepareCorpus`'s guard, here for its reason: the survivors are
 * positions, and a corpus that changed length under the same array identity
 * would have them pointing at the wrong items or past the end. `load`'s
 * contract forbids that; the guard is what makes a source that breaks it lose
 * a cache rather than return the wrong rows.
 */
let narrowed = new WeakMap<
  object,
  { by: unknown; needle: string; length: number; survivors: readonly number[] }
>();

/**
 * Test seam for the three caches above, beside `resetSourceLatency` and
 * `reset` in `perf.ts`.
 *
 * They are module state keyed on object identity, so a test that wants to
 * observe a cold pool — or to prove the narrowing returns what a cold pool
 * would have — has no other way to start from one. Reassigned rather than
 * cleared: a `WeakMap` has no `clear`.
 */
export function resetSearchCaches(): void {
  preparedItems = new WeakMap();
  preparedCorpora = new WeakMap();
  narrowed = new WeakMap();
}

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
 * items a keystroke, the object is the cost.
 */
interface Matched {
  /** Positions in the source's own `items`, which is what the narrowing hands
   *  back and what `materialise` indexes. Numbers rather than references, so
   *  pushing a survivor costs no write barrier. */
  at: number[];
  scores: number[];
}

/**
 * The source's items, scored, and the survivors turned into rows (SI-84).
 *
 * Score first and materialise second. `toResult` allocates a row, its two
 * alternates and their closures, a `dirname` and a formatted tooltip, and the
 * pool keeps at most `POOL_CANDIDATES` of them — so building one per corpus
 * item was five thousand rows and fifteen thousand closures per keystroke to
 * keep fifty. Every source declares `fields`, so every source pays for a row
 * only where a row survives.
 *
 * The ordering is the one the pool has always applied: `refine` sees the source
 * in item order, then best-first, then the cap.
 */
export function scoreItems(
  source: AnySource,
  items: readonly unknown[],
  needle: string,
  queryWords: readonly string[],
): ScoredRow[] {
  const corpus = prepareCorpus(items, source.fields.bind(source), source.fields);
  const previous = narrowed.get(items);
  const base =
    previous !== undefined &&
    previous.by === source.fields &&
    previous.length === items.length &&
    needle.startsWith(previous.needle)
      ? previous.survivors
      : items;

  const matched: Matched = { at: [], scores: [] };
  for (let n = 0; n < base.length; n += 1) {
    const at = base === items ? n : (base[n] as number);
    const score = scorePrepared(needle, queryWords, corpus[at]);
    if (score === null) continue;
    matched.at.push(at);
    matched.scores.push(score);
  }

  narrowed.set(items, {
    by: source.fields,
    needle,
    length: items.length,
    survivors: matched.at,
  });

  const materialise = (n: number): ScoredRow => {
    // SI-26's promotion measure: the first field alone, before its weight. It
    // is taken here rather than in the scoring pass because it is wanted for
    // the rows that survive and not for the corpus they were drawn from.
    const { text } = corpus[matched.at[n]];
    return {
      row: {
        ...rowFromSpec(source.toResult(items[matched.at[n]])),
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
