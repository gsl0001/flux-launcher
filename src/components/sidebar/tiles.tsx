import { useEffect, useId, useRef, type MouseEvent, type Ref } from "react";
import { motion } from "framer-motion";

import { useMotion } from "../../lib/MotionProvider";
import type { ModuleSize, ToggleInfo } from "../../lib/commands";

/**
 * The tiles the overlay's right column is drawn with. Moved here from the old
 * Quick Actions card, which was the only thing that drew them, so every module
 * draws the same control.
 */

/**
 * How long a write owns the value it wrote. The endpoint takes a moment to
 * settle, so a poll landing right after a change still reports the old reading
 * and would flip the control back for a whole poll period.
 */
export const WRITE_SETTLE_MS = 1200;

export const MIC_D =
  "M12 4a2.5 2.5 0 0 1 2.5 2.5v5a2.5 2.5 0 0 1-5 0v-5A2.5 2.5 0 0 1 12 4ZM6 11a6 6 0 0 0 12 0M12 17v3";
export const VOLUME_D =
  "M4 9.5h3L11 6v12l-4-3.5H4zM15 9.6a3.5 3.5 0 0 1 0 4.8M17.6 7a7 7 0 0 1 0 10";

/** A power plan's id is `power_plan:<guid>`, so its glyph is matched on the
 *  prefix; every scheme on the machine shares one. */
const TOGGLE_GLYPHS: Record<string, string> = {
  wifi: "M12 19.5h.01M4.5 11a10.5 10.5 0 0 1 15 0M7.5 14a6.5 6.5 0 0 1 9 0",
  bluetooth: "M8 7.5 16 16l-4 3.5v-15L16 8l-8 8.5",
  dark_mode: "M20 14.7A8 8 0 0 1 9.3 4 8 8 0 1 0 20 14.7Z",
  night_light:
    "M12 6.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11ZM12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2",
  focus_assist:
    "M12 4.5a7.5 7.5 0 0 1 7.5 7.5v4l1.5 2.5H3l1.5-2.5v-4A7.5 7.5 0 0 1 12 4.5ZM10 20a2 2 0 0 0 4 0",
  power_plan: "M12 3.5v8M7.8 6.4a7.5 7.5 0 1 0 8.4 0",
};

export const glyphFor = (id: string): string =>
  TOGGLE_GLYPHS[id] ?? TOGGLE_GLYPHS[id.split(":")[0]] ?? TOGGLE_GLYPHS.power_plan;

interface ActionTileProps {
  /** The full name, announced and shown on hover. */
  label: string;
  /** The caption printed with the glyph. */
  caption: string;
  d: string;
  /** `small` stacks the glyph over a truncated caption; `wide` and `large` lay
   *  them side by side with the whole caption — which is what stops two long
   *  captions running into each other the way the old four-across row did. */
  size?: ModuleSize;
  /** Draws the "off" diagonal through the glyph (muted mic, muted output). */
  slashed?: boolean;
  disabled?: boolean;
  expanded?: boolean;
  /** Overrides the hover tooltip; the label is used when it is not given. QT-4
   *  puts the unavailable reason here as well as in `describedBy`. */
  title?: string;
  /** Id of an element carrying the reason this control cannot be used (QT-4). */
  describedBy?: string;
  /** A toggle's state, for `aria-pressed` and the lit fill. Omitted on the
   *  fire-and-forget tiles, which must not claim to be toggles. */
  pressed?: boolean;
  /** `alert` is a state the control is *in*; `danger` is what it will do. */
  tone?: "normal" | "alert" | "danger";
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
  ref?: Ref<HTMLButtonElement>;
}

