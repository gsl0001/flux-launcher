import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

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
    expect(withoutComments).toContain('@import "./theme.css" layer(flux-app);');
    expect(withoutComments).toContain('@import "./app.css" layer(flux-app);');
    expect(withoutComments).toContain('@import "./launcher-themes.css" layer(flux-builtin);');
    expect(withoutComments).toContain('@import "./widget-themes.css" layer(flux-builtin);');
  });

  it("keeps style rules out of index.css, where they would be unlayered", () => {
    const rules = withoutComments
      .split("\n")
      .filter((l) => /^\s*(\[|\.|#|:root|html|body|@media|@keyframes|@supports)/.test(l));
    expect(rules).toEqual([]);
  });
});
