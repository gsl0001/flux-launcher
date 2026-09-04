/// <reference types="node" />
import { beforeAll, describe, expect, it } from "vitest";

import { buildResults } from "../buildResults";
import { FILE_SCALE, fixtureApps, fixtureUsage, fixtureWindows, scaledFiles } from "../__fixtures__";
import type { RecentFile } from "../commands";
import { score as matchScore } from "../fuzzy";
import { keystroke, painted, report, reset } from "../perf";
import { appSource } from "../sources/apps";
import { toolSource, toolKey, type ToolEntry } from "../sources/tools";
import { windowSource } from "../sources/windows";
import type { AnySource } from "../sources/types";
import { writeBenchFields } from "./benchOutput";
import { perfField } from "./report";
import { resetSourceLatency, sourceReport } from "./sources";

/**
 * PA-27's acceptance, scripted: "a scripted run types a 12-character query at
 * 40 ms intervals against an index of 250,000 files and asserts p99 ≤ 32 ms".
 *
 * Skipped unless `FLUX_BENCH=1`, for `sources.bench.test.ts`'s reason.
 *
 * *What the timer covers, and why the file corpus is not inside it.* PA-27
 * stops the clock at the paint that rendered the result list for the keystroke.
 * The file index is not on that path: SI-84 puts it behind helper IPC with a
 * 25 ms budget and a 120 ms deadline, and SI-73–75 append its rows to a list
 * that is already on screen. So the harness drives `painted()` from the first
 * partial the pool emits — the synchronous sources' list, which is the one the
 * user sees — and the 250,000-record corpus is searched by a source whose cost
 * lands in SI-84's `file` ring instead. A harness that scored a quarter of a
 * million rows inside the keystroke sample would be measuring an architecture
 * Flux does not have and would report a number no user experiences.
 */
const BENCH = process.env.FLUX_BENCH === "1";

/**
 * PA-27's script: twelve characters, 40 ms apart.
 *
 * Every prefix of it matches something in the corpus, which is not decoration.
 * A prefix that matches nothing produces no paint, so the pool never closes
 * that keystroke's timer and the run silently records eleven samples where the
 * script typed twelve — a harness measuring fewer keystrokes than it claims.
 */
const QUERY = "microsoft ed";
const KEYSTROKE_MS = 40;

/**
 * The one keystroke that is not an extension of the one before it.
 *
 * Every character of `QUERY` grows the query, so every epoch after the first
 * re-scores the previous one's survivors (SI-84's narrowing) and the widest
 * scan PA-27 measured was the first character's. A backspace drops the
 * narrowing and rescans the corpus, which is the expensive shape a user
 * produces constantly, and it belongs inside p99 rather than outside it,
 * because it is the case a regression in the full scan would show up in.
 *
 * Placed after the eighth character so that what is rescanned is a real
 * corpus's worth of rows, and the prefix it lands on still matches.
 */
const BACKSPACE_AFTER = 8;

/** Twelve characters plus the backspace and the retype of the character it
 *  removed. */
const KEYSTROKES = QUERY.length + 2;
/** Twelve runs, so the ring holds 168 samples rather than one run's fourteen:
 *  a p99 over fourteen samples is the worst of fourteen, which is a maximum
 *  with a percentile's name on it. */
const RUNS = 12;

/**
 * How many measured rounds of `RUNS` the reported p50 and p99 are the median of
 * (T19).
 *
 * One round was the whole measurement, and one round of a benchmark on a shared
 * machine carries the machine's spread into SI-95's regression gate, which then
 * cannot tell a busy runner from a slower keystroke path. Three rounds and the
 * middle one drops the round that landed badly without treating the fastest as
 * the truth.
 */
const ROUNDS = 3;

/** The middle value, for an odd `ROUNDS`. */
const median = (values: number[]): number =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The field list is the one budget table; a field that lost its ceiling would
 *  otherwise make this assertion silently vacuous. */
const budgetOf = (name: Parameters<typeof perfField>[0]): number => {
  const budget = perfField(name).budget;
  if (budget === undefined) throw new Error(`perf: ${name} has no budget`);
  return budget;
};

let corpus: RecentFile[];
let apps = fixtureApps();
let tools: ToolEntry[];

beforeAll(() => {
  corpus = scaledFiles();
  apps = fixtureApps();
  tools = [
    { key: toolKey("flux-settings"), name: "Flux Settings", detail: "Flux", run: () => {}, keepOpen: true },
  ];
}, 300_000);

/**
 * The file index as the pool sees it: an asynchronous source that searches the
 * corpus and answers with at most `limit` rows.
 *
 * The scan is the helper's work, not the webview's, and it is here rather than
 * in a fake because SI-84's 25 ms budget is about a real search over a real
 * corpus. What it costs is recorded against the `file` kind; what it must not
 * do is land inside PA-27's sample, and the ordering above is what keeps it out.
 */
