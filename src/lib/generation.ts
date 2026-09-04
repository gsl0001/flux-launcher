import { invoke } from "@tauri-apps/api/core";

/**
 * PA-33's query generation, published across the IPC boundary.
 *
 * The overlay already cancels a superseded epoch: `SearchBar` starts a new
 * `AbortController` on every keystroke and `buildResults` throws `QueryAborted`
 * rather than resolving. That stops the *frontend* waiting.
 *
 * It does not stop Rust working. An `AbortSignal` is a JavaScript object; the
 * `invoke` it was meant to cancel has already crossed into a Rust command that
 * will walk two Start Menu trees and enumerate every packaged app whether
 * anybody still wants the answer or not. PA-33 is explicit that this is the
 * defect — "abandons stale work immediately rather than finishing it and
 * discarding the result", filed against Command Palette as a Priority-1 bug and
 * therefore tested rather than assumed.
 *
 * So the epoch number crosses too. `announce` publishes it once per keystroke;
 * every search command carries it and checks it at its yield points.
 */

/** The epoch the frontend last announced. Zero means "no keystroke yet", which
 *  is what Rust starts at too, so the two agree before anything has happened. */
let announced = 0;

/**
 * Tells Rust which epoch is current, at the start of one.
 *
 * Fire-and-forget: a lost announcement costs a stale command the chance to bail
 * early, which is a wasted scan and not a wrong answer — the frontend discards
 * the result either way. Blocking a keystroke on an IPC round trip to buy that
 * would spend the very milliseconds PA-27 is counting.
 *
 * Monotone on this side as well as in Rust: an epoch that has been overtaken
 * between the caller reading it and this running must not be announced at all,
 * or two keystrokes racing would leave Rust believing the older one is live.
 */
export function announce(
  epoch: number,
  call: (cmd: string, args: Record<string, unknown>) => Promise<unknown> = invoke,
): void {
  if (epoch <= announced) return;
  announced = epoch;
  void call("set_search_generation", { generation: epoch }).catch(() => {
    // A backend that is not there yet, or a command that failed: neither is
    // worth a console line on every keystroke, and neither changes what the
    // user sees.
  });
}

/** The epoch every search command should be stamped with right now. */
export function current(): number {
  return announced;
}

/** Whether a response that was stamped `epoch` is still the one being waited
 *  for. The frontend discards a stale response "before it touches state". */
export function isCurrent(epoch: number): boolean {
  return epoch >= announced;
}

/** Test seam: the counter is module state, so tests must be able to start from
 *  a known one. */
export function reset(): void {
  announced = 0;
}

/**
 * PA-33's acceptance instrument: how many searches Rust has running.
 *
 * `undefined` from a release build, which declines to export the number — a
 * harness pointed at the wrong binary should fail rather than read a plausible
 * zero. The acceptance asserts this stays at most one while a six-character
 * query is typed at 20 ms intervals.
 */
export async function inFlight(
  call: (cmd: string) => Promise<unknown> = invoke,
): Promise<number | undefined> {
  try {
    return ((await call("search_in_flight")) as number | null) ?? undefined;
  } catch {
    return undefined;
  }
}
