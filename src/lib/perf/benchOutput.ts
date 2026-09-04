/// <reference types="node" />
import { execFileSync } from "node:child_process";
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
 * Every write stamps the file's `generated_at` and each field it touched with
 * its own `at` and `commit`. Four authors that do not run together make one
 * top-level timestamp a claim about numbers it did not write; per field, a
 * reader can see that PA-28's figure came from a release machine three weeks
 * ago and PA-27's from this morning's `perf` job.
 *
 * This module is for benchmarks and generators only. Nothing the app ships
 * imports it: it reads and writes the filesystem, which the webview cannot do.
 */

const ROOT = new URL("../../../", import.meta.url);
const REPORT_PATH = new URL("perf-report.json", ROOT);

/**
 * The version the numbers describe, from `package.json`.
 *
 * Read rather than written down, because a literal here is a version that goes
 * stale silently: the report would keep claiming 0.2.0 through a 0.3 release
 * and every number in it would be attributed to the wrong build.
 */
function version(): string {
  const pkg = JSON.parse(readFileSync(new URL("package.json", ROOT), "utf8")) as {
    version?: string;
  };
  return pkg.version ?? "0.0.0";
}

/** The commit the numbers were taken on, or `undefined` outside a checkout. */
function commit(): string | undefined {
  // CI checks out a detached HEAD, so the environment is asked first: it is the
  // commit the workflow was triggered for, which is the one a reader means.
  const fromEnv = process.env.GITHUB_SHA;
  if (fromEnv) return fromEnv.slice(0, 12);
  try {
    return execFileSync("git", ["rev-parse", "--short=12", "HEAD"], {
      cwd: new URL(".", ROOT),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return undefined;
  }
}

const empty = (): PerfReportFile => ({
  schema: 1,
  generated_at: new Date().toISOString(),
  runner: process.env.FLUX_PERF_RUNNER ?? "local",
  version: version(),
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
  report.version = version();
  const sha = commit();
  if (sha) report.commit = sha;
  writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`);
}

/** The provenance stamped on every field this process writes. */
function stamped<T extends { at?: string; commit?: string }>(entry: T): T {
  const sha = commit();
  return { ...entry, at: new Date().toISOString(), ...(sha ? { commit: sha } : {}) };
}

export function writeBenchFields(fields: Partial<Record<PerfFieldName, Measurement>>): void {
  const report = readBenchReport();
  const marked: Partial<Record<PerfFieldName, Measurement>> = {};
  for (const [name, measurement] of Object.entries(fields) as Array<
    [PerfFieldName, Measurement]
  >) {
    marked[name] = stamped(measurement);
  }
  report.fields = { ...report.fields, ...marked };
  write(report);
}

export function writeBenchSources(sources: SourceMeasurement[]): void {
  const report = readBenchReport();
  report.sources = sources.map(stamped);
  write(report);
}
