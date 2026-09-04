// SI-95's gate: fails the build on any budget breach in `perf-report.json`,
// and on any field the running job said it would produce and did not.
//
//   node --experimental-strip-types scripts/perf-gate.mjs --measured-by=vitest-bench,rust-bench
//
// It re-reads the written report rather than trusting the benchmarks' own
// assertions. The two are not the same check: a benchmark asserts what its
// author thought to assert, and this asserts every field the harness wrote,
// against the one budget table in `src/lib/perf/report.ts`.
//
// *What `--measured-by` is for.* RL-1's rule is that a budget with no
// measurement is recorded as unmeasured and never as a pass, and until T15 this
// script broke it: it printed an absent field and exited zero, so a `perf` job
// that lost `FLUX_BENCH`, or whose benchmark file had been renamed, was green
// having measured nothing. The job now names the harnesses it ran, the gate
// takes every field those harnesses produce out of `PERF_FIELDS`, and an absent
// one is an error. Fields no CI job can produce — PA-28's two, PA-29's memory
// figure and the sizes that need an MSI — are simply not named by any job, and
// stay reported as unmeasured.
//
// `--local` gates `perf-report.local.json` instead, which is what a developer
// checking their own bench run wants: the tracked report is another commit's
// numbers, and promoting to read them would dirty two files to answer a
// question. CI gates the tracked file, after `perf:promote` has put this run's
// numbers in it.
//
// *The regression half (SI-95).* A ceiling is not the whole of "a deliberately
// introduced 2x latency regression in any source fails the pull request": the
// sources run one to two orders of magnitude inside their budgets, so one could
// double every week for a year before a ceiling noticed. So every measured
// field and per-source p99 is also compared against the previously promoted
// tracked report, and a rise of `REGRESSION_FACTOR` or more fails. The baseline
// is the committed `perf-report.json`, which is right for `--local` and wrong
// inside the `perf` job, where `perf:promote` has already overwritten it, so
// the job saves the previous file first and names it with `--baseline <path>`.
//
// Two reports measured on different runners are not compared at all: a latency
// from one machine is not a baseline for another, and the mismatch is printed
// as one `::warning::` naming both. The ceilings above are unaffected.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { PERF_FIELDS, breaches, regressions } from "../src/lib/perf/report.ts";
import { LOCAL_REPORT, TRACKED_REPORT } from "../src/lib/perf/benchOutput.ts";

const HARNESSES = [...new Set(PERF_FIELDS.map((field) => field.measuredBy))];

const flag = process.argv.slice(2).find((arg) => arg.startsWith("--measured-by="));
const produced = flag
  ? flag
      .slice("--measured-by=".length)
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name.length > 0)
  : [];

const unknown = produced.filter((name) => !HARNESSES.includes(name));
if (unknown.length > 0) {
  console.error(
    `::error::perf-gate: no such harness ${unknown.join(", ")}; known ones are ${HARNESSES.join(", ")}`,
  );
  process.exit(1);
}

const name = process.argv.slice(2).includes("--local") ? LOCAL_REPORT : TRACKED_REPORT;
const path = new URL(`../${name}`, import.meta.url);
if (!existsSync(path)) {
  console.error(`::error::${name} is missing; the benchmarks did not run.`);
  process.exit(1);
}

const report = JSON.parse(readFileSync(path, "utf8"));
const found = breaches(report);
for (const line of found) console.log(`::error::${line}`);

const args = process.argv.slice(2);
const baselineArg = args.indexOf("--baseline");
const given = baselineArg >= 0 ? args[baselineArg + 1] : undefined;
// `--baseline` with nothing after it, or with the next flag after it, names no
// file rather than asking for the default: the `perf` job writes the path from
// a shell variable, and an empty one arrives looking exactly like this.
if (baselineArg >= 0 && (given === undefined || given.startsWith("--"))) {
  console.error("::error::perf-gate: --baseline was given without a path.");
  process.exit(1);
}
// A path from the command line is the caller's, resolved against the directory
// the caller ran in; the default is this repo's tracked report, wherever the
// script was run from.
const baselineName = given ?? TRACKED_REPORT;
const baselinePath = given
  ? resolve(given)
  : fileURLToPath(new URL(`../${TRACKED_REPORT}`, import.meta.url));

