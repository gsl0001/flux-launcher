// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import LiveWindows, { dueForCapture, RECAPTURE_FLOOR_MS } from "./LiveWindows";
import { forgetAll, remember, shotKey } from "../lib/shotCache";
import type { ActiveApp } from "../lib/commands";

const captured = vi.hoisted(() => ({ hwnds: [] as number[] }));
/** Handles `capture_window` should reject for — PA-26's "that window is gone". */
const gone = vi.hoisted(() => ({ hwnds: new Set<number>() }));
const overlay = vi.hoisted(() => ({ visible: true, refreshKey: 0 }));
const onScreen = vi.hoisted(() => ({ hwnds: null as Set<number> | null }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    if (cmd === "capture_window") {
      const hwnd = args.hwnd as number;
      captured.hwnds.push(hwnd);
      if (gone.hwnds.has(hwnd)) throw "that window is gone";
      return `data:image/jpeg;base64,shot-${hwnd}`;
    }
    return null;
  },
}));
vi.mock("../lib/hide", () => ({ default: () => {} }));
vi.mock("../lib/notify", () => ({ useNotify: () => () => {} }));
vi.mock("../lib/RefreshProvider", () => ({
  useVisibility: () => overlay.visible,
  useRefresh: () => overlay.refreshKey,
}));

/** jsdom has no IntersectionObserver. This one reports each observed tile as
 *  on screen or not according to `onScreen.hwnds` — `null` meaning all of
 *  them, which is what a strip that fits on screen looks like. */
