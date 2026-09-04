// Promotes this run's measurements into the tracked report (QA-2, QA-40).
//
//   npm run perf:promote
//
// The benchmarks write `perf-report.local.json`, which `.gitignore` covers, so
// that running one leaves no modified files behind. This is the one step that
// turns those numbers into the committed `perf-report.json` and the
// `docs/perf-report.md` generated from it, and it is a step the `perf` job runs
// by name rather than a side effect of having benchmarked: a number becomes a
// published number because somebody ran this, on the fixed runner the job
// pins, and not because a laptop happened to have a bench open.
//
// A copy, not a re-serialisation. The two writers already agree on key order —
// `serde_json` sorts and `benchOutput` sorts with it — so copying the bytes
// keeps the tracked file identical to what the harness wrote and its diff
// limited to the numbers that actually moved.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { regressions, renderPerfMarkdown } from "../src/lib/perf/report.ts";
import { LOCAL_REPORT, TRACKED_REPORT } from "../src/lib/perf/benchOutput.ts";

const root = new URL("../", import.meta.url);
const local = new URL(LOCAL_REPORT, root);
const tracked = new URL(TRACKED_REPORT, root);

if (!existsSync(local)) {
  console.error(
    `::error::${LOCAL_REPORT} is missing; the benchmarks did not run, so there is nothing to promote.`,
  );
  process.exit(1);
}

// SI-95's regression check, and this is the last moment it can be made: after
// the copy the previous numbers are gone, and the tracked report is the only
// record of what the last promoted run measured. A doubling stops the promote
// rather than being written down as the new normal.
if (existsSync(tracked)) {
  const rose = regressions(
    JSON.parse(readFileSync(local, "utf8")),
    JSON.parse(readFileSync(tracked, "utf8")),
  );
  for (const line of rose.warnings) console.log(`::warning::${line}`);
  for (const line of rose.failures)
    console.error(`::error::SI-95 regression against ${TRACKED_REPORT}: ${line}`);
  if (rose.failures.length > 0) process.exit(1);
}

copyFileSync(local, tracked);
console.log(`promoted ${LOCAL_REPORT} to ${TRACKED_REPORT}`);

// Regenerated here rather than left to a following step, so that a promote can
// never land a report whose markdown describes the numbers before it.
const out = new URL("docs/perf-report.md", root);
mkdirSync(dirname(fileURLToPath(out)), { recursive: true });
writeFileSync(out, renderPerfMarkdown(JSON.parse(readFileSync(tracked, "utf8"))));
console.log(`wrote ${fileURLToPath(out)}`);
