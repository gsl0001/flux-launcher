// Writes one measured field into `perf-report.local.json` (QA-2, §8.2).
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
// rather than a field that silently never appears.
//
// The writing itself is `benchOutput`'s, not a second copy of it here. This
// script grew its own version-reading, commit-stamping and serialising, and a
// second writer of one file is a second way for the file's byte form and its
// provenance rules to disagree — which is what put an unsorted report and a
// sorted one in the same repository.
import { PERF_FIELDS } from "../src/lib/perf/report.ts";
import { LOCAL_REPORT, writeBenchFields, writeBenchNotes } from "../src/lib/perf/benchOutput.ts";

const argv = process.argv.slice(2);

// `--note <text>` writes one RL-1 caveat instead of a field. It is here rather
// than in a script of its own because it writes the same file through the same
// writer, and the reason this mode exists at all is that the alternative was a
// second hand-rolled serialiser in PowerShell.
if (argv[0] === "--note") {
  const text = argv.slice(1).join(" ").trim();
  if (!text) {
    console.error("::error::perf-field: --note was given no text");
    process.exit(1);
  }
  writeBenchNotes([text]);
  console.log(`${LOCAL_REPORT}: noted ${text}`);
  process.exit(0);
}

const [name, raw, samples = "1"] = argv;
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

writeBenchFields({ [name]: { value, samples: Number(samples) || 1 } });
console.log(`${LOCAL_REPORT}: ${name} = ${value}`);
