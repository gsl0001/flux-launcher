import type { Transition, Variants } from "framer-motion";

/**
 * The overlay's motion vocabulary, in one place.
 *
 * Flux is a launcher, so the entrance has to read as "it is already there",
 * not as a curtain going up: the window itself is shown instantly by Rust and
 * only the content animates. Every duration here is well inside the 250ms cap
 * the design sets, and the stagger is section-level — a per-tile cascade across
 * a nine-tile grid would push the last tile past half a second.
 *
 * Reduced motion is not handled here. `MotionConfig reducedMotion="user"` in
 * `main.tsx` collapses every transform and layout animation to an instant jump
 * while leaving opacity alone, which is the behaviour these variants are
 * written for: the fades survive, the travel does not. The two places framer
 * cannot reach on its own — the SVG stroke on the system rings, and the
 * onboarding slide distance — switch themselves by hand.
 */

/** Shared easing. `easeOut` because everything here is an arrival. */
const EASE = "easeOut" as const;

/** Content fade+scale on every showing. */
export const ENTRANCE_S = 0.18;
/** Gap between section entrances. */
export const STAGGER_S = 0.03;
/** Hover lift on a tile, pill or card. */
export const HOVER_S = 0.14;
/** Search dropdown in and out — fast enough to keep up with typing. */
export const DROPDOWN_S = 0.12;
/** A tile sliding to a new slot after a reorder. */
export const REORDER_S = 0.2;

/**
 * The overlay content root. Driven by animation controls rather than by a
 * `key`, because the whole point is to replay the entrance on every showing
 * without remounting the tree underneath it and refetching the world.
 */
export const shell: Variants = {
  hidden: { opacity: 0, scale: 0.98 },
  show: {
    opacity: 1,
    scale: 1,
    transition: { duration: ENTRANCE_S, ease: EASE, staggerChildren: STAGGER_S },
  },
};

/** One panel of the overlay, rising into place behind the shell's fade. */
export const section: Variants = {
  hidden: { opacity: 0, y: 8 },
  show: { opacity: 1, y: 0, transition: { duration: ENTRANCE_S, ease: EASE } },
};

/** `whileHover` for anything tile-shaped. */
export const hoverLift = { y: -2, scale: 1.03 };

/** `whileTap` to go with it, so a press reads as a press. */
export const tapPress = { scale: 0.98 };

/** Goes on any element carrying `hoverLift`, in place of framer's spring. */
export const hoverTransition: Transition = { duration: HOVER_S, ease: EASE };

/** Goes on any element carrying `layout`, to hold it under the cap. */
export const layoutTransition: Transition = { duration: REORDER_S, ease: EASE };

/** The search dropdown, which rises the 4px it drops back down on the way out. */
export const dropdown = {
  initial: { opacity: 0, y: 4 },
  animate: { opacity: 1, y: 0, pointerEvents: "auto" as const },
  // pointerEvents dies with the fade so a click racing the exit can't launch
  // a result the query no longer shows.
  exit: { opacity: 0, y: 4, pointerEvents: "none" as const },
  transition: { duration: DROPDOWN_S, ease: EASE } satisfies Transition,
};

/** ConfirmDialog scale-in; reduced motion snaps the scale, keeps the fade. */
export const SCALE_IN_S = 0.16;
