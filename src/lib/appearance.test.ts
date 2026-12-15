import { describe, expect, it } from "vitest";
import { ACCENTS, LAYOUTS, SURFACES, resolveAccent, resolveLayout, resolveSurface } from "./appearance";

describe("appearance", () => {
  it("offers the seven accents and four surfaces, Signal noir's first", () => {
    expect([...ACCENTS]).toEqual(["flux", "amber", "violet", "cyan", "emerald", "rose", "slate"]);
    expect([...SURFACES]).toEqual(["noir", "glass", "solid", "minimal", "liquid"]);
  });

  it("keeps the old config values working", () => {
    // Existing installs say "orange"/"purple"; nobody should have to migrate.
    expect(resolveAccent("orange")).toBe("amber");
    expect(resolveAccent("purple")).toBe("violet");
  });

  it("passes through the new names", () => {
    expect(resolveAccent("cyan")).toBe("cyan");
    expect(resolveSurface("solid")).toBe("solid");
  });

  it("falls back to the Signal noir default rather than leaving the app untokenised", () => {
    expect(resolveAccent("chartreuse")).toBe("flux");
    expect(resolveAccent(undefined)).toBe("flux");
    expect(resolveSurface("frosted")).toBe("noir");
    expect(resolveSurface(undefined)).toBe("noir");
  });

  it("keeps an install that chose the old default", () => {
    expect(resolveAccent("amber")).toBe("amber");
    expect(resolveSurface("glass")).toBe("glass");
  });

  it("is not fooled by inherited object keys", () => {
    // A plain-object lookup answers "toString"/"constructor" from the
    // prototype, which would resolve to something that is not an accent at all.
    expect(resolveAccent("toString")).toBe("flux");
    expect(resolveAccent("constructor")).toBe("flux");
    expect(resolveSurface("toString")).toBe("noir");
  });
});

describe("resolveLayout", () => {
  it("keeps a known layout", () => {
    expect(resolveLayout("sheet")).toBe("sheet");
    expect(resolveLayout("workbench")).toBe("workbench");
  });

  it("falls back to the workbench for anything else", () => {
    // The fallback is what every install had before the setting existed, so a
    // config written by an older build must not land on the other layout.
    expect(resolveLayout(undefined)).toBe("workbench");
    expect(resolveLayout("")).toBe("workbench");
    expect(resolveLayout("constructor")).toBe("workbench");
    expect(resolveLayout("SHEET")).toBe("workbench");
  });

  it("offers both layouts to the picker", () => {
    expect([...LAYOUTS]).toEqual(["workbench", "sheet"]);
  });
});
