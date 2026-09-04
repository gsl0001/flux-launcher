/// <reference types="node" />
import { beforeAll, describe, expect, it } from "vitest";

import { buildResults } from "../buildResults";
import {
  fixtureApps,
  fixtureClips,
  fixtureSettings,
  fixtureUsage,
  fixtureWindows,
} from "../__fixtures__";
import type { AppEntry, ClipRow, Snippet, WindowInfo } from "../commands";
import type { ResultKind } from "../kinds";
import { createActionSource } from "../sources/actions";
import { appSource } from "../sources/apps";
import { clipSource } from "../sources/clips";
import { defaultSources } from "../sources/index";
import { settingsSource } from "../sources/settings";
import { snippetSource } from "../sources/snippets";
import { toolSource, toolKey, type ToolEntry } from "../sources/tools";
import { windowSource } from "../sources/windows";
import type { AnySource } from "../sources/types";
import { CAPACITY } from "../perf";
import { writeBenchFields, writeBenchSources } from "./benchOutput";
import {
  SOURCE_BUDGET_MS,
  SYNC_BUDGET_MS,
  resetSourceLatency,
  sourceReport,
  syncTotalReport,
  type SourceLatency,
} from "./sources";

/**
 * SI-84 and SI-85's acceptance, as a gate rather than a note (SI-95).
 *
 * Skipped unless `FLUX_BENCH=1`. A latency assertion in the ordinary suite is a
 * test that fails when somebody else's build is compiling, and a flaky gate is
 * a gate people learn to re-run; CI arms it deliberately, on the fixed runner
 * the `perf` job names.
 *
 * *The corpus, and where it is smaller than SI-85's.* SI-85 asks for "5k apps,
 * 700 settings, 200 windows, 2000 clips, 500 snippets". SI-89 commits 230 apps,
 * the shipped catalogue (~320 entries), ~40 windows and 200 clips, and there
 * are no committed snippets at all. Rather than commit five corpora nobody can
 * review, each is repeated to the size SI-85 names, with the repetition made
 * distinct by index so the scorer cannot dedupe its way out of the work. What
 * that buys and what it does not is the same trade `scaledFiles` documents: the
 * volume is SI-85's, the variety of names is the seed's.
 */
const BENCH = process.env.FLUX_BENCH === "1";

/** One warm-up epoch per source before the measured ones: the first call
 *  through a code path is measuring the JIT, not the source. */
const WARMUP = 50;
/** The ring's capacity, so the p99 is taken over a full buffer — the same
 *  sample size the panel shows and CI asserts (PA-31). */
const EPOCHS = CAPACITY;

/** The queries the epochs cycle through: a one-character query is the widest
 *  and a full word the narrowest, and a p99 over only one of them describes
 *  half the keyboard. */
const QUERIES = ["c", "ch", "chr", "chrome", "co", "cod", "code", "set", "settings", "power o"];

const repeat = <T>(seed: T[], to: number, tag: (item: T, i: number) => T): T[] => {
  const out: T[] = [];
  for (let i = 0; out.length < to; i += 1) out.push(tag(seed[i % seed.length], i));
  return out;
};

let apps: AppEntry[];
let windows: WindowInfo[];
let clips: ClipRow[];
let snippets: Snippet[];
let tools: ToolEntry[];
let settings: AnySource;

beforeAll(() => {
  apps = repeat(fixtureApps(), 5000, (app, i) =>
    i < fixtureApps().length ? app : { ...app, name: `${app.name} ${i}`, path: `${app.path}.${i}` },
  );
  windows = repeat(fixtureWindows(), 200, (w, i) => ({
    ...w,
    hwnd: w.hwnd + i * 0x1000,
    z_order: i,
    title: i < fixtureWindows().length ? w.title : `${w.title} ${i}`,
  }));
  clips = repeat(fixtureClips(), 2000, (clip, i) => ({ ...clip, id: `${clip.id}-${i}` }));
  snippets = Array.from({ length: 500 }, (_, i) => ({
    id: `sn-${i}`,
    trigger: `t${i}`,
    name: `Snippet ${i} code chrome settings`.slice(0, 30),
    body: "body",
    case_sensitive: false,
    word_boundary: true,
    enabled: true,
    created_ms: 0,
    last_used_ms: 0,
    use_count: 0,
  }));
  tools = [
    { key: toolKey("flux-settings"), name: "Flux Settings", detail: "Flux", run: () => {}, keepOpen: true },
  ];
  const catalogue = repeat(fixtureSettings(), 700, (entry, i) =>
    i < fixtureSettings().length ? entry : { ...entry, id: `${entry.id}-${i}`, title: `${entry.title} ${i}` },
  );
  settings = { ...settingsSource, load: async () => catalogue } as AnySource;
});

