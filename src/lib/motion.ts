import type { Easing, TargetAndTransition, Transition, Variants } from "framer-motion";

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
 *
 * That is also why nothing here animates `filter`. A blur-in would look rich
 * and cost the product its identity: `filter` is not a positional key, so
 * reduced motion never collapses it, an element with a non-`none` filter is a
 * backdrop root — which leaves the `backdrop-filter` on every Card inside it
 * with nothing to sample — and framer writes animated values inline and never
 * clears them, so `filter: blur(0px)` would outlive the entrance and kill the
 * frosted glass for the whole session. `cinematic` earns its texture from
 * travel, a scale settle and a wider cascade instead.
 */

/**
 * Easing for the things too short to have a character: dropdowns, colour
 * changes, presses. Below ~150ms a curve is imperceptible, so one arrival
 * easing is the right answer there and a per-preset curve would be noise.
 * Entrances are long enough to read and use `preset.ease` instead.
 */
const EASE = "easeOut" as const;

/**
 * The entrance's fade, separate from its travel. The presets' curves are
 * expo-outs, right for a panel settling into place and wrong for opacity: a
 * fade on `cinematic`'s curve went 0 → 0.85 in three frames and spent the rest
 * creeping to 1, which read as a pop followed by a freeze. A cubic out spreads
 * the fade across the whole entrance while the travel keeps its character.
 */
const FADE_EASE = [0.33, 1, 0.68, 1] as const;

export const MOTION_NAMES = ["instant", "subtle", "smooth", "cinematic"] as const;
export type MotionName = (typeof MOTION_NAMES)[number];

/**
 * How many entrance beats the overlay is choreographed in.
 *
 * The old cascade was `staggerChildren`, which orders by DOM registration — so
 * every showing led with the icon rail, five buttons that do not do anything
 * yet, and brought the autofocused search field in second. Beats replace that
 * with intent: each section is handed the beat it belongs to, and sections that
 * mean the same thing arrive together.
 *
 *   0  search — the thing the hotkey was pressed for
 *   1  pinned grid, right column
 *   2  recent files, bottom row
 *   3  icon rail, footer — chrome, last
 *
 * The budget test derives the entrance total from this constant, so adding a
 * fifth beat has to be paid for in duration or stagger rather than quietly
 * pushing the overlay past 500ms.
 */
export const SECTION_BEATS = 4;

export interface MotionPreset {
  /** Multiplies every duration. 0 disables motion entirely. */
  scale: number;
  /**
   * Seconds between entrance beats, absolute rather than scaled.
   *
   * A fuller preset spends its budget on spread rather than on duration: the
   * point of `cinematic` is that you can see the overlay assemble, and a longer
   * travel with a cascade tight enough to move in unison is just `subtle` at
   * half speed. So the richer presets step *wider*, not only slower, and the
   * last beat still starts well inside its own travel — a sweep, not a queue.
   */
  stagger: number;
  /** How a panel arrives. */
  entrance: "fade" | "rise" | "cinematic";
  /** What a tile does under the pointer. */
  hover: "none" | "lift" | "lift-scale";
  /** Pixels a section travels on entrance. */
  travel: number;
  /**
   * The entrance curve, and the one field that makes three speeds three
   * characters: a soft arrival, a decisive one, a long glide.
   */
  ease: Easing;
  /**
   * Damping ratio of the reticle spring — the only thing a preset may change
   * about the target marker.
   *
   * Below 1 the bracket overshoots its new target and settles back, which is
   * what a targeting device looks like acquiring a lock; at 0.95 the travel is
   * a clean glide. The spring's *stiffness* is deliberately not a preset field
   * (see `RETICLE_STIFFNESS`), so a fuller preset buys character rather than
   * lag.
   */
  reticleDamping: number;
}

