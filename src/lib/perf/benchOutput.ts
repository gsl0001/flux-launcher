/// <reference types="node" />
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import type { Measurement, PerfFieldName, PerfReportFile, SourceMeasurement } from "./report";

/**
 * Where the benchmarks put their numbers: `perf-report.json` at the repository
 * root (QA-2, ST-18).
 *
 * Merged rather than rewritten, because the file has four authors — the vitest
 * benches here, the Rust bench, `scripts/verify-release.ps1`, and the CI job
 * that stamps the runner — and each knows only its own fields. A writer that
 * replaced the file would silently delete whichever half ran first, and the
 * release would ship a report that looked complete.
 *
 * This module is for benchmarks and generators only. Nothing the app ships
 * imports it: it reads and writes the filesystem, which the webview cannot do.
 */

const REPORT_PATH = new URL("../../../perf-report.json", import.meta.url);

const empty = (): PerfReportFile => ({
  schema: 1,
  generated_at: new Date().toISOString(),
  runner: process.env.FLUX_PERF_RUNNER ?? "local",
  version: "0.2.0",
  fields: {},
});

export function readBenchReport(): PerfReportFile {
  if (!existsSync(REPORT_PATH)) return empty();
  try {
    return JSON.parse(readFileSync(REPORT_PATH, "utf8")) as PerfReportFile;
  } catch {
    // A truncated file from a killed run is not a reason to lose this run's
    // numbers, and it is not a reason to keep half of somebody else's.
    return empty();
  }
}

function write(report: PerfReportFile): void {
  report.generated_at = new Date().toISOString();
  writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`);
}

export function writeBenchFields(fields: Partial<Record<PerfFieldName, Measurement>>): void {
  const report = readBenchReport();
  report.fields = { ...report.fields, ...fields };
  write(report);
}

export function writeBenchSources(sources: SourceMeasurement[]): void {
  const report = readBenchReport();
  report.sources = sources;
  write(report);
}
