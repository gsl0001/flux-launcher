import { invoke } from "@tauri-apps/api/core";

/**
 * The latency budgets from section 01, measured (PA-27, PA-28, PA-31).
 *
 * Both timers live here rather than in the components they instrument, for the
 * reason PA-27 gives: their two timestamps have to be on the same clock in the
 * same process, so there is no clock-skew term. That process is the webview, so
 * this file is where the numbers are.
 *
 * The call sites are deliberately one line each — `keystroke()` where a
 * keystroke enters, `painted()` after the results commit, `invoked()` when a
 * showing arrives — so that this can be instrumented into files other people
 * are editing without becoming a merge conflict.
 *
 * PA-31 requires that the panel and the CI harness read the *same* numbers from
 * the *same* implementation. `percentile` and `report` are exported for exactly
 * that: there is one percentile function and both callers use it.
 */

/** PA-27: a fixed 500-entry ring buffer, not persisted. */
export const CAPACITY = 500;

/**
 * A fixed-size ring of samples.
 *
 * A ring rather than a growing array with a trim, because this is written on
 * every keystroke: an array that reallocates is a source of exactly the jitter
 * it is meant to be measuring.
 */
export class Ring {
  private readonly buf: Float64Array;
  private at = 0;
  private filled = 0;

  constructor(readonly capacity: number = CAPACITY) {
    this.buf = new Float64Array(capacity);
  }

  push(value: number): void {
    this.buf[this.at] = value;
    this.at = (this.at + 1) % this.capacity;
    if (this.filled < this.capacity) this.filled += 1;
  }

  get size(): number {
    return this.filled;
  }

  /** Oldest first. A copy, so a caller cannot sort the ring out from under it. */
  samples(): number[] {
    if (this.filled < this.capacity) return Array.from(this.buf.subarray(0, this.filled));
    return [...Array.from(this.buf.subarray(this.at)), ...Array.from(this.buf.subarray(0, this.at))];
  }

  clear(): void {
    this.at = 0;
    this.filled = 0;
  }
}

/**
 * The p-th percentile of `values`, by nearest-rank on the sorted sample.
 *
 * Nearest-rank rather than a linear interpolation, because an interpolated p99
 * over 500 samples reports a number that no keystroke actually took — and the
 * budget in PA-27 is a promise about keystrokes, not about an average of two of
 * them. `undefined` for an empty sample: a percentile of nothing is not zero,
 * and rendering it as zero would read as "we are fast" rather than "we have not
 * measured yet".
 */
export function percentile(values: readonly number[], p: number): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(Math.max(rank, 1), sorted.length) - 1];
}

/** What PA-31's panel renders and what the CI harness asserts against. */
export interface PerfReport {
  keystroke_p50?: number;
  keystroke_p95?: number;
  keystroke_p99?: number;
  keystroke_samples: number;
  cold_invoke_last?: number;
  cold_invoke_p50?: number;
  cold_invoke_p99?: number;
  cold_invoke_samples: number;
}

const keystrokes = new Ring();
const invokes = new Ring();

/**
 * The keystroke whose paint we are waiting for, or null.
 *
 * One at a time, on purpose. A keystroke arriving while a previous one is still
 * unpainted *replaces* it: what the budget measures is "this keystroke to the
 * paint that shows its results", and the earlier keystroke's results were
 * superseded before they were ever drawn. Recording both would count one paint
 * twice and report a p99 made of a queue rather than of latency.
 */
let pendingKeystroke: number | null = null;

/** Set when `painted` has already scheduled a frame, so a burst schedules one. */
let frameScheduled = false;

/** The Rust epoch handshake (PA-28), or null until it lands. */
let epoch: { rustUs: number; perfMs: number } | null = null;

let lastInvoke: number | undefined;

/** The parts of a keyboard event that decide whether it can change the value. */
export interface KeyLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
}

/**
 * Whether this key can change the search field's value — and so whether it can
 * be followed by a result-list paint worth measuring.
 *
 * PA-27 starts its timer in `keydown`, which fires for every key including the
 * ones that only move the selection. Arming on those would leave a pending
 * sample that the *next* genuine keystroke's paint then closes, reporting a
 * latency that includes however long the user spent holding ↓ — the ArrowDown
 * would be measured as if it were a search.
 *
 * The rule: a single printable character with no command modifier, the two
 * deletions, or one of the clipboard and undo shortcuts that rewrite the field.
 * Everything else — arrows, Tab, Escape, Enter, Home/End, Page keys, function
 * keys, and a bare modifier — is navigation, not typing.
 */