/**
 * The pool the epochs are run against, over one corpus.
 *
 * Taken as an argument rather than read from the module's own corpus so that
 * `sourceKinds` can build the same pool over empty arrays at collection time,
 * before `beforeAll` has filled them. The two callers therefore cannot drift:
 * a source added here is measured *and* asserted, which is what a hand-kept
 * list of kinds could not promise: the action source sat in `defaultSources`
 * and outside this pool, budgeted at 2 ms and never measured against it.
 */
const poolOver = (corpus: Corpus): AnySource[] => [
  appSource(corpus.apps, () => {}),
  windowSource(corpus.windows, {
    apps: corpus.apps,
    switchTo: async () => ({ outcome: "focused", steps: 4 }),
  }),
  toolSource(corpus.tools),
  corpus.settings,
  snippetSource(corpus.snippets),
  // SI-19's shape: the two COM calls are `warm()`'s, and `load` answers from
  // what they left. The cache is empty here and stays empty, so what is
  // measured is the keystroke path, which is the thing SI-85 budgets.
  createActionSource(undefined, false),
  // CL-16 keeps the clipboard out of the general pool, but SI-84 budgets it all
  // the same, so it is measured in the pool it actually runs in: clipboard
  // mode, which asks exactly this source and no other.
  clipSource("chr", { load: async () => corpus.clips } as never),
];

interface Corpus {
  apps: AppEntry[];
  windows: WindowInfo[];
  clips: ClipRow[];
  snippets: Snippet[];
  tools: ToolEntry[];
  settings: AnySource;
}

const pool = (): AnySource[] =>
  poolOver({ apps, windows, clips, snippets, tools, settings });

/**
 * How many measured rounds the reported number is the median of (T19).
 *
 * One round of `EPOCHS` epochs was the whole measurement, and a single machine
 * was observed to produce a 2.38x spread on the synchronous total between two
 * such rounds — a spread SI-95's regression gate cannot tell from a code
 * change. Three rounds and the middle one throws away the round that landed
 * while something else on the box was busy, without pretending the fastest
 * round is the truth the way a minimum would.
 */
const ROUNDS = 3;

/** The middle value, for an odd `ROUNDS`. */
const median = (values: number[]): number =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

describe.skipIf(!BENCH)("per-source budgets (SI-84, SI-85, SI-95)", () => {
  /** The medianed rows and total, which every assertion below reads instead of
   *  the rings: the rings hold the last round only. */
  let sources: SourceLatency[] = [];
  let syncTotal: { p99: number; samples: number } = { p99: 0, samples: 0 };

  beforeAll(async () => {
    const usage = fixtureUsage();
    const epochs = async (count: number) => {
      for (let i = 0; i < count; i += 1) {
        await buildResults({
          query: QUERIES[i % QUERIES.length],
          sources: pool(),
          usage,
          now: 0,
          openPath: () => {},
        });
      }
    };

    await epochs(WARMUP);

    const rounds: SourceLatency[][] = [];
    const totals: Array<{ p50?: number; p99?: number; samples: number }> = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      resetSourceLatency();
      await epochs(EPOCHS);
      rounds.push(sourceReport());
      totals.push(syncTotalReport());
    }

    // Every round measures the same pool, so the kinds are the same in each;
    // taken from the first rather than unioned, so a kind that appeared in one
    // round only would be a missing row somebody notices rather than a median
    // of one.
    sources = rounds[0].map((row) => {
      const across = rounds.map(
        (r) => r.find((s) => s.kind === row.kind) ?? { p50: undefined, p99: undefined, samples: 0 },
      );
      return {
        ...row,
        p50: median(across.map((s) => s.p50 ?? 0)),
        p99: median(across.map((s) => s.p99 ?? 0)),
        samples: median(across.map((s) => s.samples)),
      };
    });
    syncTotal = {
      p99: median(totals.map((t) => t.p99 ?? 0)),
      samples: median(totals.map((t) => t.samples)),
    };

    writeBenchSources(sources);
    writeBenchFields({
      sync_sources_p99: { value: syncTotal.p99, samples: syncTotal.samples },
    });
  }, 1_800_000);

  it("every source that ran has a measured p99", () => {
    expect(sources.length).toBeGreaterThan(0);
    for (const source of sources) {
      expect(source.samples).toBeGreaterThan(0);
      expect(source.p99).toBeDefined();
    }
  });

  it.each(sourceKinds())("the %s source is inside its SI-84 budget", (kind) => {
    const measured = sources.find((s) => s.kind === kind);
    // A source with no samples did not run, and a budget nothing exercised is
    // not a budget that passed — SI-95's regression gate has to be able to tell
    // "fast" from "absent".
    expect(measured, `${kind} recorded no samples`).toBeDefined();
    expect(measured?.p99).toBeLessThanOrEqual(SOURCE_BUDGET_MS[kind]);
  });

  it("the synchronous sources together fit one frame (SI-85)", () => {
    expect(syncTotal.samples).toBe(EPOCHS);
    expect(syncTotal.p99).toBeLessThanOrEqual(SYNC_BUDGET_MS);
  });
});

