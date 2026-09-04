// ponytail: hand-rolled scorer, swap for fzf-for-js if ranking feels off

const isBoundary = (hay: string, i: number) =>
  i === 0 || /[\s\-_./\\]/.test(hay[i - 1]);

/** First occurrence of `char` at/after `from` that starts a word, or -1. */
function boundaryIndexOf(hay: string, char: string, from: number): number {
  for (let i = hay.indexOf(char, from); i !== -1; i = hay.indexOf(char, i + 1)) {
    if (isBoundary(hay, i)) return i;
  }
  return -1;
}

/** The most a single gap may cost.
 *
 *  Uncapped, one enormous jump would sink a match that is otherwise perfect —
 *  a query whose last character only appears at the end of a long name is still
 *  a match, just a worse one. */
const GAP_CAP = 6;

/** For a match that opens the name.
 *
 *  Distinct from the word-boundary bonus, which fires for a match starting any
 *  word. Typing "ex" almost always means the thing called Explorer rather than
 *  the thing whose second word is Explorer.
 *
 *  Tuned against the corpus fixture: at 6 it hands "chr" to Character Map,
 *  whose name genuinely opens with "ch" — Google Chrome's boundary-consecutive
 *  match wins by a margin of exactly 1, and no launch history backs it up. */
const START_BONUS = 4;

/** One greedy pass; `preferBoundary` skips ahead to a word start when there is one. */
function walk(query: string, hay: string, preferBoundary: boolean): number | null {
  let total = 0;
  let at = 0;
  let previous = -1;
  let first = -1;

  for (const char of query) {
    const boundary = preferBoundary ? boundaryIndexOf(hay, char, at) : -1;
    const found = boundary === -1 ? hay.indexOf(char, at) : boundary;
    if (found === -1) return null;
    if (first === -1) first = found;
    total += 2;
    if (isBoundary(hay, found)) total += 8;
    // `previous` is guarded: without it the first character of a match at
    // index 0 collected this bonus by accident of `previous = -1`, which was an
    // undocumented start bonus. START_BONUS is that reward, made deliberate.
    if (previous !== -1 && found === previous + 1) total += 4;
    // Distance costs. Without this, a query scattered across a long name scores
    // exactly what a tight one scores — which is how "Crop Images: Adobe
    // Express Photos" tied "Visual Studio Code" for "code".
    else if (previous >= 0) total -= Math.min(GAP_CAP, found - previous - 1);
    previous = found;
    at = found + 1;
  }
  return first === 0 ? total + START_BONUS : total;
}

/** The most that length alone may cost a match. */
const LENGTH_CAP = 5;

/**
 * Score of `query` against `haystack`, or `null` when it is not a subsequence.
 *
 * Both passes run because neither dominates: plain greedy misses word starts
 * (for "st" it takes the `s` inside "Visual" over the "St" in "Studio"), while
 * the boundary-preferring pass can skip past the only characters that complete
 * the match. Whichever succeeds wins; when both do, the better score wins.
 *
 * Length is folded in here rather than applied as a sort-time comparator, so
 * the whole of match quality is one number the fixture test can inspect — and
 * so exactly one tiebreak (kind, in `buildResults`) lives outside this file.
 * Ordering must never fall through to input position again: that is what let
 * an alphabetical index decide which of three tied apps won.
 */
export function score(query: string, haystack: string): number | null {
  const hay = haystack.toLowerCase();
  const preferred = walk(query, hay, true);
  const greedy = walk(query, hay, false);
  if (preferred === null && greedy === null) return null;
  const best = Math.max(preferred ?? -Infinity, greedy ?? -Infinity);
  return best - Math.min(LENGTH_CAP, Math.floor(hay.length / 8));
}

