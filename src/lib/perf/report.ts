import { percentile } from "../perf.ts";
import type { ResultKind } from "../kinds.ts";
import { SOURCE_BUDGET_MS, SYNC_BUDGET_MS, sourceBudgetMs } from "./sources.ts";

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
 *
 * *Which of the two files is committed, and why it is the JSON.* Until T15's
 * review both were meant to be: `docs/perf-report.md` was tracked and
 * `perf-report.json` was ignored, which is the wrong way round. The markdown is
 * derived, and this file's `renderPerfMarkdown` is its only author, so a tracked
 * copy of it beside an untracked source is a rendering of numbers nobody can
 * see, and `npm run perf:report` could not be checked for drift because the
 * input was gone. The JSON is now tracked and the markdown is regenerated from
 * it, which makes `npm run perf:report` a no-op diff whenever the JSON has not
 * changed and makes a changed number reviewable as a number. Both are attached
 * to the release (QA-2); a locally-run report says `"runner": "local"` on its
 * face, and RL-1 already forbids publishing what a fixed runner did not
 * measure.
 */

/**
 * Where a field's number comes from, which is also where it *cannot* come
 * from: RL-1's ruling is that an unmeasured field is absent, never zero.
 *
 * It is also what a CI job names when it runs the gate, so "the set of fields
 * this job produces" is read off this list rather than kept a second time in a
 * workflow file (SI-95, RL-1).
 */
export type MeasuredBy =
  | "vitest-bench"
  | "rust-bench"
  | "verify-release"
  // The `bundle` job: PA-30's two sizes, weighed off the MSI that job builds.
  // It was `ci-build`, after the job that used to hold the weigh-in steps, and
  // that job builds the debug profile and produced no MSI to weigh.
  | "ci-bundle"
  // The running app itself, through Settings → Diagnostics. No CI job names
  // this one, so a field measured here is absent from every written report and
  // says so — which is the honest description of a number that only exists
  // while somebody is looking at the panel.
  | "diagnostics-panel";

/** One budget or reading, as the report, the gate and the panel all see it. */
export interface PerfField {
  name: PerfFieldName;
  label: string;
  unit: "ms" | "bytes" | "%";
  /** Absent where the requirement sets no ceiling: the field is then a
   *  measurement that is reported and never gated (RL-1). */
  budget?: number;
  requirement: string;
  measuredBy: MeasuredBy;
  /** What the panel says in place of a number when this run has none. The
   *  default is "not measured"; a field that is absent for a reason worth
   *  naming — 0.2 ships no helper and no file index — says so instead. */
  absent?: string;
  /**
   * Appended to the label in Settings, where the number the panel can supply is
   * not quite the number the field names.
   *
   * No field needs it today. PA-29's working set did: the panel bound its live
   * private commit total to the idle resident field and the note carried the
   * difference. A note is the wrong place for it — the two are different
   * quantities in different units, and only one of them is under the ceiling —
   * so they are two fields now and this stays for a row that is genuinely the
   * same measurement seen from a different angle.
   */
  panelNote?: string;
  /**
   * True where the value is a sum of several measurements rather than one.
   *
   * It changes only the regression factor: a sum carries every part's spread,
   * so it moves further between two runs of identical code than any of its
   * parts does, and holding it to the per-source factor makes it fire on the
   * machine. `sync_sources_p99` is the only one today. `installed_footprint_bytes`
   * is a sum too and is deliberately not marked: file sizes are not sampled, so
   * a build that grew by half again grew by half again.
   */
  aggregate?: boolean;
  /**
   * A reading somebody took at a keyboard, for a field no run has yet filled.
   *
   * `docs/KNOWN-ISSUES.md` §6.2 records six of these — the two PA-30 sizes,
   * PA-29's idle memory, WS-59's idle CPU and PA-28's two cold-invoke
   * percentiles — and none of them is in `perf-report.json`. That is RL-1
   * working as written: a desk is not a fixed runner, so promoting them would
   * publish one machine's numbers as the project's. But a report that says only
   * "not measured" about a budget somebody has in fact measured invites the
   * measurement to be quoted from the other document, where nothing checks it.
   *
   * So the note is carried here and the generator prints it beside the absent
   * row: what was read, where, and that it is not the published number. It is a
   * string and not a value on purpose — there is no field on the report to put
   * it in, and there must not be, or the gate would start comparing against it.
   */
  deskMeasured?: string;
}

