import { useEffect, useRef, useState } from "react";

import { captureWindow } from "./commands";
import { recall, remember, shotKey } from "./shotCache";

/**
 * WS-26: the selected result row's window preview, and only that one.
 *
 * Capture is not free — section 01's WGC path opens a session, waits up to
 * 250 ms for a first frame and flashes a capture border on the window it
 * photographs (PA-23, WS-25) — so a result list must not photograph what the
 * cursor is merely passing over. Two gates, both from WS-26:
 *
 * - **120 ms of stable selection** before anything is asked for, so holding
 *   `↓` through twenty window results issues zero captures;
 * - **at most one capture per 400 ms**, so a selection that flicks back and
 *   forth between two rows does not photograph them alternately.
 *
 * A row whose picture is already in `shotCache` paints from memory with no
 * capture at all, which is the common case once the hidden-overlay sweep has
 * run.
 */

/** How long the selection must hold still before a capture is worth asking for. */
export const DWELL_MS = 120;

/** The floor between two captures, however the selection moved. */
export const CAPTURE_EVERY_MS = 400;

/** Strip-sized: this is a 40px-tall preview slot, not Quick Look's stage. */
export const ROW_SHOT_WIDTH = 320;

/** What the selected row points at, or `null` when it is not a window row. */
export interface CaptureTarget {
  hwnd: number;
  identity_key: string;
  /** A minimized window is never captured (WS-28) — there is nothing on screen
   *  to copy — so its remembered shot is the final answer. */
  minimized: boolean;
}

/**
 * The rate limit, as a pure function so the arithmetic is testable without a
 * clock or a component.
 */
export const captureAllowed = (now: number, lastCaptureAt: number | null) =>
  lastCaptureAt === null || now - lastCaptureAt >= CAPTURE_EVERY_MS;

export function useRowCapture(
  target: CaptureTarget | null,
  capture: (hwnd: number, width: number) => Promise<string | null> = captureWindow,
): string | null {
  const [shot, setShot] = useState<string | null>(null);
  const lastCaptureAt = useRef<number | null>(null);

  const key = target ? shotKey({ hwnd: target.hwnd, identity_key: target.identity_key }) : null;

  useEffect(() => {
    if (!target || !key) {
      setShot(null);
      return;
    }
    // Whatever is remembered paints immediately; a capture, if one happens at
    // all, replaces it rather than replacing a blank.
    const remembered = recall(key);
    setShot(remembered);
    // WS-28: a minimized window's last picture is all there will ever be.
    if (target.minimized) return;

    let live = true;
    let timer: ReturnType<typeof setTimeout>;

    const attempt = () => {
      if (!live) return;
      const now = Date.now();
      if (!captureAllowed(now, lastCaptureAt.current)) {
        // The floor, not a refusal: a selection that is still being rested on
        // when the floor lifts is exactly the one worth photographing, so this
        // waits out the remainder rather than dropping the capture.
        const wait = CAPTURE_EVERY_MS - (now - (lastCaptureAt.current ?? 0));
        timer = setTimeout(attempt, Math.max(1, wait));
        return;
      }
      lastCaptureAt.current = now;
      void capture(target.hwnd, ROW_SHOT_WIDTH)
        .then((next) => {
          if (!live || !next) return;
          remember(key, next);
          setShot(next);
        })
        // WS-53: a capture failure is a background failure. The row keeps its
        // icon and says nothing.
        .catch((e) => console.error("flux: could not capture the selected window", e));
    };

    timer = setTimeout(attempt, DWELL_MS);

    return () => {
      live = false;
      clearTimeout(timer);
    };
    // Keyed on the row's identity, not the object: a re-render that hands back
    // an equal target must not restart the dwell. `key` is built from the hwnd
    // and the identity key, so listing `target?.hwnd` alongside it was a
    // dependency that could never change on its own.
  }, [key, target?.minimized, capture]);

  return shot;
}

export default useRowCapture;
