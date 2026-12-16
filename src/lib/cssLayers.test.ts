import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { WIDGET_REGIONS } from "./themeContract";

const index = readFileSync(resolve(__dirname, "../index.css"), "utf8");
const withoutComments = index.replace(/\/\*[\s\S]*?\*\//g, "");

describe("cascade layers", () => {
  it("declares Flux's layers right after Tailwind", () => {
    const statements = withoutComments
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.startsWith("@import") || l.startsWith("@layer"));
    expect(statements[0]).toBe('@import "tailwindcss";');
    expect(statements[1]).toBe("@layer flux-guard, flux-app, flux-builtin, flux-builder;");
  });

  it("imports each stylesheet into its layer", () => {
    expect(withoutComments).toContain('@import "./guard.css" layer(flux-guard);');
    expect(withoutComments).toContain('@import "./theme.css" layer(flux-app);');
    expect(withoutComments).toContain('@import "./app.css" layer(flux-app);');
    expect(withoutComments).toContain('@import "./widget-parts.css" layer(flux-app);');
    expect(withoutComments).toContain('@import "./launcher-themes.css" layer(flux-builtin);');
    expect(withoutComments).toContain('@import "./widget-themes.css" layer(flux-builtin);');
  });

  it("imports the inline-style overrides unlayered, after the layered sheets", () => {
    // Unlayered so a user theme's own !important can still beat them.
    const imports = withoutComments.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("@import"));
    const overrides = imports.indexOf('@import "./inline-overrides.css";');
    expect(overrides).toBeGreaterThan(imports.indexOf('@import "./widget-themes.css" layer(flux-builtin);'));
    expect(overrides).toBe(imports.length - 1);
  });

  it("keeps style rules out of index.css, where they would be unlayered", () => {
    // Tailwind's directives are not rules, and `@theme` holds tokens rather
    // than selectors, so its body is set aside before looking.
    const rules = withoutComments
      .replace(/@theme\s*\{[^}]*\}/g, "")
      .split("\n")
      .filter((l) => !/^\s*@(import|layer|theme|custom-variant)\b/.test(l))
      .filter((l) => /^\s*([a-z*.#:[]|@)/i.test(l));
    expect(rules).toEqual([]);
  });

  it("makes every guardrail important, or it would lose to the themes", () => {
    const guard = readFileSync(resolve(__dirname, "../guard.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const declarations = guard.split("\n").filter((l) => /^\s*[\w-]+\s*:[^{]*;\s*$/.test(l));
    expect(declarations.length).toBeGreaterThan(0);
    expect(declarations.filter((l) => !l.includes("!important"))).toEqual([]);
  });

  it("binds every contract region to its area on a templated grid", () => {
    const parts = readFileSync(resolve(__dirname, "../widget-parts.css"), "utf8");
    for (const name of new Set(Object.values(WIDGET_REGIONS).flat())) {
      expect(parts).toContain(`[data-templated] > [data-region="${name}"] { grid-area: ${name}; }`);
    }
  });
});
