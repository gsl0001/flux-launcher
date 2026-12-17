/// <reference types="node" />
//
// Reads the built `dist/` off disk, like `previewBundle.test.ts`, and is
// skipped the same way when there is no build.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const DIST = join(process.cwd(), "dist", "assets");
const built = existsSync(DIST);

const fontSrc = (csp: string) =>
  csp
    .split(";")
    .map((d) => d.trim().split(/\s+/))
    .find(([name]) => name === "font-src")
    ?.slice(1) ?? [];

describe.skipIf(!built)("the built CSS loads its fonts under the shipped CSP", () => {
  it("inlines no font as a data: URL when font-src does not allow data:", () => {
    const conf = JSON.parse(readFileSync(join(process.cwd(), "src-tauri", "tauri.conf.json"), "utf8"));
    const { csp, devCsp } = conf.app.security;
    for (const policy of [csp, devCsp]) expect(fontSrc(policy)).not.toContain("data:");

    const inlined = readdirSync(DIST)
      .filter((f) => f.endsWith(".css"))
      .flatMap((f) => readFileSync(join(DIST, f), "utf8").match(/url\(\s*["']?data:font\/[a-z0-9.+-]+/gi) ?? []);
    expect(inlined).toEqual([]);
  });
});
