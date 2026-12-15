/**
 * A desktop widget's poll: now, then every `ms`, with two rules a bare
 * `setInterval` does not have.
 *
 * One reading at a time. An interval fires whether or not the last call came
 * back, so a command that was slow, or waiting on a system service that had
 * stopped answering, was asked again on every tick and the calls piled up
 * behind it. A tick that finds a reading in flight is skipped.
 *
 * Nothing while the page is hidden. A widget nobody can see has no use for a
 * fresh reading, and it reads at once when it is shown again.
 *
 * Returns the function that stops it.
 */
export function pollWhileVisible(read: () => Promise<unknown>, ms: number): () => void {
  let busy = false;
  const tick = () => {
    if (busy || document.visibilityState === "hidden") return;
    busy = true;
    // `read` reports its own failures; this only needs to know it has settled.
    Promise.resolve()
      .then(read)
      .catch(() => {})
      .finally(() => {
        busy = false;
      });
  };
  const onVisibility = () => {
    if (document.visibilityState !== "hidden") tick();
  };

  tick();
  const id = setInterval(tick, ms);
  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    clearInterval(id);
    document.removeEventListener("visibilitychange", onVisibility);
  };
}

/**
 * Calls `onMinute` at the top of every minute.
 *
 * For a clock that shows hours and minutes: a one-second interval re-rendered
 * it sixty times for every change it could draw. Each timer is aimed at the
 * next boundary rather than set a minute apart, so a late timer or a machine
 * that slept does not leave the clock a minute behind until the next one.
 *
 * Returns the function that stops it.
 */
export function everyMinute(onMinute: () => void): () => void {
  let id: ReturnType<typeof setTimeout>;
  const arm = () => {
    // A few milliseconds past the boundary, so the minute has turned over by
    // the time the clock is read.
    id = setTimeout(() => {
      onMinute();
      arm();
    }, 60_000 - (Date.now() % 60_000) + 20);
  };
  // Coming back from hidden can be coming back from sleep.
  const onVisibility = () => {
    if (document.visibilityState !== "hidden") onMinute();
  };
  arm();
  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    clearTimeout(id);
    document.removeEventListener("visibilitychange", onVisibility);
  };
}

/** `next`, or `previous` when they hold the same strings in the same order,
 *  so a poll that learned nothing new does not re-render its card. */
export function keepIfSameList(previous: readonly string[], next: string[]): string[] {
  if (previous.length === next.length && previous.every((value, i) => value === next[i])) {
    return previous as string[];
  }
  return next;
}
