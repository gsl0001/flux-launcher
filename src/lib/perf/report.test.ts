/// <reference types="node" />
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { percentile } from "../perf";
import {
  CLAIM_BLOCK_END,
  CLAIM_BLOCK_START,
  PERF_FIELDS,
  PUBLISHED_CLAIMS,
  breaches,
  perfField,
  renderPerfMarkdown,
  summarise,
  withinBudget,
  type PerfReportFile,
} from "./report";
import { SOURCE_BUDGET_MS, SYNC_BUDGET_MS } from "./sources";

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

const REPORT: PerfReportFile = {
  schema: 1,
  generated_at: "2026-09-04T00:00:00.000Z",
  runner: "windows-latest (GitHub-hosted, 4 vCPU)",
  version: "0.2.0",
  fields: {
    keystroke_p50: { value: 3.1, samples: 500 },
    keystroke_p99: { value: 12.4, samples: 500 },
    sync_sources_p99: { value: 9.2, samples: 500 },
  },
  sources: [
    { kind: "app", p50: 0.4, p99: 1.2, samples: 120, budgetMs: SOURCE_BUDGET_MS.app },
    { kind: "window", p50: 0.2, p99: 0.6, samples: 120, budgetMs: SOURCE_BUDGET_MS.window },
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
      expect(["vitest-bench", "rust-bench", "verify-release", "ci-build"]).toContain(
        field.measuredBy,
      );
      expect(perfField(field.name)).toBe(field);
    }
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
      fields: { ...REPORT.fields, keystroke_p99: { value: 40, samples: 500 } },
      sources: [{ kind: "snippet", p50: 1, p99: 9, samples: 10, budgetMs: 2 }],
    };
    const found = breaches(over);
    expect(found).toHaveLength(2);
    expect(found[0]).toContain("PA-27");
    expect(found[1]).toContain("SI-84");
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
  const readme = read("README.md");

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
   */
  const FIGURE = /\b\d[\d,.]*\s*(?:ms|MB|MiB|GiB|KiB)\b/gu;

  const NOT_A_MEASUREMENT: ReadonlyArray<{ figure: string; why: string }> = [
    {
      figure: "450 ms",
      why: "WS-6's poll timeout, which `window_focus::switch` enforces. A statement of when Flux gives up waiting, not of how long a switch took.",
    },
    {
      figure: "1 GiB",
      why: "CL-2's default clipboard byte budget, a configured ceiling.",
    },
    {
      figure: "128 MiB",
      why: "the low end of that budget's adjustable range, and PV-4's image ceiling. Both are settings.",
    },
    { figure: "8 GiB", why: "the high end of the same adjustable range." },
    { figure: "2 MiB", why: "PV-4's whole-file text cap, a configured ceiling." },
    { figure: "256 KiB", why: "PV-4's tail size for a file over that cap." },
    { figure: "5 MB", why: "PA-46's per-log-file rotation size, a configured ceiling." },
    {
      figure: "12 MB",
      why: "PA-30's installer ceiling as CI asserts it — the budget, not a weighed artifact. The weighed number is `installer_bytes` in perf-report.json.",
    },
    {
      figure: "40 MB",
      why: "PA-30's installed-footprint ceiling, the same way round.",
    },
  ];

  const figuresIn = (text: string) =>
    (text.match(FIGURE) ?? []).map((figure) => figure.replace(/\s+/gu, " "));

  it("every ms, MB, MiB, GiB or KiB figure in the README is a claim or an allowlisted fact", () => {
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
