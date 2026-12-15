// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { everyMinute, keepIfSameList, pollWhileVisible } from "./widgetPoll";

const setHidden = (hidden: boolean) => {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (hidden ? "hidden" : "visible"),
  });
  document.dispatchEvent(new Event("visibilitychange"));
};

beforeEach(() => {
  vi.useFakeTimers();
  setHidden(false);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("pollWhileVisible", () => {
  it("reads at once and then on every interval", async () => {
    const read = vi.fn(async () => {});
    const stop = pollWhileVisible(read, 1000);
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(read).toHaveBeenCalledTimes(4);
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(read).toHaveBeenCalledTimes(4);
  });

  it("does not start a second reading while one is in flight", async () => {
    // A command waiting on a service that has stopped answering.
    let answer: () => void = () => {};
    const read = vi.fn(() => new Promise<void>((resolve) => (answer = resolve)));
    const stop = pollWhileVisible(read, 1000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(read).toHaveBeenCalledTimes(1);

    answer();
    await vi.advanceTimersByTimeAsync(1000);
    expect(read).toHaveBeenCalledTimes(2);
    stop();
  });

  it("keeps going after a reading that fails", async () => {
    const read = vi.fn(async () => {
      throw new Error("no");
    });
    const stop = pollWhileVisible(read, 1000);
    await vi.advanceTimersByTimeAsync(2000);
    expect(read).toHaveBeenCalledTimes(3);
    stop();
  });

  it("stops while the page is hidden and reads when it comes back", async () => {
    const read = vi.fn(async () => {});
    const stop = pollWhileVisible(read, 1000);
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(1);

    setHidden(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(read).toHaveBeenCalledTimes(1);

    setHidden(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(2);
    stop();
  });
});

describe("everyMinute", () => {
  it("ticks at the top of each minute, not every second", async () => {
    vi.setSystemTime(new Date(2026, 11, 8, 19, 30, 42, 0));
    const tick = vi.fn();
    const stop = everyMinute(tick);

    await vi.advanceTimersByTimeAsync(17_000);
    expect(tick).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_100);
    expect(tick).toHaveBeenCalledTimes(1);
    expect(new Date().getMinutes()).toBe(31);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(tick).toHaveBeenCalledTimes(2);

    stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(tick).toHaveBeenCalledTimes(2);
  });

  it("ticks when the page is shown again, which may be after sleep", () => {
    const tick = vi.fn();
    const stop = everyMinute(tick);
    setHidden(true);
    expect(tick).not.toHaveBeenCalled();
    setHidden(false);
    expect(tick).toHaveBeenCalledTimes(1);
    stop();
  });
});

describe("keepIfSameList", () => {
  it("returns the list it was given when nothing changed", () => {
    const seen = ["a.exe", "b.exe"];
    expect(keepIfSameList(seen, ["a.exe", "b.exe"])).toBe(seen);
    const next = ["a.exe", "c.exe"];
    expect(keepIfSameList(seen, next)).toBe(next);
    expect(keepIfSameList(seen, ["a.exe"])).toEqual(["a.exe"]);
  });
});
