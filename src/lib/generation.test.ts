import { afterEach, describe, expect, it, vi } from "vitest";

import { announce, current, inFlight, isCurrent, reset } from "./generation";

afterEach(reset);

describe("announce", () => {
  it("publishes the epoch to Rust", () => {
    const call = vi.fn().mockResolvedValue(undefined);
    announce(1, call);
    expect(call).toHaveBeenCalledWith("set_search_generation", { generation: 1 });
    expect(current()).toBe(1);
  });

  /**
   * Two keystrokes racing must not leave Rust believing the older one is live —
   * it would abandon the newer epoch's work as stale and the list would never
   * fill.
   */
  it("never announces an epoch that has been overtaken", () => {
    const call = vi.fn().mockResolvedValue(undefined);
    announce(5, call);
    announce(3, call);
    announce(5, call);
    expect(call).toHaveBeenCalledTimes(1);
    expect(current()).toBe(5);
  });

  it("does not announce the same epoch twice", () => {
    const call = vi.fn().mockResolvedValue(undefined);
    announce(2, call);
    announce(2, call);
    expect(call).toHaveBeenCalledTimes(1);
  });

  /**
   * A lost announcement costs a stale command an early bail, which is a wasted
   * scan rather than a wrong answer. It must not become an unhandled rejection
   * on every keystroke.
   */
  it("swallows a failed announcement", async () => {
    const call = vi.fn().mockRejectedValue(new Error("no backend"));
    expect(() => announce(1, call)).not.toThrow();
    await Promise.resolve();
    expect(current()).toBe(1);
  });
});

describe("isCurrent", () => {
  it("accepts the live epoch and anything ahead of it", () => {
    announce(4, vi.fn().mockResolvedValue(undefined));
    expect(isCurrent(4)).toBe(true);
    expect(isCurrent(5)).toBe(true);
  });

  it("rejects a superseded one", () => {
    announce(4, vi.fn().mockResolvedValue(undefined));
    expect(isCurrent(3)).toBe(false);
    expect(isCurrent(0)).toBe(false);
  });

  it("starts at zero, which is where Rust starts too", () => {
    expect(current()).toBe(0);
    expect(isCurrent(0)).toBe(true);
  });
});

describe("inFlight", () => {
  it("reports the count a debug build exports", async () => {
    expect(await inFlight(async () => 1)).toBe(1);
    expect(await inFlight(async () => 0)).toBe(0);
  });

  /** A release build declines to export it, so a harness pointed at the wrong
   *  binary fails rather than reading a plausible zero. */
  it("reports nothing when the build does not export it", async () => {
    expect(await inFlight(async () => null)).toBeUndefined();
  });

  it("reports nothing rather than throwing when the command is absent", async () => {
    expect(
      await inFlight(async () => {
        throw new Error("unknown command");
      }),
    ).toBeUndefined();
  });
});
