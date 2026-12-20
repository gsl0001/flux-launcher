import { describe, expect, it } from "vitest";
import {
  WIDGET_THEMES,
  WIDGET_THEME_HINTS,
  WIDGET_THEME_LABELS,
  resolveWidgetTheme,
} from "./widgetTheme";

describe("widget themes", () => {
  it("offers the twenty-three, Signal noir's first", () => {
    expect([...WIDGET_THEMES]).toEqual([
      "noir",
      "slate",
      "glass",
      "carbon",
      "paper",
      "everforest",
      "kanagawa",
      "dawn",
      "matrix",
      "halftone",
      "aura",
      "holo",
      "gunmetal",
      "poster",
      "tokyo",
      "caelestia",
      "liquid",
      "thermal",
      "toybox",
      "playroom",
      "prism",
      "pebble",
      "pebble-dark",
    ]);
  });

  it("passes a known name through", () => {
    expect(resolveWidgetTheme("paper")).toBe("paper");
    expect(resolveWidgetTheme("carbon")).toBe("carbon");
  });

  it("falls back to the default a new install is written with", () => {
    // The Rust default fills a missing `widget_theme` with the same name, so
    // the two sides cannot disagree about a config that never chose.
    expect(resolveWidgetTheme(undefined)).toBe("noir");
    expect(resolveWidgetTheme("")).toBe("noir");
    expect(resolveWidgetTheme("chartreuse")).toBe("noir");
    expect(resolveWidgetTheme("slate")).toBe("slate");
  });

  it("is not fooled by inherited object keys", () => {
    // The value comes from a hand-editable file, and a plain-object lookup
    // would answer "toString" out of its prototype — which is not a theme.
    expect(resolveWidgetTheme("toString")).toBe("noir");
    expect(resolveWidgetTheme("constructor")).toBe("noir");
  });

  it("describes every theme it offers", () => {
    // A theme with no label is a blank button in the picker.
    for (const theme of WIDGET_THEMES) {
      expect(WIDGET_THEME_LABELS[theme]).toBeTruthy();
      expect(WIDGET_THEME_HINTS[theme]).toBeTruthy();
    }
  });
});
