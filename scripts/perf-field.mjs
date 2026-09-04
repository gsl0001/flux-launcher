// Writes one measured field into `perf-report.json` (QA-2, §8.2).
//
//   node --experimental-strip-types scripts/perf-field.mjs installer_bytes 8123456
//
// For the numbers a CI *step* produces rather than a benchmark: PA-30's
// installer size and installed footprint are weighed by shell steps in the
// `build` job, and §8.2 makes both release gates, so they have to reach the
// same file every other budget is read from instead of being printed into a log
// that nobody attaches to the release.
//
// The field name is checked against `PERF_FIELDS`, so a typo is a failed step
// rather than a field that silently never appears. Merged, never rewritten: the
// file has several authors and each knows only its own fields.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { PERF_FIELDS } from "../src/lib/perf/report.ts";

const [name, raw, samples = "1"] = process.argv.slice(2);
const field = PERF_FIELDS.find((f) => f.name === name);
if (!field) {
  console.error(
    `::error::perf-field: no such field ${name}; known ones are ${PERF_FIELDS.map((f) => f.name).join(", ")}`,
  );
  process.exit(1);
}

const value = Number(raw);
if (!Number.isFinite(value)) {
  console.error(`::error::perf-field: ${name} was given ${raw}, which is not a number`);
  process.exit(1);
}

const path = new URL("../perf-report.json", import.meta.url);
const report = existsSync(path)
  ? JSON.parse(readFileSync(path, "utf8"))
  : {
      schema: 1,
      generated_at: new Date().toISOString(),
      runner: process.env.FLUX_PERF_RUNNER ?? "local",
      version: "0.2.0",
      fields: {},
    };
report.fields ??= {};
report.fields[name] = { value, samples: Number(samples) || 1 };
report.generated_at = new Date().toISOString();
writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`);
console.log(`perf-report.json: ${name} = ${value}`);
