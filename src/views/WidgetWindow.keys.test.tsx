// @vitest-environment jsdom
//
// AX-8: a desktop widget is moved and sized from the keyboard.
//
// Its own file rather than a section of `WidgetWindow.test.tsx`, because the
// two need different backends: that one's window answers `setSize` and
// `onMoved`, and this one's has to answer `outerPosition` and `setPosition`,
// which is where a move actually happens.

import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => ({
  calls: [] as Array<{ cmd: string; args: Record<string, unknown> }>,
  /** Where the window is, in physical pixels — the unit the move is in. */
  at: { x: 100, y: 200 },
  moved: [] as Array<{ x: number; y: number }>,
  /** One refused `setPosition`, for the drain's own error path. */
  refuseOnce: false,
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    tauri.calls.push({ cmd, args });
    if (cmd === "get_config") return CONFIG;
    return null;
  },
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    setSize: async () => {},
    outerPosition: async () => tauri.at,
    setPosition: async (position: { x: number; y: number }) => {
      if (tauri.refuseOnce) {
        tauri.refuseOnce = false;
        throw new Error("the window manager refused the move");
      }
      tauri.at = { x: position.x, y: position.y };
      tauri.moved.push({ ...tauri.at });
    },
    onMoved: async () => () => {},
  }),
  currentMonitor: async () => ({
    size: { width: 1920, height: 1080 },
    position: { x: 0, y: 0 },
    scaleFactor: 1,
  }),
}));

vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

const CONFIG = {
  widget_theme: "slate",
  widget_scale: { clock: 1 },
  widget_pos: {},
  pins: [],
  widget_tools: [],
  workspaces: [],
  weather_place: "",
  weather_connect: false,
  launch_columns: 5,
  launch_vertical: false,
};

window.history.replaceState({}, "", "/?view=widget&card=clock");
const { WidgetWindow } = await import("./WidgetWindow");

async function open({ strict = false } = {}) {
  const { container } = render(
    strict ? (
      <StrictMode>
        <WidgetWindow />
      </StrictMode>
    ) : (
      <WidgetWindow />
    ),
  );
  await waitFor(() => expect(tauri.calls.some((c) => c.cmd === "get_config")).toBe(true));
  const grip = container.querySelector<HTMLElement>('[title="Drag to move"]')!;
  return {
    grip,
    card: container.querySelector<HTMLElement>("[data-widget-theme]")!,
    scale: () =>
      Number(
        /scale\(([\d.]+)\)/.exec(
          container.querySelector<HTMLElement>("[data-widget-theme]")!.style.transform,
        )?.[1],
      ),
  };
}

const saved = (cmd: string) => tauri.calls.filter((c) => c.cmd === cmd).map((c) => c.args);

beforeEach(() => {
  tauri.calls.length = 0;
  tauri.moved.length = 0;
  tauri.at = { x: 100, y: 200 };
  tauri.refuseOnce = false;
  // jsdom has no ResizeObserver, and the card watches itself with one.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe("AX-8: the grip is a control, not a decoration", () => {
  it("takes focus and says what its keys do", async () => {
    const { grip } = await open();
    expect(grip.tagName).toBe("BUTTON");
    grip.focus();
    expect(document.activeElement).toBe(grip);
    expect(grip.getAttribute("aria-label")).toMatch(/Arrow keys move it/);
  });

  it("keeps the drag region, so the pointer gesture is unchanged", async () => {
    const { grip } = await open();
    expect(grip.getAttribute("data-tauri-drag-region")).toBe("deep");
  });
});

