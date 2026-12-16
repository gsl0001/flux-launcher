import { useEffect, useState } from "react";
import {
  animate,
  motion,
  useMotionValue,
  useMotionValueEvent,
  useReducedMotion,
  useTransform,
} from "framer-motion";

import { useMotion } from "../lib/MotionProvider";
import useVisiblePoll from "../lib/useVisiblePoll";
import { getStats, type Stats } from "../lib/commands";

/**
 * The command sheet's line of CPU / RAM / SSD readings, plus the pieces the
 * column's modules draw with: `Ring`, `WifiRow` and `useStatsSample`. Stats are
 * sampled only while the overlay is on screen — `useVisiblePoll` owns that
 * half of the problem.
 */

const POLL_MS = 2000;

/**
 * How fast the CPU ring is re-sampled while it still has nothing real to show.
 * The Rust `Monitor` lives as long as the process and takes its CPU baseline on
 * the first sample, so that one reads 0% however busy the machine is; sysinfo
 * needs ~200ms before the next refresh means anything.
 */
const PRIME_MS = 300;

/**
 * Where the signal scale changes what it is saying.
 *
 * One scale for all three rings, because the point of a semantic colour is that
 * it means the same thing wherever it appears: 87 is 87 whether it is the disk
 * or the memory. The rings used to be coloured by *identity* instead — CPU took
 * the accent, RAM was a hardcoded blue, SSD was grey until it alarmed — so the
 * three hues told you which ring you were looking at, which the label beside
 * them already did, and told you nothing about the number.
 */
const CAUTION_PCT = 70;
// Signal noir's fixed telemetry scale (DESIGN.md › The Fixed Telemetry Rule):
// under 70 cyan, 70 to 84 caution, 85 and above ember.
const WARNING_PCT = 85;

/** Above this the SSD ring alarms — deliberately the same number the colour
 *  turns at, so the word and the hue can never disagree. */
const SSD_ALARM_PCT = WARNING_PCT;

/**
 * The reading's colour, from the reading alone.
 *
 * An unknown value takes the text tier rather than `--nominal`: a ring with
 * nothing in it is not a healthy ring, and green would say it was.
 */
export const signalColor = (pct: number | undefined) => {
  if (pct === undefined || !Number.isFinite(pct)) return "var(--text-tertiary)";
  if (pct >= WARNING_PCT) return "var(--warning)";
  if (pct >= CAUTION_PCT) return "var(--caution)";
  return "var(--nominal)";
};

/**
 * Module scope, not component state: the baseline belongs to the backend's
 * lifetime, and this component remounts every time the view switches to
 * Settings and back.
 */
let cpuPrimed = false;

interface Sample {
  stats: Stats;
  /** False for the process-wide baseline sample, whose `cpu_pct` is a lie. */
  cpuKnown: boolean;
}

/**
 * The stats sample the command sheet's line and the column's modules read,
 * with the CPU-baseline handling in one place. `enabled` false polls nothing:
 * a column with no ring or network module asks for no stats.
 */
export function useStatsSample(enabled = true): {
  stats: Stats | null;
  cpu: number | undefined;
  failed: boolean;
} {
  const [sample, setSample] = useState<Sample | null>(null);
  const [failed, setFailed] = useState(false);

  const poll = async () => {
    if (!enabled) return;
    let stats: Stats;
    try {
      stats = await getStats();
    } catch (e) {
      console.error("flux: stats poll failed", e);
      setFailed(true);
      // Rethrown on purpose: it stops the loop until the next showing.
      throw e;
    }
    const baseline = !cpuPrimed;
    cpuPrimed = true;
    setSample({ stats, cpuKnown: !baseline });
    setFailed(false);
  };

  // Until the baseline has a successor the CPU reads "—", so it is chased at
  // PRIME_MS instead of leaving a hole on screen for a whole poll period.
  useVisiblePoll(poll, !enabled ? null : sample?.cpuKnown ? POLL_MS : PRIME_MS);

  const stats = failed ? null : (sample?.stats ?? null);
  return { stats, cpu: sample?.cpuKnown ? stats?.cpu_pct : undefined, failed };
}

/** CPU, RAM and SSD as one line of numbers, for the command sheet. The
 *  column's rings are modules now (`RingModule`). */
export function SystemRings() {
  const { stats, cpu } = useStatsSample();
  return (
    <div className="flex items-center gap-4" aria-label="System">
      <Reading label="CPU" pct={cpu} />
      <Reading label="RAM" pct={stats?.ram_pct} />
      <Reading label="SSD" pct={stats?.disk_pct} />
    </div>
  );
}

/**
 * One reading as a word and a number, for the sheet.
 *
 * `role="meter"` like the ring, and for the same reason: it is a value in a
 * range, and a screen reader should say so rather than read two loose words.
 */