/**
 * Every field a report may carry. The names are the JSON keys.
 *
 * *What is deliberately not on this list.* WS-59's switch chain was, as
 * `switch_chain_p99`, with a 450 ms budget and a sample count. It is neither: a
 * fake desktop grants the foreground at a fixed step and the fake clock is
 * advanced by the polls between, so every "sample" is the same constant and the
 * p99 of five hundred of them is that constant with a percentile's name on it.
 * A field like that cannot regress, and dressing it as a measurement made the
 * report's own claim, "the numbers here were measured", false about one row.
 * The model is now asserted where it lives, in `src-tauri/src/perf/bench.rs`,
 * against `VERIFY_POLLS` and `VERIFY_INTERVAL_MS`: change either and the test
 * fails, which is the regression the budget row was pretending to be.
 */
const FIELDS = [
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
    aggregate: true,
  },
  {
    name: "overlay_entrance_ms",
    label: "Overlay entrance, slowest preset, end to end",
    unit: "ms",
    budget: 500,
    requirement: "QA-1",
    measuredBy: "vitest-bench",
    absent: "the motion budget test did not run",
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
    /**
     * PA-29's *reading*, timed, and deliberately without a ceiling.
     *
     * It carried 250 ms, and that number was invented here rather than taken
     * from anything: no clause in the spec budgets the cost of reading the
     * memory figure, and 250 ms is neither PA-29's memory ceiling nor a
     * measured frame. A budget nobody wrote down is worse than no budget, since
     * it fails a release on a number the spec never agreed to and passes one it
     * would not have. So this is a measurement with no gate: it is recorded on
     * every run, it appears in the report and in the panel, and a change in it
     * is visible to whoever reads them. If a ceiling is ever wanted, it belongs
     * in the spec first and is quoted here with its clause, the way every other
     * row on this list is.
     */
    name: "process_stats_p99",
    label: "Memory reading, p99",
    unit: "ms",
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
    deskMeasured:
      "16.39 ms on DESKTOP-FI74M0N, 50 of 50 invocations against a debug build",
  },
  {
    name: "cold_invoke_p99",
    label: "Cold invoke, p99",
    unit: "ms",
    budget: 120,
    requirement: "PA-28",
    measuredBy: "verify-release",
    deskMeasured:
      "33.91 ms on DESKTOP-FI74M0N, 50 of 50 invocations against a debug build",
  },
  {
    name: "process_start_ms",
    label: "Process start to tray icon and hotkey",
    unit: "ms",
    budget: 2000,
    requirement: "PA-31",
    measuredBy: "verify-release",
    // This said "scripts/verify-release.ps1 measures it". It does not, and never
    // has: the script times cold invokes and samples memory and idle CPU, and
    // nothing in it watches for a tray icon. The note is corrected rather than
    // the harness attributed elsewhere, because `verify-release` is still where
    // it belongs when somebody writes it. Recorded in docs/KNOWN-ISSUES.md.
    absent: "needs a cold start, and no harness measures it yet",
  },
  {
    /**
     * PA-29's gated number: resident private bytes, over the tree, after the
     * idle wait, written by `scripts/verify-release.ps1`.
     *
     * This key used to carry two quantities. The release script wrote the idle
     * resident sample into it and Settings bound the panel's live private
     * commit total to the same key, under this one 150 MB ceiling — and commit
     * is about twice resident on a WebView2 tree, nearly all of the gap in the
     * GPU process. A `panelNote` said so on the row, which made the row
     * readable and left the field itself meaning two different things
     * depending on who wrote the file last. The panel's reading is now
     * `live_memory_ui_tree_commit_bytes` below, and this field is one number
     * in one unit with one producer.
     */
    name: "idle_memory_ui_tree_bytes",
    label: "Working set, UI process tree, idle",
    unit: "bytes",
    budget: 150 * 1024 * 1024,
    requirement: "PA-29",
    measuredBy: "verify-release",
    absent: "needs a ten-minute idle; scripts/verify-release.ps1 samples it",
    deskMeasured:
      "137.4 MB on DESKTOP-FI74M0N with the shipped default cards, 2026-09-05",
  },
  {
    /**
     * What Settings → Diagnostics can actually read, in the unit it reads it.
     *
     * `PrivateUsage` over the same tree, taken now, with the overlay open and
     * a settings page rendered. It is neither idle nor resident, so it carries
     * no ceiling: PA-29's is written for the row above and applying it here
     * would fail a build on the difference between two units. It is reported
     * so that a change in it is visible to whoever is looking at the panel,
     * which is the only place it exists — no harness writes it into a report.
     */
    name: "live_memory_ui_tree_commit_bytes",
    label: "Private commit, UI process tree, live",
    unit: "bytes",
    requirement: "PA-29",
    measuredBy: "diagnostics-panel",
    absent: "read live in Settings; no harness writes it into a report",
  },
  {
    name: "helper_working_set_bytes",
    label: "Working set, indexing helper",
    unit: "bytes",
    budget: 110 * 1024 * 1024,
    requirement: "SI-50",
    measuredBy: "verify-release",
    absent: "no helper",
  },
  {
    name: "index_size_bytes",
    label: "File index on disk",
    unit: "bytes",
    requirement: "SI-50",
    measuredBy: "verify-release",
    absent: "no file index",
  },
  {
    /**
     * WS-59 (d) and 8.2's row: 0.5 % of one core over 60 s, hooks installed,
     * overlay hidden.
     *
     * It was on RL-1's unmeasured list with the reason that a figure from a
     * developer machine would be worse than the blank because it would be
     * quoted. That reason is answered by where the number is written and not by
     * leaving it out: `runner` names the machine on the report's face, RL-1
     * already forbids publishing what a fixed runner did not measure, and the
     * blank was itself being quoted - as "no idle CPU problem" rather than as
     * "nobody looked". The sample is the whole `flux.exe` tree over one core,
     * for the same reason PA-29 sums the tree.
     */
    name: "idle_cpu_percent",
    label: "Idle CPU, hooks installed, overlay hidden",
    unit: "%",
    budget: 0.5,
    requirement: "WS-59",
    measuredBy: "verify-release",
    absent: "needs a quiet desk; scripts/verify-release.ps1 samples it",
    deskMeasured: "0.4749 % on DESKTOP-FI74M0N over 60 samples, 2026-09-05",
  },
  {
    name: "installer_bytes",
    label: "Installer size",
    unit: "bytes",
    budget: 12 * 1024 * 1024,
    requirement: "PA-30",
    measuredBy: "ci-bundle",
    absent: "the bundle job did not weigh an MSI on this run",
    deskMeasured: "6,283,264 B on DESKTOP-FI74M0N at 139b6b3, 2026-09-05",
  },
  {
    name: "installed_footprint_bytes",
    label: "Installed footprint",
    unit: "bytes",
    budget: 40 * 1024 * 1024,
    requirement: "PA-30",
    measuredBy: "ci-bundle",
    absent: "the bundle job did not weigh an MSI on this run",
    deskMeasured: "17,802,721 B on DESKTOP-FI74M0N at 139b6b3, 2026-09-05",
  },
] as const;

