import type { Scored } from "./fuzzy";
import { keyFor } from "./kinds";

/**
 * How often and how recently each launchable thing was picked from the search
 * bar, keyed by the same string the result list uses (`app:<path>`,
 * `file:<path>`, `tool:<id>`, `web`).
 *
 * Field names are snake_case because they cross from Rust verbatim.
 */
export interface UsageEntry {
  count: number;
  last_used_ms: number;
}

export type Usage = Record<string, UsageEntry>;

/**
 * The usage key for an app, as one function rather than a template literal at
 * every call site.
 *
 * The prefix is what keeps an app and a file of the same path apart, and it is
 * load-bearing in a way that is easy to miss: anything that records a launch
 * under a bare path writes a key nothing else ever reads, so the launch counts
 * and the thing ranking by them quietly stop being about the same apps.
 */
export const appKey = (path: string) => keyFor("app", path);

const DAY = 86_400_000;

/**
 * The most a usage boost can add, in the same units the fuzzy scorer emits
 * (+8 for a word-boundary start, +4 consecutive, +2 per matched character).
 *
 * A cap is the whole reason this feels smart rather than broken: without one, a
 * heavily-used entry would win every query it matched at all, however badly.
 *
 * Raised from 8 once the orphaned keys were migrated. At 8 the boost could not
 * break the ties it exists to break — real counts of 1 to 9 produced boosts of
 * 1 to 3 against scores in the twenties.
 */
export const BOOST_CAP = 14;

/** Weight for something last used `ageMs` ago. Bucketed, because the precision
 *  a continuous curve would buy is not precision anyone can perceive. */
export function decay(ageMs: number): number {
  if (ageMs < DAY) return 1;
  if (ageMs < 7 * DAY) return 0.7;
  if (ageMs < 30 * DAY) return 0.4;
  return 0.15;
}

export function boost(entry: UsageEntry | undefined, now: number): number {
  if (!entry) return 0;
  // A future timestamp means the clock moved, not that the entry is ancient.
  const age = Math.max(0, now - entry.last_used_ms);
  // Logarithmic in the count: the step from never-opened to opened-twice should
  // say more than the step from forty times to fifty, and a linear count with a
  // cap spends its whole range in the first few launches.
  const weight = 5 * Math.log2(entry.count + 1);
  return Math.min(BOOST_CAP, weight * decay(age));
}

/**
 * Final ordering: match quality plus a capped usage boost, best first.
 *
 * `sort` is stable in every engine this runs on, so entries that tie keep the
 * order their caller gave them.
 */
export function rankByFrecency<T>(
  scored: Scored<T>[],
  keyOf: (item: T) => string,
  usage: Usage,
  now: number,
  /** Applied only when total scores are level. Lower sorts first. */
  tiebreak: (item: T) => number = () => 0,
): T[] {
  return scored
    .map((entry) => ({
      item: entry.item,
      total: entry.score + boost(usage[keyOf(entry.item)], now),
    }))
    .sort((a, b) => b.total - a.total || tiebreak(a.item) - tiebreak(b.item))
    .map((entry) => entry.item);
}