function Reading({ label, pct }: { label: string; pct: number | undefined }) {
  const known = pct !== undefined && Number.isFinite(pct);
  const rounded = known ? Math.round(Math.min(100, Math.max(0, pct))) : null;

  return (
    <span
      role="meter"
      data-lpart="meter"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={rounded ?? undefined}
      aria-valuetext={rounded === null ? "unavailable" : undefined}
      aria-label={label}
      className="flex items-center gap-1.5"
      style={{ fontSize: "var(--text-label)" }}
    >
      <span aria-hidden="true" className="text-[var(--text-tertiary)]">
        {label}
      </span>
      <span
        aria-hidden="true"
        className="font-mono tabular-nums"
        style={{ color: rounded === null ? "var(--text-tertiary)" : signalColor(pct) }}
      >
        {rounded === null ? "—" : rounded}
      </span>
    </span>
  );
}

/** The one ring worth alarming about — and only past the threshold. */
export const ssdAlarm = (pct: number | undefined) => pct !== undefined && pct > SSD_ALARM_PCT;

/**
 * Signal noir's segmented gauge (DESIGN.md › Readings): a 270° arc, open at the
 * bottom, broken into 18 segments at 62% duty. Lit segments take the telemetry
 * colour, unlit ones the seam. The paths never change, so they are built once.
 */
const SEGMENTS = 18;
const SEGMENT_PATHS = (() => {
  const r = 26;
  const at = (deg: number) => {
    const t = (deg * Math.PI) / 180;
    return `${(32 + r * Math.cos(t)).toFixed(2)} ${(32 + r * Math.sin(t)).toFixed(2)}`;
  };
  return Array.from({ length: SEGMENTS }, (_, i) => {
    const start = 135 + (i * 270) / SEGMENTS;
    const end = start + (270 / SEGMENTS) * 0.62;
    return `M${at(start)}A${r} ${r} 0 0 1 ${at(end)}`;
  });
})();

const litFor = (pct: number) => Math.round((pct / 100) * SEGMENTS);

/**
 * `pct` is undefined while the value is unknown (first sample, or a failed poll).
 *
 * `alarm` is stated three ways on purpose. The colour swap alone was the whole
 * cue, which meant a deuteranope saw an identical ring at 47% and 87%, and
 * `aria-valuetext` was set only for the unavailable case, so a screen reader
 * announced "SSD, 87" exactly the way it announced "SSD, 47". So: a warning
 * glyph, a word appended to the visible label, and a spelled-out value text.
 */
