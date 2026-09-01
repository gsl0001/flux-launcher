import { useEffect } from "react";

import { captureWindow, getActiveApps } from "./commands";
import { remember } from "./shotCache";
import { useVisibility } from "./RefreshProvider";

/**
 * Fills the shot cache while nobody is looking.
 *
 * A minimized window cannot be captured, so its preview can only ever be a
 * memory — and a memory needs to have been recorded. Waiting for Mission
 * Control to happen to see a window before it was minimized left most
 * minimized tiles as bare icons. Flux is a resident tray app, so instead the
 * hidden overlay sweeps the desktop on a slow clock: every visible window,
 * captured small, remembered in the persistent cache. By the time anything is
 * minimized, its last picture is already on hand.
 *
 * Runs only while the overlay is hidden — while it is up, Mission Control and
 * the active-apps strip are already capturing at fresher widths — and the
 * first sweep lands a few seconds after each hide, which is exactly when the
 * desktop the user was just working with is worth photographing.
 */

/** Small on purpose: these shots back strip-sized tiles and stand in on the
 *  stage only until a fresh full-width capture replaces them. */
const SWEEP_WIDTH = 640;

const FIRST_SWEEP_MS = 5_000;
const SWEEP_EVERY_MS = 60_000;

export default function useShotSweep(): void {
  const visible = useVisibility();

  useEffect(() => {
    if (visible) return;
    let live = true;
    let busy = false;

    const sweep = async () => {
      if (busy) return;
      busy = true;
      try {
        const list = await getActiveApps();
        for (const w of list) {
          if (!live) return;
          if (w.minimized) continue;
          try {
            const shot = await captureWindow(w.hwnd, SWEEP_WIDTH);
            if (shot) remember(w.hwnd, shot);
          } catch {
            // A window that closed mid-sweep is ordinary; the next sweep
            // will not see it at all.
          }
        }
      } catch (e) {
        console.error("flux: shot sweep failed", e);
      } finally {
        busy = false;
      }
    };

    // The hidden webview's timers are throttled by WebView2, so these fire
    // late rather than on the dot — for a cache warmer, late is fine.
    const first = setTimeout(() => void sweep(), FIRST_SWEEP_MS);
    const timer = setInterval(() => void sweep(), SWEEP_EVERY_MS);
    return () => {
      live = false;
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [visible]);
}