const fileSource = (query: string): AnySource => ({
  kind: "file",
  load: async (_signal, limit = 50) => {
    // The helper is another process, so its search is not on the webview's
    // thread. Yielding first is what makes that true here: an `async` body with
    // no `await` in it runs to completion synchronously at dispatch, which
    // would put the whole scan inside the keystroke sample and report the
    // frontend as costing what the index costs.
    await new Promise((r) => setTimeout(r, 0));
    const needle = query.trim().toLowerCase();
    const best: Array<{ file: RecentFile; score: number }> = [];
    for (const file of corpus) {
      const s = matchScore(needle, file.name);
      if (s === null) continue;
      best.push({ file, score: s });
    }
    best.sort((a, b) => b.score - a.score);
    return best.slice(0, limit).map((b) => b.file);
  },
  fields: (item) => ({ searchText: [(item as RecentFile).name] }),
  toResult: (item) => {
    const file = item as RecentFile;
    return {
      key: `file:${file.path}`,
      kind: "file",
      title: file.name,
      subtitle: file.path,
      searchText: [file.name],
      primary: async () => {},
    };
  },
});

describe.skipIf(!BENCH)("keystroke to paint (PA-27, SI-95)", () => {
  let samples: number[] = [];
  /** The last round's counts, which is what the rings hold once the loop below
   *  is done: each round resets them, so a count is a count of one round. */
  let keystrokeSamples = 0;
  let fileSamples = 0;

  beforeAll(async () => {
    const usage = fixtureUsage();
    const windows = fixtureWindows();

    /** One keystroke, timed end to end: the key, the epoch, the first paint. */
    const type = async (key: string, query: string) => {
      // PA-27's timer start: the first statement of the keydown handler.
      keystroke({ key });
      let stopped = false;
      await buildResults({
        query,
        sources: [
          appSource(apps, () => {}),
          windowSource(windows, { apps, switchTo: async () => ({ outcome: "focused", steps: 4 }) }),
          toolSource(tools),
          fileSource(query),
        ],
        usage,
        now: 0,
        openPath: () => {},
        onPartial: () => {
          if (stopped) return;
          stopped = true;
          // The fake rAF: PA-27 takes the delta in the frame callback that
          // follows the commit, and a bench has no compositor to wait for.
          // Running the callback inline is the earliest a frame could fire,
          // which makes this the optimistic end of the measurement and says
          // so rather than pretending otherwise.
          painted((cb) => cb());
        },
      });
      await sleep(KEYSTROKE_MS);
    };

    const rounds: Array<ReturnType<typeof report>> = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      reset();
      resetSourceLatency();
      for (let run = 0; run < RUNS; run += 1) {
        let query = "";
        for (let at = 0; at < QUERY.length; at += 1) {
          query += QUERY[at];
          await type(QUERY[at], query);
          if (at === BACKSPACE_AFTER - 1) {
            query = query.slice(0, -1);
            await type("Backspace", query);
            query += QUERY[at];
            await type(QUERY[at], query);
          }
        }
      }
      rounds.push(report());
      keystrokeSamples = rounds[round].keystroke_samples;
      fileSamples = sourceReport().find((s) => s.kind === "file")?.samples ?? 0;
    }

    samples = [
      median(rounds.map((r) => r.keystroke_p50 ?? 0)),
      median(rounds.map((r) => r.keystroke_p99 ?? 0)),
    ];
    writeBenchFields({
      keystroke_p50: { value: samples[0], samples: keystrokeSamples },
      keystroke_p99: { value: samples[1], samples: keystrokeSamples },
    });
  }, 1_800_000);

  it("the corpus is PA-27's 250,000 files", () => {
    expect(corpus).toHaveLength(250_000);
    expect(FILE_SCALE).toBe(50);
  });

  it("every keystroke of every run was measured", () => {
    expect(keystrokeSamples).toBe(RUNS * KEYSTROKES);
  });

  it("p50 is inside PA-27's 8 ms", () => {
    expect(samples[0]).toBeLessThanOrEqual(budgetOf("keystroke_p50"));
  });

  it("p99 is inside PA-27's 32 ms", () => {
    expect(samples[1]).toBeLessThanOrEqual(budgetOf("keystroke_p99"));
  });

  /**
   * The index answered every keystroke: a keystroke path with nothing behind it
   * is not what PA-27 measures.
   *
   * Its *latency* is deliberately not asserted here. SI-84 budgets the file
   * source at 25 ms over a helper IPC that SI-45–SI-59 has not built yet, and
   * what this harness has instead is a linear scan of the corpus standing in
   * for an index. Holding a stand-in to the real source's budget would either
   * fail for a reason nobody can fix or pass and be quoted as if the index had
   * been measured. It is recorded as unmeasured instead (RL-1).
   */
  it("the index answered every keystroke", () => {
    expect(fileSamples).toBe(RUNS * KEYSTROKES);
  });

});
