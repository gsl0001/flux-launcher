import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CAPACITY,
  Ring,
  STALE_KEYSTROKE_MS,
  changesValue,
  handshake,
  hidden,
  invoked,
  keystroke,
  painted,
  percentile,
  report,
  reset,
  setEpoch,
} from "./perf";

afterEach(() => {
  reset();
  vi.useRealTimers();
});

/** A `requestAnimationFrame` stand-in that fires when told to. */
function frames() {
  const queue: Array<() => void> = [];
  return {
    schedule: (cb: () => void) => void queue.push(cb),
    flush: () => {
      const due = queue.splice(0);
      for (const cb of due) cb();
    },
    get pending() {
      return queue.length;
    },
  };
}

describe("Ring", () => {
  it("keeps samples oldest first until it is full", () => {
    const ring = new Ring(4);
    ring.push(1);
    ring.push(2);
    expect(ring.size).toBe(2);
    expect(ring.samples()).toEqual([1, 2]);
  });

  it("drops the oldest once it wraps, and never grows", () => {
    const ring = new Ring(3);
    for (const v of [1, 2, 3, 4, 5]) ring.push(v);
    expect(ring.size).toBe(3);
    expect(ring.samples()).toEqual([3, 4, 5]);
  });

  it("defaults to the 500 entries PA-27 specifies", () => {
    expect(new Ring().capacity).toBe(CAPACITY);
    expect(CAPACITY).toBe(500);
  });

  it("hands out a copy, so a caller cannot sort the ring", () => {
    const ring = new Ring(3);
    ring.push(3);
    ring.push(1);
    ring.samples().sort();
    expect(ring.samples()).toEqual([3, 1]);
  });
});

describe("percentile", () => {
  it("is a real sample, not an interpolation between two", () => {
    // The budget is a promise about keystrokes, so the number reported has to
    // be one a keystroke actually took.
    const values = [1, 2, 3, 4, 100];
    expect(percentile(values, 50)).toBe(3);
    expect(percentile(values, 99)).toBe(100);
    expect(values.every((v) => v !== 3.5)).toBe(true);
  });

  it("nearest-rank at the edges", () => {
    const values = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(values, 0)).toBe(1);
    expect(percentile(values, 1)).toBe(1);
    expect(percentile(values, 50)).toBe(50);
    expect(percentile(values, 95)).toBe(95);
    expect(percentile(values, 100)).toBe(100);
  });

  it("does not care what order it is given", () => {
    expect(percentile([9, 1, 5, 3, 7], 50)).toBe(5);
  });

  it("reports nothing rather than zero for an empty sample", () => {
    // Zero would read as "we are fast"; the truth is "we have not measured".
    expect(percentile([], 50)).toBeUndefined();
  });

  it("handles a single sample", () => {
    expect(percentile([42], 50)).toBe(42);
    expect(percentile([42], 99)).toBe(42);
  });
});