// No baseline is not a failure *when nobody asked for one*. A fresh checkout,
// or a gate run before the first report was ever promoted, has nothing to
// compare against, and refusing to run would make the first promote impossible.
// A named one that is not there is the opposite case: SI-95's regression half
// is then not running and it was asked for, so a typo must not read as a pass.
let rose = { failures: [], warnings: [] };
let baselineText = null;
if (baselinePath === fileURLToPath(path)) {
  console.log(`no regression baseline: ${name} is both the candidate and the baseline`);
} else {
  try {
    baselineText = readFileSync(baselinePath, "utf8");
  } catch (e) {
    if (given !== undefined) {
      console.error(
        `::error::perf-gate: the baseline ${baselinePath} could not be read (${e.code ?? e.message}); the SI-95 regression check did not run.`,
      );
      process.exit(1);
    }
    console.log(
      `no regression baseline: ${baselineName} is not there, so nothing has a previous value`,
    );
  }
}
if (baselineText !== null) {
  rose = regressions(report, JSON.parse(baselineText));
  // A warning is not a failure and is not printed as one: the only warning
  // `regressions` raises is a runner mismatch, which skips the comparison
  // rather than losing it.
  for (const line of rose.warnings) console.log(`::warning::${line}`);
  for (const line of rose.failures)
    console.log(`::error::SI-95 regression against ${baselineName}: ${line}`);
}

const measured = (field) => report.fields?.[field.name] !== undefined;
const missing = PERF_FIELDS.filter((field) => !measured(field));

// The half that fails closed: a field this job claimed to produce and did not.
const owed = missing.filter((field) => produced.includes(field.measuredBy));
for (const field of owed) {
  console.log(
    `::error::${field.requirement}: ${field.label} is absent from perf-report.json, and this job runs the ${field.measuredBy} harness that produces it.`,
  );
}

/**
 * SI-88's per-source rows, owed on the same rule as a field.
 *
 * They are not in `PERF_FIELDS`. They are one row per `ResultKind`, written by
 * the same harness, so `owed` above could not see them, and a `perf` job whose
 * source benchmark had been renamed or skipped wrote `"sources": []` and passed
 * with every SI-84 budget unmeasured. Named as the vitest bench's, because that
 * is the harness that produces them.
 */
const SOURCES_HARNESS = "vitest-bench";
const sourcesOwed =
  produced.includes(SOURCES_HARNESS) &&
  (!Array.isArray(report.sources) || report.sources.length === 0);
if (sourcesOwed) {
  console.log(
    `::error::SI-84: perf-report.json carries no per-source rows, and this job runs the ${SOURCES_HARNESS} harness that produces them. No source budget was measured.`,
  );
}
// A row with no samples is a source that did not run, which SI-95 has to be
// able to tell from a fast one.
for (const source of report.sources ?? []) {
  if (!(source.samples > 0)) {
    console.log(
      `::error::SI-84: the ${source.kind} source has a row in perf-report.json and no samples behind it.`,
    );
  }
}

// The half that only reports: a field no job here can measure. Named every run,
// so "unmeasured" is a thing somebody reads rather than a thing nobody notices.
for (const field of missing.filter((f) => !produced.includes(f.measuredBy))) {
  console.log(`unmeasured by this run: ${field.requirement} ${field.label} (${field.measuredBy})`);
}

const emptyRows = (report.sources ?? []).filter((source) => !(source.samples > 0));
if (found.length > 0 || owed.length > 0 || sourcesOwed || emptyRows.length > 0 || rose.failures.length > 0)
  process.exit(1);
console.log(
  `every measured budget is inside its ceiling and none doubled against the baseline (${PERF_FIELDS.length - missing.length} of ${PERF_FIELDS.length} fields measured${
    produced.length > 0 ? `; ${produced.join(", ")} required` : "; no harness named, so nothing was required"
  })`,
);
