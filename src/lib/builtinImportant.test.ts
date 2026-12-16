import { readFileSync } from "node:fs";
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

  it("inline-overrides.css holds only important declarations, each with a stated reason", () => {
    const css = read("../inline-overrides.css");
    const unmarked = css
      .split("\n")
      .map((line, i) => ({ line: i + 1, text: line.trim() }))
      .filter(({ text }) => text.includes("!important") && !text.includes("/* keep-important:"));
    expect(unmarked).toEqual([]);

    const declarations = css
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/[^{}]*\{/g, "{")
      .split(/[{};]/)
      .map((d) => d.replace(/\s+/g, " ").trim())
      .filter(Boolean);
    expect(declarations.length).toBeGreaterThan(0);
    expect(declarations.filter((d) => !d.endsWith("!important"))).toEqual([]);
  });

  // Only Thermal's meter fill width remains: Meter keeps that width inline
  // because it is computed per render, so replacing it still needs !important.
  it("keeps no widget rule in inline-overrides.css but Thermal's meter fill width", () => {
    const overrides = read("../inline-overrides.css");
    expect(overrides).not.toContain("keep-important: WidgetCards");
    const widgetSelectors = overrides
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("}")
      .map((block) => block.split("{")[0].trim())
      .filter((selector) => selector.includes("[data-part"));
    expect(widgetSelectors).toEqual(['[data-widget-theme="thermal"] [data-part="meter-fill"]']);
  });
});
