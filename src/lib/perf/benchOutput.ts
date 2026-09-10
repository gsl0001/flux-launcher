/// <reference types="node" />
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import type { Measurement, PerfFieldName, PerfReportFile, SourceMeasurement } from "./report";

/**
 * Where the benchmarks put their numbers: `perf-report.local.json` at the
 * repository root (QA-2, ST-18).
 *
 * *Local, not tracked.* `perf-report.json` is committed and `docs/perf-report.md`
 * is generated from it, so a benchmark that wrote the tracked file left every
 * developer who ran one with two modified files to explain and made
 * `git status` after a bench run meaningless. The benches write beside it
 * instead, into a file `.gitignore` covers, and the `perf` job's `perf:promote`
 * step is the one place a measured number becomes a tracked one.
 *
 * Merged rather than rewritten, because the file has four authors — the vitest
 * benches here, the Rust bench, `scripts/verify-release.ps1`, and the CI job
 * that stamps the runner — and each knows only its own fields. A writer that
 * replaced the file would silently delete whichever half ran first, and the
 * release would ship a report that looked complete. The first writer of a run
 * seeds the local file from the tracked one for the same reason: a promote is a
 * copy, and a local file that held only this run's harness would drop every
 * field the harnesses that did not run had already measured.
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

/** The tracked report, which the benches read and never write. */
export const TRACKED_REPORT = "perf-report.json";
/** The benches' own file, which `.gitignore` covers. */
export const LOCAL_REPORT = "perf-report.local.json";

const LOCAL_PATH = new URL(LOCAL_REPORT, ROOT);
const TRACKED_PATH = new URL(TRACKED_REPORT, ROOT);

/**
 * The report as JSON, with every object's keys in sorted order.
 *
 * Sorted because `serde_json` sorts: the Rust bench's `Map` is a `BTreeMap`, so
 * it rewrites the whole file in key order whatever order it read it in. An
 * unsorted writer here meant the file's byte form flipped between the two
 * harnesses, and `perf:promote` copies bytes — the tracked report would have
 * churned on every run for no change in any number.
 */
export function serialiseReport(report: unknown): string {
  return `${JSON.stringify(sortKeys(report), null, 2)}\n`;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value !== "object" || value === null) return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    out[key] = sortKeys((value as Record<string, unknown>)[key]);
  }
  return out;
}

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
  // The local file first; the tracked one only to seed a run that has not
  // written yet, so `perf:promote`'s copy keeps the fields this run's harnesses
  // do not produce.
  for (const path of [LOCAL_PATH, TRACKED_PATH]) {
    if (!existsSync(path)) continue;
    try {
      return JSON.parse(readFileSync(path, "utf8")) as PerfReportFile;
    } catch {
      // A truncated file from a killed run is not a reason to lose this run's
      // numbers, and it is not a reason to keep half of somebody else's.
      return empty();
    }
  }
  return empty();
}

function write(report: PerfReportFile): void {
  report.generated_at = new Date().toISOString();
  report.version = version();
  const sha = commit();
  if (sha) report.commit = sha;
  writeFileSync(LOCAL_PATH, serialiseReport(report));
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

/**
 * The run's RL-1 caveats: what a number here is, where it is not the number
 * the requirement names.
 *
 * `verify-release.ps1` is the only author with any, and it used to write them
 * by hand-serialising the tracked report - which is how the one file with four
 * authors got a second writer with its own idea of the schema. Merged by text,
 * because two runs of the release script must not stack the same sentence up.
 */
export function writeBenchNotes(notes: readonly string[]): void {
  const report = readBenchReport();
  report.not_measured = [...new Set([...(report.not_measured ?? []), ...notes])];
  write(report);
}

export function writeBenchSources(sources: SourceMeasurement[]): void {
  const report = readBenchReport();
  report.sources = sources.map(stamped);
  write(report);
}
