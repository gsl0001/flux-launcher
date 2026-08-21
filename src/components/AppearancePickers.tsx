import {
  ACCENTS,
  ACCENT_LABELS,
  ACCENT_SWATCHES,
  MOTION_HINTS,
  MOTION_LABELS,
  type Accent,
} from "../lib/appearance";
import { MOTION_NAMES, type MotionName } from "../lib/motion";

/**
 * The accent and motion pickers, shared by Settings and the first-run wizard.
 *
 * Two places offer the same choice, so the controls live in one file rather than
 * being written twice: a swatch added here appears in both, and the wizard
 * cannot end up offering an accent Settings does not know about. Both are
 * value/onChange components with no opinion about where the answer goes —
 * Settings writes it straight through `update()`, the wizard holds it in state
 * until Finish.
 */

/** One row of an option list: a name, and a line saying what it does. */
export function OptionButton({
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

/**
 * Round buttons filled with the colour they choose, so the choice is visible
 * rather than named — each still carries an `aria-label`, because a colour is
 * not a name to anyone who cannot see it, and the current one is spelled out
 * underneath for the same reason.
 */
export function AccentSwatches({
  value,
  onChange,
}: {
  value: Accent;
  onChange: (accent: Accent) => void;
}) {
  return (
    <>
      <div role="group" aria-label="Accent colour" className="flex items-center gap-3">
        {ACCENTS.map((id) => {
          const active = value === id;
          return (
            <button
              key={id}
              type="button"
              aria-pressed={active}
              aria-label={`${ACCENT_LABELS[id]} accent`}
              title={ACCENT_LABELS[id]}
              onClick={() => onChange(id)}
              className={`h-9 w-9 rounded-full border-2 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-transparent ${
                active ? "border-white/85 scale-110" : "border-white/10 hover:border-white/40"
              }`}
              style={{ background: ACCENT_SWATCHES[id] }}
            />
          );
        })}
      </div>
      <p className="mt-3 text-xs text-white/35">{ACCENT_LABELS[value]}</p>
    </>
  );
}

export function MotionPicker({
  value,
  onChange,
}: {
  value: MotionName;
  onChange: (motion: MotionName) => void;
}) {
  return (
    <>
      <div role="group" aria-label="Motion preset" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {MOTION_NAMES.map((id) => (
          <OptionButton
            key={id}
            label={MOTION_LABELS[id]}
            hint={MOTION_HINTS[id]}
            active={value === id}
            onClick={() => onChange(id)}
          />
        ))}
      </div>
      <p className="mt-3 text-xs text-white/35">
        Asking Windows for less motion overrides any preset chosen here.
      </p>
    </>
  );
}
