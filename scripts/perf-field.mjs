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
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { PERF_FIELDS } from "../src/lib/perf/report.ts";

const root = new URL("../", import.meta.url);

/** The build the number describes, read rather than written down: a literal
 *  here goes stale silently and attributes every field to the wrong build. */
const version = JSON.parse(readFileSync(new URL("package.json", root), "utf8")).version;

/** The commit it was taken on. CI checks out a detached HEAD, so the workflow's
 *  own SHA is preferred over what `git` would say about it. */
const commit = (() => {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA.slice(0, 12);
  try {
    return execFileSync("git", ["rev-parse", "--short=12", "HEAD"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return undefined;
  }
})();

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

const path = new URL("perf-report.json", root);
const report = existsSync(path)
  ? JSON.parse(readFileSync(path, "utf8"))
  : {
      schema: 1,
      generated_at: new Date().toISOString(),
      runner: process.env.FLUX_PERF_RUNNER ?? "local",
      version,
      fields: {},
    };
report.fields ??= {};
// Stamped per field, because this file has four authors that do not run
// together: one top-level timestamp would say every number in it is as new as
// the newest.
const at = new Date().toISOString();
report.fields[name] = { value, samples: Number(samples) || 1, at, ...(commit ? { commit } : {}) };
report.generated_at = at;
report.version = version;
if (commit) report.commit = commit;
writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`);
console.log(`perf-report.json: ${name} = ${value}`);
