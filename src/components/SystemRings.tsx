import { useEffect, useState } from "react";
import {
  animate,
  motion,
  useMotionValue,
  useReducedMotion,
  useTransform,
} from "framer-motion";

import Card from "./Card";
import { useMotion } from "../lib/MotionProvider";
import useVisiblePoll from "../lib/useVisiblePoll";
import { getStats, type Stats } from "../lib/commands";

/**
 * CPU / RAM / SSD rings plus a Wi-Fi row, sampled only while the overlay is on
 * screen — `useVisiblePoll` owns that half of the problem.
 */

const POLL_MS = 2000;

/**
 * How fast the CPU ring is re-sampled while it still has nothing real to show.
 * The Rust `Monitor` lives as long as the process and takes its CPU baseline on
 * the first sample, so that one reads 0% however busy the machine is; sysinfo
 * needs ~200ms before the next refresh means anything.
 */
const PRIME_MS = 300;

/** Above this the SSD ring alarms. */
const SSD_ALARM_PCT = 80;

const CPU_COLOR = "var(--accent)";
const RAM_COLOR = "#3b82f6";
/**
 * Neutral, and deliberately not a hue any accent uses.
 *
 * This was `#f59e0b` — byte-identical to the amber accent — so at the shipped
 * default a healthy SSD ring and the CPU ring were the same colour, and a
 * healthy drive was already painted in the shade the app uses for "look here".
 * A ring that is only reporting a number should not be saying anything, so the
 * resting state is grey and only the alarm below carries colour.
 */
const SSD_COLOR = "#d4d4d8";
const SSD_ALARM_COLOR = "var(--danger)";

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

export function SystemRings() {
  const [sample, setSample] = useState<Sample | null>(null);
  const [failed, setFailed] = useState(false);

  const poll = async () => {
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

  // Until the baseline has a successor the CPU ring reads "—", so it is chased
  // at PRIME_MS instead of leaving a hole on screen for a whole poll period.
  // Slowing back down restarts the loop, which is one extra sample, once.
  useVisiblePoll(poll, sample?.cpuKnown ? POLL_MS : PRIME_MS);

  const stats = failed ? null : sample?.stats;
  const cpu = sample?.cpuKnown ? stats?.cpu_pct : undefined;

  return (
    <Card title="System" tone="quiet" className="shrink-0">
      <div className="grid grid-cols-3 gap-2">
        <Ring label="CPU" pct={cpu} color={CPU_COLOR} />
        <Ring label="RAM" pct={stats?.ram_pct} color={RAM_COLOR} />
        <Ring
          label="SSD"
          pct={stats?.disk_pct}
          color={ssdColor(stats?.disk_pct)}
          alarm={ssdAlarm(stats?.disk_pct)}
        />
      </div>
      <WifiRow ssid={stats?.wifi_ssid ?? null} failed={failed} />
    </Card>
  );
}

/** The one ring worth alarming about — and only past the threshold. */
const ssdAlarm = (pct: number | undefined) => pct !== undefined && pct > SSD_ALARM_PCT;

const ssdColor = (pct: number | undefined) => (ssdAlarm(pct) ? SSD_ALARM_COLOR : SSD_COLOR);

const RING_RADIUS = 28;
const CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const offsetFor = (pct: number) => CIRCUMFERENCE * (1 - pct / 100);

/**
 * `pct` is undefined while the value is unknown (first sample, or a failed poll).
 *
 * `alarm` is stated three ways on purpose. The colour swap alone was the whole
 * cue, which meant a deuteranope saw an identical ring at 47% and 87%, and
 * `aria-valuetext` was set only for the unavailable case, so a screen reader
 * announced "SSD, 87" exactly the way it announced "SSD, 47". So: a warning
 * glyph, a word appended to the visible label, and a spelled-out value text.
 */
function Ring({
  label,
  pct,
  color,
  alarm = false,
}: {
  label: string;
  pct: number | undefined;
  color: string;
  alarm?: boolean;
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
  const strokeDashoffset = useTransform(value, offsetFor);
  const readout = useTransform(value, (v) => `${Math.round(v)}%`);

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
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={known ? rounded : undefined}
      aria-valuetext={
        !known ? "unavailable" : alarm ? `${rounded} percent — nearly full` : undefined
      }
      aria-label={label}
      className="flex flex-col items-center gap-1"
    >
      <div className="relative w-full max-w-[86px]">
        <svg viewBox="0 0 64 64" aria-hidden="true" className="w-full">
          <circle
            cx="32"
            cy="32"
            r={RING_RADIUS}
            fill="none"
            stroke="currentColor"
            strokeWidth="6"
            className="text-white/10"
          />
          <motion.circle
            cx="32"
            cy="32"
            r={RING_RADIUS}
            fill="none"
            stroke={color}
            strokeWidth="6"
            strokeLinecap="round"
            strokeDasharray={CIRCUMFERENCE}
            // Drawn from 12 o'clock; SVG arcs start at 3 o'clock.
            transform="rotate(-90 32 32)"
            style={{ strokeDashoffset }}
          />
        </svg>
        <span
          aria-hidden="true"
          className="absolute inset-0 flex items-center justify-center text-xs font-medium tabular-nums text-[var(--text-primary)]"
        >
          {known ? <motion.span>{readout}</motion.span> : "—"}
        </span>
      </div>
      <span
        aria-hidden="true"
        className="flex items-center gap-1 text-[10px] uppercase tracking-wider"
        // `--danger-text`, not `--danger`: the fill colour is measured against
        // the panel it sits on, and as 10px text it lands under AA. The text
        // tier clears 9:1, so the word can carry the colour as well as the
        // meaning — the glyph keeps the saturated fill, where it is legal.
        style={{ color: alarm ? "var(--danger-text)" : "var(--text-tertiary)" }}
      >
        {alarm && (
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke={SSD_ALARM_COLOR}
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="h-3 w-3 shrink-0"
          >
            <path d="M12 4 2.5 20.5h19L12 4ZM12 10v4M12 17.5v.01" />
          </svg>
        )}
        {alarm ? `${label} full` : label}
      </span>
    </div>
  );
}

/**
 * `wifi_ssid` answers "is a Wi-Fi network associated", never "is this machine
 * online" — an Ethernet desktop reports none while perfectly connected. So the
 * empty case is stated flatly, with no red dot and no word "offline".
 */
function WifiRow({ ssid, failed }: { ssid: string | null; failed: boolean }) {
  const on = ssid !== null;
  return (
    <div className="mt-3 flex items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2">
      <span
        aria-hidden="true"
        className={`h-2 w-2 shrink-0 rounded-full ${on ? "bg-emerald-400" : "bg-white/25"}`}
        style={on ? { boxShadow: "0 0 8px rgb(52 211 153 / 0.6)" } : undefined}
      />
      <span
        className="min-w-0 flex-1 truncate text-xs text-[var(--text-secondary)]"
        title={
          on || failed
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
