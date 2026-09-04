// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import useShotSweep from "./useShotSweep";
import { asked, forgetAll, remember, shotKey } from "./shotCache";
import { windowFixture } from "./__fixtures__/window";
import type { WindowInfo } from "./commands";

const calls = vi.hoisted(() => ({ captured: [] as number[] }));
const overlay = vi.hoisted(() => ({ visible: false }));
const desktop = vi.hoisted(() => ({
  windows: [] as WindowInfo[],
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    if (cmd === "list_windows") return desktop.windows;
    if (cmd === "capture_window") {
      calls.captured.push(args.hwnd as number);
      return `data:image/jpeg;base64,shot-${args.hwnd}`;
    }
    return null;
  },
}));
vi.mock("./RefreshProvider", () => ({ useVisibility: () => overlay.visible }));

function Sweeper() {
  useShotSweep();
  return null;
}

const win = (hwnd: number, over: Partial<WindowInfo> = {}) =>
  windowFixture({
    hwnd,
    title: `Window ${hwnd}`,
    exe: `C:\\app${hwnd}.exe`,
    ...over,
  });

beforeEach(() => {
  calls.captured.length = 0;
  overlay.visible = false;
  desktop.windows = [];
  forgetAll();
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** The first sweep lands five seconds after a hide; this gets past it. */
const sweepOnce = () => vi.advanceTimersByTimeAsync(6_000);

describe("the background shot sweep", () => {
  it("photographs a window it has no picture of", async () => {
    desktop.windows = [win(1), win(2)];
    render(<Sweeper />);

    await sweepOnce();
    expect(calls.captured).toEqual([1, 2]);
  });

  /** Every capture flashes a yellow border on the window it photographs
   *  (PA-24), so a sweep that re-photographed the desktop every minute would
   *  paint that border across windows the user is working in while Flux is not
   *  even on screen. */
  it("leaves a window it already remembers alone", async () => {
    const known = win(1);
    remember(shotKey(known as never), "data:image/jpeg;base64,known");
    desktop.windows = [known, win(2)];
    render(<Sweeper />);

    await sweepOnce();
    expect(calls.captured).toEqual([2]);

    // And the next sweep finds nothing left to do at all.
    calls.captured.length = 0;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls.captured).toEqual([]);
  });

  /** The floor is the product's, not the strip's (PA-24): a user who reopens
   *  the overlay a moment after a sweep must not have every window on screen
   *  photographed all over again. */
  it("starts the two-second floor for the windows it photographs", async () => {
    const target = win(1);
    desktop.windows = [target];
    render(<Sweeper />);

    await sweepOnce();
    expect(calls.captured).toEqual([1]);
    // Stamped when the sweep ran, which `sweepOnce` has already advanced past.
    const stamp = asked().get(shotKey(target as never));
    expect(stamp).toBeTypeOf("number");
    expect(stamp).toBeLessThanOrEqual(Date.now());
  });

  it("never photographs a minimized window", async () => {
    desktop.windows = [win(1, { minimized: true }), win(2)];
    render(<Sweeper />);

    await sweepOnce();
    expect(calls.captured).toEqual([2]);
  });

  it("does not sweep while the overlay is up", async () => {
    overlay.visible = true;
    desktop.windows = [win(1)];
    render(<Sweeper />);

    await sweepOnce();
    expect(calls.captured).toEqual([]);
  });
});