/**
 * The words of a field or a query: maximal runs of letters, digits and the
 * combining marks that belong to them, lower-cased. Everything else separates
 * (SI-38).
 *
 * `&`, `(`, `)`, `—` and `›` separate as surely as a space does, which is what
 * keeps the `(applet)` and `(Control Panel)` suffixes — the things that tell a
 * `cpl-canonical` row from its `cpl-file` twin — matchable as their own words.
 *
 * `\p{M}` is in the class so a decomposed `é` (`e` + U+0301) stays one word
 * rather than splitting in two; without it a NFD-normalised title would break
 * into pieces no query could anchor to.
 *
 * Known limitation: scripts that do not delimit words with punctuation — Han,
 * Japanese, Thai — yield one word per run, so word-anchoring degrades to
 * "prefix of the whole run" there. That is acceptable because the rule exists
 * for one corpus, the English settings catalogue (SI-38), and it is the only
 * kind that opts in. If a localised catalogue ever ships, this is the line that
 * needs a segmenter.
 */
export const words = (text: string): string[] =>
  text.toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];

/**
 * A predicate that tests fields against one query, **word-anchored** (SI-38).
 *
 * Every query token must be a prefix of a whole word of the field, with the
 * tokens consuming words strictly left to right. Words may be skipped, so
 * `power adv` matches `Power Options (advanced)`. Tokens are the query's own
 * words by the same decomposition the field uses — every non-alphanumeric
 * character separates, not only whitespace — so `power(adv` tokenises the same
 * way `power adv` does.
 *
 * This decides *whether* a field is matched, never how well: a field that
 * passes is scored by `score` exactly as before. It exists because the settings
 * catalogue puts ~325 rows of short, generic English into a pool that also
 * holds a 230-app corpus, and under ordinary subsequence matching that English
 * out-scored the app the user meant — `chr` reached `change my resolution` and
 * `code` reached `Connected devices`, taking two of SI-89's four anchors.
 *
 * Returned as a closure over the tokenised query so a caller testing many
 * fields tokenises the query once rather than once per field.
 *
 * Greedy left-to-right assignment finds an embedding whenever one exists:
 * taking the earliest word a token can sit on never rules out a placement for
 * the tokens after it.
 */
export function wordAnchoredMatcher(query: string): (haystack: string) => boolean {
  const tokens = words(query);
  // An empty query matches every field, as it does today.
  if (tokens.length === 0) return () => true;

  return (haystack: string) => {
    const hay = words(haystack);
    let at = 0;
    for (const token of tokens) {
      while (at < hay.length && !hay[at].startsWith(token)) at += 1;
      if (at === hay.length) return false;
      at += 1;
    }
    return true;
  };
}

/** `wordAnchoredMatcher` for a single field — the readable form, for tests and
 *  for callers with one field to test. */
export const wordAnchored = (query: string, haystack: string): boolean =>
  wordAnchoredMatcher(query)(haystack);

export interface Scored<T> {
  item: T;
  score: number;
}

/**
 * Ranks `items` like `fuzzy`, but hands back the score that did the ranking.
 *
 * Frecency blends a usage boost into these numbers, so they have to survive the
 * call. An empty query scores everything 0 rather than dropping out early —
 * that leaves the original order intact while still letting a caller add a
 * boost on top, which is what ranks a bare search box by what you use most.
 */
export function fuzzyScored<T>(
  query: string,
  items: T[],
  key: (item: T) => string,
): Scored<T>[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return items.map((item) => ({ item, score: 0 }));

  return items
    .map((item) => ({ item, score: score(needle, key(item)) }))
    .filter((scored): scored is Scored<T> => scored.score !== null)
    .sort((a, b) => b.score - a.score);
}

/**
 * Ranks `items` by how well `key(item)` matches `query`, best first. Items the
 * query is not a subsequence of are dropped; an empty query passes everything
 * through in its original order.
 */
export function fuzzy<T>(
  query: string,
  items: T[],
  key: (item: T) => string,
): T[] {
  return fuzzyScored(query, items, key).map((scored) => scored.item);
}
