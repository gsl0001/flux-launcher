import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { BARS, composite, contrastRatio, parseColor, round2 } from "./contrast";
import {
  ROLES,
  WALLPAPERS,
  block,
  buildMatrix,
  dimsFor,
  matrixMarkdown,
  readTokens,
} from "./contrastMatrix";
import { ACCENTS, SURFACES, SURFACE_DIM_FLOOR, resolveOpacity } from "../appearance";

const DOC = fileURLToPath(new URL("../../../docs/a11y/contrast-matrix.md", import.meta.url));

describe("contrast arithmetic", () => {
  it("measures the two colours WCAG's own examples pin", () => {
    // Black on white is 21:1 by definition, and the ratio is symmetric.
    expect(round2(contrastRatio(parseColor("#000"), parseColor("#ffffff")))).toBe(21);
    expect(round2(contrastRatio(parseColor("#ffffff"), parseColor("#000000")))).toBe(21);
    expect(round2(contrastRatio(parseColor("#808080"), parseColor("#808080")))).toBe(1);
  });

  it("composites bottom to top, and an opaque layer hides what is under it", () => {
    const half = composite([parseColor("#ffffff"), parseColor("rgb(0 0 0 / 0.5)")]);
    expect(round2(half.r)).toBe(127.5);
    const opaque = composite([parseColor("#ffffff"), parseColor("#101319")]);
    expect(opaque).toMatchObject({ r: 16, g: 19, b: 25 });
  });

  it("reads both alpha shapes theme.css writes", () => {
    expect(parseColor("rgb(20 21 25 / 0.92)").a).toBeCloseTo(0.92);
    expect(parseColor("rgba(20, 21, 25, 0.92)").a).toBeCloseTo(0.92);
    expect(() => parseColor("var(--nope)")).toThrow();
  });
});

describe("reading the shipped palette out of theme.css", () => {
  it("anchors a selector to its own block", () => {
    const css = `
      :root[data-accent="violet"] { --accent-text: #a78bfa; }
      :root { --text-primary: #ffffff; }
    `;
    // Unanchored, `:root` found the accent block first and the matrix was
    // measured against one accent's overrides as if they were the defaults.
    expect(block(css, ":root")).toEqual({ "--text-primary": "#ffffff" });
    expect(block(css, ':root[data-accent="violet"]')).toEqual({ "--accent-text": "#a78bfa" });
  });

  it("ends a block at its matching brace, not at the first one inside it", () => {
    const css = `:root { --a: 1; @media (min-width: 1px) { --ignored: 2; } --b: 3; }`;
    expect(block(css, ":root")).toMatchObject({ "--a": "1", "--b": "3" });
  });

  it("throws on a block it could not read rather than reporting an empty one", () => {
    // The difference the `??` in `buildMatrix` turns on: an accent with no
    // override for a role falls back to `:root`, which is right; an accent
    // block nobody could parse falls back for *every* role, which measures the
    // wrong palette and passes.
    expect(() => block(":root { color: red }", ":root")).toThrow(/no custom properties/);
    expect(() => block(":root { --a: 1;", ":root")).toThrow(/never closed/);
    expect(() => block(":root { --a: 1 }", ":hover")).toThrow(/has no :hover/);
  });
});

describe("AX-4: the full matrix clears AA", () => {
  const cells = buildMatrix();

  it("enumerates every surface, dim, accent and wallpaper", () => {
    // 4 surfaces × 4 wallpapers × their dim steps × 7 accents × 10 roles, plus
    // the popover's own 70. The count is spelled out per axis rather than as a
    // floor, so dropping an axis fails here instead of quietly shrinking the
    // sweep: a `toBeGreaterThan` still passes with a wallpaper or an accent
    // missing, which is exactly the regression this exists to catch.
    const dimSteps = SURFACES.reduce((total, surface) => total + dimsFor(surface).length, 0);
    expect(dimSteps).toBe(36);
    const panelCells = dimSteps * Object.keys(WALLPAPERS).length * ACCENTS.length * ROLES.length;
    const popoverCells = ACCENTS.length * ROLES.length;
    expect(panelCells).toBe(10_080);
    expect(popoverCells).toBe(70);
    expect(cells.length).toBe(10_150);
    expect(new Set(cells.map((c) => c.surface)).size).toBe(5);
    expect(new Set(cells.map((c) => c.wallpaper)).size).toBe(5);
  });

  it("has no cell below its bar", () => {
    const failures = cells.filter((cell) => !cell.passes);
    expect(
      failures.map(
        (c) =>
          `${c.role} on ${c.surface} at dim ${c.dim} over ${c.wallpaper} (${c.accent}): ` +
          `${c.ratio}:1 < ${BARS[c.bar]}`,
      ),
    ).toEqual([]);
  });

  it("records the corner ST-13's dim floor exists for", () => {
    // The corner AX-4 names by hand: tertiary text on glass over a pure white
    // wallpaper, at the lowest dim the slider will go to for that surface.
    const corner = cells.find(
      (c) =>
        c.surface === "glass" &&
        c.wallpaper === "white" &&
        c.role === "--text-tertiary" &&
        c.dim === SURFACE_DIM_FLOOR.glass,
    );
    expect(corner?.ratio).toBeGreaterThanOrEqual(4.5);
    // ST-13's other half: a stored 0.4 renders at the floor without the file
    // being rewritten.
    expect(resolveOpacity(0.4, "glass")).toBe(SURFACE_DIM_FLOOR.glass);
  });

  it("agrees with the checked-in docs/a11y/contrast-matrix.md", () => {
    // Compared, not written. Writing it here made a test run edit the working
    // tree — `--watch` rewrote it on every keystroke — and made drift
    // impossible to fail on, because the run that would have noticed had
    // already fixed it. `npm run a11y:docs` writes it now.
    const rendered = matrixMarkdown(cells);
    expect(rendered).toContain("--text-tertiary");
    const onDisk = readFileSync(DOC, "utf8").replace(/\r\n/g, "\n");
    const want = rendered.split("\n");
    const have = onDisk.split("\n");
    const at = want.findIndex((line, i) => line !== have[i]);
    expect(
      at,
      `docs/a11y/contrast-matrix.md is out of date at line ${at + 1}:\n` +
        `  checked in: ${have[at] ?? "(end of file)"}\n` +
        `  generated:  ${want[at] ?? "(end of file)"}\n` +
        "Run `npm run a11y:docs` and commit the result.",
    ).toBe(-1);
    expect(have.length).toBe(want.length);
  });

  it("reads its tokens from the shipped stylesheet", () => {
    const tokens = readTokens();
    expect(tokens.root["--text-tertiary"]).toMatch(/^#/);
    expect(tokens.surfaces.glass["--panel-bg"]).toContain("rgb");
    expect(tokens.accents.violet["--accent-text"]).toBe("#a78bfa");
  });
});
