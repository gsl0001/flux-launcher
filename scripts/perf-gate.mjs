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
import { existsSync, readFileSync } from "node:fs";

import { PERF_FIELDS, breaches } from "../src/lib/perf/report.ts";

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

const path = new URL("../perf-report.json", import.meta.url);
if (!existsSync(path)) {
  console.error("::error::perf-report.json is missing; the benchmarks did not run.");
  process.exit(1);
}

const report = JSON.parse(readFileSync(path, "utf8"));
const found = breaches(report);
for (const line of found) console.log(`::error::${line}`);

const measured = (field) => report.fields?.[field.name] !== undefined;
const missing = PERF_FIELDS.filter((field) => !measured(field));

// The half that fails closed: a field this job claimed to produce and did not.
const owed = missing.filter((field) => produced.includes(field.measuredBy));
for (const field of owed) {
  console.log(
    `::error::${field.requirement}: ${field.label} is absent from perf-report.json, and this job runs the ${field.measuredBy} harness that produces it.`,
  );
}

// The half that only reports: a field no job here can measure. Named every run,
// so "unmeasured" is a thing somebody reads rather than a thing nobody notices.
for (const field of missing.filter((f) => !produced.includes(f.measuredBy))) {
  console.log(`unmeasured by this run: ${field.requirement} ${field.label} (${field.measuredBy})`);
}

if (found.length > 0 || owed.length > 0) process.exit(1);
console.log(
  `every measured budget is inside its ceiling (${PERF_FIELDS.length - missing.length} of ${PERF_FIELDS.length} fields measured${
    produced.length > 0 ? `; ${produced.join(", ")} required` : "; no harness named, so nothing was required"
  })`,
);
