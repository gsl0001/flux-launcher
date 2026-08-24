import { describe, expect, it } from "vitest";
import {
  WIDGET_THEMES,
  WIDGET_THEME_HINTS,
  WIDGET_THEME_LABELS,
  resolveWidgetTheme,
} from "./widgetTheme";

describe("widget themes", () => {
  it("offers the nine", () => {
    expect([...WIDGET_THEMES]).toEqual([
      "slate",
      "glass",
      "carbon",
      "paper",
      "everforest",
      "kanagawa",
      "dawn",
      "matrix",
      "halftone",
    ]);
  });

  it("passes a known name through", () => {
    expect(resolveWidgetTheme("paper")).toBe("paper");
    expect(resolveWidgetTheme("carbon")).toBe("carbon");
  });

  it("falls back to what every install already looks like", () => {
    // A config written before this setting existed must not restyle the
    // widgets the first time a newer build reads it.
    expect(resolveWidgetTheme(undefined)).toBe("slate");
    expect(resolveWidgetTheme("")).toBe("slate");
    expect(resolveWidgetTheme("chartreuse")).toBe("slate");
  });

  it("is not fooled by inherited object keys", () => {
    // The value comes from a hand-editable file, and a plain-object lookup
    // would answer "toString" out of its prototype — which is not a theme.
    expect(resolveWidgetTheme("toString")).toBe("slate");
    expect(resolveWidgetTheme("constructor")).toBe("slate");
  });

  it("describes every theme it offers", () => {
    // A theme with no label is a blank button in the picker.
    for (const theme of WIDGET_THEMES) {
      expect(WIDGET_THEME_LABELS[theme]).toBeTruthy();
      expect(WIDGET_THEME_HINTS[theme]).toBeTruthy();
    }
  });
});
