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
 * list of kinds could not promise — the action source sat in `defaultSources`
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
  // measured is the keystroke path — which is the thing SI-85 budgets.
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

describe.skipIf(!BENCH)("per-source budgets (SI-84, SI-85, SI-95)", () => {
  beforeAll(async () => {
    const usage = fixtureUsage();
    for (let i = 0; i < WARMUP; i += 1) {
      await buildResults({
        query: QUERIES[i % QUERIES.length],
        sources: pool(),
        usage,
        now: 0,
        openPath: () => {},
      });
    }
    resetSourceLatency();
    for (let i = 0; i < EPOCHS; i += 1) {
      await buildResults({
        query: QUERIES[i % QUERIES.length],
        sources: pool(),
        usage,
        now: 0,
        openPath: () => {},
      });
    }
    writeBenchSources(sourceReport());
    const total = syncTotalReport();
    if (total.p99 !== undefined) {
      writeBenchFields({ sync_sources_p99: { value: total.p99, samples: total.samples } });
    }
  }, 600_000);

  it("every source that ran has a measured p99", () => {
    const measured = sourceReport();
    expect(measured.length).toBeGreaterThan(0);
    for (const source of measured) {
      expect(source.samples).toBeGreaterThan(0);
      expect(source.p99).toBeDefined();
    }
  });

  it.each(sourceKinds())("the %s source is inside its SI-84 budget", (kind) => {
    const measured = sourceReport().find((s) => s.kind === kind);
    // A source with no samples did not run, and a budget nothing exercised is
    // not a budget that passed — SI-95's regression gate has to be able to tell
    // "fast" from "absent".
    expect(measured, `${kind} recorded no samples`).toBeDefined();
    expect(measured?.p99).toBeLessThanOrEqual(SOURCE_BUDGET_MS[kind]);
  });

  it("the synchronous sources together fit one frame (SI-85)", () => {
    const total = syncTotalReport();
    expect(total.samples).toBe(EPOCHS);
    expect(total.p99).toBeLessThanOrEqual(SYNC_BUDGET_MS);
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
  const empty: Corpus = {
    apps: [],
    windows: [],
    clips: [],
    snippets: [],
    tools: [],
    settings: settingsSource as AnySource,
  };
  return [...new Set(poolOver(empty).map((source) => source.kind))];
}
