// @vitest-environment jsdom
//
// PA-55 from the frontend side: the overlay going down does *not* touch Quick
// Look's asset-protocol grants. They are not withdrawable, so the ledger that
// deduplicates them is per-process and is never emptied — a hide that emptied
// it would only make the next preview of the same file re-`allow_file` a path
// that is already allowed.

import { afterEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn(async (_command: string, ..._rest: unknown[]) => null));
const hideWindow = vi.hoisted(() => vi.fn(async () => {}));

vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ hide: hideWindow }),
}));

afterEach(() => {
  invoke.mockClear();
  hideWindow.mockClear();
});

describe("dismissing the overlay", () => {
  it("announces itself without touching the preview grants (PA-55)", async () => {
    const { hide, VISIBILITY_EVENT } = await import("./hide");
    const seen: boolean[] = [];
    const listener = (e: Event) => seen.push((e as CustomEvent<boolean>).detail);
    window.addEventListener(VISIBILITY_EVENT, listener);
    try {
      hide();
      // Announced hidden, and the paste target dropped — and nothing said to
      // the grant ledger, which no longer has a command to say it to.
      expect(seen).toEqual([false]);
      expect(invoke.mock.calls.map(([command]) => command)).not.toContain("clear_preview_grants");
      await Promise.resolve();
      expect(hideWindow).toHaveBeenCalled();
    } finally {
      window.removeEventListener(VISIBILITY_EVENT, listener);
    }
  });
});

/**
 * FR-2 step 1's wait. It used to resolve on *any* settle event and had no
 * ceiling at all: a second hide anywhere in the app released a paste whose own
 * window was still on screen, and a hide whose promise never settled left the
 * paste waiting forever.
 */
describe("waiting for the hide to land", () => {
  /** Watches a promise without awaiting it — a test that awaits one that never
   *  resolves is a test that hangs. */
  const watch = (promise: Promise<void>) => {
    const seen = { resolved: false, times: 0 };
    void promise.then(() => {
      seen.resolved = true;
      seen.times += 1;
    });
    return seen;
  };

  /** Lets every queued microtask run. Timer-free, so it works under fake
   *  timers too. */
  const microtasks = async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  };

  const settle = (detail: number) =>
    window.dispatchEvent(new CustomEvent("flux:hide-settled", { detail }));

  it("resolves once, on its own hide, and lets go of the window", async () => {
    const { hideAndSettle } = await import("./hide");
    const added = vi.spyOn(window, "addEventListener");
    const removed = vi.spyOn(window, "removeEventListener");
    try {
      const seen = watch(hideAndSettle());
      const listener = added.mock.calls.find(([name]) => name === "flux:hide-settled")?.[1];
      expect(listener).toBeTruthy();

      // Somebody else's hide: this one is still waiting for its own.
      settle(-1);
      expect(seen.resolved).toBe(false);

      // Its own, which `hide()` dispatches once the window is down.
      await microtasks();
      expect(seen.resolved).toBe(true);
      expect(
        removed.mock.calls.some(([name, fn]) => name === "flux:hide-settled" && fn === listener),
      ).toBe(true);

      // A repeat afterwards is nobody's business: the listener is gone and a
      // promise resolves once.
      settle(-1);
      await microtasks();
      expect(seen.times).toBe(1);
    } finally {
      added.mockRestore();
      removed.mockRestore();
    }
  });

  /** A hide that fails still settles: the refusal the user reads comes from
   *  the focus chain, not from a paste that quietly never happened. */
  it("resolves when the hide itself rejects", async () => {
    const { hideAndSettle } = await import("./hide");
    hideWindow.mockRejectedValueOnce(new Error("the window is gone"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const seen = watch(hideAndSettle());
      await microtasks();
      expect(seen.resolved).toBe(true);
    } finally {
      error.mockRestore();
    }
  });

  /** The ceiling. `return_to_prior` verifies the foreground window itself, so
   *  resolving on the timeout permits the paste rather than forcing one. */
  it("resolves on the timeout when nothing ever settles", async () => {
    vi.useFakeTimers();
    try {
      const { hideAndSettle } = await import("./hide");
      hideWindow.mockImplementationOnce(() => new Promise<void>(() => {}));
      const seen = watch(hideAndSettle());
      await vi.advanceTimersByTimeAsync(599);
      expect(seen.resolved).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(seen.resolved).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
