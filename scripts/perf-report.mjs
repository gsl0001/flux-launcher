// Writes `docs/perf-report.md` from `perf-report.json` (QA-40, ST-18).
//
//   npm run perf:report
//
// The rendering lives in `src/lib/perf/report.ts` and not here, because ST-18's
// acceptance is that the readout's fields and the published claims come from one
// fixture: a second renderer in a script would be a second place a published
// number could be invented. This file is the plumbing — read, render, write —
// and it runs the TypeScript through vite-node so the generator and the app
// share one module rather than one being a transpiled copy of the other.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { renderPerfMarkdown } from "../src/lib/perf/report.ts";

const root = new URL("../", import.meta.url);
const source = new URL("perf-report.json", root);
const out = new URL("docs/perf-report.md", root);

if (!existsSync(source)) {
  console.error(
    "perf-report.json is missing. Run the benchmarks first:\n" +
      "  FLUX_BENCH=1 npx vitest run src/lib/perf/sources.bench.test.ts src/lib/perf/keystroke.bench.test.ts\n" +
      "  cd src-tauri && FLUX_BENCH=1 cargo test --locked flux_bench -- --nocapture",
  );
  process.exit(1);
}

const report = JSON.parse(readFileSync(source, "utf8"));
mkdirSync(dirname(fileURLToPath(out)), { recursive: true });
writeFileSync(out, renderPerfMarkdown(report));
console.log(`wrote ${fileURLToPath(out)}`);
