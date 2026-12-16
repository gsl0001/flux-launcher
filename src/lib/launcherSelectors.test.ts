import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LAUNCHER_REGIONS, WIDGET_REGIONS } from "./themeContract";

const FILES = ["src/launcher-themes.css", "src/theme.css"];

/** The selectors of every rule, without comments. */
function selectors(css: string): string[] {
  return [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{/g)]
    .map((m) => m[1].trim())
    .filter((s) => !s.startsWith("@"));
}

// The blanket "everything rounded or shadowed" rules of the square themes: they
// mean every such element, not one element found by its classes.
const BLANKET = /\[class\*="(rounded|rounded-\[|shadow-)"\]/;

describe("launcher selectors", () => {
  for (const file of FILES) {
    const all = selectors(readFileSync(file, "utf8"));

    it(`${file} finds no element by a Tailwind class fragment`, () => {
      expect(all.filter((s) => s.includes("[class*=") && !BLANKET.test(s))).toEqual([]);
    });

    it(`${file} finds no element by DOM depth`, () => {
      // A child combinator to a bare element (`> div`, `> button:first-child`).
      expect(all.filter((s) => />\s*(div|span|button|svg|ul|li|p)\b/.test(s))).toEqual([]);
    });

    it(`${file} finds no layout by its entrance beats`, () => {
      expect(all.filter((s) => s.includes(":has(> div[data-flux-beat"))).toEqual([]);
    });
  }
});

describe("region bindings", () => {
  it("binds every region name exactly once", () => {
    const css = ["src/widget-parts.css", "src/launcher-parts.css"].map((f) => readFileSync(f, "utf8")).join("\n");
    // The Workbench's own names are bound by [data-layout="workbench"] rules,
    // because Flux always templates that grid; everything a flow grid can hold
    // needs its [data-templated] binding.
    const names = new Set([...Object.values(WIDGET_REGIONS).flat(), ...LAUNCHER_REGIONS.sheet]);
    for (const name of names) {
      const flow = css.match(new RegExp(`\\[data-templated\\] > \\[data-region="${name}"\\]`, "g")) ?? [];
      expect(flow.length, `[data-templated] binding for ${name}`).toBe(1);
    }
  });

  it("binds every Workbench region exactly once", () => {
    const css = readFileSync("src/launcher-parts.css", "utf8");
    for (const name of LAUNCHER_REGIONS.workbench) {
      const bound = css.match(new RegExp(`\\[data-layout="workbench"\\] > \\[data-region="${name}"\\]`, "g")) ?? [];
      expect(bound.length, `[data-layout="workbench"] binding for ${name}`).toBe(1);
    }
  });
});
