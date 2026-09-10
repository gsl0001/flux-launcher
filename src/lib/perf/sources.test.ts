import { beforeEach, describe, expect, it } from "vitest";

import { buildResults } from "../buildResults";
import { CAPACITY, percentile } from "../perf";
import type { AnySource } from "../sources/types";
import {
  SOURCE_BUDGET_MS,
  SYNC_BUDGET_MS,
  SYNC_SOURCE_BUDGET_MS,
  recordSourceLatency,
  recordSyncTotal,
  resetSourceLatency,
  sourceBudgetMs,
  sourceReport,
  sourceSamples,
  syncTotalReport,
} from "./sources";

/**
 * A source that costs `costMs` — as CPU when `spin`, as a wait otherwise.
 *
 * The distinction is the whole of what the ring measures. A synchronous source
 * is charged for the thread it occupies; a source that is waiting on another
 * process is charged for the wait. Both shapes are needed to say that the two
 * are told apart. `spin` doubles as the declared synchronicity, because the two
 * always agree in a real source: occupying the thread is what in-process means.
 */
const stubSource = (kind: AnySource["kind"], costMs = 0, spin = true): AnySource => ({
  kind,
  synchronous: spin,
  fields: (item) => ({ searchText: [String(item)] }),
  load: async () => {
    if (costMs > 0) {
      if (spin) {
        const until = performance.now() + costMs;
        while (performance.now() < until) {
          /* Occupying the thread is the point. */
        }
      } else {
        await new Promise((r) => setTimeout(r, costMs));
      }
    }
    return [kind];
  },
  toResult: (item) => ({
    key: `${kind}:${String(item)}`,
    kind,
    title: String(item),
    searchText: [String(item)],
    primary: async () => {},
  }),
});

describe("per-source latency (SI-88)", () => {
  beforeEach(() => resetSourceLatency());

  it("reports nothing before anything has been measured", () => {
    expect(sourceReport()).toEqual([]);
    expect(syncTotalReport()).toEqual({ p50: undefined, p99: undefined, samples: 0 });
  });

  /**
   * SI-88's acceptance: "a test asserts the values are read from the ring
   * buffer rather than from constants".
   *
   * Two different samples through the same kind, and the reported percentiles
   * move with them. A constant would answer the same both times.
   */
  it("the numbers move with the samples", () => {
    recordSourceLatency("app", 1);
    recordSourceLatency("app", 3);
    const first = sourceReport()[0];
    expect(first.p50).toBe(percentile([1, 3], 50));
    expect(first.p99).toBe(3);
    expect(first.samples).toBe(2);

    recordSourceLatency("app", 50);
    const second = sourceReport()[0];
    expect(second.p99).toBe(50);
    expect(second.samples).toBe(3);
    expect(second.budgetMs).toBe(SOURCE_BUDGET_MS.app);
  });

  it("keeps one ring per kind, at the shared 500-entry capacity", () => {
    recordSourceLatency("app", 1);
    recordSourceLatency("window", 9);
    expect(sourceReport().map((r) => r.kind)).toEqual(["app", "window"]);
    for (let i = 0; i < CAPACITY + 10; i += 1) recordSourceLatency("app", i);
    expect(sourceSamples("app")).toHaveLength(CAPACITY);
    expect(sourceSamples("window")).toEqual([9]);
  });

  it("SI-85's total is one epoch's sum, not a sum of per-source worst cases", () => {
    recordSyncTotal(4);
    recordSyncTotal(6);
    expect(syncTotalReport()).toEqual({ p50: 4, p99: 6, samples: 2 });
  });

  it("every kind has a budget, and the in-process ones do not sum to the frame", () => {
    const inProcess = ["app", "tool", "window", "setting", "snippet", "action", "clip"] as const;
    for (const kind of inProcess) expect(SOURCE_BUDGET_MS[kind]).toBeGreaterThan(0);
    const sum = inProcess.reduce((n, kind) => n + SOURCE_BUDGET_MS[kind], 0);
    // 26 ms of individual ceilings against a 16 ms frame: SI-85 is a hard sum
    // over one epoch and deliberately tighter than the per-source table allows,
    // which is the thing a reader of the two tables has to be told once.
    expect(sum).toBeGreaterThan(SYNC_BUDGET_MS);
  });

  /**
   * The recents ledger's regression, as a budget rather than as a note.
   *
   * It produces `file` rows from an array in memory, so SI-84's helper-index
   * row is not its ceiling: measured against 25 ms it could spend six times a
   * frame and pass. Synchronicity is the source's own property, so the budget
   * follows it rather than following the kind.
   */
  it("an in-process file source is held to 4 ms, not the file index's 25", () => {
    expect(sourceBudgetMs("file", true)).toBe(SYNC_SOURCE_BUDGET_MS.file);
    expect(sourceBudgetMs("file", true)).toBeLessThan(SOURCE_BUDGET_MS.file);
    expect(sourceBudgetMs("file", false)).toBe(SOURCE_BUDGET_MS.file);
    // Every other kind has one shape of source, so the two tables agree.
    expect(sourceBudgetMs("app", true)).toBe(SOURCE_BUDGET_MS.app);
  });

  it("a ring fed by both shapes is reported against the looser ceiling", () => {
    recordSourceLatency("file", 1, true);
    expect(sourceReport()[0].budgetMs).toBe(SYNC_SOURCE_BUDGET_MS.file);
    recordSourceLatency("file", 1, false);
    expect(sourceReport()[0].budgetMs).toBe(SOURCE_BUDGET_MS.file);
    expect(sourceReport()[0].synchronous).toBe(false);
  });
});

