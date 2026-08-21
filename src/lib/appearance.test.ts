import { describe, expect, it } from "vitest";
import { ACCENTS, SURFACES, resolveAccent, resolveSurface } from "./appearance";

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
