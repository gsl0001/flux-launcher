import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = resolve(__dirname, "..");
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });

describe("panel styles", () => {
  it("paints panels with classes, never inline styles", () => {
    const offenders = files(SRC).filter((f) => /["'`]var\(--panel-bg\)["'`]/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });
});
