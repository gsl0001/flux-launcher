/**
 * The pick/unpick rule behind `AppGrid`, kept apart from the tiles so it can be
 * reasoned about — and tested — without a DOM.
 *
 * Order is meaning here: `selected` is the order the apps were chosen in, which
 * is the order they are saved and shown in, so taking one appends and dropping
 * one closes the gap rather than leaving a hole.
 */
export function toggleSelection(selected: string[], path: string, max: number): string[] {
  if (selected.includes(path)) return selected.filter((p) => p !== path);
  // At the cap, taking another is a no-op rather than an eviction: silently
  // dropping the user's first choice to make room for their tenth is worse
  // than doing nothing and leaving the count to explain itself.
  if (selected.length >= max) return selected;
  return [...selected, path];
}
