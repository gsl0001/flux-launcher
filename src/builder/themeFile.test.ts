import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { LAUNCHER_PARTS, WIDGET_PARTS } from "../lib/themeContract";
import { validateTheme } from "../lib/themeValidate";
import type { PartStyle } from "./parts";
import { DEFAULT_STATE, RADIUS_MAX, type BuilderState } from "./state";
import { composeFile, END_MARKER, generateCss, slugFor, splitFile } from "./themeFile";

const bytes = (s: string) => new TextEncoder().encode(s);
const full: BuilderState = {
  ...DEFAULT_STATE,
  name: "Ember",
  hint: "Warm",
  base: "carbon",
  colors: { "--w-bg": "#101010", "--accent": "#ff7a00" },
  fonts: { text: "Inter Variable", num: "Geist Mono Variable" },
  radius: 14,
  edge: "glow",
  backdrop: "tint",
  shapes: { clock: "circle" },
  sheet: [["search", "search"], ["pins", "recent"], ["note", "status"], ["preview", "preview"]],
  cards: { clock: [["date", "time"], ["detail", "detail"]], system: [["meters", "meters"], ["network", "network"]] },
  workbench: [["nav", ".", "search", "search", "search", ".", "tools"]],
};

describe("generateCss", () => {
  it("writes nothing but the layer for the default state", () => {
    expect(generateCss(DEFAULT_STATE)).toBe("@layer flux-builder {\n}\n");
  });

  it("writes tokens, fonts, radius, edge, backdrop, shapes and grids", () => {
    const css = generateCss(full);
    expect(css).toContain("--w-bg: #101010;");
    expect(css).toContain("--accent: #ff7a00;");
    expect(css).toContain('--w-font: "Inter Variable", system-ui, sans-serif;');
    expect(css).toContain('--w-font-num: "Geist Mono Variable", ui-monospace, monospace;');
    expect(css).toContain("--w-radius: 14px;");
    expect(css).toContain("--w-ring:");
    expect(css).toContain('[data-lpart~="dim"]');
    expect(css).toContain('[data-card="clock"] { --w-shape: circle; }');
    expect(css).toContain('[data-flux-window="launcher"] [data-layout="sheet"] {');
    expect(css).toContain("grid-template-columns: repeat(2, minmax(0, 1fr));");
    expect(css).toContain('[data-card="clock"] [data-part~="face"] {');
    expect(css).toContain('[data-card="system"][data-part~="card"] {');
    expect(css.startsWith("@layer flux-builder {")).toBe(true);
  });

  it("leaves out a grid whose areas are not rectangles", () => {
    const css = generateCss({ ...DEFAULT_STATE, sheet: [["search", "pins"], ["pins", "search"]] });
    expect(css).not.toContain("grid-template-areas");
  });

  it("writes the Workbench's areas for its own tab with Quick Look closed, never its tracks", () => {
    const wb = [["nav", ".", "recent", "recent", "recent", ".", "tools"]];
    const css = generateCss({ ...DEFAULT_STATE, workbench: wb });
    expect(css).toContain('[data-flux-window="launcher"] [data-layout="workbench"][data-tab="workbench"]:not([data-preview="open"]) {');
    expect(css).not.toMatch(/workbench[^}]*grid-template-columns/);
  });
});