class StubObserver {
  constructor(private readonly notify: (entries: unknown[]) => void) {}
  observe(el: Element) {
    const hwnd = Number((el as HTMLElement).dataset.hwnd);
    this.notify([
      { target: el, isIntersecting: onScreen.hwnds === null || onScreen.hwnds.has(hwnd) },
    ]);
  }
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  captured.hwnds.length = 0;
  gone.hwnds.clear();
  overlay.visible = true;
  overlay.refreshKey = 0;
  onScreen.hwnds = null;
  // The cache is a module singleton and outlives a test; one test's pictures
  // must not paint another's tiles.
  forgetAll();
  vi.stubGlobal("IntersectionObserver", StubObserver);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const win = (hwnd: number, over: Partial<ActiveApp> = {}): ActiveApp => ({
  hwnd,
  title: `Window ${hwnd}`,
  exe: `C:\\app${hwnd}.exe`,
  icon: null,
  minimized: false,
  rect: [0, 0, 800, 600],
  monitor: [0, 0, 1920, 1080],
  ...over,
});

describe("which windows a pass photographs", () => {
  /** The shape `dueForCapture` takes: a handle, whether it is minimized, and
   *  the key its picture and its floor are filed under. */
  const tile = (hwnd: number, minimized = false) => ({
    hwnd,
    minimized,
    key: shotKey(win(hwnd)),
  });

  const base = {
    onScreen: new Set([1, 2]),
    askedAt: new Map<string, number>(),
    shotThisShowing: new Set<number>(),
    needsRefresh: new Set<number>(),
    live: false,
    now: 10_000,
  };

  it("never photographs a minimized window", () => {
    const windows = [tile(1), tile(2, true)];
    expect(dueForCapture({ ...base, windows })).toEqual([1]);
    // Not even with live previews on, and not even when it is the front window.
    expect(
      dueForCapture({ ...base, windows, live: true, needsRefresh: new Set([2]) }),
    ).toEqual([1]);
  });

  it("never photographs a tile scrolled out of view", () => {
    const windows = Array.from({ length: 30 }, (_, i) => tile(i));
    const visible = new Set([3, 4, 5, 6, 7, 8]);
    // WS-27's acceptance: 30 windows, 6 tiles on screen, 6 captures.
    expect(dueForCapture({ ...base, windows, onScreen: visible })).toHaveLength(6);
    expect(dueForCapture({ ...base, windows, onScreen: visible, live: true })).toHaveLength(6);
  });

  it("photographs a window it has never seen this showing, in either mode", () => {
    const windows = [tile(1), tile(2)];
    expect(dueForCapture({ ...base, windows })).toEqual([1, 2]);
    expect(dueForCapture({ ...base, windows, live: true })).toEqual([1, 2]);
  });

  it("leaves a window alone until the re-capture floor has passed", () => {
    const windows = [tile(1)];
    const justAsked = new Map([[windows[0].key, base.now - (RECAPTURE_FLOOR_MS - 1)]]);
    // Too soon, whatever the mode and whatever has happened to the window.
    expect(dueForCapture({ ...base, windows, askedAt: justAsked, live: true })).toEqual([]);
    expect(
      dueForCapture({ ...base, windows, askedAt: justAsked, needsRefresh: new Set([1]) }),
    ).toEqual([]);
    // A millisecond past the floor, live previews refresh it.
    const older = new Map([[windows[0].key, base.now - RECAPTURE_FLOOR_MS]]);
    expect(dueForCapture({ ...base, windows, askedAt: older, live: true })).toEqual([1]);
  });

  /** PA-24: the floor is unconditional. A fresh showing makes a tile eligible
   *  again, and the floor still holds it back — otherwise hiding and reopening
   *  the overlay inside two seconds re-flashes a capture border on every
   *  window on screen. */
  it("holds the floor across a showing, not only within one", () => {
    const windows = [tile(1)];
    const justAsked = new Map([[windows[0].key, base.now - 500]]);
    // A new showing: nothing has been shot during it yet.
    expect(
      dueForCapture({ ...base, windows, askedAt: justAsked, shotThisShowing: new Set() }),
    ).toEqual([]);
    // Two seconds later the same new showing does photograph it.
    expect(
      dueForCapture({
        ...base,
        windows,
        askedAt: justAsked,
        shotThisShowing: new Set(),
        now: base.now + RECAPTURE_FLOOR_MS,
      }),
    ).toEqual([1]);
  });

  /** PA-24's default: a still per showing, not a refreshing preview. */
  it("does not re-photograph an already-shot window with live previews off", () => {
    const windows = [tile(1), tile(2)];
    const askedAt = new Map(windows.map((w) => [w.key, base.now - 60_000]));
    const shotThisShowing = new Set([1, 2]);
    expect(dueForCapture({ ...base, windows, askedAt, shotThisShowing })).toEqual([]);
    // Except the one that has come to the front since its shot.
    expect(
      dueForCapture({
        ...base,
        windows,
        askedAt,
        shotThisShowing,
        needsRefresh: new Set([2]),
      }),
    ).toEqual([2]);
    // With the setting on, both refresh.
    expect(dueForCapture({ ...base, windows, askedAt, shotThisShowing, live: true })).toEqual([
      1, 2,
    ]);
  });
});

describe("the active-apps strip", () => {
  it("photographs the tiles on screen once when the overlay is shown", async () => {
    const { container } = render(
      <LiveWindows windows={[win(1), win(2)]} onRefresh={() => {}} />,
    );

    await waitFor(() => expect(captured.hwnds).toHaveLength(2));
    expect([...captured.hwnds].sort()).toEqual([1, 2]);
    // An `alt=""` image is decorative and has no role, so it is counted in the
    // DOM rather than looked up by one.
    await waitFor(() => expect(container.querySelectorAll("img")).toHaveLength(2));
  });

  it("photographs only the tiles scrolled into view", async () => {
    onScreen.hwnds = new Set([2]);
    render(
      <LiveWindows windows={[win(1), win(2), win(3)]} onRefresh={() => {}} />,
    );

    await waitFor(() => expect(captured.hwnds).toEqual([2]));
  });

  it("does not photograph a minimized window, and shows its icon until it has a picture", async () => {
    const { container } = render(
      <LiveWindows windows={[win(1, { minimized: true }), win(2)]} onRefresh={() => {}} />,
    );

    await waitFor(() => expect(captured.hwnds).toEqual([2]));
    // One picture, for the window that was actually photographed.
    await waitFor(() => expect(container.querySelectorAll("img")).toHaveLength(1));
  });

  /** WS-27: a tile paints from `shotCache.recall` before anything is captured,
   *  so the strip is never a row of icons waiting for pictures. */
  it("paints a remembered picture before it has captured anything", () => {
    const target = win(7);
    remember(shotKey(target), "data:image/jpeg;base64,remembered");

    const { container } = render(
      <LiveWindows windows={[target]} onRefresh={() => {}} />,
    );

    // Synchronously, on the first paint, before any capture has resolved.
    expect(container.querySelector("img")?.getAttribute("src")).toBe(
      "data:image/jpeg;base64,remembered",
    );
  });

  /** PA-24: the 1 Hz refresh is no longer the default. */
  it("takes no further pictures while live previews are off", async () => {
    vi.useFakeTimers();
    render(<LiveWindows windows={[win(1), win(2)]} onRefresh={() => {}} />);
    await vi.advanceTimersByTimeAsync(0);
    expect(captured.hwnds).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(captured.hwnds).toHaveLength(2);
  });

  /** And is exactly what the setting turns back on (PA-24, WS-27). */
  it("refreshes the tiles on screen once a second while live previews are on", async () => {
    vi.useFakeTimers();
    render(<LiveWindows windows={[win(1), win(2)]} onRefresh={() => {}} live />);
    await vi.advanceTimersByTimeAsync(0);
    expect(captured.hwnds).toHaveLength(2);

    // The floor keeps the pass at one second from re-asking too early; by three
    // seconds every tile has been asked again, and only the tiles on screen.
    await vi.advanceTimersByTimeAsync(3_000);
    expect(captured.hwnds.length).toBeGreaterThan(2);
    expect(new Set(captured.hwnds)).toEqual(new Set([1, 2]));
  });

  /** PA-24: the floor outlives a showing. Hiding and reopening the overlay
   *  inside two seconds must not flash a capture border on every tile again. */
  it("takes no pictures when the overlay is reopened inside the floor", async () => {
    vi.useFakeTimers();
    const windows = [win(1), win(2)];
    const first = render(<LiveWindows windows={windows} onRefresh={() => {}} />);
    await vi.advanceTimersByTimeAsync(0);
    expect(captured.hwnds).toHaveLength(2);

    // Hidden, then shown again half a second later: a brand new showing, with
    // a fresh set of per-showing state.
    first.unmount();
    captured.hwnds.length = 0;
    await vi.advanceTimersByTimeAsync(500);
    overlay.refreshKey += 1;
    render(<LiveWindows windows={windows} onRefresh={() => {}} />);
    await vi.advanceTimersByTimeAsync(0);
    expect(captured.hwnds).toEqual([]);

    // And past the floor, the showing does photograph them.
    await vi.advanceTimersByTimeAsync(RECAPTURE_FLOOR_MS);
    overlay.refreshKey += 1;
    cleanup();
    render(<LiveWindows windows={windows} onRefresh={() => {}} />);
    await vi.advanceTimersByTimeAsync(0);
    expect([...captured.hwnds].sort()).toEqual([1, 2]);
  });

  it("takes no pictures at all while the overlay is hidden", async () => {
    vi.useFakeTimers();
    overlay.visible = false;
    render(<LiveWindows windows={[win(1), win(2)]} onRefresh={() => {}} live />);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(captured.hwnds).toEqual([]);
  });

  /** PA-26: `capture_window` rejects for exactly one reason — the handle is
   *  not a window at all, which means this list is stale. Nothing consumed
   *  that before. */
  it("re-reads the window list once when a capture reports a gone handle", async () => {
    gone.hwnds.add(2);
    const refreshed = vi.fn();
    render(
      <LiveWindows windows={[win(1), win(2), win(3)]} onRefresh={refreshed} />,
    );

    await waitFor(() => expect(refreshed).toHaveBeenCalled());
    // Once for the pass, not once per dead tile.
    expect(refreshed).toHaveBeenCalledTimes(1);
    // And the windows that are still there were photographed anyway.
    expect([...captured.hwnds].sort()).toEqual([1, 2, 3]);
  });

  it("re-reads the list only once when a whole app closes mid-pass", async () => {
    gone.hwnds.add(1);
    gone.hwnds.add(2);
    const refreshed = vi.fn();
    render(<LiveWindows windows={[win(1), win(2)]} onRefresh={refreshed} />);

    await waitFor(() => expect(refreshed).toHaveBeenCalled());
    expect(refreshed).toHaveBeenCalledTimes(1);
  });

  it("does not re-read the list when every capture succeeds", async () => {
    const refreshed = vi.fn();
    render(<LiveWindows windows={[win(1), win(2)]} onRefresh={refreshed} />);

    await waitFor(() => expect(captured.hwnds).toHaveLength(2));
    expect(refreshed).not.toHaveBeenCalled();
  });

  it("says so when nothing is open", () => {
    render(<LiveWindows windows={[]} onRefresh={() => {}} />);
    expect(screen.getByText("Nothing is open.")).toBeTruthy();
  });
});
