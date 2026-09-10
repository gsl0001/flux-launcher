/// <reference types="node" />
import { existsSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  FILE_SCALE,
  FIXTURE_FILES,
  SETTINGS_FIXTURE_PATH,
  fixtureApps,
  fixtureClips,
  fixtureFiles,
  fixtureSettings,
  fixtureUsage,
  fixtureWindows,
  scaledFiles,
} from "./index";

/**
 * SI-89's acceptance, verbatim: "every fixture listed exists in the repository
 * and is loaded by at least one test".
 *
 * Both halves are asserted here rather than trusted. The existence half reads
 * the directory, so deleting a corpus fails even if nothing imports it; the
 * loading half calls every loader, so a fixture that is present but has drifted
 * into a shape no loader can read fails too. A file added to the directory that
 * SI-89 does not list also fails: an unlisted corpus is one whose provenance
 * nobody wrote down.
 */
describe("SI-89 fixtures", () => {
  const dir = new URL(".", import.meta.url);

  it("every fixture SI-89 lists is present", () => {
    for (const name of FIXTURE_FILES) {
      const path =
        name === "settings.json"
          ? new URL(`../../../${SETTINGS_FIXTURE_PATH}`, import.meta.url)
          : new URL(name, dir);
      expect(existsSync(path), `${name} is missing`).toBe(true);
    }
  });

  it("no corpus sits in the directory unlisted", () => {
    const present = readdirSync(dir).filter((f) => f.endsWith(".json"));
    // `settings.json` is the one listed fixture that lives elsewhere, by
    // SI-89's own wording ("the shipped catalogue, loaded directly").
    const listed = new Set(FIXTURE_FILES.filter((f) => f !== "settings.json"));
    expect(present.filter((f) => !listed.has(f as never))).toEqual([]);
  });

  it("every fixture is loaded, and at the size SI-89 names", () => {
    expect(fixtureApps().length).toBeGreaterThanOrEqual(200);
    expect(Object.keys(fixtureUsage()).length).toBeGreaterThan(0);
    // "~40 windows", with the six named shapes below.
    expect(fixtureWindows().length).toBeGreaterThanOrEqual(40);
    expect(fixtureSettings().length).toBeGreaterThanOrEqual(300);
    // "~5,000 synthetic file records".
    expect(fixtureFiles().length).toBe(5000);
    // "~200 clipboard entries".
    expect(fixtureClips().length).toBe(200);
  });

  it("the window corpus carries the six shapes SI-89 asks for", () => {
    const windows = fixtureWindows();
    expect(windows.filter((w) => w.exe_name === "chrome").length).toBeGreaterThanOrEqual(3);
    expect(windows.filter((w) => w.exe_name === "explorer")).toHaveLength(2);
    expect(windows.filter((w) => w.minimized)).toHaveLength(1);
    expect(windows.filter((w) => w.off_screen)).toHaveLength(1);
    expect(windows.filter((w) => w.restricted).length).toBeGreaterThanOrEqual(1);
    expect(windows.filter((w) => w.exe === "")).toHaveLength(1);
  });

  it("the file corpus scales to PA-27's 250,000 with unique paths", () => {
    // Two shards rather than fifty: the assertion is that shards do not collide,
    // and building a quarter of a million rows to prove it would put PA-27's
    // benchmark cost into the ordinary suite.
    const scaled = scaledFiles(2);
    expect(scaled).toHaveLength(fixtureFiles().length * 2);
    expect(new Set(scaled.map((f) => f.path)).size).toBe(scaled.length);
    expect(FILE_SCALE * fixtureFiles().length).toBe(250_000);
  });
});