describe("AX-8: arrow keys move the widget", () => {
  it("moves one pixel per press, in the direction pressed", async () => {
    const { grip } = await open();
    fireEvent.keyDown(grip, { key: "ArrowRight" });
    await waitFor(() => expect(tauri.moved).toEqual([{ x: 101, y: 200 }]));
    fireEvent.keyDown(grip, { key: "ArrowDown" });
    await waitFor(() => expect(tauri.moved[tauri.moved.length - 1]).toEqual({ x: 101, y: 201 }));
    fireEvent.keyDown(grip, { key: "ArrowLeft" });
    fireEvent.keyDown(grip, { key: "ArrowUp" });
    await waitFor(() => expect(tauri.moved[tauri.moved.length - 1]).toEqual({ x: 100, y: 200 }));
  });

  it("still moves under StrictMode's second mount", async () => {
    // StrictMode runs every effect setup, cleanup, setup. The drain is guarded
    // by a `mounted` ref, and an effect that only cleared that ref on cleanup
    // left it false after the second setup — the card was mounted, the keys
    // were handled, and nothing moved. That is the shape of `npm run dev`.
    const { grip } = await open({ strict: true });
    fireEvent.keyDown(grip, { key: "ArrowRight" });
    await waitFor(() => expect(tauri.moved).toEqual([{ x: 101, y: 200 }]));
  });

  it("moves ten with Shift", async () => {
    const { grip } = await open();
    fireEvent.keyDown(grip, { key: "ArrowRight", shiftKey: true });
    await waitFor(() => expect(tauri.moved).toEqual([{ x: 110, y: 200 }]));
  });

  it("coalesces a held arrow instead of queueing one round trip per press", async () => {
    const { grip } = await open();
    for (let i = 0; i < 30; i += 1) fireEvent.keyDown(grip, { key: "ArrowRight" });
    await vi.advanceTimersByTimeAsync(0);
    // Every press counts, and the card is where thirty of them put it.
    await waitFor(() => expect(tauri.at).toEqual({ x: 130, y: 200 }));
    // A chain of one promise per press left thirty links to walk after the key
    // came up, so the card crawled on for a second after the user stopped. The
    // drain applies whatever has arrived, which is a handful of round trips.
    expect(tauri.moved.length).toBeLessThan(5);
    await vi.advanceTimersByTimeAsync(500);
    expect(saved("set_widget_position")).toEqual([{ card: "clock", x: 130, y: 200 }]);
  });

  it("keeps the presses that arrived while a refused move was in flight", async () => {
    const { grip } = await open();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    tauri.refuseOnce = true;
    // The first press starts a drain and the drain is now waiting on the
    // window; the next two land in the queue behind it. The refusal used to
    // end the whole run, so those two were dropped — during a held arrow that
    // is most of the presses, and the card stopped short of where the keys put
    // it.
    fireEvent.keyDown(grip, { key: "ArrowRight" });
    fireEvent.keyDown(grip, { key: "ArrowRight" });
    fireEvent.keyDown(grip, { key: "ArrowRight" });
    // Two pixels, from where the window really is: the move that failed never
    // happened, so the running total is thrown away with it.
    await waitFor(() => expect(tauri.at).toEqual({ x: 102, y: 200 }));
    expect(errors).toHaveBeenCalled();
    errors.mockRestore();
  });

  it("writes the position once the keys stop, not once per press", async () => {
    const { grip } = await open();
    for (let i = 0; i < 5; i += 1) fireEvent.keyDown(grip, { key: "ArrowRight" });
    await waitFor(() => expect(tauri.at).toEqual({ x: 105, y: 200 }));
    expect(saved("set_widget_position")).toEqual([]);
    await vi.advanceTimersByTimeAsync(500);
    expect(saved("set_widget_position")).toEqual([{ card: "clock", x: 105, y: 200 }]);
  });
});

describe("AX-8: Ctrl and the arrows resize it", () => {
  it("grows and shrinks the card, and saves the size once", async () => {
    const view = await open();
    fireEvent.keyDown(view.grip, { key: "ArrowRight", ctrlKey: true });
    await waitFor(() => expect(view.scale()).toBeCloseTo(1.05));
    fireEvent.keyDown(view.grip, { key: "ArrowLeft", ctrlKey: true });
    fireEvent.keyDown(view.grip, { key: "ArrowLeft", ctrlKey: true });
    await waitFor(() => expect(view.scale()).toBeCloseTo(0.95));
    // Sizing is not moving: the window stays where it is.
    expect(tauri.moved).toEqual([]);
    await vi.advanceTimersByTimeAsync(500);
    expect(saved("set_widget_scale")).toEqual([{ card: "clock", scale: 0.95 }]);
  });

  it("saves the size and the position when the two gestures share a run", async () => {
    const view = await open();
    // The two gestures are on the same keys, and they had one debounce between
    // them: the move cleared the size's pending write, so a card the user had
    // just grown came back its old size.
    fireEvent.keyDown(view.grip, { key: "ArrowRight", ctrlKey: true });
    await waitFor(() => expect(view.scale()).toBeCloseTo(1.05));
    fireEvent.keyDown(view.grip, { key: "ArrowRight" });
    await waitFor(() => expect(tauri.at).toEqual({ x: 101, y: 200 }));
    await vi.advanceTimersByTimeAsync(500);
    expect(saved("set_widget_scale")).toEqual([{ card: "clock", scale: 1.05 }]);
    expect(saved("set_widget_position")).toEqual([{ card: "clock", x: 101, y: 200 }]);
  });

  it("stops at the floor rather than shrinking to nothing", async () => {
    const view = await open();
    for (let i = 0; i < 20; i += 1) {
      fireEvent.keyDown(view.grip, { key: "ArrowDown", ctrlKey: true });
    }
    await waitFor(() => expect(view.scale()).toBeCloseTo(0.8));
  });
});

describe("AX-9: the card body has a keyboard equivalent", () => {
  it("opens and closes the card on Enter from the grip", async () => {
    const view = await open();
    expect(view.card.getAttribute("data-flux-key-equivalent")).toBe("Enter");
    fireEvent.keyDown(view.grip, { key: "Enter" });
    await waitFor(() =>
      expect(view.card.textContent).not.toBe(""),
    );
    // The clock card's open state is the calendar, which is a control the
    // collapsed card does not draw.
    await waitFor(() => expect(document.querySelector('[aria-label="Next month"]')).not.toBeNull());
    fireEvent.keyDown(view.grip, { key: "Enter" });
    await waitFor(() => expect(document.querySelector('[aria-label="Next month"]')).toBeNull());
  });
});