describe("the keystroke timer", () => {
  it("records the delta from the keystroke to the frame after the commit", () => {
    const now = vi.spyOn(performance, "now");
    const raf = frames();

    now.mockReturnValue(1000);
    keystroke();
    painted(raf.schedule);
    now.mockReturnValue(1012);
    raf.flush();

    expect(report().keystroke_samples).toBe(1);
    expect(report().keystroke_p50).toBe(12);
  });

  /**
   * PA-27 starts the timer in `keydown`, which fires for navigation keys too.
   * Arming on those would leave a pending sample that the next real keystroke's
   * paint closes — reporting however long the user held ↓ as a search latency.
   */
  it("arms for keys that change the value and not for the rest", () => {
    for (const key of ["a", "Z", "1", " ", "é", "字", "Backspace", "Delete"]) {
      expect(changesValue({ key })).toBe(true);
    }
    for (const key of [
      "ArrowDown",
      "ArrowUp",
      "ArrowLeft",
      "ArrowRight",
      "Tab",
      "Escape",
      "Enter",
      "Home",
      "End",
      "PageDown",
      "PageUp",
      "Shift",
      "Control",
      "Alt",
      "Meta",
      "F5",
      "CapsLock",
    ]) {
      expect(changesValue({ key })).toBe(false);
    }
  });

  it("arms for the shortcuts that rewrite the field and not the ones that read it", () => {
    for (const key of ["v", "x", "z", "y", "V", "Z"]) {
      expect(changesValue({ key, ctrlKey: true })).toBe(true);
      expect(changesValue({ key, metaKey: true })).toBe(true);
    }
    // Select-all and copy leave the value exactly as it was.
    for (const key of ["a", "c", "f"]) {
      expect(changesValue({ key, ctrlKey: true })).toBe(false);
    }
  });

  it("leaves no sample when the key was navigation", () => {
    const now = vi.spyOn(performance, "now");
    const raf = frames();

    now.mockReturnValue(1000);
    keystroke({ key: "ArrowDown" });
    painted(raf.schedule);
    now.mockReturnValue(1500);
    raf.flush();

    expect(report().keystroke_samples).toBe(0);
  });

  /**
   * The failure this guards: a held ArrowDown arming the timer, then a real
   * keystroke painting, and the gap between them being reported as latency.
   */
  it("measures only from the keystroke that could change the value", () => {
    const now = vi.spyOn(performance, "now");
    const raf = frames();

    now.mockReturnValue(1000);
    keystroke({ key: "ArrowDown" });
    now.mockReturnValue(9000); // the user held the arrow key for eight seconds
    keystroke({ key: "a" });
    painted(raf.schedule);
    now.mockReturnValue(9007);
    raf.flush();

    expect(report().keystroke_samples).toBe(1);
    expect(report().keystroke_p50).toBe(7);
  });

  it("arms unconditionally when no event is passed", () => {
    const now = vi.spyOn(performance, "now");
    const raf = frames();

    now.mockReturnValue(0);
    keystroke();
    painted(raf.schedule);
    now.mockReturnValue(3);
    raf.flush();

    expect(report().keystroke_p50).toBe(3);
  });

  it("records nothing for a paint with no keystroke behind it", () => {
    const raf = frames();
    painted(raf.schedule);
    raf.flush();
    expect(report().keystroke_samples).toBe(0);
    expect(report().keystroke_p50).toBeUndefined();
  });

  it("schedules one frame for a burst of commits, not one each", () => {
    const raf = frames();
    keystroke();
    painted(raf.schedule);
    painted(raf.schedule);
    painted(raf.schedule);
    expect(raf.pending).toBe(1);
  });

  /**
   * A keystroke arriving before the previous one painted supersedes it: the
   * earlier results were never drawn, so counting them would make the p99 a
   * measure of the typing rate rather than of latency.
   */
  it("measures the latest keystroke when they overlap", () => {
    const now = vi.spyOn(performance, "now");
    const raf = frames();

    now.mockReturnValue(1000);
    keystroke();
    now.mockReturnValue(1020);
    keystroke();
    painted(raf.schedule);
    now.mockReturnValue(1025);
    raf.flush();

    expect(report().keystroke_samples).toBe(1);
    expect(report().keystroke_p50).toBe(5);
  });

  /**
   * The gap between scheduling the frame and the frame running is a whole
   * frame long, and a keystroke can land in it. Reading `pendingKeystroke`
   * inside the callback let that keystroke steal this frame: it was closed
   * against a paint that predates it — a spuriously short sample — and its own
   * paint then found nothing pending and was never measured.
   */
  it("measures the keystroke it was scheduled for, not one that arrived in the gap", () => {
    const now = vi.spyOn(performance, "now");
    const raf = frames();

    now.mockReturnValue(1000);
    keystroke();
    painted(raf.schedule);

    // The user types again before the browser gets to the frame.
    now.mockReturnValue(1010);
    keystroke();
    now.mockReturnValue(1015);
    raf.flush();

    // 15 ms for the first keystroke, not 5 ms for the one that had not painted.
    expect(report().keystroke_samples).toBe(1);
    expect(report().keystroke_p50).toBe(15);

    // And the second keystroke is still armed, so its own paint is measured.
    painted(raf.schedule);
    now.mockReturnValue(1030);
    raf.flush();
    expect(report().keystroke_samples).toBe(2);
    expect(report().keystroke_p99).toBe(20);
  });

  it("drops a sample that took longer than a keystroke can plausibly take", () => {
    const now = vi.spyOn(performance, "now");
    const raf = frames();

    now.mockReturnValue(0);
    keystroke();
    painted(raf.schedule);
    now.mockReturnValue(STALE_KEYSTROKE_MS + 1);
    raf.flush();

    expect(report().keystroke_samples).toBe(0);
  });

  it("keeps a sample exactly at the staleness floor", () => {
    const now = vi.spyOn(performance, "now");
    const raf = frames();

    now.mockReturnValue(0);
    keystroke();
    painted(raf.schedule);
    now.mockReturnValue(STALE_KEYSTROKE_MS);
    raf.flush();

    expect(report().keystroke_samples).toBe(1);
  });

  /**
   * A keystroke typed just before the overlay is dismissed never paints. Left
   * armed, the next showing's first paint would close it and report however
   * long the user was away as a keystroke latency.
   */
  it("forgets an un-painted keystroke when the overlay hides", () => {
    const now = vi.spyOn(performance, "now");
    const raf = frames();

    now.mockReturnValue(1000);
    keystroke();
    hidden();

    now.mockReturnValue(90_000);
    painted(raf.schedule);
    raf.flush();

    expect(report().keystroke_samples).toBe(0);
  });

  /**
   * `requestAnimationFrame` does not fire in a hidden window. Without a
   * release, the one-frame-at-a-time flag would stay set for the rest of the
   * session and nothing would ever be measured again.
   */
  it("releases the frame flag when the frame never comes", () => {
    vi.useFakeTimers();
    const now = vi.spyOn(performance, "now");
    const dropped = frames();
    const raf = frames();

    now.mockReturnValue(0);
    keystroke();
    painted(dropped.schedule);
    expect(dropped.pending).toBe(1);

    // The window went away; the frame is never delivered.
    vi.advanceTimersByTime(STALE_KEYSTROKE_MS);

    now.mockReturnValue(10_000);
    keystroke();
    painted(raf.schedule);
    expect(raf.pending).toBe(1);
    now.mockReturnValue(10_007);
    raf.flush();

    expect(report().keystroke_samples).toBe(1);
    expect(report().keystroke_p50).toBe(7);
  });

  it("is armed again after a paint", () => {
    const now = vi.spyOn(performance, "now");
    const raf = frames();

    now.mockReturnValue(0);
    keystroke();
    painted(raf.schedule);
    now.mockReturnValue(10);
    raf.flush();

    now.mockReturnValue(100);
    keystroke();
    painted(raf.schedule);
    now.mockReturnValue(105);
    raf.flush();

    expect(report().keystroke_samples).toBe(2);
    expect(report().keystroke_p50).toBe(5);
    expect(report().keystroke_p99).toBe(10);
  });
});

