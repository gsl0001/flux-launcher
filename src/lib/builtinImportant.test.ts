import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(resolve(__dirname, file), "utf8");

describe("built-in themes", () => {
  // A layered important declaration beats every unlayered one, so one left in
  // a layered file is one no user theme can override.
  it.each(["../widget-themes.css", "../launcher-themes.css"])("%s has no !important", (file) => {
    const lines = read(file)
      .split("\n")
      .map((line, i) => ({ line: i + 1, text: line.trim() }))
      .filter(({ text }) => text.includes("!important"));
    expect(lines).toEqual([]);
  });

  it("has no unlayered stylesheet of important built-in rules", () => {
    expect(existsSync("src/inline-overrides.css")).toBe(false);
    expect(readFileSync("src/index.css", "utf8")).not.toContain("inline-overrides");
  });
});
