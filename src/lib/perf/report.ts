import { percentile } from "../perf.ts";
import type { ResultKind } from "../kinds.ts";
import { SOURCE_BUDGET_MS, SYNC_BUDGET_MS } from "./sources.ts";

/**
 * `perf-report.json`: the one fixture ST-18, QA-2, QA-3 and QA-40 all name.
 *
 * The whole point of this file is that there is exactly one description of what
 * a performance number *is* in this repository, and three consumers read it:
 *
 *   - Settings → Diagnostics renders the Performance card from `PERF_FIELDS`;
 *   - the CI harness writes a report and asserts the same budgets;
 *   - `npm run perf:report` generates `docs/perf-report.md` from a written one.
 *
 * ST-18's acceptance is "the readout's fields and the site's claims are
 * generated from one fixture; a mismatch fails CI", and QA-3 is "no claim
 * appears in the README or on the site that is not a field in
 * `perf-report.json`". Both are only true if the field list is data rather than
 * three hand-kept lists, which is what this is.
 *
 * `summarise` and `percentile` are the second half of PA-31's "one
 * implementation, not two": the panel and the harness take their percentiles
 * from the same function over the same ring.
 */

/** Every field a report may carry. The names are the JSON keys. */
export const PERF_FIELDS = [
  {
    name: "keystroke_p50",
    label: "Keystroke to paint, p50",
    unit: "ms",
    budget: 8,
    requirement: "PA-27",
    measuredBy: "vitest-bench",
  },
  {
    name: "keystroke_p99",
    label: "Keystroke to paint, p99",
    unit: "ms",
    budget: 32,
    requirement: "PA-27",
    measuredBy: "vitest-bench",
  },
  {
    name: "sync_sources_p99",
    label: "Synchronous sources, total p99",
    unit: "ms",
    budget: SYNC_BUDGET_MS,
    requirement: "SI-85",
    measuredBy: "vitest-bench",
  },
  {
    name: "window_enumeration_p99",
    label: "Window enumeration, 400 windows, p99",
    unit: "ms",
    budget: 25,
    requirement: "WS-20",
    measuredBy: "rust-bench",
  },
  {
    name: "switch_chain_p99",
    label: "Switch chain, pure parts, p99",
    unit: "ms",
    budget: 450,
    requirement: "WS-59",
    measuredBy: "rust-bench",
  },
  {
    name: "process_stats_p99",
    label: "Memory reading, p99",
    unit: "ms",
    budget: 250,
    requirement: "PA-29",
    measuredBy: "rust-bench",
  },
  {
    name: "cold_invoke_p50",
    label: "Cold invoke, p50",
    unit: "ms",
    budget: 60,
    requirement: "PA-28",
    measuredBy: "verify-release",
  },
  {
    name: "cold_invoke_p99",
    label: "Cold invoke, p99",
    unit: "ms",
    budget: 120,
    requirement: "PA-28",
    measuredBy: "verify-release",
  },
  {
    name: "idle_memory_ui_tree_bytes",
    label: "Idle working set, UI process tree",
    unit: "bytes",
    budget: 150 * 1024 * 1024,
    requirement: "PA-29",
    measuredBy: "verify-release",
  },
] as const;

export type PerfFieldName = (typeof PERF_FIELDS)[number]["name"];
export type PerfField = (typeof PERF_FIELDS)[number];

/** Where a field's number comes from, which is also where it *cannot* come
 *  from: RL-1's ruling is that an unmeasured field is absent, never zero. */
export type MeasuredBy = PerfField["measuredBy"];

export function perfField(name: PerfFieldName): PerfField {
  const field = PERF_FIELDS.find((f) => f.name === name);
  // Unreachable through the type, and asserted rather than assumed because the
  // generator reads names out of a JSON file that TypeScript never saw.
  if (!field) throw new Error(`perf: no such field ${name}`);
  return field;
}

/** One measurement. `samples` is how many readings the value was taken over,
 *  so a p99 of one sample cannot be mistaken for a p99 of five hundred. */
export interface Measurement {
  value: number;
  samples: number;
}

/** SI-88's per-source row, as it appears in the file. */
export interface SourceMeasurement {
  kind: ResultKind;
  p50?: number;
  p99?: number;
  samples: number;
  budgetMs: number;
}

export interface PerfReportFile {
  schema: 1;
  /** ISO 8601. */
  generated_at: string;
  /** What the numbers were measured on. PA-29's acceptance turns on this: a
   *  memory or latency number from an unnamed machine is not a measurement. */
  runner: string;
  /** The build the numbers describe. */
  version: string;
  commit?: string;
  /** Only the fields that were actually measured. An absent field is a field
   *  this run could not measure, and it stays absent. */
  fields: Partial<Record<PerfFieldName, Measurement>>;
  sources?: SourceMeasurement[];
  /** Free text: what this run could not measure, and why (RL-1). */
  not_measured?: string[];
}

/** The percentile pair every ring in the tree is reduced to, from `perf.ts`'s
 *  one percentile function (PA-31). */
export function summarise(samples: readonly number[]): {
  p50?: number;
  p99?: number;
  samples: number;
} {
  return {
    p50: percentile(samples, 50),
    p99: percentile(samples, 99),
    samples: samples.length,
  };
}

/** A field's number against its budget. `undefined` for a field with no
 *  measurement, which is not the same as a pass. */
