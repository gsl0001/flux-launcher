import {
  WIDGET_THEMES,
  WIDGET_THEME_HINTS,
  WIDGET_THEME_LABELS,
  resolveWidgetTheme,
} from "../../lib/widgetTheme";
import Card from "../Card";
import MotionPreview from "./MotionPreview";
import { AccentSwatches, MotionPicker, OptionButton } from "../AppearancePickers";
import {
  LAYOUTS,
  LAYOUT_HINTS,
  LAYOUT_LABELS,
  SURFACES,
  SURFACE_HINTS,
  SURFACE_LABELS,
  resolveAccent,
  resolveLayout,
  resolveMotionName,
  resolveSurface,
} from "../../lib/appearance";
import type { FluxConfig } from "../../lib/commands";
import type { UseConfig } from "../../lib/useConfig";

/**
 * Everything about how Flux looks and moves, in one place.
 *
 * The preview sits beside the controls rather than under them, because the
 * point of it is to be visible while you are picking — a preview you have to
 * scroll to is a preview nobody watches.
 *
 * Which option is lit is decided by the resolvers, never by comparing the raw
 * config string: an install that still says `orange` has to show Amber as the
 * current accent, and a hand-edited nonsense value has to light the fallback
 * the app is actually painting rather than nothing at all.
 */

const OPACITY = { min: 0.5, max: 1, step: 0.05 };

/**
 * The dim floor while the panels are on the "minimal" treatment.
 *
 * Surface and dim are offered as independent axes but they multiply: minimal is
 * the thinnest substrate and the dim is the only other thing between the text
 * and the desktop, so the worst corner of the grid — minimal at 0.5 over a white
 * wallpaper — failed AA everywhere at once. Rather than removing either control,
 * picking minimal raises the bottom of the other one. Glass and solid keep the
 * full range; the Rust loader clamps to `OPACITY.min` regardless, because a
 * hand-edited file never passes through this slider.
 */
const MINIMAL_OPACITY_MIN = 0.75;

interface SectionProps {
  config: FluxConfig;
  update: UseConfig["update"];
}

export function Appearance({ config, update }: SectionProps) {
  const accent = resolveAccent(config.accent);
  const surface = resolveSurface(config.surface);
  const layout = resolveLayout(config.layout);
  const motionName = resolveMotionName(config.motion);
  const widgetTheme = resolveWidgetTheme(config.widget_theme);

  const dimMin = surface === "minimal" ? MINIMAL_OPACITY_MIN : OPACITY.min;
  // A stored value below the floor would otherwise leave the thumb pinned at a
  // position that disagrees with the number beside it.
  const dim = Math.max(config.opacity, dimMin);

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,17rem)] lg:items-start">
      <div className="flex min-w-0 flex-col gap-4">
        <Card title="Accent">
          <AccentSwatches value={accent} onChange={(id) => void update({ accent: id })} />
        </Card>

        <Card title="Layout">
          {/* Two answers to one question — how much the overlay shows around
              the field — so one picker rather than a switch per panel. */}
          <div role="group" aria-label="Overlay layout" className="grid grid-cols-2 gap-2">
            {LAYOUTS.map((id) => (
              <OptionButton
                key={id}
                label={LAYOUT_LABELS[id]}
                hint={LAYOUT_HINTS[id]}
                active={layout === id}
                onClick={() => void update({ layout: id })}
              />
            ))}
          </div>
        </Card>

        {/* The desktop widgets are dressed separately from the overlay: they
            sit on the wallpaper rather than over it, so what reads well there
            is a different question. One switch covers every card — see
            `widgetTheme.ts`. */}
        <Card title="Widget theme">
          <div
            role="group"
            aria-label="Widget theme"
            className="grid grid-cols-2 gap-2 sm:grid-cols-4"
          >
            {WIDGET_THEMES.map((id) => (
              <OptionButton
                key={id}
                label={WIDGET_THEME_LABELS[id]}
                hint={WIDGET_THEME_HINTS[id]}
                active={widgetTheme === id}
                onClick={() => void update({ widget_theme: id })}
              />
            ))}
          </div>
        </Card>

        <Card title="Surface">
          <div
            role="group"
            aria-label="Panel surface"
            className="grid grid-cols-2 gap-2 sm:grid-cols-3"
          >
            {SURFACES.map((id) => (
              <OptionButton
                key={id}
                label={SURFACE_LABELS[id]}
                hint={SURFACE_HINTS[id]}
                active={surface === id}
                // Picking minimal drags the dim up with it when it is below the
                // floor, in the same write — otherwise the app would spend a
                // frame in the combination the floor exists to prevent, and the
                // saved config would still hold it.
                onClick={() =>
                  void update(
                    id === "minimal" && config.opacity < MINIMAL_OPACITY_MIN
                      ? { surface: id, opacity: MINIMAL_OPACITY_MIN }
                      : { surface: id },
                  )
                }
              />
            ))}
          </div>
        </Card>

        <Card title="Motion">
          <MotionPicker value={motionName} onChange={(id) => void update({ motion: id })} />
        </Card>

        <Card title="Background dim">
          <div className="flex items-center gap-4">
            <input
              type="range"
              aria-label="Background dim"
              min={dimMin}
              max={OPACITY.max}
              step={OPACITY.step}
              value={dim}
              // Every step writes. The write queue serialises them and the last
              // one wins, so a drag costs a handful of small saves and the dim
              // follows the thumb — which is the whole point of the control.
              onChange={(e) => void update({ opacity: Number(e.target.value) })}
              className="h-1.5 flex-1 cursor-pointer appearance-none rounded-full bg-white/10 accent-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0a0a0e]"
            />
            <span className="w-10 shrink-0 text-right font-mono text-xs tabular-nums text-[var(--text-secondary)]">
              {Math.round(dim * 100)}%
            </span>
          </div>
          <p className="mt-2 text-xs text-[var(--text-tertiary)]">
            How much of the desktop the overlay hides behind it.
            {surface === "minimal" &&
              " Minimal panels are thin enough that the dim carries the text, so it stops at 75%."}
          </p>
        </Card>
      </div>

      <Card title="Preview" className="lg:sticky lg:top-0">
        {/* Keyed on the preset so the miniature is rebuilt — and replays — the
            moment the vocabulary under it changes. */}
        <MotionPreview replay={motionName} />
        <p className="mt-3 text-xs text-[var(--text-tertiary)]">
          Replays whenever you pick a motion preset. Hover a tile to feel it.
        </p>
      </Card>
    </div>
  );
}

export default Appearance;
