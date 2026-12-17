import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { validateTheme } from "./themeValidate";

const dir = new URL("./__fixtures__/theme-import/", import.meta.url);
const cases: Record<string, { refused: string | null; format: number }> = JSON.parse(
  readFileSync(new URL("cases.json", dir), "utf8"),
);

describe("validateTheme", () => {
  it("covers every fixture file", () => {
    const files = readdirSync(dir).filter((f) => f.endsWith(".css")).sort();
    expect(files).toEqual(Object.keys(cases).sort());
  });

  it.each(Object.entries(cases))("%s", (file, want) => {
    const got = validateTheme(file.replace(/\.css$/, ""), new Uint8Array(readFileSync(new URL(file, dir))));
    expect({ refused: got.refused, format: got.format }).toEqual(want);
  });

  it("allows exactly 256 KB", () => {
    expect(validateTheme("x", new Uint8Array(262144).fill(32)).refused).toBeNull();
    expect(validateTheme("x", new Uint8Array(262145).fill(32)).refused).toBe("too-large");
  });
});
