import { useEffect, useRef } from "react";

import { useVisibility } from "./RefreshProvider";

/**
 * Run `poll` while the overlay is on screen, and not one tick while it is not.
 *
 * Flux is resident: the window lives for the whole session and is hidden for
 * nearly all of it, so a plain interval on a backend command — `get_stats`
 * shells out to `netsh` — would keep the machine busy on behalf of a window
 * nobody is looking at. (The window list used to be one of these; WS-21 moved
 * it to the store's `flux:windows-changed` event, so `useWindowList` is where
 * to look for how a list gets refreshed without a clock.) Every
 * showing runs `poll` immediately (a stale reading is the thing this exists to
 * prevent) and then every `intervalMs` until the overlay goes away.
 *
 * Two guarantees callers can lean on:
 *
 * - Ticks never overlap. A slow call is allowed to finish; the tick that would
 *   have started meanwhile is skipped, so a straggler cannot land on top of a
 *   fresher reading.
 * - A rejecting `poll` stops the loop until the next showing. A command that
 *   fails now will almost certainly fail again in two seconds, and repeating it
 *   only buries the console. Nothing is logged here — the caller knows what it
 *   was fetching and what to show instead, so it should catch, record that, and
 *   rethrow to stop the loop.
 *
 * `poll` may be a fresh closure on every render; the latest one is always used.
 *
 * A null `intervalMs` runs `poll` once per showing and never repeats it — for a
 * caller whose work is triggered by what changed rather than by a clock. It is
 * a distinct case rather than a very large interval, because an interval that
 * exists only in order never to fire is a timer the reader has to do arithmetic
 * on before they can dismiss it.
 */
export function useVisiblePoll(poll: () => Promise<void>, intervalMs: number | null): void {
  const visible = useVisibility();
  const latest = useRef(poll);

  useEffect(() => {
    latest.current = poll;
  });

  useEffect(() => {
    if (!visible) return;

    let inFlight = false;
    let stopped = false;
    let timer: ReturnType<typeof setInterval> | undefined;

    const tick = async () => {
      if (inFlight || stopped) return;
      inFlight = true;
      try {
        await latest.current();
      } catch {
        stopped = true;
        clearInterval(timer);
      } finally {
        inFlight = false;
      }
    };

    void tick();
    if (intervalMs !== null) timer = setInterval(() => void tick(), intervalMs);

    return () => {
      // A call already in flight is left to settle; `stopped` keeps its result
      // from scheduling anything further.
      stopped = true;
      clearInterval(timer);
    };
  }, [visible, intervalMs]);
}

export default useVisiblePoll;