export function Ring({
  label,
  pct,
  color,
  alarm,
  maxWidth,
  compact,
  row = false,
  detail,
}: {
  label: string;
  pct: number | undefined;
  color: string;
  alarm: boolean;
  /** The ring's largest size in pixels; a large module draws it bigger. */
  maxWidth: number;
  /** The wide module: the label beside the ring rather than under it, with
   *  room for a second line. */
  row?: boolean;
  /** The quantity behind the percentage ("11.8 / 16 GB"), on the wide size. */
  detail?: string;
  /** For a cell barely taller than the ring: a tighter stack, and the alarm
   *  drawn as the glyph beside the bare label rather than "SSD full", which
   *  would wrap. `aria-valuetext` still says "nearly full". */
  compact: boolean;
}) {
  const reduceMotion = useReducedMotion();
  const { ringSpring } = useMotion();
  const known = pct !== undefined && Number.isFinite(pct);
  const clamped = known ? Math.min(100, Math.max(0, pct)) : 0;
  const rounded = Math.round(clamped);

  /**
   * One value drives both the arc and the number.
   *
   * The label used to be plain state while the arc sprang, so for the length of
   * the spring the ring and the digits disagreed — which reads as the ring
   * lagging the truth rather than as the ring arriving. Both are derived from
   * this motion value now, so the number counts up with the sweep and they land
   * on the same frame.
   */
  const value = useMotionValue(0);
  const readout = useTransform(value, (v) => `${Math.round(v)}%`);
  // The segments light from the same motion value as the number, so the arc
  // fills with the count rather than jumping ahead of it.
  const [lit, setLit] = useState(0);
  useMotionValueEvent(value, "change", (v) => setLit(litFor(v)));

  // The preset, not a hardcoded spring. `instant` exists precisely so someone
  // can turn motion off without touching an OS setting, and three ~600ms
  // springs were the longest thing in the overlay for a user who had. The OS
  // preference still wins outright: MotionConfig's reduced-motion handling does
  // not reach an SVG presentation attribute, so it is applied by hand here.
  useEffect(() => {
    const controls = animate(value, clamped, reduceMotion ? { duration: 0 } : ringSpring);
    return () => controls.stop();
  }, [value, clamped, reduceMotion, ringSpring]);

  return (
    <div
      // A meter, not an image: it reads out as a value in a range, and screen
      // readers announce the new number when it moves.
      role="meter"
      data-lpart="meter"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={known ? rounded : undefined}
      // The wide size's detail line is drawn `aria-hidden`, so its quantity
      // (RAM used of total, SSD free, GPU load) is spoken here instead.
      aria-valuetext={
        !known
          ? "unavailable"
          : alarm || detail
            ? [`${rounded} percent`, alarm ? "nearly full" : null, detail ?? null].filter(Boolean).join(", ")
            : undefined
      }
      aria-label={label}
      className={
        row
          ? "flex w-full items-center gap-2 px-1"
          : `flex flex-col items-center ${compact ? "gap-0.5" : "gap-1"}`
      }
    >
      <div className="relative w-full shrink-0" style={{ maxWidth, ...(row ? { width: maxWidth } : {}) }}>
        <svg viewBox="0 0 64 64" aria-hidden="true" className="w-full">
          {SEGMENT_PATHS.map((d, i) => (
            <path
              key={d}
              d={d}
              fill="none"
              strokeWidth="5"
              data-flux-segment={i < lit ? "lit" : "unlit"}
              stroke={known && i < lit ? color : "var(--seam)"}
            />
          ))}
        </svg>
        <span
          aria-hidden="true"
          data-flux-ring-value=""
          // Mono: this is a reading, not a label, and it changes in place every
          // two seconds. `tabular-nums` kept the digits from shuffling; the
          // data face is what stops 11% and 88% being two different widths of
          // the same fact.
          className={`absolute inset-0 flex items-center justify-center font-mono font-medium tabular-nums text-[var(--text-primary)] ${
            compact ? "text-xs" : "text-sm"
          }`}
        >
          {known ? <motion.span>{readout}</motion.span> : "—"}
        </span>
      </div>
      {row ? (
        <span aria-hidden="true" className="flex min-w-0 flex-col gap-0.5">
          <span
            className="flex items-center gap-1 font-mono text-xs uppercase tracking-[0.16em]"
            style={{ color: alarm ? "var(--warning)" : "var(--text-secondary)" }}
          >
            {alarm && (
              <svg viewBox="0 0 24 24" fill="none" stroke="var(--warning)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-3 w-3 shrink-0">
                <path d="M12 4 2.5 20.5h19L12 4ZM12 10v4M12 17.5v.01" />
              </svg>
            )}
            {label}
          </span>
          {detail && (
            <span className="truncate font-mono text-[11px] tabular-nums text-[var(--text-tertiary)]">{detail}</span>
          )}
        </span>
      ) : (
        <span
          aria-hidden="true"
          className={`flex items-center gap-1 font-mono text-[11px] uppercase tracking-[0.16em] ${
            compact ? "leading-none" : ""
          }`}
          // `--warning`, not `--danger-text`: this is the machine reporting a
          // number, not a control offering to destroy something, and the two
          // scales are deliberately separate. It measures 6.3:1 on the panel, so
          // the word can carry the colour as well as the meaning.
          style={{ color: alarm ? "var(--warning)" : "var(--text-tertiary)" }}
        >
          {alarm && (
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="var(--warning)"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="h-3 w-3 shrink-0"
            >
              <path d="M12 4 2.5 20.5h19L12 4ZM12 10v4M12 17.5v.01" />
            </svg>
        )}
        {alarm && !compact ? `${label} full` : label}
      </span>
      )}
    </div>
  );
}

/**
 * `wifi_ssid` answers "is a Wi-Fi network associated", never "is this machine
 * online" — an Ethernet desktop reports none while perfectly connected. So the
 * empty case is stated flatly, with no red dot and no word "offline".
 */
export function WifiRow({ ssid, failed }: { ssid: string | null; failed: boolean }) {
  const on = ssid !== null;
  return (
    <div className="flex w-full items-center gap-2.5 px-3 py-2">
      {/* The Wi-Fi glyph, in `--nominal` like the rings when a network is
          associated — the machine saying "fine" — and struck through and dim
          when none is. No glow: light belongs to vector lines only
          (DESIGN.md › Elevation). */}
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        fill="none"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-5 w-5 shrink-0"
        style={{ stroke: on ? "var(--nominal)" : "var(--text-tertiary)", opacity: on ? 1 : 0.6 }}
      >
        <path d="M2.5 9a14 14 0 0 1 19 0M5.5 12.5a9.5 9.5 0 0 1 13 0M8.8 16a4.8 4.8 0 0 1 6.4 0" />
        <path d="M12 19.5h.01" strokeWidth="2.6" />
        {!on && <path d="M3 3l18 18" />}
      </svg>
      <span
        className="min-w-0 flex-1 truncate text-sm text-[var(--text-secondary)]"
        title={
          on
            ? (ssid ?? undefined)
            : failed
              ? undefined
              : "No Wi-Fi network is associated. Wired connections are not reported."
        }
      >
        {failed ? "Stats unavailable" : on ? ssid : "No Wi-Fi"}
      </span>
    </div>
  );
}

export default SystemRings;