export type PerfFieldName = (typeof FIELDS)[number]["name"];

export const PERF_FIELDS: readonly PerfField[] = FIELDS;

export function perfField(name: PerfFieldName): PerfField {
  const field = PERF_FIELDS.find((f) => f.name === name);
  // Unreachable through the type, and asserted rather than assumed because the
  // generator reads names out of a JSON file that TypeScript never saw.
  if (!field) throw new Error(`perf: no such field ${name}`);
  return field;
}

/**
 * One measurement. `samples` is how many readings the value was taken over, so
 * a p99 of one sample cannot be mistaken for a p99 of five hundred.
 *
 * `at` and `commit` are per field rather than per file because the file has
 * four authors and they do not run together: the `perf` job writes two of them
 * minutes apart, `verify-release.ps1` writes three of them on a release
 * machine, and a merged report carrying one top-level `generated_at` says every
 * number in it is as new as the newest. Both are optional so that a report
 * written before T15 still parses; every writer stamps them.
 */
export interface Measurement {
  value: number;
  samples: number;
  /** ISO 8601, when this field was written. */
  at?: string;
  /** The commit the writer was standing on, where it knew one. */
  commit?: string;
}

/** SI-88's per-source row, as it appears in the file. */
export interface SourceMeasurement {
  kind: ResultKind;
  p50?: number;
  p99?: number;
  samples: number;
  /** What the writer held it to. Reported, never trusted: `breaches` takes the
   *  ceiling from `SOURCE_BUDGET_MS` (see there). */
  budgetMs: number;
  /** SI-84's "in-process, pure", which is what chose the budget. */
  synchronous?: boolean;
  at?: string;
  commit?: string;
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
 *  measurement — which is not the same as a pass — and for one with no ceiling
 *  to be inside of. */
export function withinBudget(name: PerfFieldName, value: number | undefined): boolean | undefined {
  const budget = perfField(name).budget;
  if (value === undefined || budget === undefined) return undefined;
  return value <= budget;
}

/**
 * Every budget breach in a report, as the CI gate reports them (SI-95).
 *
 * Two things are deliberately not taken from the file. The ceilings are this
 * module's, not the row's `budgetMs`: the report is written by whatever ran, so
 * a benchmark stamping its own ceiling and then being checked against it is a
 * gate marking its own homework: a stale writer, or an edited file, would pass
 * on a budget nothing in the spec agreed to. And an unrecognised key is a
 * breach report rather than a thrown `perf: no such field`, because the gate
 * reads JSON that TypeScript never saw: a renamed field used to end a CI job
 * with a stack trace instead of a line saying which key it was.
 */
export function breaches(report: PerfReportFile): string[] {
  const out: string[] = [];
  const known = new Set<string>(PERF_FIELDS.map((f) => f.name));
  for (const [name, measurement] of Object.entries(report.fields ?? {}) as Array<
    [PerfFieldName, Measurement]
  >) {
    if (!known.has(name)) {
      out.push(
        `perf-report.json carries a field this build does not know: ${name}. Add it to PERF_FIELDS, or stop writing it.`,
      );
      continue;
    }
    const field = perfField(name);
    // A field with no ceiling is a reading, not a gate: it is reported and
    // never breached (see `process_stats_p99`).
    if (field.budget !== undefined && measurement.value > field.budget) {
      out.push(
        `${field.requirement}: ${field.label} is ${format(measurement.value, field.unit)}, over the ${format(field.budget, field.unit)} budget`,
      );
    }
  }
  for (const source of report.sources ?? []) {
    const budget = SOURCE_BUDGET_MS[source.kind] as number | undefined;
    if (budget === undefined) {
      out.push(
        `perf-report.json carries a source kind this build does not know: ${source.kind}.`,
      );
      continue;
    }
    const ceiling = sourceBudgetMs(source.kind, source.synchronous === true);
    if (source.p99 !== undefined && source.p99 > ceiling) {
      out.push(
        `SI-84: the ${source.kind} source's p99 is ${source.p99.toFixed(2)} ms, over its ${ceiling} ms budget`,
      );
    }
  }
  return out;
}

/**
 * SI-95's factor: "a deliberately introduced 2x latency regression in any
 * source fails the pull request".
 */
export const REGRESSION_FACTOR = 2;

/**
 * The factor an aggregate field is held to instead (T19).
 *
 * `sync_sources_p99` is the p99 of seven sources' costs added together, so its
 * run-to-run spread is the sum of theirs: a single machine has been observed to
 * produce a 2.38x spread on it while no source moved by anything close. Two
 * damping measures answer that together. The harnesses now report the median of
 * three measured rounds rather than one round's number, which removes the worst
 * of the spread; and what is left of it is given room here, because a sum is
 * genuinely noisier than its parts and pretending otherwise makes the gate fire
 * on the machine. 3x is still well inside "a source doubled": a source that
 * doubles inside a frame doubles the frame.
 */
export const REGRESSION_FACTOR_AGGREGATE = 3;

/** The factor one value is held to: its field's, or a per-source row's 2x. */
function regressionFactor(field?: PerfField): number {
  return field?.aggregate ? REGRESSION_FACTOR_AGGREGATE : REGRESSION_FACTOR;
}

/**
 * Below this, a doubling is not a signal.
 *
 * The fastest sources here read in hundredths of a millisecond, and a runner
 * that is a little busier reads 0.03 ms as 0.07 ms. A value that small cannot
 * double meaningfully: the second reading is not twice the work, it is the
 * timer's own grain.
 *
 * It was 0.5 ms, chosen against a single round's spread. Each number is now the
 * median of three measured rounds, so the spread the floor has to sit above is
 * smaller, and a floor that is higher than it needs to be is a band of real
 * doublings nothing reports. 0.25 ms is still above the observed spread of the
 * medians and still two orders of magnitude below every ceiling. Byte fields
 * have no floor, because nothing weighs a quarter of a millisecond.
 */
export const REGRESSION_FLOOR_MS = 0.25;

/** WS-59's equivalent, a hundredth of the 0.5 % budget. See `rose`. */
export const REGRESSION_FLOOR_PERCENT = 0.005;

const rose = (
  baseline: number,
  candidate: number,
  unit: PerfField["unit"],
  factor: number,
): boolean => {
  // Every number is at least twice zero. A byte field skips the floor below, so
  // a previous run that recorded a size of zero (a harness that measured
  // nothing, not a footprint that was empty) would otherwise fail the first
  // real reading taken after it.
  if (baseline <= 0) return false;
  if (unit === "ms" && baseline < REGRESSION_FLOOR_MS) return false;
  // The same argument as the millisecond floor, on WS-59's scale: an idle tree
  // that went from 0.004 % to 0.009 % of a core doubled and moved nothing a
  // person could notice, and a gate that fails on that teaches people to ignore
  // it. A hundredth of the 0.5 % budget is where the counter's own
  // quantisation is most of the reading.
  if (unit === "%" && baseline < REGRESSION_FLOOR_PERCENT) return false;
  return candidate >= baseline * factor;
};

/**
 * What `regressions` found: what fails the build, and what a reader is told.
 *
 * Two lists rather than one, because a runner mismatch is not a failure and
 * must not be printed as one: the gate turns `failures` into `::error::` and
 * `warnings` into `::warning::`, and a caller cannot get that the wrong way
 * round by reading a prefix out of a string.
 */
export interface RegressionReport {
  failures: string[];
  warnings: string[];
}

/**
 * Every field and per-source p99 that is at least `REGRESSION_FACTOR` times the
 * previously promoted report's (SI-95).
 *
 * A ceiling alone does not satisfy SI-95. Its acceptance asks that "a
 * deliberately introduced 2x latency regression in any source fails the pull
 * request", and the sources run one to two orders of magnitude inside their
 * budgets: one could double every week for a year before a ceiling noticed.
 * The run before is the only thing that knows a number doubled, so the tracked
 * report is read as the baseline and every measured number is compared against
 * its own previous value.
 *
 * A field or a source the baseline does not carry is not a regression: a new
 * measurement, or one whose harness did not run last time, has nothing to have
 * risen from, and treating an absent baseline as zero would fail every field
 * the first time it is measured.
 *
 * *And neither is a different machine (T19).* Every number here is a property
 * of the runner as much as of the code, so two reports stamped with different
 * runners have nothing comparable in them: the committed report says
 * `"runner": "local"` and the first hosted `perf` job's candidate will say
 * `windows-latest`, and comparing those would fail a build on the difference
 * between two machines. The comparison is skipped in that case and warned
 * about once, naming both, so the skip is a line somebody reads rather than a
 * silence. The ceilings in `breaches` are unaffected: a budget is a claim about
 * whatever machine measured it.
 */
export function regressions(
  candidate: PerfReportFile,
  baseline: PerfReportFile,
): RegressionReport {
  const out: string[] = [];
  if (baseline.runner !== candidate.runner) {
    return {
      failures: [],
      warnings: [
        `SI-95: the regression comparison was skipped. The baseline was measured on "${baseline.runner}" and this run on "${candidate.runner}", and a latency from one machine is not a baseline for another. Every ceiling still applies.`,
      ],
    };
  }
  const known = new Set<string>(PERF_FIELDS.map((f) => f.name));
  for (const [name, measurement] of Object.entries(candidate.fields ?? {}) as Array<
    [PerfFieldName, Measurement]
  >) {
    if (!known.has(name)) continue;
    const before = baseline.fields?.[name]?.value;
    if (before === undefined) continue;
    const field = perfField(name);
    const factor = regressionFactor(field);
    if (!rose(before, measurement.value, field.unit, factor)) continue;
    out.push(
      `${field.requirement}: ${field.label} (${name}) is ${format(measurement.value, field.unit)}, ${(
        measurement.value / before
      ).toFixed(1)}x the promoted ${format(before, field.unit)}; a ${factor}x rise fails the build`,
    );
  }
  const was = new Map((baseline.sources ?? []).map((source) => [source.kind, source.p99]));
  for (const source of candidate.sources ?? []) {
    const before = was.get(source.kind);
    if (before === undefined || source.p99 === undefined) continue;
    // A per-source row is one source's own cost, not a sum, so it keeps 2x.
    if (!rose(before, source.p99, "ms", REGRESSION_FACTOR)) continue;
    out.push(
      `SI-84: the ${source.kind} source's p99 is ${source.p99.toFixed(2)} ms, ${(
        source.p99 / before
      ).toFixed(1)}x the promoted ${before.toFixed(2)} ms; a ${REGRESSION_FACTOR}x rise fails the build`,
    );
  }
  return { failures: out, warnings: [] };
}

export function format(value: number, unit: PerfField["unit"]): string {
  if (unit === "bytes") return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  // Three places, not two: WS-59's ceiling is 0.5 %, so a reading rounded to
  // 0.01 would print "0.00 %" for anything an order of magnitude inside it, and
  // a reader could not tell that from a field nobody measured.
  if (unit === "%") return `${value.toFixed(3)} %`;
  return `${value.toFixed(2)} ms`;
}

/** One row of ST-18's Performance card, ready to draw. */
export interface PanelReading {
  name: PerfFieldName;
  /** The field's label, plus its ceiling where it has one. */
  label: string;
  /** The number, or what stands in its place — never a zero (RL-1). */
  value: string;
  /** True where the row is a reading rather than a measurement, so the panel
   *  can draw it dimmed rather than as a number that passed. */
  absent: boolean;
}

/**
 * ST-18's acceptance: the readout's rows are this list, not a second one.
 *
 * The panel supplies the numbers this session actually has — the ring buffers
 * it already reads, and what `process_stats` came back with — and every field
 * it cannot supply is drawn with the reason it is absent rather than left out.
 * That is what makes adding a field here show up in Diagnostics, and what stops
 * the card and the report describing two different sets of budgets.
 */
export function panelReadings(
  measured: Partial<Record<PerfFieldName, number | undefined>>,
): PanelReading[] {
  return PERF_FIELDS.map((field) => {
    const value = measured[field.name];
    const budget =
      field.budget === undefined ? "" : ` (budget ${format(field.budget, field.unit)})`;
    // The note is about the number, so it is drawn only where there is one.
    const note = value !== undefined && field.panelNote ? ` — ${field.panelNote}` : "";
    return {
      name: field.name,
      label: `${field.label}${budget}${note}`,
      value: value === undefined ? (field.absent ?? "not measured") : format(value, field.unit),
      absent: value === undefined,
    };
  });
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
      } | ${field.budget === undefined ? "no ceiling" : format(field.budget, field.unit)} | ${measured?.samples ?? 0} | ${field.measuredBy} |`,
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
    lines.push(
      "",
      `The synchronous sources are held to ${SYNC_BUDGET_MS} ms in total (SI-85).`,
      "",
      "Two rows measure a source whose round trip the harness supplies. The",
      "settings catalogue is fetched with a Tauri `invoke` and the clipboard",
      "history with a store read; the benchmark answers both from an in-memory",
      "array of the right size, so what is measured is the scoring, which is the",
      "part SI-85 puts on the keystroke path, and not the IPC, which a headless",
      "run has nothing to measure. Both numbers are therefore a floor.",
      "",
      "The rule the benches write these by: each p50, each p99 and the",
      "synchronous total is measured **three times over, and the median",
      "reported**. One round of a sum of seven sources has been seen to spread",
      "by more than twice on a single machine, and that is a spread the SI-95",
      "regression gate cannot tell from a code change. A report written before",
      "that rule carries a single round's numbers instead.",
    );
  }

  const missing = PERF_FIELDS.filter((f) => report.fields[f.name] === undefined);
  if (missing.length || report.not_measured?.length) {
    lines.push("", "## Not measured by this run (RL-1)", "");
    for (const field of missing) {
      const desk = field.deskMeasured ? ` Read at a desk: ${field.deskMeasured}.` : "";
      lines.push(
        `- **${field.requirement}** ${field.label} — measured by \`${field.measuredBy}\`.${desk}`,
      );
    }
    for (const note of report.not_measured ?? []) lines.push(`- ${note}`);
    lines.push(
      "",
      "A budget with no measurement above is not a budget that passed. No number",
      "absent from this table may appear in the README, in Settings or on the site.",
    );
    if (missing.some((f) => f.deskMeasured)) {
      lines.push(
        "",
        "The rows above that carry a desk reading are held out of this report on",
        "purpose. A developer machine is not the fixed runner PA-29's acceptance",
        "names, so under RL-1 those numbers are not the project's and are not",
        "promoted; they are shown so that a budget somebody has measured cannot be",
        "mistaken for one nobody has looked at. `docs/KNOWN-ISSUES.md` §6.2 carries",
        "the conditions each was read under. They become the report's numbers when",
        "a hosted run measures them.",
      );
    }
  }

  return `${lines.join("\n")}\n`;
}

function ms(value: number | undefined): string {
  return value === undefined ? "—" : `${value.toFixed(2)} ms`;
}

/** The per-source budgets, re-exported so a consumer of the report does not
 *  have to know that they live one module over. */
export { SOURCE_BUDGET_MS, SYNC_BUDGET_MS, sourceBudgetMs };