describe("the pool records around each load (SI-88)", () => {
  beforeEach(() => resetSourceLatency());

  it("records one sample per asked source per epoch", async () => {
    await buildResults({
      query: "app",
      sources: [stubSource("app"), stubSource("window")],
      usage: {} as never,
      now: 0,
      openPath: () => {},
    });
    expect(sourceReport().map((r) => [r.kind, r.samples])).toEqual([
      ["app", 1],
      ["window", 1],
    ]);
    expect(syncTotalReport().samples).toBe(1);
  });

  it("a source that was not asked records nothing rather than a zero", async () => {
    const late: AnySource = { ...stubSource("file"), minQueryLength: 4 };
    await buildResults({
      query: "ap",
      sources: [stubSource("app"), late],
      usage: {} as never,
      now: 0,
      openPath: () => {},
    });
    expect(sourceReport().map((r) => r.kind)).toEqual(["app"]);
  });

  it("a source that occupies the thread lands in its ring and in the total", async () => {
    await buildResults({
      query: "window",
      sources: [stubSource("app"), stubSource("window", 20)],
      usage: {} as never,
      now: 0,
      openPath: () => {},
    });
    const window = sourceReport().find((r) => r.kind === "window");
    expect(window?.p99).toBeGreaterThanOrEqual(15);
    expect(syncTotalReport().p99).toBeGreaterThanOrEqual(15);
  });

  /**
   * The asynchronous kinds are excluded from SI-85's sum by kind, not by how
   * long they took: a fast helper round trip is still not on the frame. And
   * because it is out of process, it is charged for its wait — the assertion
   * below is that the wait was recorded and that it stayed out of the total.
   */
  it("an asynchronous source is charged its wait and left out of the total", async () => {
    await buildResults({
      query: "file",
      sources: [stubSource("file", 20, false)],
      usage: {} as never,
      now: 0,
      openPath: () => {},
    });
    expect(sourceSamples("file")).toHaveLength(1);
    expect(sourceSamples("file")[0]).toBeGreaterThanOrEqual(15);
    expect(syncTotalReport().p99).toBe(0);
  });
});
