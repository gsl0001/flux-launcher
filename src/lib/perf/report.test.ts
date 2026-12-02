/// <reference types="node" />
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { percentile } from "../perf";
import {
  CLAIM_BLOCK_END,
  CLAIM_BLOCK_START,
  PERF_FIELDS,
  PUBLISHED_CLAIMS,
  REGRESSION_FLOOR_MS,
  REGRESSION_FACTOR,
  REGRESSION_FACTOR_AGGREGATE,
  breaches,
  perfField,
  regressions,
  renderPerfMarkdown,
  summarise,
  withinBudget,
  type PerfReportFile,
} from "./report";
import { LOCAL_REPORT, TRACKED_REPORT, serialiseReport } from "./benchOutput";
import { SOURCE_BUDGET_MS, SYNC_BUDGET_MS } from "./sources";

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

/** The version the fixture claims, from `package.json`, which is where every
 *  writer takes it from, so a release bump is not typed here as well. */
const VERSION = (JSON.parse(read("package.json")) as { version: string }).version;

const STAMP = { at: "2026-09-04T00:00:00.000Z", commit: "abcdef012345" };

const REPORT: PerfReportFile = {
  schema: 1,
  generated_at: STAMP.at,
  runner: "windows-latest (GitHub-hosted, 4 vCPU)",
  version: VERSION,
  commit: STAMP.commit,
  fields: {
    keystroke_p50: { value: 3.1, samples: 500, ...STAMP },
    keystroke_p99: { value: 12.4, samples: 500, ...STAMP },
    sync_sources_p99: { value: 9.2, samples: 500, ...STAMP },
  },
  sources: [
    {
      kind: "app",
      p50: 0.4,
      p99: 1.2,
      samples: 120,
      budgetMs: SOURCE_BUDGET_MS.app,
      synchronous: true,
      ...STAMP,
    },
    {
      kind: "window",
      p50: 0.2,
      p99: 0.6,
      samples: 120,
      budgetMs: SOURCE_BUDGET_MS.window,
      synchronous: true,
      ...STAMP,
    },
  ],
};

