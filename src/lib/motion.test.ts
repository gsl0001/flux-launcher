import { describe, expect, it } from "vitest";
import { MOTION_NAMES, MOTION_PRESETS, buildMotion, resolveMotion } from "./motion";

/** Nothing the user picks may make the overlay feel slow to open. */
const BUDGET_MS = 500;

describe("motion presets", () => {
  it("offers exactly the four documented presets", () => {
    expect([...MOTION_NAMES]).toEqual(["instant", "subtle", "smooth", "cinematic"]);
  });

  it("builds a complete vocabulary for every preset", () => {
    // A missing key here is a crash at render, not a style bug.
    for (const name of MOTION_NAMES) {
      const m = buildMotion(MOTION_PRESETS[name]);
      expect(m.shell).toBeDefined();
      expect(m.section).toBeDefined();
      expect(m.hoverLift).toBeDefined();
      expect(m.tapPress).toBeDefined();
      expect(m.hoverTransition).toBeDefined();
      expect(m.layoutTransition).toBeDefined();
      expect(m.dropdown).toBeDefined();
      expect(m.scaleIn).toBeDefined();
    }
  });

  it("keeps every preset inside the entrance budget", () => {
    // Entrance duration plus the stagger across the seven overlay sections.
    for (const name of MOTION_NAMES) {
      const m = buildMotion(MOTION_PRESETS[name]);
      const show = m.shell.show as { transition: { duration: number; staggerChildren: number } };
      const total = (show.transition.duration + show.transition.staggerChildren * 7) * 1000;
      expect(total, `${name} entrance`).toBeLessThanOrEqual(BUDGET_MS);
    }
  });

  it("makes instant instant and cinematic the slowest", () => {
    const instant = buildMotion(MOTION_PRESETS.instant).hoverTransition as { duration: number };
    const subtle = buildMotion(MOTION_PRESETS.subtle).hoverTransition as { duration: number };
    const cinematic = buildMotion(MOTION_PRESETS.cinematic).hoverTransition as { duration: number };
    expect(instant.duration).toBe(0);
    expect(cinematic.duration).toBeGreaterThan(subtle.duration);
  });

  it("gives instant no travel and no hover movement", () => {
    const m = buildMotion(MOTION_PRESETS.instant);
    expect(m.section.hidden).toEqual({ opacity: 0 });
    expect(m.hoverLift).toEqual({});
  });

  it("falls back to subtle for an unknown name rather than rendering untokenised", () => {
    expect(resolveMotion("cinematic")).toBe(MOTION_PRESETS.cinematic);
    expect(resolveMotion("nonsense")).toBe(MOTION_PRESETS.subtle);
    expect(resolveMotion(undefined)).toBe(MOTION_PRESETS.subtle);
  });
});