export const MOTION_PRESETS: Record<MotionName, MotionPreset> = {
  instant: {
    scale: 0,
    stagger: 0,
    entrance: "fade",
    hover: "none",
    travel: 0,
    ease: EASE,
    reticleDamping: 1,
  },
  // Today's feel, beat for beat: 180ms of travel with the last beat starting at
  // 180ms, which is where the seven-section 30ms cascade used to land it.
  subtle: {
    scale: 1,
    stagger: 0.06,
    entrance: "rise",
    hover: "lift",
    travel: 8,
    ease: [0, 0, 0.58, 1],
    // Effectively critical: the bracket arrives and stops.
    reticleDamping: 0.95,
  },
  smooth: {
    scale: 1.2,
    stagger: 0.065,
    entrance: "rise",
    hover: "lift-scale",
    travel: 14,
    ease: [0.32, 0.72, 0, 1],
    reticleDamping: 0.85,
  },
  cinematic: {
    scale: 1.45,
    stagger: 0.07,
    entrance: "cinematic",
    hover: "lift-scale",
    travel: 20,
    ease: [0.16, 1, 0.3, 1],
    // ~4% overshoot: the bracket passes the row and pulls back onto it. This is
    // the extra travel `cinematic` gets, since the distance itself is geometry.
    reticleDamping: 0.72,
  },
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
  /** The onboarding pane slide, which used to be a constant in that file. */
  paneSlide: 0.22,
};

/**
 * How long a press takes to acknowledge, fixed for every preset that moves.
 *
 * `whileTap` used to share `hoverTransition`, so picking `cinematic` meant a
 * button took the better part of 300ms to admit it had been pressed. A press is
 * feedback about the user's own action — the threshold for feeling connected is
 * around 100ms — so it is not a style setting and is not scaled by one.
 */
const TAP_S = 0.06;

/**
 * Hover is a spring, not a tween.
 *
 * An `easeOut` tween re-eases from wherever it is over its full duration when
 * it is interrupted, so sweeping the pointer across a grid leaves a trail of
 * tiles frozen half-lifted. A spring carries its velocity through the reversal
 * and settles in about 120ms. Entrances stay tweens: they run once, from a
 * known state, and a duration is what the budget is measured in.
 */
const HOVER_SPRING = { type: "spring", stiffness: 400, damping: 30, mass: 0.6 } as const;

/** The ring sweep at scale 1 — today's numbers, before the preset scales them. */
const RING_STIFFNESS = 260;

/**
 * The reticle spring, and why it is the same for every preset that moves.
 *
 * The result list re-ranks on every keystroke and the bracket re-targets with
 * it, so its job is to keep up with typing — like press feedback, that is a
 * property of the user's input rate rather than a taste setting. With this mass
 * these numbers put the natural frequency at ~42 rad/s, so every preset settles
 * inside ~150ms and only the damping ratio (`preset.reticleDamping`) changes
 * what the last 20ms of that looks like.
 */
const RETICLE_STIFFNESS = 900;
const RETICLE_MASS = 0.5;

/**
 * Bracket arm length in px, grown from the preset's entrance travel.
 *
 * Not a motion value, but it belongs with the spring: it is the one dimension
 * that makes `cinematic`'s reticle read as a heavier instrument than
 * `subtle`'s, and keeping it here stops four components inventing four numbers.
 */
const RETICLE_ARM_BASE = 10;

/**
 * The overlay's showing, as keyframes for Motion's `animate()` rather than as
 * variants. `animate()` hands opacity and whole transform strings to the
 * compositor; the variant path started through animation controls kept the
 * entrance on the main thread (measured: no native animations in flight during
 * a showing), where every render the showing triggers stalled it for a frame.
 * `null` keyframes mean "nothing to animate": the instant preset.
 */
export interface EntranceSpec {
  shell: { keyframes: Record<string, string[] | number[]>; transition: Transition } | null;
  section: { keyframes: Record<string, string[] | number[]>; transition: Transition } | null;
  /** Seconds between beats. */
  stagger: number;
}

