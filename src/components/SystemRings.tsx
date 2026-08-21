import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { motion } from "framer-motion";

import Card from "./Card";
import { getStats, type Stats } from "../lib/commands";

/**
 * CPU / RAM / SSD rings plus a Wi-Fi row, polled only while the overlay is on
 * screen — see the note on the effect below for why that is harder than it
 * sounds in this window.
 */

const POLL_MS = 2000;

/**
 * The Rust `Monitor` lives as long as the process and takes its CPU baseline on
 * the first sample, so that one reads 0% no matter how busy the machine is.
 * Module scope, not component state: the flag is about the backend's lifetime,
 * and this component remounts whenever the view switches to Settings and back.
 */
let cpuPrimed = false;

/** sysinfo needs ~200ms between refreshes; 300 buys the baseline a real successor. */
const PRIME_MS = 300;

interface Sample {
  stats: Stats;
  /** False for the process-wide baseline sample, whose `cpu_pct` is a lie. */
  cpuKnown: boolean;
}

/**
 * How fast a showing is noticed. Each beat costs one `is_visible` call and
 * nothing else while the overlay is down; the stats poll — which shells out to
 * `netsh` on the Rust side — only runs when the answer is yes.
 */
const HEARTBEAT_MS = 400;

export function SystemRings() {
  const [sample, setSample] = useState<Sample | null>(null);
  const [failed, setFailed] = useState(false);

  /**
   * Poll `get_stats` every two seconds — but only while the overlay is up.
   *
   * Flux is resident: the window lives for the whole session and is hidden for
   * nearly all of it, so a plain interval would spawn a process every two
   * seconds forever. What makes that awkward is that nothing here reliably says
   * when the overlay comes and goes. Measured live on this window: `isFocused()`
   * reads false even while Flux is the foreground window and `onFocusChanged`
   * fires on some showings and not others (the WebView2 child HWND holds the
   * keyboard, so the window winit watches barely sees focus at all);
   * `document.visibilityState` and `document.hasFocus()` stay stuck on
   * "visible"/true after `hide()`; and even `requestAnimationFrame` keeps
   * delivering frames to the hidden window. `isVisible()` is the one call that
   * tells the truth, so it is asked on a heartbeat and gates the real poll.
   *
   * ponytail: a `flux://visibility` event emitted from `toggle_overlay` would
   * replace the heartbeat outright, and would give `RefreshProvider` a signal
   * that fires every time instead of most times.
   */
  useEffect(() => {
    let live = true;
    let prime: ReturnType<typeof setTimeout> | undefined;
    let onScreen = false;
    let stopped = false;
    let lastPoll = 0;

    const tick = async () => {
      try {
        const stats = await getStats();
        if (!live) return;
        const baseline = !cpuPrimed;
        cpuPrimed = true;
        setSample({ stats, cpuKnown: !baseline });
        // Don't leave CPU showing "—" for a whole poll period on first open.
        if (baseline) prime = setTimeout(() => void tick(), PRIME_MS);
      } catch (e) {
        // A backend that rejects now will reject in two seconds too: one dead
        // poll is enough, and the next showing gets to try again.
        console.error("flux: stats poll failed", e);
        if (!live) return;
        setFailed(true);
        stopped = true;
      }
    };

    const beat = async () => {
      let visible = false;
      try {
        visible = await getCurrentWindow().isVisible();
      } catch (e) {
        // Outside a Tauri window (plain `npm run dev`) there is nothing to poll.
        console.error("flux: visibility probe failed", e);
      }
      if (!live) return;

      if (!visible) {
        onScreen = false;
        return;
      }
      if (!onScreen) {
        // A fresh showing: forget a previous failure and sample immediately.
        onScreen = true;
        stopped = false;
        setFailed(false);
        lastPoll = 0;
      }
      if (stopped) return;
      const now = performance.now();
      if (lastPoll !== 0 && now - lastPoll < POLL_MS) return;
      lastPoll = now;
      await tick();
    };

    const heartbeat = setInterval(() => void beat(), HEARTBEAT_MS);
    void beat();

    return () => {
      live = false;
      clearInterval(heartbeat);
      clearTimeout(prime);
    };
  }, []);

  const stats = failed ? null : sample?.stats;
  const cpu = sample?.cpuKnown ? stats?.cpu_pct : undefined;

  return (
    <Card title="System" className="shrink-0">
      <div className="grid grid-cols-3 gap-2">
        <Ring label="CPU" pct={cpu} color="var(--accent)" />
        <Ring label="RAM" pct={stats?.ram_pct} color="#3b82f6" />
        <Ring label="SSD" pct={stats?.disk_pct} color={ssdColor(stats?.disk_pct)} />
      </div>
      <WifiRow ssid={stats?.wifi_ssid ?? null} failed={failed} />
    </Card>
  );
}

/** Amber until the drive is nearly full, then red — the one ring worth alarming about. */
const ssdColor = (pct: number | undefined) => (pct !== undefined && pct > 80 ? "#ef4444" : "#f59e0b");

const R = 28;
const CIRCUMFERENCE = 2 * Math.PI * R;

/** `pct` is undefined while the value is unknown (first sample, or a failed poll). */
function Ring({ label, pct, color }: { label: string; pct: number | undefined; color: string }) {
  const known = pct !== undefined && Number.isFinite(pct);
  const clamped = known ? Math.min(100, Math.max(0, pct)) : 0;
  const text = known ? `${Math.round(clamped)}%` : "—";

  return (
    <div
      role="img"
      aria-label={known ? `${label} ${Math.round(clamped)} percent` : `${label} unavailable`}
      className="flex flex-col items-center gap-1"
    >
      <div className="relative w-full max-w-[86px]">
        <svg viewBox="0 0 64 64" aria-hidden="true" className="w-full">
          <circle
            cx="32"
            cy="32"
            r={R}
            fill="none"
            stroke="currentColor"
            strokeWidth="6"
            className="text-white/10"
          />
          <motion.circle
            cx="32"
            cy="32"
            r={R}
            fill="none"
            stroke={color}
            strokeWidth="6"
            strokeLinecap="round"
            strokeDasharray={CIRCUMFERENCE}
            // Drawn from 12 o'clock; SVG arcs start at 3 o'clock.
            transform="rotate(-90 32 32)"
            initial={{ strokeDashoffset: CIRCUMFERENCE }}
            animate={{ strokeDashoffset: CIRCUMFERENCE * (1 - clamped / 100) }}
            transition={{ type: "spring", stiffness: 260, damping: 30 }}
          />
        </svg>
        <span
          aria-hidden="true"
          className="absolute inset-0 flex items-center justify-center text-xs font-medium tabular-nums text-white/85"
        >
          {text}
        </span>
      </div>
      <span aria-hidden="true" className="text-[10px] uppercase tracking-wider text-white/40">
        {label}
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
        className="min-w-0 flex-1 truncate text-xs text-white/70"
        title={on ? undefined : "No Wi-Fi network is associated. Wired connections are not reported."}
      >
        {failed ? "Stats unavailable" : on ? ssid : "No Wi-Fi"}
      </span>
    </div>
  );
}

export default SystemRings;
