import type { Transition, Variants } from "framer-motion";

/**
 * The overlay's motion vocabulary — now a function of the user's chosen preset
 * rather than a set of constants.
 *
 * Flux is a launcher, so even the slowest preset has to read as "it is already
 * there", not as a curtain going up: the window itself is shown instantly by
 * Rust and only the content animates. Every preset is held inside a 500ms
 * end-to-end entrance budget by a test, not by good intentions.
 *
 * Reduced motion is not handled here and cannot be overridden by a preset.
 * `MotionConfig reducedMotion="user"` in `main.tsx` collapses every transform
 * and layout animation to an instant jump while leaving opacity alone — a user
 * who asked the OS for less motion outranks a style setting. `instant` exists
 * for people who want the same result without setting an OS preference.
 */

/** Shared easing. `easeOut` because everything here is an arrival. */
const EASE = "easeOut" as const;

export const MOTION_NAMES = ["instant", "subtle", "smooth", "cinematic"] as const;
export type MotionName = (typeof MOTION_NAMES)[number];

export interface MotionPreset {
  /** Multiplies every duration. 0 disables motion entirely. */
  scale: number;
  /**
   * Seconds between section entrances, absolute rather than scaled.
   *
   * The entrance budget is duration plus the cascade across seven sections, so
   * seven staggers cost more than the durations do: scaling both would put
   * `cinematic` near a second. A fuller preset therefore buys longer, richer
   * per-section motion and pays for it with a tighter cascade — the sections
   * overlap more, which reads as one sweep rather than a queue, and the whole
   * entrance still lands under budget.
   */
  stagger: number;
  /** How a panel arrives. */
  entrance: "fade" | "rise" | "cinematic";
  /** What a tile does under the pointer. */
  hover: "none" | "lift" | "lift-scale";
  /** Pixels a section travels on entrance. */
  travel: number;
}

export const MOTION_PRESETS: Record<MotionName, MotionPreset> = {
  instant: { scale: 0, stagger: 0, entrance: "fade", hover: "none", travel: 0 },
  subtle: { scale: 1, stagger: 0.03, entrance: "rise", hover: "lift", travel: 8 },
  smooth: { scale: 1.5, stagger: 0.026, entrance: "rise", hover: "lift-scale", travel: 14 },
  cinematic: { scale: 2, stagger: 0.018, entrance: "cinematic", hover: "lift-scale", travel: 20 },
};

/** An unknown value must not leave the app unstyled, so it resolves to the default. */
export function resolveMotion(name: string | undefined): MotionPreset {
  return MOTION_PRESETS[(name ?? "") as MotionName] ?? MOTION_PRESETS.subtle;
}

/** Base durations, in seconds, at scale 1 — today's values. */
const BASE = {
  entrance: 0.18,
  hover: 0.14,
  dropdown: 0.12,
  reorder: 0.2,
  scaleIn: 0.16,
};

export interface MotionVocabulary {
  shell: Variants;
  section: Variants;
  hoverLift: Record<string, number>;
  tapPress: Record<string, number>;
  hoverTransition: Transition;
  layoutTransition: Transition;
  dropdown: {
    initial: Record<string, unknown>;
    animate: Record<string, unknown>;
    exit: Record<string, unknown>;
    transition: Transition;
  };
  scaleIn: { initial: Record<string, unknown>; animate: Record<string, unknown>; transition: Transition };
}

export function buildMotion(preset: MotionPreset): MotionVocabulary {
  const s = (base: number) => Number((base * preset.scale).toFixed(3));
  const entrance = s(BASE.entrance);
  const travel = preset.scale === 0 ? 0 : preset.travel;

  const hidden =
    preset.entrance === "fade"
      ? { opacity: 0 }
      : preset.entrance === "rise"
        ? { opacity: 0, y: travel }
        : { opacity: 0, y: travel, filter: "blur(6px)" };

  const shown =
    preset.entrance === "cinematic"
      ? { opacity: 1, y: 0, filter: "blur(0px)" }
      : preset.entrance === "rise"
        ? { opacity: 1, y: 0 }
        : { opacity: 1 };

  // `lift` keeps the 1.03 scale the overlay has always had, so an existing
  // install on the default preset hovers exactly as it did before presets.
  const hoverLift: Record<string, number> =
    preset.hover === "none"
      ? {}
      : preset.hover === "lift"
        ? { y: -2, scale: 1.03 }
        : { y: preset.entrance === "cinematic" ? -4 : -3, scale: 1.05 };

  return {
    shell: {
      hidden: { opacity: 0, scale: preset.scale === 0 ? 1 : 0.98 },
      show: {
        opacity: 1,
        scale: 1,
        transition: { duration: entrance, ease: EASE, staggerChildren: preset.stagger },
      },
    },
    section: {
      hidden,
      show: { ...shown, transition: { duration: entrance, ease: EASE } },
    },
    hoverLift,
    tapPress: preset.hover === "none" ? {} : { scale: 0.98 },
    hoverTransition: { duration: s(BASE.hover), ease: EASE },
    layoutTransition: { duration: s(BASE.reorder), ease: EASE },
    dropdown: {
      initial: { opacity: 0, y: preset.scale === 0 ? 0 : 4 },
      animate: { opacity: 1, y: 0, pointerEvents: "auto" as const },
      // pointerEvents dies with the fade so a click racing the exit cannot
      // launch a result the query no longer shows.
      exit: { opacity: 0, y: preset.scale === 0 ? 0 : 4, pointerEvents: "none" as const },
      transition: { duration: s(BASE.dropdown), ease: EASE },
    },
    scaleIn: {
      initial: { opacity: 0, scale: preset.scale === 0 ? 1 : 0.96 },
      animate: { opacity: 1, scale: 1 },
      transition: { duration: s(BASE.scaleIn), ease: EASE },
    },
  };
}
