# Design System & Motion Presets — Design Spec

Date: 2026-08-21
Status: approved (goal-directed)
Repo: C:\spy\contol-hud (Flux v0.1.0)

## What this is

Flux's look and motion become the reason to use it rather than an afterthought.
Three things, in order:

1. **A real design system** — accent, surface treatment and motion are user
   choices, not constants baked into the source.
2. **A Settings surface that shows rather than tells**, with a live preview that
   animates under whatever is currently selected.
3. **Deep design review and fix rounds**, run by parallel agents, until the
   result is genuinely refined rather than merely finished.

## Why the motion refactor comes first

`src/lib/motion.ts` exports fixed constants (`ENTRANCE_S`, `shell`, `section`,
`hoverLift`, `hoverTransition`, `dropdown`, `layoutTransition`, `tapPress`,
`SCALE_IN_S`) that roughly ten components import directly. None of it can be
user-selected while it is a module-level constant. Everything else in this spec
depends on that becoming dynamic, so it is the first task and the only one that
touches every component.

## The three axes

Deliberately three orthogonal settings rather than one bundled "theme", because
they answer different questions and a user who wants a quieter accent rarely
also wants different motion.

### Accent — six colours

`amber` (the current default, unchanged so existing configs look identical),
`violet` (today's "purple"), `cyan`, `emerald`, `rose`, `slate`. Each defines the
existing four tokens: `--accent`, `--accent-strong`, `--accent-soft`,
`--accent-glow`.

The config field stays `accent` and keeps accepting `"orange"` and `"purple"`,
which map to `amber` and `violet`. No migration is written; an old value simply
resolves. An unrecognised value falls back to `amber` rather than rendering an
unstyled overlay.

### Surface — three treatments

How every panel is drawn, expressed as tokens the `Card` recipe consumes:

| Surface | Panel | Border | Blur |
| --- | --- | --- | --- |
| `glass` (default) | `white/5` | `white/10` | 24px |
| `solid` | near-opaque `#121216` | `white/12` | none |
| `minimal` | transparent | `white/8` | none |

`solid` exists for legibility over busy wallpapers and for machines where
backdrop blur is expensive; `minimal` is for people who want the desktop to
read through. Panel background, border and blur move behind
`--panel-bg`, `--panel-border` and `--panel-blur` so `Card` stops hardcoding
them and the popover recipe can stay opaque independently.

### Motion — four presets

| Preset | Scale | Entrance | Hover |
| --- | --- | --- | --- |
| `instant` | 0 | opacity only, no travel | none |
| `subtle` | 1.0 | today's fade + 8px rise | lift 2px |
| `smooth` | 1.6 | fade + 14px rise, more stagger | lift 3px + scale |
| `cinematic` | 2.4 | fade + scale + 20px rise, blur-in | lift 4px + scale |

`scale` multiplies every duration and stagger in the vocabulary; `entrance` and
`hover` select variant shapes. `cinematic` stays under 500ms end to end — a
launcher that makes you wait is a broken launcher regardless of how good the
wait looks.

**Reduced motion always wins.** `MotionConfig reducedMotion="user"` continues to
collapse transforms; a preset cannot re-enable travel for a user who asked the
OS for less of it. `instant` is for people who want it off without setting an OS
preference.

## Architecture

`src/lib/motion.ts` keeps the vocabulary but exports a builder:

```ts
export interface MotionPreset {
  scale: number;
  entrance: "fade" | "rise" | "cinematic";
  hover: "none" | "lift" | "lift-scale";
}

export const MOTION_PRESETS: Record<MotionName, MotionPreset>;
export function buildMotion(preset: MotionPreset): MotionVocabulary;
```

`MotionVocabulary` is exactly the shape components consume today — `shell`,
`section`, `hoverLift`, `tapPress`, `hoverTransition`, `layoutTransition`,
`dropdown`, `scaleIn` — so the migration is one import line per component.

A `MotionProvider` in `src/lib/MotionProvider.tsx` builds the vocabulary from
`config.motion`, memoised on the preset name, and `useMotion()` reads it.
The provider sits inside App, below `useConfig`, so it has the config and above
every view that draws.

Components that currently `import { section } from "../lib/motion"` become
`const { section } = useMotion()`. Nothing else about them changes.

**Constants that cannot move.** `SCALE_IN_S` in `ConfirmDialog` and the
onboarding slide distance are read outside a `motion.div`'s variants and are
handled by the same hook; the SVG stroke on the system rings already
hand-switches for reduced motion and gains the preset scale the same way.

## Config

Three new fields on `FluxConfig`, all `#[serde(default)]` so existing files gain
them silently:

```rust
pub accent: String,   // existing; value set widens
pub surface: String,  // "glass" | "solid" | "minimal", default "glass"
pub motion: String,   // "instant" | "subtle" | "smooth" | "cinematic", default "subtle"
```

`subtle` is the default because it is exactly today's behaviour: an existing
install looks and moves identically until the user changes something.

Applied the way `accent` already is — `data-accent`, `data-surface` on the root
element from App, with the motion name feeding the provider rather than the DOM.

## Settings: Appearance

The General section splits. Shortcuts and startup stay; a new **Appearance**
section holds accent swatches, surface options, the motion preset picker and the
dim slider — and a **live preview**.

The preview is a miniature of the overlay — a small card, a tile row, a
progress ring — that replays its entrance whenever the motion preset changes and
repaints under the current accent and surface. It exists because "cinematic" is
not a word anyone can evaluate from a radio button, and because a user changing
motion needs to see it without dismissing Settings to test.

Every control applies live and persists through the existing `update()`.

## Review and refinement

After the system lands, parallel agents run a deep design review across separate
dimensions — visual hierarchy and typography; colour, contrast and accessibility;
motion quality and timing; layout, spacing and density; state coverage (empty,
loading, error, overflow) — each returning concrete findings against the running
app rather than opinions about it. Findings are deduplicated, triaged, and fixed
in parallel rounds where the fixes touch disjoint files, serially where they do
not. Repeat until a round returns nothing material.

## Error handling

| Failure | Behaviour |
| --- | --- |
| Unknown accent/surface/motion in config | Falls back to the default for that axis; the app never renders untokenised. |
| Preview fails to animate | It is decorative; the settings themselves still apply. |
| A preset produces a duration over the cap | Prevented by construction — the cap is asserted in a unit test, not left to review. |

## Testing

Pure and unit-testable, which is where the tests go given there is still no
component-test setup:

- Every preset's derived durations stay within the 500ms end-to-end budget.
- `buildMotion` returns a complete vocabulary for every preset — no missing key,
  which would crash a consumer at render.
- Accent, surface and motion resolvers map known values correctly and fall back
  for unknown ones.
- The existing Rust config round-trip covers the three new fields.

## Deliberate simplifications (marked `ponytail:` in code)

- Themes are token sets, not user-authored. No custom colour picker.
- Density (compact/comfortable spacing) is out of scope for this pass.
- The preview is a fixed miniature rather than a live mirror of the real overlay.