describe("composeFile and splitFile", () => {
  it("is a format 2 file Flux accepts, with its base and name", () => {
    const t = validateTheme("ember", bytes(composeFile(full, ".x { color: red; }\n")));
    expect(t.refused).toBeNull();
    expect(t.format).toBe(2);
    expect(t.base).toBe("carbon");
    expect(t.name).toBe("Ember");
  });

  it("puts the custom CSS after the generated layer, unlayered", () => {
    const file = composeFile(full, ".x { color: red; }\n");
    expect(file.indexOf(END_MARKER)).toBeGreaterThan(file.indexOf("@layer flux-builder"));
    expect(file.endsWith(".x { color: red; }\n")).toBe(true);
  });

  it("round-trips state and custom CSS", () => {
    const custom = "/* mine */\n[data-card=\"clock\"] { padding: 4px; }\n";
    expect(splitFile(composeFile(full, custom))).toEqual({ state: full, custom });
  });

  it("opens a hand-written file as custom CSS, with its header's name, hint and base", () => {
    const file = "/*\n * name: Terminal\n * hint: Green\n * base: matrix\n */\n.a { color: lime; }\n";
    const { state, custom } = splitFile(file);
    expect(state).toEqual({ ...DEFAULT_STATE, name: "Terminal", hint: "Green", base: "matrix" });
    expect(custom).toBe(".a { color: lime; }\n");
  });

  it("opens a headerless file whole", () => {
    expect(splitFile(".a{}").custom).toBe(".a{}");
  });

  it("opens every shipped example theme without losing a byte of its CSS", () => {
    for (const f of readdirSync("docs/themes").filter((n) => n.endsWith(".css"))) {
      const text = readFileSync(`docs/themes/${f}`, "utf8");
      const { custom } = splitFile(text);
      expect(text.endsWith(custom)).toBe(true);
    }
  });
});

// The first five rows are the cases of `theme_import.rs`'s own tests.
describe("slugFor", () => {
  it.each([
    ["Ember", "ember"],
    ["My  Cool Theme!", "my-cool-theme"],
    ["", "theme"],
    ["***", "theme"],
    ["x".repeat(60), "x".repeat(48)],
    ["Ember Glow", "ember-glow"],
    ["  Neon__Night!!  ", "neon-night"],
    ["Café 2", "caf-2"],
    ["..\\..\\evil", "evil"],
    ["../x/y", "x-y"],
    ["theme.css:Zone.Identifier", "theme-css-zone-identifier"],
    ["C:\\Windows\\win.ini", "c-windows-win-ini"],
    ["CON", "con-theme"],
    ["Lpt9", "lpt9-theme"],
    ["console", "console"],
    ["com10", "com10"],
    ["!!!", "theme"],
    ["日本", "theme"],
    ["a".repeat(47) + " b c", "a".repeat(47)],
    ["x".repeat(100), "x".repeat(48)],
  ])("%j → %s", (name, slug) => expect(slugFor(name)).toBe(slug));
});

describe("parts in the generated section", () => {
  it("come after every other rule, inside the layer", () => {
    const css = generateCss({ ...full, parts: { "clock/time": { color: "#ff0000" } } });
    const part = css.indexOf('  [data-card="clock"] [data-part~="time"] {\n    color: #ff0000;\n  }\n');
    expect(part).toBeGreaterThan(css.indexOf('[data-card="system"][data-part~="card"] {'));
    expect(css.endsWith("  }\n}\n")).toBe(true);
  });

  it("make a file Flux accepts with every property on every kind of part", () => {
    const every: PartStyle = {
      color: "#102030", background: "#10203080", border: "#405060", font: "Geist Mono Variable",
      size: 150, weight: 700, radius: RADIUS_MAX, opacity: 20,
    };
    const parts: BuilderState["parts"] = {};
    for (const p of WIDGET_PARTS) parts[`clock/${p}`] = every;
    for (const p of LAUNCHER_PARTS) parts[`launcher/${p}`] = every;
    const t = validateTheme("parts", bytes(composeFile({ ...full, parts }, "")));
    expect(t.refused).toBeNull();
    const css = generateCss({ ...full, parts });
    expect(css).toContain('[data-card="clock"][data-part~="card"] {');
    expect(css).toContain('[data-card="clock"] [data-part~="surface"] {');
    expect(css).toContain('[data-flux-window="launcher"] [data-lpart~="dim"] {\n');
  });

  it("round-trip through the state comment", () => {
    const withParts: BuilderState = {
      ...full,
      parts: { "clock/time": { color: "#ff0000", size: 120 }, "launcher/field": { radius: 4 } },
    };
    expect(splitFile(composeFile(withParts, "")).state).toEqual(withParts);
  });
});
