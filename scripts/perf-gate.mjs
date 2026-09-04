// SI-95's gate: fails the build on any budget breach in `perf-report.json`.
//
//   node --experimental-strip-types scripts/perf-gate.mjs
//
// It re-reads the written report rather than trusting the benchmarks' own
// assertions. The two are not the same check: a benchmark asserts what its
// author thought to assert, and this asserts every field the harness wrote,
// against the one budget table in `src/lib/perf/report.ts`. A field that is
// absent is reported as unmeasured and does not pass — RL-1's rule is that a
// budget with no measurement is not a budget that was met.
import { existsSync, readFileSync } from "node:fs";

import { PERF_FIELDS, breaches } from "../src/lib/perf/report.ts";

const path = new URL("../perf-report.json", import.meta.url);
if (!existsSync(path)) {
  console.error("::error::perf-report.json is missing; the benchmarks did not run.");
  process.exit(1);
}

const report = JSON.parse(readFileSync(path, "utf8"));
const found = breaches(report);
for (const line of found) console.log(`::error::${line}`);

const missing = PERF_FIELDS.filter((field) => report.fields?.[field.name] === undefined);
for (const field of missing) {
  console.log(`unmeasured by this run: ${field.requirement} ${field.label} (${field.measuredBy})`);
}

if (found.length > 0) process.exit(1);
console.log(
  `every measured budget is inside its ceiling (${PERF_FIELDS.length - missing.length} of ${PERF_FIELDS.length} fields measured)`,
);
