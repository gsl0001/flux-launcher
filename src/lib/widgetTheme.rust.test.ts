import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { THEME_REFUSAL_TEXT, WIDGET_THEMES, resolveThemeBase, resolveWidgetTheme } from "./widgetTheme";

const rust = readFileSync(new URL("../../src-tauri/src/themes.rs", import.meta.url), "utf8");

describe("themes.rs and widgetTheme.ts", () => {
  it("list the same built-in themes in the same order", () => {
    const block = /BUILTIN_THEMES: \[&str; \d+\] = \[([^\]]*)\]/.exec(rust)?.[1] ?? "";
    expect([...block.matchAll(/"([a-z-]+)"/g)].map((m) => m[1])).toEqual([...WIDGET_THEMES]);
  });

  it("name the same refusal codes", () => {
    const codes = [...rust.matchAll(/pub const REFUSED_[A-Z_0-9]+: &str = "([a-z0-9-]+)";/g)].map((m) => m[1]);
    expect(codes.sort()).toEqual(Object.keys(THEME_REFUSAL_TEXT).sort());
  });
});

describe("resolveThemeBase", () => {
  it("falls back to Slate, not Noir", () => {
    expect(resolveThemeBase("sparkle")).toBe("slate");
    expect(resolveThemeBase(undefined)).toBe("slate");
    expect(resolveThemeBase("carbon")).toBe("carbon");
  });

  it("leaves the picker's own fallback at Noir", () => {
    expect(resolveWidgetTheme(undefined)).toBe("noir");
  });
});
