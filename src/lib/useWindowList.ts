import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { availableMonitors } from "@tauri-apps/api/window";

import { listWindows, WINDOWS_CHANGED_EVENT, type WindowInfo } from "./commands";
import { useVisibility } from "./RefreshProvider";

/**
 * The store's change event, as a subscription (WS-21, SI-6).
 *
 * The payload is the new list, so a subscriber never has to ask again — which
 * is what lets the result list answer SI-75's "which of my rows just
 * disappeared" without a second round trip.
 */
export function useWindowsChanged(onWindows: (windows: WindowInfo[]) => void) {
  const latest = useRef(onWindows);
  useEffect(() => {
    latest.current = onWindows;
  });

  useEffect(() => {
    // `listen` resolves to the unlisten function, so the cleanup has to wait for
    // it — a subscription started and abandoned mid-flight would leak.
    let stop: (() => void) | null = null;
    let cancelled = false;
    void listen<WindowInfo[]>(WINDOWS_CHANGED_EVENT, (event) => latest.current(event.payload))
      .then((unlisten) => {
        if (cancelled) unlisten();
        else stop = unlisten;
      })
      // WS-53: a background failure stays in the console. The red strip is for
      // things the user just did.
      .catch((e) => console.error("flux: could not subscribe to window changes", e));
    return () => {
      cancelled = true;
      stop?.();
    };
  }, []);
}

/**
 * The open windows, kept current by the store rather than by a poll (WS-21).
 *
 * The 1 Hz poll this replaces cost a full `EnumWindows` plus a DWM round-trip
 * per surviving window every second the overlay was up, was up to a second
 * stale, and could not produce `last_focused_at` at all — a poll only ever
 * knows which window is focused *now*. The store's hooks cost nothing at idle
 * and its 5 s / 60 s reconciliation sweep (WS-23) is the backstop for hooks
 * being lossy, so there is no frontend fallback poll: a missed hook is the
 * sweep's problem, on the side that can actually see it.
 */
/**
 * How many monitors are attached (SI-32).
 *
 * The badge naming a window's screen is noise on a laptop and the whole point
 * on a desk, so the count decides whether it is drawn at all. Counting distinct
 * `monitor_id`s in the window list would undercount — a screen with nothing on
 * it is still attached — so this asks the window manager.
 *
 * Re-read on every showing rather than once: a laptop is docked and undocked
 * while Flux is resident, and 1 is the safe answer if the ask fails, because it
 * suppresses a badge rather than inventing one.
 */
export function useMonitorCount(): number {
  const visible = useVisibility();
  const [count, setCount] = useState(1);

  useEffect(() => {
    if (!visible) return;
    let live = true;
    void availableMonitors()
      .then((monitors) => {
        if (live) setCount(Math.max(1, monitors.length));
      })
      .catch((e) => console.error("flux: could not count the monitors", e));
    return () => {
      live = false;
    };
  }, [visible]);

  return count;
}

export function useWindowList() {
  const visible = useVisibility();
  const [windows, setWindows] = useState<WindowInfo[]>([]);

  const refresh = useCallback(async () => {
    setWindows(await listWindows());
  }, []);

  // Every showing re-reads once: the store may have been quiet for an hour and
  // emits nothing while nothing is watching (WS-22), so the first thing the
  // user sees must not be an hour-old list.
  useEffect(() => {
    if (!visible) return;
    void refresh().catch((e) => console.error("flux: could not list windows", e));
  }, [visible, refresh]);

  useWindowsChanged(setWindows);

  return { windows, refresh };
}

export default useWindowList;
