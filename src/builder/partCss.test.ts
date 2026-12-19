import { describe, expect, it } from "vitest";

import { fontFallback, partDeclarations, partRules, partSelector } from "./partCss";

describe("part selectors", () => {
  it("scope a widget part by its card", () => {
    expect(partSelector("clock/time")).toBe('[data-card="clock"] [data-part~="time"]');
  });

  it("put the card part on the card's root itself", () => {
    expect(partSelector("system/card")).toBe('[data-card="system"][data-part~="card"]');
  });

  it("keep surface inside the root, where WidgetCards draws it", () => {
    expect(partSelector("clock/surface")).toBe('[data-card="clock"] [data-part~="surface"]');
  });

  it("scope a launcher part to the launcher window", () => {
    expect(partSelector("launcher/field")).toBe('[data-flux-window="launcher"] [data-lpart~="field"]');
  });
});

describe("part rules", () => {
  it("write every property", () => {
    expect(
      partDeclarations({
        color: "#102030", background: "#10203080", border: "#405060", font: "Inter Variable",
        size: 120, weight: 600, radius: 8, opacity: 55,
      }),
    ).toEqual([
      "color: #102030;",
      "background: #10203080;",
      "border-color: #405060;",
      'font-family: "Inter Variable", system-ui, sans-serif;',
      "font-size: 120px;",
      "font-weight: 600;",
      "border-radius: 8px;",
      "opacity: 0.55;",
    ]);
  });

  it("fall back to a monospace face after the mono families", () => {
    expect(fontFallback("Geist Mono Variable")).toBe("ui-monospace, monospace");
    expect(fontFallback("JetBrains Mono Variable")).toBe("ui-monospace, monospace");
    expect(fontFallback("Saira Variable")).toBe("system-ui, sans-serif");
  });

  it("write one rule per part, in key order", () => {
    expect(partRules({ "clock/time": { color: "#ff0000" }, "clock/date": { size: 90 } })).toBe(
      '[data-card="clock"] [data-part~="date"] {\n  font-size: 90px;\n}\n' +
        '[data-card="clock"] [data-part~="time"] {\n  color: #ff0000;\n}\n',
    );
  });

  it("never write an opacity for the search field", () => {
    const css = partRules({ "launcher/field-input": { opacity: 40, color: "#ffffff" }, "launcher/field": { opacity: 40 } });
    expect(css).not.toContain("opacity");
    expect(css).toContain("color: #ffffff;");
    expect(css).not.toContain('[data-lpart~="field"] {');
  });

  it("write nothing for no parts", () => {
    expect(partRules({})).toBe("");
  });
});
