/**
 * A state updater that keeps the current value when the new one says the same
 * thing, so a refetch that changed nothing re-renders nothing.
 *
 * The overlay re-reads its lists on every showing, and each fresh array used to
 * re-render the whole overlay in the middle of its entrance — four or five
 * renders for data that was, nearly always, identical to the last showing's.
 *
 * Compares arrays and records of flat records: one level of own keys, values
 * by `===`. That covers every list this is used for (apps, recents, usage) and
 * costs a pass over the fields — strings compare by value — rather than a
 * serialisation of both copies, which with icon data URLs is megabytes.
 */
export function keepIfSame<T>(next: T): (prev: T) => T {
  return (prev) => (sameShallowTree(prev, next) ? prev : next);
}

function sameRecord(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => (a as Record<string, unknown>)[k] === (b as Record<string, unknown>)[k]);
}

function sameShallowTree(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((x, i) => sameRecord(x, b[i]));
  }
  if (typeof a === "object" && typeof b === "object" && a !== null && b !== null) {
    const ka = Object.keys(a);
    if (ka.length !== Object.keys(b).length) return false;
    return ka.every((k) => sameRecord((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return false;
}
