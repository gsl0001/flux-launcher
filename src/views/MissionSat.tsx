import { useCallback, useEffect, useState, type MouseEvent } from "react";

import MissionControl from "./MissionControl";
import { MotionProvider } from "../lib/MotionProvider";
import { NotifyProvider } from "../lib/notify";
import { resolveAccent, resolveSurface } from "../lib/appearance";
import { getConfig } from "../lib/commands";
import hide from "../lib/hide";

/**
 * Mission Control on a monitor the main overlay is not on.
 *
 * Each satellite window (see `sync_mission_sats` in `lib.rs`) renders this
 * instead of `App`: the same Mission Control view, standalone — no launcher,
 * no Settings, no onboarding. Its own `currentMonitor()` is what scopes it to
 * its screen's windows, so the component needs no telling apart from the main
 * one.
 *
 * The satellite window is never focusable — a click on it must not blur the
 * main window, whose blur is a dismissal — so the keyboard never lands here.
 * What this shell provides is the pointer's half of `App`: click-away on the
 * dim, and Esc as a belt-and-braces should focus ever arrive anyway. Every
 * dismissal goes through `hide`, which takes the main overlay and the other
 * satellites down too.
 */
export default function MissionSat() {
  // The user's theming, fetched once per window life. Defaults hold until it
  // lands — and if it never does, they hold for good, which is the stylesheet's
  // own look rather than a failure.
  const [motion, setMotion] = useState("subtle");
  useEffect(() => {
    getConfig()
      .then((cfg) => {
        const root = document.documentElement;
        root.dataset.accent = resolveAccent(cfg.accent);
        root.dataset.surface = resolveSurface(cfg.surface);
        root.style.setProperty("--dim", String(cfg.opacity));
        setMotion(cfg.motion);
      })
      .catch((e) => console.error("flux: satellite could not read the config", e));
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") hide();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const onBackgroundMouseDown = useCallback((e: MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("[data-flux-surface]")) return;
    hide();
  }, []);

  return (
    <MotionProvider name={motion}>
      <NotifyProvider>
        <div className="relative h-full" onMouseDown={onBackgroundMouseDown}>
          <div
            className="pointer-events-none absolute inset-0"
            style={{ background: "rgb(var(--dim-rgb) / var(--dim))" }}
          />
          {/* "Back to launcher" makes no sense on a screen with no launcher;
              here the same button simply puts Mission Control away. */}
          <MissionControl onBack={hide} />
        </div>
      </NotifyProvider>
    </MotionProvider>
  );
}
