// ponytail: hand-rolled scorer, swap for fzf-for-js if ranking feels off

const isBoundary = (haystack: string, i: number) =>
  i === 0 || /[\s\-_./\\]/.test(haystack[i - 1]);

/** Score of `query` against `haystack`, or `null` when it is not a subsequence. */
function score(query: string, haystack: string): number | null {
  const hay = haystack.toLowerCase();
  let total = 0;
  let at = 0;
  let previous = -1;

  for (const char of query) {
    const found = hay.indexOf(char, at);
    if (found === -1) return null;
    total += 2;
    if (isBoundary(haystack, found)) total += 8;
    if (found === previous + 1) total += 4;
    previous = found;
    at = found + 1;
  }
  return total;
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
  const needle = query.trim().toLowerCase();
  if (!needle) return [...items];

  return items
    .map((item) => ({ item, score: score(needle, key(item)) }))
    .filter((scored): scored is { item: T; score: number } => scored.score !== null)
    .sort((a, b) => b.score - a.score)
    .map((scored) => scored.item);
}
