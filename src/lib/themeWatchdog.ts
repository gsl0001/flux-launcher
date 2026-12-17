import { useEffect } from "react";
import { disableTheme, themeHash } from "./themeStatus";
import type { ThemePaint } from "./themePaint";

/** A window is janking when long tasks fill more than half of each of two back-to-back 10-second windows. */
export const WINDOW_MS = 10_000;
export const SHARE = 0.5;

export class JankMeter {
  private index = 0;
  private busy = 0;
  private previousBusy = false;

  /** Feed each long task; returns true once the theme should be turned off. */
  add(startTime: number, duration: number): boolean {
    const index = Math.floor(startTime / WINDOW_MS);
    if (index !== this.index) {
      this.previousBusy = index === this.index + 1 && this.busy > WINDOW_MS * SHARE;
      this.index = index;
      this.busy = 0;
    }
    this.busy += duration;
    return this.previousBusy && this.busy > WINDOW_MS * SHARE;
  }
}

/** Turns the picked theme off, once, if it keeps this window's main thread busy. */
export function useThemeWatchdog(paint: ThemePaint, enabled: boolean): void {
  const { css, user } = paint;
  useEffect(() => {
    if (!enabled || css === null || user === null) return;
    if (!PerformanceObserver.supportedEntryTypes?.includes("longtask")) return;
    const meter = new JankMeter();
    let done = false;
    const observer = new PerformanceObserver((list) => {
      for (const task of list.getEntries()) {
        if (!done && meter.add(task.startTime, task.duration)) {
          done = true;
          disableTheme({ id: user.id, hash: themeHash(css), reason: "slow" }).catch(() => {});
        }
      }
    });
    observer.observe({ type: "longtask", buffered: false });
    return () => observer.disconnect();
  }, [enabled, css, user]);
}