export interface MotionVocabulary {
  entrance: EntranceSpec;
  shell: Variants;
  /**
   * Dynamic: `show` takes the section's beat, so a wrapper declares when it
   * arrives with `custom={beat}` instead of inheriting its place from DOM order.
   */
  section: Variants;
  hoverLift: TargetAndTransition;
  tapPress: TargetAndTransition;
  hoverTransition: Transition;
  tapTransition: Transition;
  layoutTransition: Transition;
  /** For the system rings, which otherwise ignore the preset entirely. */
  ringSpring: Transition;
  /** For the onboarding wizard, which is where the preset is picked. */
  paneSlide: Transition;
  /**
   * The reticle: the corner bracket that frames the search field and travels to
   * the active result. One element with one identity, so React moves it instead
   * of cross-fading a border on and off two rows — travel is the whole point,
   * because it is what says "the lock moved here" rather than "this row is
   * shaded".
   */
  reticle: {
    /**
     * The layout spring the bracket travels on. `type: false` on `instant`, so
     * it teleports rather than running a spring nobody asked for — a spring has
     * no duration to zero out.
     */
    transition: Transition;
    /** Arm length of each corner, px. */
    arm: number;
  };
  dropdown: {
    initial: TargetAndTransition;
    animate: TargetAndTransition;
    exit: TargetAndTransition;
    transition: Transition;
  };
  scaleIn: {
    initial: TargetAndTransition;
    animate: TargetAndTransition;
    exit: TargetAndTransition;
    transition: Transition;
  };
}

/**
 * `reduced` is the OS reduced-motion preference. The entrance is written as
 * whole `transform` strings (so it runs on the compositor), which Motion's own
 * reduced-motion handling does not recognise as transforms to drop; so the
 * vocabulary drops them itself and the entrance becomes a plain fade.
 */