export function changesValue(e: KeyLike): boolean {
  if (e.key === "Backspace" || e.key === "Delete") return true;
  if (e.ctrlKey || e.metaKey) {
    // Paste, cut, undo and redo all rewrite the field; Ctrl+A and Ctrl+C do not.
    return ["v", "x", "z", "y"].includes(e.key.toLowerCase());
  }
  // `key` is one code point exactly when it is a character the field receives.
  // "ArrowDown", "Tab", "Escape", "Shift" and the rest are all longer.
  return [...e.key].length === 1;
}

/**
 * PA-27's timer start: called at the first statement of the search input's
 * `keydown` handler.
 *
 * Pass the event to arm only for keys that can change the value; call it with
 * nothing to arm unconditionally, which is what a paste through the context
 * menu or a programmatic set would need.
 */
export function keystroke(e?: KeyLike, now: number = performance.now()): void {
  if (e && !changesValue(e)) return;
  pendingKeystroke = now;
}

/**
 * PA-27's timer stop: called from a `useLayoutEffect` on the results array, so
 * it runs after the React commit that rendered them.
 *
 * The delta is taken in the `requestAnimationFrame` callback that follows,
 * which is the first moment the browser can have painted the commit — measuring
 * at the end of the effect would report the commit, not the paint, and the
 * budget is about what the user sees.
 */
export function painted(schedule: (cb: () => void) => void = requestAnimationFrame): void {
  if (pendingKeystroke === null || frameScheduled) return;
  frameScheduled = true;
  schedule(() => {
    frameScheduled = false;
    if (pendingKeystroke === null) return;
    keystrokes.push(performance.now() - pendingKeystroke);
    pendingKeystroke = null;
  });
}

/**
 * PA-28's handshake, performed once at startup.
 *
 * Rust counts microseconds since its own process start; the webview counts
 * milliseconds since its navigation. This pairs one reading from each so the
 * two can be converted, and it is done once because a second handshake would
 * carry a second round-trip's worth of error.
 *
 * A failure leaves `epoch` null and `invoked` silently records nothing, which is
 * the right trade: a missing latency number is a gap in Diagnostics, and a
 * wrong one is a gap in Diagnostics that somebody acts on.
 */
export async function handshake(
  call: (cmd: string) => Promise<unknown> = invoke,
): Promise<void> {
  const before = performance.now();
  try {
    const rustUs = (await call("perf_epoch")) as number;
    const after = performance.now();
    // The IPC round trip is symmetric to a first approximation, so Rust's
    // reading corresponds to the midpoint of the two local ones.
    epoch = { rustUs, perfMs: (before + after) / 2 };
  } catch {
    epoch = null;
  }
}

/**
 * PA-28's timer stop: called when a `flux:visibility` showing arrives, with the
 * `at_us` the event carries.
 *
 * The event's payload used to be a bare `true`; `atUs` is undefined for anything
 * still sending that, and an invoke with no start is not recorded rather than
 * recorded as zero.
 */
export function invoked(atUs: number | undefined, now: number = performance.now()): void {
  if (atUs === undefined || epoch === null) return;
  const startedMsAgo = (epoch.rustUs - atUs) / 1000;
  const elapsed = now - (epoch.perfMs - startedMsAgo);
  // A negative or absurd reading means the epoch handshake and this event are
  // not on the same process — a reload, or a rebuilt window after PA-49's
  // recovery. Dropping it is better than reporting it.
  if (elapsed < 0 || elapsed > 60_000) return;
  lastInvoke = elapsed;
  invokes.push(elapsed);
}

/** PA-31: the live numbers, from the same ring buffers CI asserts against. */
export function report(): PerfReport {
  const k = keystrokes.samples();
  const c = invokes.samples();
  return {
    keystroke_p50: percentile(k, 50),
    keystroke_p95: percentile(k, 95),
    keystroke_p99: percentile(k, 99),
    keystroke_samples: k.length,
    cold_invoke_last: lastInvoke,
    cold_invoke_p50: percentile(c, 50),
    cold_invoke_p99: percentile(c, 99),
    cold_invoke_samples: c.length,
  };
}

/** Test seam. The buffers are session-scoped state, so tests must be able to
 *  start from a known one. */
export function reset(): void {
  keystrokes.clear();
  invokes.clear();
  pendingKeystroke = null;
  frameScheduled = false;
  epoch = null;
  lastInvoke = undefined;
}

/** Test seam for the handshake, so `invoked` can be exercised without IPC. */
export function setEpoch(rustUs: number, perfMs: number): void {
  epoch = { rustUs, perfMs };
}