export function ActionTile({
  label,
  caption,
  d,
  size = "small",
  slashed = false,
  disabled = false,
  expanded,
  title,
  describedBy,
  pressed,
  tone = "normal",
  onClick,
  ref,
}: ActionTileProps) {
  const wide = size !== "small";
  // A disabled control still has to look like a control: the colour is
  // floored at the tertiary tier, and the slash and the cursor say "not now".
  const look = disabled
    ? "cursor-not-allowed text-[var(--text-tertiary)]"
    : tone !== "normal"
      ? "text-[var(--danger-text)] hover:bg-[var(--danger-soft)]"
      : pressed
        ? // On is a cyan icon and outline on the tile's own fill: never the
          // accent, which is spent on the one action, and never a cyan wash
          // (DESIGN.md › Tags and key chips › State tags).
          "text-[var(--nominal)] ring-1 ring-inset ring-[var(--nominal)]"
        : "text-[var(--text-secondary)] hover:bg-white/10 hover:text-[var(--text-primary)]";

  return (
    <button
      type="button"
      ref={ref}
      title={title ?? label}
      aria-label={label}
      aria-expanded={expanded}
      aria-pressed={pressed}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={onClick}
      data-lpart="module-control"
      data-tone={tone === "normal" ? undefined : tone}
      className={`flux-cut-6 flex h-full w-full items-center rounded-2xl transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0a0a0e] ${
        wide ? "flex-row justify-start gap-2.5 px-3" : "flex-col justify-center gap-1 px-1 py-2"
      } ${look}`}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        data-lpart="glyph"
        className="h-[18px] w-[18px] shrink-0"
      >
        <path d={d} />
        {slashed && <path d="M4 4 20 20" />}
      </svg>
      <span
        aria-hidden="true"
        style={{ fontSize: wide ? "var(--text-label)" : "var(--text-badge)" }}
        className={wide ? "min-w-0 flex-1 truncate text-left" : "w-full truncate text-center"}
      >
        {caption}
      </span>
    </button>
  );
}

/**
 * One quick toggle: a tile that shows a state rather than firing an action.
 *
 * QT-4's unavailable rule: the reason goes in the `title` *and* in an
 * `aria-describedby` target, so a pointer user hovers it and a screen-reader
 * user is read it. `on: null` means the state could not be read, and it is
 * never drawn as "off".
 */
export function ToggleTile({
  row,
  size = "small",
  onFlip,
}: {
  row: ToggleInfo;
  size?: ModuleSize;
  onFlip: () => void;
}) {
  const reasonId = useId();
  const unavailable = !row.available;
  const on = row.on ?? false;

  return (
    <div className="relative flex h-full w-full">
      <ActionTile
        size={size}
        label={
          unavailable
            ? `${row.label} — unavailable`
            : `${row.label}, ${row.on === null ? "state unknown" : on ? "on" : "off"}`
        }
        caption={row.label}
        title={row.unavailable_reason ?? undefined}
        describedBy={row.unavailable_reason ? reasonId : undefined}
        d={glyphFor(row.id)}
        slashed={unavailable || (row.on !== null && !on)}
        disabled={unavailable}
        pressed={unavailable ? undefined : row.on === null ? undefined : on}
        onClick={onFlip}
      />
      {row.unavailable_reason && (
        <span id={reasonId} className="sr-only">
          {row.unavailable_reason}
        </span>
      )}
    </div>
  );
}

/**
 * The volume slider, in a popover above the button that opened it. Routed
 * through the shared `dropdown` motion vocabulary like every other popover.
 *
 * Centring is on the wrapper, not on the animated element: framer writes the
 * animated `y` into the inline `transform`, which would overwrite a
 * `-translate-x-1/2` utility.
 */
export function VolumePopover({
  level,
  onChange,
  onClose,
}: {
  level: number;
  onChange: (pct: number) => void;
  onClose: () => void;
}) {
  const { dropdown } = useMotion();
  const slider = useRef<HTMLInputElement>(null);

  useEffect(() => slider.current?.focus(), []);

  return (
    <div data-flux-popover="" className="absolute bottom-full left-1/2 z-30 mb-2 w-48 -translate-x-1/2">
      <motion.div
        initial={dropdown.initial}
        animate={dropdown.animate}
        exit={dropdown.exit}
        transition={dropdown.transition}
        className="relative flex items-center gap-3 rounded-xl border border-white/10 bg-[var(--popover)] px-3 py-2 shadow-2xl"
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          // Esc closes the popover only; App's listener would take the overlay.
          e.stopPropagation();
          onClose();
        }}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) onClose();
        }}
      >
        <input
          ref={slider}
          type="range"
          min={0}
          max={100}
          step={1}
          value={level}
          aria-label="Volume"
          data-lpart="module-control"
          onChange={(e) => onChange(Number(e.target.value))}
          className="h-1 flex-1 cursor-pointer appearance-none rounded-full bg-white/15 accent-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--popover)]"
        />
        <span className="w-8 shrink-0 text-right font-mono text-xs tabular-nums text-[var(--text-secondary)]">
          {level}
        </span>
        <span
          aria-hidden="true"
          className="absolute left-1/2 top-full h-2.5 w-2.5 -translate-x-1/2 -translate-y-[6px] rotate-45 rounded-[2px] border-b border-r border-white/10 bg-[var(--popover)]"
        />
      </motion.div>
    </div>
  );
}