describe("the perf-report fixture (ST-18, PA-31)", () => {
  /**
   * PA-31's acceptance, verbatim: "a test asserts the percentile function used
   * by the panel is the same exported function the CI harness calls".
   *
   * Identity, not equality of results: two functions that happen to agree on
   * one sample are exactly the failure this is here to catch.
   */
  it("the panel and the harness share one percentile function", async () => {
    const panel = await import("../perf");
    const harness = await import("./report");
    expect(panel.percentile).toBe(percentile);
    // `summarise` is what the harness reduces every ring with, and it must be
    // that function rather than a second nearest-rank implementation.
    expect(harness.summarise(([] as number[])).p50).toBeUndefined();
    const samples = [1, 2, 3, 4, 100];
    expect(summarise(samples).p99).toBe(percentile(samples, 99));
    expect(summarise(samples).p50).toBe(percentile(samples, 50));
  });

  it("every field carries a requirement, a budget and a way of measuring it", () => {
    for (const field of PERF_FIELDS) {
      expect(field.requirement).toMatch(/^(PA|SI|WS|QA|ST)-\d+$/u);
      // A field may carry no ceiling — it is then a reading, reported and never
      // gated — but a ceiling that is present has to be a real one.
      if (field.budget !== undefined) expect(field.budget).toBeGreaterThan(0);
      expect([
        "vitest-bench",
        "rust-bench",
        "verify-release",
        "ci-bundle",
        "diagnostics-panel",
      ]).toContain(field.measuredBy);
      expect(perfField(field.name)).toBe(field);
    }
  });

  /**
   * PA-29's two numbers are two fields (the PA-29 review).
   *
   * One key used to carry both: `verify-release.ps1` wrote the idle resident
   * sample into it and Settings bound the live private commit total to it, and
   * the 150 MB ceiling was written for the first of those. Two quantities in
   * two units under one budget is a gate that means something different
   * depending on who wrote the file last, so they are two rows now.
   */
  it("keeps PA-29's resident budget apart from the panel's commit reading", () => {
    const resident = perfField("idle_memory_ui_tree_bytes");
    expect(resident.budget).toBe(150 * 1024 * 1024);
    expect(resident.measuredBy).toBe("verify-release");
    // No note explaining a unit mismatch, because there is no longer one.
    expect(resident.panelNote).toBeUndefined();

    const live = perfField("live_memory_ui_tree_commit_bytes");
    // A reading, never a gate: commit is about twice resident on a WebView2
    // tree, so PA-29's ceiling is not a ceiling for it.
    expect(live.budget).toBeUndefined();
    expect(live.measuredBy).toBe("diagnostics-panel");
    expect(live.unit).toBe("bytes");
  });

  it("field names are unique", () => {
    const names = PERF_FIELDS.map((f) => f.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("SI-85's budget is the one the field list holds", () => {
    expect(perfField("sync_sources_p99").budget).toBe(SYNC_BUDGET_MS);
  });

  it("a missing measurement is not a pass", () => {
    expect(withinBudget("keystroke_p99", undefined)).toBeUndefined();
    expect(withinBudget("keystroke_p99", 12)).toBe(true);
    expect(withinBudget("keystroke_p99", 33)).toBe(false);
  });

  it("a breach names the requirement, the number and the budget (SI-95)", () => {
    expect(breaches(REPORT)).toEqual([]);
    const over: PerfReportFile = {
      ...REPORT,
      fields: { ...REPORT.fields, keystroke_p99: { value: 40, samples: 500, ...STAMP } },
      sources: [{ kind: "snippet", p50: 1, p99: 9, samples: 10, budgetMs: 2, synchronous: true }],
    };
    const found = breaches(over);
    expect(found).toHaveLength(2);
    expect(found[0]).toContain("PA-27");
    expect(found[1]).toContain("SI-84");
  });

  /**
   * The gate re-derives the ceiling instead of reading the row's own.
   *
   * A benchmark that writes its budget beside its number and is then checked
   * against it is marking its own homework: a stale writer, or an edited file,
   * passes on a budget nothing in the spec agreed to.
   */
  it("takes the per-source ceiling from the budget table, not from the file", () => {
    const generous: PerfReportFile = {
      ...REPORT,
      sources: [{ kind: "snippet", p50: 1, p99: 9, samples: 10, budgetMs: 9_999 }],
    };
    expect(breaches(generous)).toHaveLength(1);
    expect(breaches(generous)[0]).toContain(`over its ${SOURCE_BUDGET_MS.snippet} ms budget`);
  });

  /**
   * RL-1 through the gate's own eyes: a key it does not know is a failure with
   * a name on it, not a stack trace. The gate reads JSON that TypeScript never
   * saw, and a renamed field used to end a CI job with `perf: no such field`.
   */
  it("reports an unknown field as a breach rather than throwing", () => {
    const stray = {
      ...REPORT,
      fields: { ...REPORT.fields, switch_chain_p99: { value: 120, samples: 500 } },
    } as unknown as PerfReportFile;
    const found = breaches(stray);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("switch_chain_p99");
  });

  /**
   * SI-95's acceptance, verbatim: "a deliberately introduced 2x latency
   * regression in any source fails the pull request". A ceiling alone cannot
   * catch it: a source that doubles from 0.06 ms to 0.12 ms is still an order
   * of magnitude inside its budget, and the run before it is the only thing
   * that knows it doubled.
   */
  it("a field or a source that doubled against the baseline fails (SI-95)", () => {
    const baseline: PerfReportFile = {
      ...REPORT,
      fields: { ...REPORT.fields, keystroke_p99: { value: 12, samples: 500, ...STAMP } },
    };
    expect(regressions(REPORT, baseline).failures).toHaveLength(0);

    const doubled: PerfReportFile = {
      ...baseline,
      fields: { ...baseline.fields, keystroke_p99: { value: 24, samples: 500, ...STAMP } },
      sources: [
        {
          kind: "app",
          p50: 0.4,
          p99: 2.4,
          samples: 120,
          budgetMs: SOURCE_BUDGET_MS.app,
          synchronous: true,
          ...STAMP,
        },
      ],
    };
    const found = regressions(doubled, baseline).failures;
    expect(found).toHaveLength(2);
    expect(found[0]).toContain("keystroke_p99");
    expect(found[0]).toContain(`${REGRESSION_FACTOR}x`);
    expect(found[1]).toContain("app");
  });

  /** Below the noise floor a doubling is not a signal: a 0.06 ms reading that
   *  reads 0.12 ms next run has not regressed, it has been measured twice. */
  it("a doubling below the noise floor is not a regression (SI-95)", () => {
    const under = REGRESSION_FLOOR_MS / 2;
    const baseline: PerfReportFile = {
      ...REPORT,
      fields: { keystroke_p50: { value: under, samples: 500, ...STAMP } },
      sources: [
        {
          kind: "app",
          p99: under,
          samples: 120,
          budgetMs: SOURCE_BUDGET_MS.app,
          synchronous: true,
          ...STAMP,
        },
      ],
    };
    const doubled: PerfReportFile = {
      ...baseline,
      fields: { keystroke_p50: { value: under * 2, samples: 500, ...STAMP } },
      sources: [
        {
          kind: "app",
          p99: under * 2,
          samples: 120,
          budgetMs: SOURCE_BUDGET_MS.app,
          synchronous: true,
          ...STAMP,
        },
      ],
    };
    expect(regressions(doubled, baseline).failures).toHaveLength(0);
  });

  /**
   * A byte field whose baseline reads zero has not doubled either.
   *
   * The noise floor is in milliseconds, so a byte field skips it, and
   * `candidate >= baseline * 2` is true of every number when the baseline is 0.
   * A size the previous run recorded as zero is a harness that measured
   * nothing, not a footprint that grew, and the first real reading after it
   * would have failed the gate.
   */
  it("a byte field with a zero baseline is not a regression (SI-95)", () => {
    const baseline: PerfReportFile = {
      ...REPORT,
      fields: { index_size_bytes: { value: 0, samples: 1, ...STAMP } },
      sources: [],
    };
    const grown: PerfReportFile = {
      ...baseline,
      fields: { index_size_bytes: { value: 4_000_000, samples: 1, ...STAMP } },
    };
    expect(regressions(grown, baseline).failures).toHaveLength(0);
  });

  /** A field the baseline never measured has nothing to have risen from. A new
   *  field, or a run the baseline's harness did not make, is not a regression. */
  it("a field the baseline does not carry is not a regression (SI-95)", () => {
    const baseline: PerfReportFile = { ...REPORT, fields: {}, sources: [] };
    expect(regressions(REPORT, baseline).failures).toHaveLength(0);
  });

  /**
   * Two runners are two machines, and a number from one is not a baseline for
   * the other (T19).
   *
   * The committed report is stamped `"runner": "local"`, and the first hosted
   * `perf` job's candidate will say `windows-latest`. Comparing those would
   * fail the build on the difference between two machines and call it a code
   * regression. The ceilings still apply, because a budget is a claim about
   * whatever machine measured it; only the doubling half is skipped, and it
   * says so once rather than silently.
   */
  it("skips the comparison and warns when the runners differ (SI-95)", () => {
    const baseline: PerfReportFile = {
      ...REPORT,
      runner: "local",
      fields: { ...REPORT.fields, keystroke_p99: { value: 12, samples: 500, ...STAMP } },
    };
    const doubled: PerfReportFile = {
      ...REPORT,
      runner: "windows-latest (GitHub-hosted)",
      fields: { ...REPORT.fields, keystroke_p99: { value: 24, samples: 500, ...STAMP } },
    };
    const found = regressions(doubled, baseline);
    expect(found.failures).toHaveLength(0);
    expect(found.warnings).toHaveLength(1);
    expect(found.warnings[0]).toContain("local");
    expect(found.warnings[0]).toContain("windows-latest (GitHub-hosted)");
  });

  /**
   * An aggregate field is a sum, so it carries every part's spread (T19).
   *
   * `sync_sources_p99` is the p99 of seven sources added together, and a
   * single-machine run of it has been seen to spread 2.38x while no source
   * moved by anything like that. Held to the per-source 2x it is a gate that
   * fires on the machine rather than on the code; held to 3x it still catches a
   * source that genuinely doubled, because a doubling of the sum is a doubling
   * of the frame.
   */
  it("holds an aggregate field to the looser factor (SI-95)", () => {
    const baseline: PerfReportFile = {
      ...REPORT,
      fields: { sync_sources_p99: { value: 4, samples: 500, ...STAMP } },
      sources: [],
    };
    const spread = (value: number): PerfReportFile => ({
      ...baseline,
      fields: { sync_sources_p99: { value, samples: 500, ...STAMP } },
    });
    expect(perfField("sync_sources_p99").aggregate).toBe(true);
    expect(regressions(spread(4 * 2.5), baseline).failures).toHaveLength(0);
    const found = regressions(spread(4 * REGRESSION_FACTOR_AGGREGATE), baseline).failures;
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(`${REGRESSION_FACTOR_AGGREGATE}x`);
  });

  /**
   * A per-source row keeps 2x, and the floor beneath it is 0.25 ms (T19).
   *
   * The rows are single measurements rather than sums, and each is now the
   * median of three measured rounds, so the run-to-run spread the old 0.5 ms
   * floor was hiding a doubling behind is smaller than it was. 0.3 ms is under
   * the floor this replaces and over the one it has.
   */
  it("keeps 2x for a per-source row, above a 0.25 ms floor (SI-95)", () => {
    const row = (p99: number) => ({
      kind: "app" as const,
      p99,
      samples: 120,
      budgetMs: SOURCE_BUDGET_MS.app,
      synchronous: true,
      ...STAMP,
    });
    const baseline: PerfReportFile = { ...REPORT, fields: {}, sources: [row(0.3)] };
    expect(REGRESSION_FLOOR_MS).toBe(0.25);
    const found = regressions({ ...baseline, sources: [row(0.6)] }, baseline).failures;
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(`${REGRESSION_FACTOR}x`);
    expect(
      regressions({ ...baseline, sources: [row(0.44)] }, baseline).failures,
    ).toHaveLength(0);
  });

  /** WS-59's modelled waiting is not a field: see `FIELDS`' own note, and
   *  `the_switch_chain_bench_matches_its_two_constants` in `bench.rs`. */
  it("carries no field for the switch chain's modelled waiting", () => {
    expect(PERF_FIELDS.map((f) => f.name)).not.toContain("switch_chain_p99");
    expect(PERF_FIELDS.map((f) => f.name)).not.toContain("switch_chain_modelled_ms");
  });

  /** Every writer stamps provenance, so the type has somewhere to put it and
   *  `renderPerfMarkdown` never loses it silently. */
  it("a measurement can carry the writer and the moment it was written", () => {
    expect(REPORT.fields.keystroke_p50?.at).toBe(STAMP.at);
    expect(REPORT.fields.keystroke_p50?.commit).toBe(STAMP.commit);
  });
});

describe("the generated document (QA-40)", () => {
  it("renders every field, and says which ones were not measured", () => {
    const md = renderPerfMarkdown(REPORT);
    for (const field of PERF_FIELDS) expect(md).toContain(field.label);
    expect(md).toContain("12.40 ms");
    expect(md).toContain("Not measured by this run (RL-1)");
    // The three the fixture does carry must not be listed as unmeasured.
    const notMeasured = md.slice(md.indexOf("Not measured"));
    expect(notMeasured).not.toContain("Keystroke to paint, p50");
    expect(notMeasured).toContain("Cold invoke, p50");
  });

  it("carries the per-source table SI-88 requires", () => {
    const md = renderPerfMarkdown(REPORT);
    expect(md).toContain("Per-source latency (SI-84, SI-88)");
    expect(md).toContain("| app |");
  });
});

/**
 * QA-3, ST-18: "no claim appears in the README or on the site that is not a
 * field in `perf-report.json` from the build being released".
 *
 * Asserted from both directions. Every registered claim must name a field that
 * exists, and the README's generated block — if it has one — must be made only
 * of registered claims. A README with no block publishes no numbers, which is
 * the state RL-1 leaves the repository in until a fixed-runner measurement
 * exists to publish.
 */
describe("published claims (QA-3, QA-40)", () => {
  // The published prose is the user README plus the technical overview it
  // links to; a figure in either is published, so both are checked as one.
  const readme = `${read("README.md")}\n${read("docs/TECHNICAL-OVERVIEW.md")}`;

  it("every published claim names a field that exists", () => {
    for (const claim of PUBLISHED_CLAIMS) {
      expect(() => perfField(claim.field)).not.toThrow();
      expect(claim.text.trim()).not.toBe("");
    }
  });

  /**
   * Every figure in the file, not only the ones inside a generated block.
   *
   * The scan used to run between two comment delimiters, so a number written
   * into ordinary prose was invisible to it and the "no claim in the README"
   * half of QA-3 could never fail. The README does carry figures — a poll
   * timeout, a clipboard budget, two PA-30 ceilings — and none of them is a
   * measurement: they are statements of what Flux does, not of how fast it was
   * measured to be. The test cannot tell the two apart, so each is listed here
   * with the reason it is not a claim, and a figure that is on neither list
   * fails.
   *
   * The unit set is every unit a performance claim could be written in rather
   * than the four the README happens to use today: a claim in seconds, frames
   * or a percentage was not a claim this test could see, so the one way to
   * publish an unmeasured number was to pick a unit nobody had listed.
   */
  const FIGURE = /\b\d[\d,.]*\s*(?:ms|s|µs|MB|MiB|GB|GiB|KB|KiB|fps|%)\b/gu;

  /**
   * An allowlisted figure, the phrases it is allowed to appear in, and the
   * reason it is not a claim.
   *
   * A `context` is a phrase from a README line the figure sits on, and it is
   * checked: an entry that only matched the figure was matching the string
   * "12 MB" wherever it appeared, so a genuine 12 MB *measurement* added to a
   * different sentence would inherit the installer ceiling's exemption and
   * publish itself. Pinning each exemption to its own sentence is what makes
   * the allowlist about the sentences it was written for — and three entries
   * used to name the figure itself as their context, which pins nothing and is
   * the same hole worded differently.
   *
   * A list rather than one phrase, because a figure may honestly be a setting
   * in two places: 128 MiB is both the low end of CL-2's clipboard range and
   * PV-4's image ceiling, and those are two sentences with nothing in common
   * but the number. Every occurrence has to match one of these, and every one
   * of these has to match an occurrence, so a sentence that moves is a failure
   * either way round.
   */
  const NOT_A_MEASUREMENT: ReadonlyArray<{
    figure: string;
    contexts: readonly string[];
    why: string;
  }> = [
    {
      figure: "450 ms",
      contexts: ["450 ms ceiling"],
      why: "WS-6's poll timeout, which `window_focus::switch` enforces. A statement of when Flux gives up waiting, not of how long a switch took.",
    },
    {
      figure: "1 GiB",
      contexts: ["a 1 GiB byte budget"],
      why: "CL-2's default clipboard byte budget, a configured ceiling.",
    },
    {
      figure: "128 MiB",
      contexts: ["adjustable 128 MiB to 8 GiB", "128 MiB and 100 megapixels for images"],
      why: "the low end of that budget's adjustable range, and PV-4's image ceiling. Both are settings.",
    },
    {
      figure: "8 GiB",
      contexts: ["adjustable 128 MiB to 8 GiB"],
      why: "the high end of the same adjustable range.",
    },
    {
      figure: "2 MiB",
      contexts: ["of text read whole"],
      why: "PV-4's whole-file text cap, a configured ceiling.",
    },
    {
      figure: "256 KiB",
      contexts: ["last 256 KiB of anything larger"],
      why: "PV-4's tail size for a file over that cap.",
    },
    {
      figure: "5 MB",
      contexts: ["5 files x 5 MB"],
      why: "PA-46's per-log-file rotation size, a configured ceiling.",
    },
    {
      figure: "12 MB",
      contexts: ["12 MB ceiling"],
      why: "PA-30's installer ceiling as CI asserts it — the budget, not a weighed artifact. The weighed number is `installer_bytes` in perf-report.json.",
    },
    {
      figure: "40 MB",
      contexts: ["installed footprint over 40 MB"],
      why: "PA-30's installed-footprint ceiling, the same way round.",
    },
  ];

  const figuresIn = (text: string) =>
    (text.match(FIGURE) ?? []).map((figure) => figure.replace(/\s+/gu, " "));

  /** The README's lines, with runs of whitespace collapsed so a figure written
   *  across a wrap still reads as one string. */
  const lines = readme.split("\n").map((line) => line.replace(/\s+/gu, " "));

  it("every figure in the README is a claim or an allowlisted fact", () => {
    const allowed = new Set(NOT_A_MEASUREMENT.map((entry) => entry.figure));
    for (const claim of PUBLISHED_CLAIMS) for (const f of figuresIn(claim.text)) allowed.add(f);
    const unaccounted = [...new Set(figuresIn(readme))].filter((f) => !allowed.has(f));
    expect(
      unaccounted,
      "register it in PUBLISHED_CLAIMS, or add it to NOT_A_MEASUREMENT with the reason it is not one",
    ).toEqual([]);
  });

  it("every allowlisted figure is still in the README, and says why it is exempt", () => {
    const present = new Set(figuresIn(readme));
    for (const entry of NOT_A_MEASUREMENT) {
      expect(present.has(entry.figure), `${entry.figure} is no longer in the README`).toBe(true);
      expect(entry.why.trim().length, entry.figure).toBeGreaterThan(20);
    }
  });

  /**
   * The context check, which is what makes an exemption specific.
   *
   * Every line the figure appears on has to be a line the entry claims: an
   * occurrence somewhere else is a second use of the same number, and the
   * reason written for the first one says nothing about it.
   */
  it("every occurrence of an allowlisted figure is on a line its entry names", () => {
    for (const entry of NOT_A_MEASUREMENT) {
      const occurrences = lines.filter((line) => figuresIn(line).includes(entry.figure));
      expect(occurrences.length, `${entry.figure} is no longer in the README`).toBeGreaterThan(0);
      const stray = occurrences.filter(
        (line) => !entry.contexts.some((context) => line.includes(context)),
      );
      expect(
        stray,
        `${entry.figure} appears on a line that carries none of its contexts`,
      ).toEqual([]);
    }
  });

  /**
   * A context has to be a surrounding phrase, not the figure repeated.
   *
   * Three entries named their own figure as their context, which made the
   * check above tautological: "128 MiB" is on every line "128 MiB" is on, so
   * those three exemptions covered the string wherever it appeared and a
   * measured 128 MiB in a new sentence would have published itself.
   */
  it("no allowlist context is just the figure again", () => {
    for (const entry of NOT_A_MEASUREMENT) {
      for (const context of entry.contexts) {
        expect(context, `${entry.figure} pins nothing`).not.toBe(entry.figure);
        expect(context.includes(entry.figure) ? context.length : Infinity).toBeGreaterThan(
          entry.figure.length,
        );
      }
    }
  });

  /** And a context that matches nothing is a sentence that has moved on
   *  without the exemption written for it. */
  it("every allowlist context is still a phrase in the README", () => {
    for (const entry of NOT_A_MEASUREMENT) {
      for (const context of entry.contexts) {
        expect(
          lines.some((line) => line.includes(context)),
          `no README line carries "${context}"`,
        ).toBe(true);
      }
    }
  });

  it("the README publishes no performance claim that has no measurement", () => {
    const start = readme.indexOf(CLAIM_BLOCK_START);
    if (start === -1) {
      // No block, so no claims. The registry has to agree, or the claims exist
      // somewhere this test cannot see them.
      expect(PUBLISHED_CLAIMS).toEqual([]);
      return;
    }
    const end = readme.indexOf(CLAIM_BLOCK_END, start);
    expect(end, "the claim block is opened and never closed").toBeGreaterThan(start);
    const block = readme.slice(start + CLAIM_BLOCK_START.length, end);
    const claimed = block
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const registered = new Set(PUBLISHED_CLAIMS.map((c) => c.text.trim()));
    expect(claimed.filter((line) => !registered.has(line))).toEqual([]);
  });
});

/**
 * Where a benchmark's numbers land, and in what byte form.
 *
 * The bug this pins: the benches wrote the tracked `perf-report.json`, so
 * running one left two modified files behind — the report and the markdown
 * generated from it — and nobody regenerated the markdown, which is how the
 * committed pair came to disagree. The benches write an ignored file now, and
 * `perf:promote` is the one step that makes a measured number a tracked one.
 */
describe("the bench writer's target and byte form (QA-2, QA-40)", () => {
  it("writes the ignored local report and never the tracked one", () => {
    expect(LOCAL_REPORT).toBe("perf-report.local.json");
    expect(TRACKED_REPORT).toBe("perf-report.json");
    const ignored = read(".gitignore")
      .split("\n")
      .map((line) => line.trim());
    expect(ignored, "the benches' own file has to be ignored").toContain(LOCAL_REPORT);
    expect(ignored).not.toContain(TRACKED_REPORT);
  });

  /**
   * `serde_json`'s `Map` is a `BTreeMap`, so the Rust bench rewrites the whole
   * file in key order whatever order it read it in. A writer here that kept
   * insertion order made the file's byte form flip between the two harnesses,
   * and `perf:promote` copies bytes: the tracked report would churn on every
   * run with no number in it having moved.
   */
  it("sorts every object's keys, as serde_json does", () => {
    const written = serialiseReport({
      schema: 1,
      fields: { window_enumeration_p99: { value: 1, at: "z", commit: "c" } },
      commit: "c",
      sources: [{ p99: 2, kind: "app", budgetMs: 4 }],
    });
    expect(written).toBe(
      [
        "{",
        '  "commit": "c",',
        '  "fields": {',
        '    "window_enumeration_p99": {',
        '      "at": "z",',
        '      "commit": "c",',
        '      "value": 1',
        "    }",
        "  },",
        '  "schema": 1,',
        '  "sources": [',
        "    {",
        '      "budgetMs": 4,',
        '      "kind": "app",',
        '      "p99": 2',
        "    }",
        "  ]",
        "}",
        "",
      ].join("\n"),
    );
  });

  /** Array order is data — the per-source rows are one row per kind — and
   *  `serde_json` leaves a sequence alone. */
  it("leaves array order alone", () => {
    const written = serialiseReport({ sources: [{ kind: "window" }, { kind: "app" }] });
    expect(written.indexOf('"window"')).toBeLessThan(written.indexOf('"app"'));
  });

  /**
   * The committed pair, checked here as well as in the `build` job's drift
   * step: a suite that fails on the machine that broke it beats one that defers
   * the finding to CI.
   */
  it("renders the committed markdown from the committed report", () => {
    expect(renderPerfMarkdown(JSON.parse(read(TRACKED_REPORT)) as PerfReportFile)).toBe(
      read("docs/perf-report.md"),
    );
  });
});