/**
 * The kinds the pool above actually registers, derived from it.
 *
 * Derived rather than written down, so that adding a source to `poolOver` adds
 * a budget assertion for it in the same commit. The empty corpus is enough:
 * every source names its kind on construction, and nothing here loads.
 */
function sourceKinds(): ResultKind[] {
  return [...new Set(poolOver(EMPTY_CORPUS).map((source) => source.kind))];
}

/** Enough for a construction: every source names its kind on construction, and
 *  nothing here loads. */
const EMPTY_CORPUS: Corpus = {
  apps: [],
  windows: [],
  clips: [],
  snippets: [],
  tools: [],
  settings: settingsSource as AnySource,
};

/**
 * The bench pool against the pool the app actually registers.
 *
 * `sourceKinds` derives the budget assertions from `poolOver`, which keeps
 * *this file* honest: a source added here is measured and asserted together.
 * What it cannot see is a source added to `defaultSources` and not here — which
 * is exactly how the action source came to sit in the shipped pool, budgeted at
 * 2 ms and never measured against it. This is the other direction, so that gap
 * cannot open again silently.
 *
 * Runs outside `describe.skipIf(BENCH)`: it constructs sources and compares
 * kinds, which costs nothing and is worth knowing on every ordinary run rather
 * than only on the days CI arms the benchmarks.
 */
describe("the bench pool covers the pool the app registers (SI-84)", () => {
  /**
   * The two differences, each with the reason it is one. A difference that is
   * not on this list fails, and so does an entry here that has stopped being a
   * difference — a stale exemption is how the first gap survived.
   */
  const DECLARED: ReadonlyArray<{ kind: ResultKind; only: "bench" | "app"; why: string }> = [
    {
      kind: "clip",
      only: "bench",
      why: "CL-16 keeps the clipboard out of the general pool, so `defaultSources` never registers it. SI-84 budgets it all the same, and it is measured here in the pool it actually runs in: clipboard mode.",
    },
    {
      kind: "file",
      only: "app",
      why: "the recents ledger. PA-27's keystroke benchmark measures it, over `scaledFiles`' 250,000 rows, which is the corpus SI-84's file row is about; a second copy of it at this file's SI-85 corpus sizes would measure a smaller ledger and call it the same budget.",
    },
  ];

  const appKinds = () =>
    new Set(
      defaultSources({
        apps: [],
        recents: [],
        tools: [],
        launchApp: () => {},
        openPath: () => {},
      }).map((source) => source.kind),
    );

  it("registers the same kinds, apart from the two that are declared", () => {
    const bench = new Set(sourceKinds());
    const app = appKinds();
    const benchOnly = [...bench].filter((kind) => !app.has(kind));
    const appOnly = [...app].filter((kind) => !bench.has(kind));
    expect(benchOnly.sort()).toEqual(
      DECLARED.filter((d) => d.only === "bench")
        .map((d) => d.kind)
        .sort(),
    );
    expect(appOnly.sort()).toEqual(
      DECLARED.filter((d) => d.only === "app")
        .map((d) => d.kind)
        .sort(),
    );
  });

  it("gives every declared difference a reason", () => {
    for (const entry of DECLARED) {
      expect(entry.why.trim().length, entry.kind).toBeGreaterThan(40);
    }
  });

  /** And every kind on either side has a budget, which is what the assertions
   *  above are ultimately protecting. */
  it("budgets every kind either pool registers", () => {
    for (const kind of new Set([...sourceKinds(), ...appKinds()])) {
      expect(SOURCE_BUDGET_MS[kind], `${kind} has no SI-84 budget`).toBeGreaterThan(0);
    }
  });
});
