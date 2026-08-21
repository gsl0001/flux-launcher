import Card from "../Card";
import MotionPreview from "./MotionPreview";
import {
  ACCENTS,
  ACCENT_LABELS,
  SURFACES,
  SURFACE_LABELS,
  resolveAccent,
  resolveSurface,
  type Accent,
} from "../../lib/appearance";
import { MOTION_NAMES, MOTION_PRESETS, resolveMotion, type MotionName } from "../../lib/motion";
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

/** Mirrors the `--accent` value each `data-accent` block sets in `theme.css`.
 *  A swatch has to paint its own colour, not the current one, so it cannot use
 *  the token — the token only ever holds the accent in force. */
const ACCENT_SWATCHES: Record<Accent, string> = {
  amber: "#f59e0b",
  violet: "#8b5cf6",
  cyan: "#22d3ee",
  emerald: "#34d399",
  rose: "#fb7185",
  slate: "#94a3b8",
};

const SURFACE_HINTS: Record<string, string> = {
  glass: "Blurred and translucent",
  solid: "Opaque, no blur",
  minimal: "Outline only, no fill",
};

const MOTION_LABELS: Record<MotionName, string> = {
  instant: "Instant",
  subtle: "Subtle",
  smooth: "Smooth",
  cinematic: "Cinematic",
};

const MOTION_HINTS: Record<MotionName, string> = {
  instant: "No animation",
  subtle: "Quick and quiet",
  smooth: "Fuller movement",
  cinematic: "The full show",
};

const OPACITY = { min: 0.5, max: 1, step: 0.05 };

interface SectionProps {
  config: FluxConfig;
  update: UseConfig["update"];
}

/** One row of the surface and motion lists: a name, a line saying what it does. */
function OptionButton({
  label,
  hint,
  active,
  onClick,
}: {
  label: string;
  hint: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={`${label} — ${hint}`}
      onClick={onClick}
      className={`flex flex-col items-start gap-0.5 rounded-xl border px-3 py-2 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
        active
          ? "border-[var(--accent)] bg-[var(--accent-soft)] text-white/85"
          : "border-white/10 bg-white/5 text-white/50 hover:border-white/25 hover:text-white/75"
      }`}
    >
      <span className="text-sm">{label}</span>
      <span className="text-xs text-white/35">{hint}</span>
    </button>
  );
}

export function Appearance({ config, update }: SectionProps) {
  const accent = resolveAccent(config.accent);
  const surface = resolveSurface(config.surface);
  // By identity rather than by name: `resolveMotion` already owns the fallback,
  // so there is no second copy of it here to drift.
  const preset = resolveMotion(config.motion);
  const motionName =
    MOTION_NAMES.find((name) => MOTION_PRESETS[name] === preset) ?? "subtle";

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,17rem)] lg:items-start">
      <div className="flex min-w-0 flex-col gap-4">
        <Card title="Accent">
          <div role="group" aria-label="Accent colour" className="flex items-center gap-3">
            {ACCENTS.map((id) => {
              const active = accent === id;
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={active}
                  aria-label={`${ACCENT_LABELS[id]} accent`}
                  title={ACCENT_LABELS[id]}
                  onClick={() => void update({ accent: id })}
                  className={`h-9 w-9 rounded-full border-2 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-transparent ${
                    active
                      ? "border-white/85 scale-110"
                      : "border-white/10 hover:border-white/40"
                  }`}
                  style={{ background: ACCENT_SWATCHES[id] }}
                />
              );
            })}
          </div>
          <p className="mt-3 text-xs text-white/35">{ACCENT_LABELS[accent]}</p>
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
                hint={SURFACE_HINTS[id] ?? ""}
                active={surface === id}
                onClick={() => void update({ surface: id })}
              />
            ))}
          </div>
        </Card>

        <Card title="Motion">
          <div
            role="group"
            aria-label="Motion preset"
            className="grid grid-cols-2 gap-2 sm:grid-cols-4"
          >
            {MOTION_NAMES.map((id) => (
              <OptionButton
                key={id}
                label={MOTION_LABELS[id]}
                hint={MOTION_HINTS[id]}
                active={motionName === id}
                onClick={() => void update({ motion: id })}
              />
            ))}
          </div>
          <p className="mt-3 text-xs text-white/35">
            Asking Windows for less motion overrides any preset chosen here.
          </p>
        </Card>

        <Card title="Background dim">
          <div className="flex items-center gap-4">
            <input
              type="range"
              aria-label="Background dim"
              min={OPACITY.min}
              max={OPACITY.max}
              step={OPACITY.step}
              value={config.opacity}
              // Every step writes. The write queue serialises them and the last
              // one wins, so a drag costs a handful of small saves and the dim
              // follows the thumb — which is the whole point of the control.
              onChange={(e) => void update({ opacity: Number(e.target.value) })}
              className="h-1.5 flex-1 cursor-pointer appearance-none rounded-full bg-white/10 accent-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            />
            <span className="w-10 shrink-0 text-right font-mono text-xs text-white/50">
              {Math.round(config.opacity * 100)}%
            </span>
          </div>
          <p className="mt-2 text-xs text-white/35">
            How much of the desktop the overlay hides behind it.
          </p>
        </Card>
      </div>

      <Card title="Preview" className="lg:sticky lg:top-0">
        {/* Keyed on the preset so the miniature is rebuilt — and replays — the
            moment the vocabulary under it changes. */}
        <MotionPreview replay={motionName} />
        <p className="mt-3 text-xs text-white/35">
          Replays whenever you pick a motion preset. Hover a tile to feel it.
        </p>
      </Card>
    </div>
  );
}

export default Appearance;
