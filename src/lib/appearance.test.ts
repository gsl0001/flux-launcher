import { describe, expect, it } from "vitest";
import { ACCENTS, LAYOUTS, SURFACES, resolveAccent, resolveLayout, resolveSurface } from "./appearance";

describe("appearance", () => {
  it("offers the six accents and three surfaces", () => {
    expect([...ACCENTS]).toEqual(["amber", "violet", "cyan", "emerald", "rose", "slate"]);
    expect([...SURFACES]).toEqual(["glass", "solid", "minimal"]);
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

  it("falls back rather than leaving the app untokenised", () => {
    expect(resolveAccent("chartreuse")).toBe("amber");
    expect(resolveAccent(undefined)).toBe("amber");
    expect(resolveSurface("frosted")).toBe("glass");
    expect(resolveSurface(undefined)).toBe("glass");
  });

  it("is not fooled by inherited object keys", () => {
    // A plain-object lookup answers "toString"/"constructor" from the
    // prototype, which would resolve to something that is not an accent at all.
    expect(resolveAccent("toString")).toBe("amber");
    expect(resolveAccent("constructor")).toBe("amber");
    expect(resolveSurface("toString")).toBe("glass");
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
