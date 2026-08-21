import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";

/** Must match `OPEN_VIEW_EVENT` in `src-tauri/src/lib.rs`. */
export const OPEN_VIEW_EVENT = "flux:open-view";

/** Must match the `VIEW_*` constants in `src-tauri/src/lib.rs`. */
export type FluxView = "overlay" | "mission" | "settings";

/**
 * Calls `onRequest` every time Rust asks for a view.
 *
 * A subscription rather than a piece of state, on purpose: asking for the view
 * that is already on screen is a meaningful event — it means "put it away" — and
 * a state value would collapse two identical requests into one silent no-op, so
 * the second press of a hotkey would do nothing at all.
 *
 * `onRequest` is read through a ref so a caller can pass a fresh closure every
 * render without tearing the listener down and rebuilding it — which would leave
 * a window in which a request emitted by Rust lands on nothing.
 */
export function useOpenView(onRequest: (view: FluxView) => void) {
  const handler = useRef(onRequest);
  handler.current = onRequest;

  useEffect(() => {
    let live = true;
    let stop: (() => void) | undefined;

    listen<FluxView>(OPEN_VIEW_EVENT, ({ payload }) => handler.current(payload))
      .then((unlisten) => {
        // Registration can finish after the effect was already torn down; drop
        // the listener immediately in that case rather than leaking it.
        if (live) stop = unlisten;
        else unlisten();
      })
      .catch((e) => console.error("flux: open-view listener failed", e));

    return () => {
      live = false;
      stop?.();
    };
  }, []);
}

export default useOpenView;
