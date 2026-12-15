import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const BUILTIN = ["../widget-themes.css", "../launcher-themes.css"];

describe("built-in themes", () => {
  it.each(BUILTIN)("%s uses !important only with a stated reason", (file) => {
    const lines = readFileSync(resolve(__dirname, file), "utf8").split("\n");
    const unmarked = lines
      .map((line, i) => ({ line: i + 1, text: line.trim() }))
      .filter(({ text }) => text.includes("!important") && !text.includes("/* keep-important:"));
    expect(unmarked).toEqual([]);
  });
});