describe("the cold-invoke timer", () => {
  it("converts Rust's clock to the webview's through the handshake", async () => {
    const now = vi.spyOn(performance, "now");
    // Rust reads 5,000,000 µs at the moment the webview reads 2000 ms.
    now.mockReturnValueOnce(1990).mockReturnValueOnce(2010);
    await handshake(async () => 5_000_000);

    // The hotkey fired 30 ms before that shared instant, i.e. at 4,970,000 µs,
    // and this showing lands at 2050 ms — so the invoke took 80 ms.
    now.mockReturnValue(2050);
    invoked(4_970_000);

    expect(report().cold_invoke_last).toBeCloseTo(80, 6);
    expect(report().cold_invoke_samples).toBe(1);
  });

  it("records nothing when the payload is the old bare boolean", () => {
    setEpoch(1_000_000, 1000);
    invoked(undefined);
    expect(report().cold_invoke_samples).toBe(0);
  });

  it("records nothing before the handshake has landed", () => {
    invoked(500_000, 1000);
    expect(report().cold_invoke_samples).toBe(0);
  });

  it("drops a reading from a different process rather than reporting it", () => {
    // A rebuilt window (PA-49) restarts `performance.now()` while Rust's clock
    // carries on, which shows up as a negative or absurd elapsed time.
    setEpoch(5_000_000, 5000);
    invoked(4_000_000, 10); // a second before an epoch 10 ms old: negative
    expect(report().cold_invoke_samples).toBe(0);

    // A stamp from 200 s of Rust uptime against a webview clock that restarted.
    setEpoch(200_000_000, 5000);
    invoked(0, 5000);
    expect(report().cold_invoke_samples).toBe(0);
  });

  it("leaves the epoch unset when the handshake fails", async () => {
    await handshake(async () => {
      throw new Error("no backend");
    });
    invoked(0, 1);
    expect(report().cold_invoke_samples).toBe(0);
  });
});

describe("report", () => {
  it("starts empty rather than zeroed", () => {
    expect(report()).toEqual({
      keystroke_p50: undefined,
      keystroke_p95: undefined,
      keystroke_p99: undefined,
      keystroke_samples: 0,
      cold_invoke_last: undefined,
      cold_invoke_p50: undefined,
      cold_invoke_p99: undefined,
      cold_invoke_samples: 0,
    });
  });

  it("never reports more samples than the ring holds", () => {
    const now = vi.spyOn(performance, "now");
    for (let i = 0; i < CAPACITY + 50; i += 1) {
      now.mockReturnValue(i * 10);
      keystroke();
      let frame: (() => void) | undefined;
      painted((cb) => {
        frame = cb;
      });
      now.mockReturnValue(i * 10 + 1);
      frame?.();
    }
    expect(report().keystroke_samples).toBe(CAPACITY);
  });
});
