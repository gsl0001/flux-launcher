import type { ResultKind } from "../kinds.ts";
import { CAPACITY, Ring, percentile } from "../perf.ts";

/**
 * SI-88's per-source instrumentation, and the SI-84 / SI-85 budgets it is
 * measured against.
 *
 * One ring per source kind, written by the pool around each `load()` and read
 * by two callers and only two: Settings → Advanced (ST-17, PA-31) and the
 * benchmark CI gates on (SI-95). "The numbers shown are measured, never
 * estimated" is SI-88's wording, and it is enforced by there being no second
 * path to a per-source latency in the tree.
 *
 * The ring is `perf.ts`'s, not a copy: PA-31's "one implementation, not two"
 * covers the percentile *and* the buffer it is taken over, and a second ring
 * with a different capacity would make the panel's p99 and CI's p99 two
 * different claims wearing one name.
 */

/**
 * SI-85: every source marked "in-process, pure" must together complete within
 * one frame, because they run on the keystroke path before the first paint.
 */
export const SYNC_BUDGET_MS = 16;

/**
 * SI-84's table, per source kind, as a p99 ceiling in milliseconds.
 *
 * Keyed by `ResultKind` rather than by the table's prose labels: the pool knows
 * a source by its kind, and a lookup that needed a mapping table in between
 * would be a place for a source to go unbudgeted. SI-84's first row covers
 * three kinds — "Apps, tools, `/commands`" — which share its 4 ms.
 */
export const SOURCE_BUDGET_MS: Readonly<Record<ResultKind, number>> = {
  app: 4,
  tool: 4,
  window: 4,
  setting: 4,
  snippet: 2,
  action: 2,
  clip: 6,
  file: 25,
  // SI-84's own row, at the bottom of the table: in-process inference, and
  // Horizon 3. Budgeted here so that landing it cannot land unbudgeted.
  semantic: 250,
};

/**
 * The same table for a source that answers in-process, where it differs.
 *
 * Only `file` does. SI-84's file row is the helper index at 25 ms, and the
 * recents ledger is not that: it is an in-memory array on the keystroke path
 * that happens to produce `file` rows. A source that declares itself
 * synchronous is held to 4 ms instead, the value SI-84 gives every in-process
 * row it does not tighten further.
 *
 * Which sources are synchronous is `ResultSource.synchronous`, not a list of
 * kinds here: "in-process, pure" is a fact about an implementation, and only
 * the implementation knows it. The list of kinds this replaces got the recents
 * ledger wrong in both directions at once — out of SI-85's sum, and held to the
 * helper index's ceiling.
 */
export const SYNC_SOURCE_BUDGET_MS: Partial<Record<ResultKind, number>> = { file: 4 };

/** The ceiling one source's p99 is held to (SI-84). */
export function sourceBudgetMs(kind: ResultKind, synchronous: boolean): number {
  return (synchronous ? SYNC_SOURCE_BUDGET_MS[kind] : undefined) ?? SOURCE_BUDGET_MS[kind];
}

/** One source's measured latency, as ST-17's Performance card renders it. */
export interface SourceLatency {
  kind: ResultKind;
  p50?: number;
  p99?: number;
  samples: number;
  /** SI-84's ceiling, so the panel can say what the number is being held to. */
  budgetMs: number;
  /** Whether every sample in this ring came from an in-process, pure source,
   *  which is what chose the budget above. */
  synchronous: boolean;
}

/**
 * One ring per kind, and whether every source that fed it was synchronous.
 *
 * A kind served by two sources of different shapes — the recents ledger and the
 * helper file index, once it lands — shares one ring, and is then reported
 * against the looser of the two ceilings, because a ring holding both is not a
 * measurement of either alone. SI-85's sum does not come through here: the pool
 * adds up its own per-source elapsed times, so a synchronous source still
 * counts towards the frame where its kind's ring is mixed.
 */
const rings = new Map<ResultKind, { ring: Ring; synchronous: boolean }>();

/**
 * SI-88's recording point: called by the pool around each source's `load()`.
 *
 * A source that was not asked this epoch records nothing rather than a zero.
 * The difference matters at the p99: a pool where four of seven sources are
 * below their minimum query length would otherwise report four rings full of
 * zeroes and a p99 that describes the sources that did not run.
 */
export function recordSourceLatency(kind: ResultKind, ms: number, synchronous = false): void {
  let entry = rings.get(kind);
  if (entry === undefined) {
    entry = { ring: new Ring(CAPACITY), synchronous };
    rings.set(kind, entry);
  }
  entry.synchronous &&= synchronous;
  entry.ring.push(ms);
}

/** The samples behind one kind's numbers, oldest first. For the benchmarks,
 *  which assert over the whole run rather than over a percentile of it. */
export function sourceSamples(kind: ResultKind): number[] {
  return rings.get(kind)?.ring.samples() ?? [];
}

/** SI-88's read: p50 and p99 per source, measured, in a stable order. */
export function sourceReport(): SourceLatency[] {
  return [...rings.entries()]
    .map(([kind, { ring, synchronous }]) => {
      const samples = ring.samples();
      return {
        kind,
        p50: percentile(samples, 50),
        p99: percentile(samples, 99),
        samples: samples.length,
        budgetMs: sourceBudgetMs(kind, synchronous),
        synchronous,
      };
    })
    .sort((a, b) => a.kind.localeCompare(b.kind));
}

/**
 * SI-85's number: the p99 of the *sum* of the synchronous sources per epoch.
 *
 * Taken over the epoch, not as a sum of the per-source p99s. Those are three
 * different queries' worst cases added together, which is a number no keystroke
 * ever cost; SI-85's budget is a claim about one frame, so the sample has to be
 * one frame's total. `syncTotal` is fed by `recordSyncTotal` below, which the
 * pool calls once per epoch with the sum it just measured.
 */
const syncTotals = new Ring(CAPACITY);

export function recordSyncTotal(ms: number): void {
  syncTotals.push(ms);
}

export function syncTotalReport(): { p50?: number; p99?: number; samples: number } {
  const samples = syncTotals.samples();
  return {
    p50: percentile(samples, 50),
    p99: percentile(samples, 99),
    samples: samples.length,
  };
}

/** Test seam. The rings are session-scoped state, so a benchmark that asserts
 *  a p99 has to be able to start from a known one. */
export function resetSourceLatency(): void {
  rings.clear();
  syncTotals.clear();
}
