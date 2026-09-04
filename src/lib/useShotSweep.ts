import { useEffect } from "react";

import { captureWindow, getActiveApps } from "./commands";
import { markAsked, recall, remember, shotKey } from "./shotCache";
import { useVisibility } from "./RefreshProvider";

/**
 * Fills the shot cache while nobody is looking.
 *
 * A minimized window cannot be captured, so its preview can only ever be a
 * memory — and a memory needs to have been recorded. Waiting for the overlay
 * to happen to see a window before it was minimized left most minimized tiles
 * as bare icons. Flux is a resident tray app, so instead the
 * hidden overlay sweeps the desktop on a slow clock: every visible window,
 * captured small, remembered in the persistent cache. By the time anything is
 * minimized, its last picture is already on hand.
 *
 * Runs only while the overlay is hidden — while it is up, the active-apps
 * strip is already capturing at a fresher width — and the
 * first sweep lands a few seconds after each hide, which is exactly when the
 * desktop the user was just working with is worth photographing.
 *
 * It photographs only windows it has no picture of at all. That was a nicety
 * when captures were silent; with Windows.Graphics.Capture it is the whole
 * design, because every capture flashes a yellow border on the window it
 * photographs (PA-24). A sweep that re-photographed the desktop every minute
 * would put that border across every window the user is actually working in,
 * while Flux is not even on screen. Once a window has a picture, the strip
 * keeps it current on the showings the user opens (WS-27), and the picture this
 * sweep exists to provide — the one a minimized tile falls back to — is a
 * memory by definition.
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
          const key = shotKey(w);
          // Already remembered: leave it alone rather than flash a capture
          // border on a window the user is looking at.
          if (recall(key) !== null) continue;
          try {
            // Recorded against the floor the strip reads (PA-24), because the
            // floor is the product's and not the strip's: a user who reopens
            // the overlay a moment after a sweep must not have every window on
            // screen photographed again straight away. There is no check in the
            // other direction because there is nothing to check — the first
            // sweep lands five seconds after a hide, long past the floor.
            markAsked(key, Date.now());
            const shot = await captureWindow(w.hwnd, SWEEP_WIDTH);
            if (shot) remember(key, shot);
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