export function withinBudget(name: PerfFieldName, value: number | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  return value <= perfField(name).budget;
}

/** Every budget breach in a report, as the CI gate reports them (SI-95). */
export function breaches(report: PerfReportFile): string[] {
  const out: string[] = [];
  for (const [name, measurement] of Object.entries(report.fields) as Array<
    [PerfFieldName, Measurement]
  >) {
    const field = perfField(name);
    if (measurement.value > field.budget) {
      out.push(
        `${field.requirement}: ${field.label} is ${format(measurement.value, field.unit)}, over the ${format(field.budget, field.unit)} budget`,
      );
    }
  }
  for (const source of report.sources ?? []) {
    if (source.p99 !== undefined && source.p99 > source.budgetMs) {
      out.push(
        `SI-84: the ${source.kind} source's p99 is ${source.p99.toFixed(2)} ms, over its ${source.budgetMs} ms budget`,
      );
    }
  }
  return out;
}

export function format(value: number, unit: PerfField["unit"]): string {
  if (unit === "bytes") return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  return `${value.toFixed(2)} ms`;
}

/**
 * QA-40 / QA-3: every published performance claim, and the field that
 * substantiates it.
 *
 * A claim is published prose — the README, the site, in-app copy. The rule is
 * one way round and worth stating plainly: a field may exist with no claim made
 * from it, but a claim may not exist with no field behind it. The test beside
 * this file asserts the second half, and asserts that any claim block that
 * appears in the README is made only of entries from this list.
 *
 * It is deliberately empty of latency numbers today. Nothing in the README
 * quotes one, and RL-1's ruling is that a number the harness does not measure
 * on a fixed runner does not get published to buy a marketing sentence.
 */
export interface PublishedClaim {
  /** The sentence as it appears, or would appear, in published prose. */
  text: string;
  field: PerfFieldName;
}

export const PUBLISHED_CLAIMS: readonly PublishedClaim[] = [];

/** The delimiters a generated claim block carries in the README. */
export const CLAIM_BLOCK_START = "<!-- perf-claims: generated from perf-report.json (QA-40) -->";
export const CLAIM_BLOCK_END = "<!-- /perf-claims -->";

/** `docs/perf-report.md`, from a written report. One generator, so the
 *  published document cannot say something the JSON does not. */
export function renderPerfMarkdown(report: PerfReportFile): string {
  const lines: string[] = [
    "# Performance report",
    "",
    "Generated by `npm run perf:report` from `perf-report.json`. Do not edit by",
    "hand: QA-2 attaches this file's source to the release, and QA-3 refuses any",
    "published claim that is not a field below.",
    "",
    `- Build: ${report.version}${report.commit ? ` (${report.commit})` : ""}`,
    `- Measured on: ${report.runner}`,
    `- Generated: ${report.generated_at}`,
    "",
  ];

  // PA-29's acceptance turns on the runner: a latency or a memory number from
  // a machine that was also compiling something is a reading of the machine.
  // A report generated outside CI says so on its face rather than in a footnote
  // somebody quotes without.
  if (report.runner === "local") {
    lines.push(
      "> Measured on a developer machine, not the fixed CI runner. Useful for a",
      "> before-and-after on one machine; not a release measurement, and not a",
      "> number to publish (PA-29, RL-1).",
      "",
    );
  }

  lines.push(
    "## Budgets",
    "",
    "| Requirement | Measurement | Value | Budget | Samples | Measured by |",
    "| --- | --- | ---: | ---: | ---: | --- |",
  );

  for (const field of PERF_FIELDS) {
    const measured = report.fields[field.name];
    lines.push(
      `| ${field.requirement} | ${field.label} | ${
        measured ? format(measured.value, field.unit) : "not measured"
      } | ${format(field.budget, field.unit)} | ${measured?.samples ?? 0} | ${field.measuredBy} |`,
    );
  }

  if (report.sources?.length) {
    lines.push(
      "",
      "## Per-source latency (SI-84, SI-88)",
      "",
      "| Source | p50 | p99 | Budget (p99) | Samples |",
      "| --- | ---: | ---: | ---: | ---: |",
    );
    for (const source of report.sources) {
      lines.push(
        `| ${source.kind} | ${ms(source.p50)} | ${ms(source.p99)} | ${source.budgetMs.toFixed(2)} ms | ${source.samples} |`,
      );
    }
    lines.push("", `The synchronous sources are held to ${SYNC_BUDGET_MS} ms in total (SI-85).`);
  }

  const missing = PERF_FIELDS.filter((f) => report.fields[f.name] === undefined);
  if (missing.length || report.not_measured?.length) {
    lines.push("", "## Not measured by this run (RL-1)", "");
    for (const field of missing) {
      lines.push(`- **${field.requirement}** ${field.label} — measured by \`${field.measuredBy}\`.`);
    }
    for (const note of report.not_measured ?? []) lines.push(`- ${note}`);
    lines.push(
      "",
      "A budget with no measurement above is not a budget that passed. No number",
      "absent from this table may appear in the README, in Settings or on the site.",
    );
  }

  return `${lines.join("\n")}\n`;
}

function ms(value: number | undefined): string {
  return value === undefined ? "—" : `${value.toFixed(2)} ms`;
}

/** The per-source budgets, re-exported so a consumer of the report does not
 *  have to know that they live one module over. */
export { SOURCE_BUDGET_MS, SYNC_BUDGET_MS };
