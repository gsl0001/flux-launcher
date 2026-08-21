import { describe, expect, it } from "vitest";
import {
  MOTION_NAMES,
  MOTION_PRESETS,
  SECTION_BEATS,
  buildMotion,
  resolveMotion,
  type MotionVocabulary,
} from "./motion";

/** Nothing the user picks may make the overlay feel slow to open. */
const BUDGET_MS = 500;

/** How long a press may take to acknowledge before it stops feeling connected. */
const PRESS_MS = 100;

/**
 * The last beat's `show`, resolved.
 *
 * `section.show` is a function of the beat now, so the entrance total is read
 * off the real variant the last section will be handed rather than recomputed
 * from the preset — a change to the delay maths cannot slip past the budget.
 */
function lastBeat(m: MotionVocabulary) {
  const show = m.section.show as (beat: number) => {
    transition: { duration: number; delay: number; ease: unknown };
  };
  return show(SECTION_BEATS - 1).transition;
}

describe("motion presets", () => {
  it("offers exactly the four documented presets", () => {
    expect([...MOTION_NAMES]).toEqual(["instant", "subtle", "smooth", "cinematic"]);
  });

  it("builds a complete vocabulary for every preset", () => {
    // A missing key here is a crash at render, not a style bug.
    for (const name of MOTION_NAMES) {
      const m = buildMotion(MOTION_PRESETS[name]);
      expect(m.shell, name).toBeDefined();
      expect(m.section, name).toBeDefined();
      expect(m.hoverLift, name).toBeDefined();
      expect(m.tapPress, name).toBeDefined();
      expect(m.hoverTransition, name).toBeDefined();
      expect(m.tapTransition, name).toBeDefined();
      expect(m.layoutTransition, name).toBeDefined();
      expect(m.ringSpring, name).toBeDefined();
      expect(m.paneSlide, name).toBeDefined();
      expect(m.dropdown, name).toBeDefined();
      expect(m.scaleIn, name).toBeDefined();
      expect(m.scaleIn.exit, name).toBeDefined();
    }
  });

  it("keeps every preset inside the entrance budget", () => {
    // Derived from SECTION_BEATS, not from a copy of the section count: a fifth
    // beat has to be paid for here rather than silently spending the budget.
    for (const name of MOTION_NAMES) {
      const { duration, delay } = lastBeat(buildMotion(MOTION_PRESETS[name]));
      expect((delay + duration) * 1000, `${name} entrance`).toBeLessThanOrEqual(BUDGET_MS);
    }
  });

  it("cascades by beat rather than by DOM order", () => {
    for (const name of MOTION_NAMES) {
      const preset = MOTION_PRESETS[name];
      const m = buildMotion(preset);
      const show = m.section.show as (beat: number) => { transition: { delay: number } };
      // Beat 0 is the search field; nothing may arrive before it.
      expect(show(0).transition.delay, name).toBe(0);
      expect(show(2).transition.delay, name).toBeCloseTo(2 * preset.stagger, 5);
      // The shell no longer orders its children, which is what put the inert
      // icon rail first.
      const shell = m.shell.show as { transition: Record<string, unknown> };
      expect(shell.transition.staggerChildren, name).toBeUndefined();
    }
  });

  it("gives the fuller presets a readable cascade, not just a longer one", () => {
    // The last beat has to start well inside its own travel: a spread that is a
    // rounding error against the duration is unison, not a sweep.
    for (const name of ["subtle", "smooth", "cinematic"] as const) {
      const { duration, delay } = lastBeat(buildMotion(MOTION_PRESETS[name]));
      expect(delay / duration, `${name} spread`).toBeGreaterThan(0.5);
      // …and no later than the first beat lands, so the entrance overlaps into
      // one sweep instead of queueing.
      expect(delay, `${name} last beat`).toBeLessThanOrEqual(duration);
    }
    // And the richer the preset, the wider the step.
    expect(MOTION_PRESETS.cinematic.stagger).toBeGreaterThan(MOTION_PRESETS.smooth.stagger);
    expect(MOTION_PRESETS.smooth.stagger).toBeGreaterThan(MOTION_PRESETS.subtle.stagger);
  });

  it("never animates a filter, which would kill the panels' backdrop blur", () => {
    // An element with a non-`none` filter is a backdrop root, framer leaves the
    // final value inline forever, and reduced motion does not collapse it.
    for (const name of MOTION_NAMES) {
      const m = buildMotion(MOTION_PRESETS[name]);
      const show = m.section.show as (beat: number) => Record<string, unknown>;
      for (const target of [m.section.hidden as Record<string, unknown>, show(0)]) {
        expect(target.filter, name).toBeUndefined();
        expect(target.backdropFilter, name).toBeUndefined();
      }
    }
  });

  it("makes instant instant and cinematic the slowest entrance", () => {
    const instant = buildMotion(MOTION_PRESETS.instant);
    const subtle = buildMotion(MOTION_PRESETS.subtle);
    const cinematic = buildMotion(MOTION_PRESETS.cinematic);
    expect((instant.hoverTransition as { duration: number }).duration).toBe(0);
    expect(lastBeat(instant).duration).toBe(0);
    expect(lastBeat(cinematic).duration).toBeGreaterThan(lastBeat(subtle).duration);
  });

  it("acknowledges a press at the same speed whatever the preset", () => {
    // Press feedback is about the user's own action, so it is never tuned by a
    // style setting — that is how cinematic ended up taking 280ms to respond.
    const durations = MOTION_NAMES.filter((n) => n !== "instant").map(
      (n) => (buildMotion(MOTION_PRESETS[n]).tapTransition as { duration: number }).duration,
    );
    expect(new Set(durations).size).toBe(1);
    for (const d of durations) expect(d * 1000).toBeLessThanOrEqual(PRESS_MS);
    expect((buildMotion(MOTION_PRESETS.instant).tapTransition as { duration: number }).duration).toBe(0);
  });

  it("hovers on a spring so a reversal is not a half-committed lift", () => {
    for (const name of ["subtle", "smooth", "cinematic"] as const) {
      const hover = buildMotion(MOTION_PRESETS[name]).hoverTransition as {
        type: string;
        duration?: number;
      };
      expect(hover.type, name).toBe("spring");
      expect(hover.duration, name).toBeUndefined();
    }
  });

  it("gives each preset its own entrance curve and leaves the short ones alone", () => {
    const eases = MOTION_NAMES.filter((n) => n !== "instant").map((n) =>
      String(MOTION_PRESETS[n].ease),
    );
    expect(new Set(eases).size).toBe(eases.length);
    for (const name of MOTION_NAMES) {
      const preset = MOTION_PRESETS[name];
      const m = buildMotion(preset);
      expect(lastBeat(m).ease, name).toEqual(preset.ease);
      // Below ~150ms a curve is imperceptible, so these stay on the one arrival
      // easing rather than becoming another thing a preset can get wrong.
      expect((m.dropdown.transition as { ease: string }).ease, name).toBe("easeOut");
      expect((m.layoutTransition as { ease: string }).ease, name).toBe("easeOut");
    }
    for (const name of ["subtle", "smooth", "cinematic"] as const) {
      const tap = buildMotion(MOTION_PRESETS[name]).tapTransition as { ease: string };
      expect(tap.ease, name).toBe("easeOut");
    }
  });

  it("scales the system rings with the preset and stops them dead on instant", () => {
    expect(buildMotion(MOTION_PRESETS.instant).ringSpring).toEqual({ type: false });
    const stiffness = (name: "subtle" | "smooth" | "cinematic") =>
      (buildMotion(MOTION_PRESETS[name]).ringSpring as { stiffness: number }).stiffness;
    // A fuller preset means a slower sweep, so stiffness falls as scale rises.
    expect(stiffness("cinematic")).toBeLessThan(stiffness("smooth"));
    expect(stiffness("smooth")).toBeLessThan(stiffness("subtle"));
  });

  it("lets the confirm dialog leave instead of hard-cutting", () => {
    for (const name of ["subtle", "smooth", "cinematic"] as const) {
      const { scaleIn } = buildMotion(MOTION_PRESETS[name]);
      const exit = scaleIn.exit as { opacity: number; scale: number; transition: { duration: number } };
      expect(exit.opacity, name).toBe(0);
      expect(exit.scale, name).toBe(0.98);
      // Leaving is faster than arriving: the answer is already given.
      expect(exit.transition.duration, name).toBeLessThan(
        (scaleIn.transition as { duration: number }).duration,
      );
    }
    const instant = buildMotion(MOTION_PRESETS.instant).scaleIn.exit as { scale: number };
    expect(instant.scale).toBe(1);
  });

  it("hands the onboarding wizard a slide that follows the preset being picked", () => {
    const duration = (name: (typeof MOTION_NAMES)[number]) =>
      (buildMotion(MOTION_PRESETS[name]).paneSlide as { duration: number }).duration;
    expect(duration("instant")).toBe(0);
    // The wizard's old hardcoded 0.22s is what the default preset now yields.
    expect(duration("subtle")).toBeCloseTo(0.22, 5);
    expect(duration("cinematic")).toBeGreaterThan(duration("subtle"));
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