export function buildMotion(preset: MotionPreset, reduced = false): MotionVocabulary {
  const s = (base: number) => Number((base * preset.scale).toFixed(3));
  const entrance = s(BASE.entrance);
  const travel = preset.scale === 0 ? 0 : preset.travel;
  const still = preset.scale === 0;
  const ease = preset.ease;

  // Whole `transform` strings rather than `y` / `scale`: Motion runs opacity
  // and `transform` on the compositor (WAAPI) but drives the individual
  // transform values on the main thread, where every render the showing
  // triggers stalled the entrance for a frame — measured on the running app as
  // the fade holding still mid-way. Both ends name the same functions, so they
  // interpolate.
  const kind = reduced ? "fade" : preset.entrance;
  const hidden =
    kind === "fade"
      ? { opacity: 0 }
      : kind === "rise"
        ? { opacity: 0, transform: `translateY(${travel}px)` }
        : // The settle that used to be a blur. Small enough to read as depth
          // rather than as a zoom, and a transform, so reduced motion drops it.
          { opacity: 0, transform: `translateY(${travel}px) scale(0.985)` };

  const shown =
    kind === "cinematic"
      ? { opacity: 1, transform: "translateY(0px) scale(1)" }
      : kind === "rise"
        ? { opacity: 1, transform: "translateY(0px)" }
        : { opacity: 1 };

  // `lift` keeps the 1.03 scale the overlay has always had, so an existing
  // install on the default preset hovers exactly as it did before presets.
  const hoverLift: TargetAndTransition =
    preset.hover === "none"
      ? {}
      : preset.hover === "lift"
        ? { y: -2, scale: 1.03 }
        : { y: preset.entrance === "cinematic" ? -4 : -3, scale: 1.05 };

  // The same entrance as the variants below, as keyframes for `animate()`.
  // Reduced motion and `fade` keep opacity only — no transform key at all, so
  // nothing is left moving or written inline.
  const sectionKeyframes: Record<string, string[] | number[]> =
    kind === "fade"
      ? { opacity: [0, 1] }
      : kind === "rise"
        ? { opacity: [0, 1], transform: [`translateY(${travel}px)`, "translateY(0px)"] }
        : { opacity: [0, 1], transform: [`translateY(${travel}px) scale(0.985)`, "translateY(0px) scale(1)"] };
  const entranceSpec: EntranceSpec = still
    ? { shell: null, section: null, stagger: 0 }
    : {
        shell: {
          keyframes: reduced ? { opacity: [0, 1] } : { opacity: [0, 1], transform: ["scale(0.98)", "scale(1)"] },
          transition: { duration: entrance, ease, opacity: { duration: entrance, ease: FADE_EASE } },
        },
        section: {
          keyframes: sectionKeyframes,
          transition: { duration: entrance, ease, opacity: { duration: entrance, ease: FADE_EASE } },
        },
        stagger: preset.stagger,
      };

  return {
    entrance: entranceSpec,
    shell: {
      hidden: { opacity: 0, transform: still || reduced ? "scale(1)" : "scale(0.98)" },
      show: {
        opacity: 1,
        transform: "scale(1)",
        // No `staggerChildren`: the cascade is beat-indexed on the children, so
        // the order is the designer's rather than the reconciler's.
        transition: { duration: entrance, ease, opacity: { duration: entrance, ease: FADE_EASE } },
      },
    },
    section: {
      hidden,
      show: (beat: number = 0) => ({
        ...shown,
        // Default 0 on purpose: a wrapper that forgets its `custom` arrives on
        // the first beat, which is early and correct-looking, rather than
        // never.
        // Rounded like every other duration here, so the budget is compared
        // against a real number rather than against float drift.
        transition: {
          duration: entrance,
          delay: Number((beat * preset.stagger).toFixed(3)),
          ease,
          opacity: { duration: entrance, delay: Number((beat * preset.stagger).toFixed(3)), ease: FADE_EASE },
        },
      }),
    },
    hoverLift,
    tapPress: preset.hover === "none" ? {} : { scale: 0.98 },
    hoverTransition: still ? { duration: 0 } : HOVER_SPRING,
    tapTransition: still ? { duration: 0 } : { duration: TAP_S, ease: EASE },
    layoutTransition: { duration: s(BASE.reorder), ease: EASE },
    // `type: false` rather than a zero duration, so `instant` is genuinely a
    // jump: a spring has no duration to zero out.
    ringSpring: still
      ? { type: false }
      : { type: "spring", stiffness: Math.round(RING_STIFFNESS / preset.scale), damping: 30 },
    paneSlide: { duration: s(BASE.paneSlide), ease },
    reticle: {
      transition: still
        ? { type: false }
        : {
            type: "spring",
            stiffness: RETICLE_STIFFNESS,
            mass: RETICLE_MASS,
            // Damping from the ratio rather than a hand-picked number, so a
            // preset cannot accidentally ask for a bracket that rings.
            damping: Number(
              (2 * Math.sqrt(RETICLE_STIFFNESS * RETICLE_MASS) * preset.reticleDamping).toFixed(2),
            ),
          },
      arm: Math.round(RETICLE_ARM_BASE + preset.travel * 0.2),
    },
    dropdown: {
      initial: { opacity: 0, y: still ? 0 : 4 },
      animate: { opacity: 1, y: 0, pointerEvents: "auto" as const },
      // pointerEvents dies with the fade so a click racing the exit cannot
      // launch a result the query no longer shows.
      exit: { opacity: 0, y: still ? 0 : 4, pointerEvents: "none" as const },
      transition: { duration: s(BASE.dropdown), ease: EASE },
    },
    scaleIn: {
      initial: { opacity: 0, scale: still ? 1 : 0.96 },
      animate: { opacity: 1, scale: 1 },
      // A dialog that hard-cuts out reads as a crash. It leaves shallower than
      // it arrived and faster — a dismissal is an answer already given, so
      // watching it go is waiting.
      exit: {
        opacity: 0,
        scale: still ? 1 : 0.98,
        transition: { duration: s(BASE.scaleIn * 0.75), ease: EASE },
      },
      transition: { duration: s(BASE.scaleIn), ease },
    },
  };
}
