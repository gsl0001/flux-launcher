// @vitest-environment jsdom
//
// WS-26: only the selected row's window is captured, and only when the
// selection has actually stopped moving. The acceptance is literal — "holding
// Down through 20 window results issues zero captures; resting on one issues
// exactly one" — so that is what these assert.

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import useRowCapture, {
  captureAllowed,
  CAPTURE_EVERY_MS,
  DWELL_MS,
  type CaptureTarget,
} from "./useRowCapture";
import { forgetAll, remember, shotKey } from "./shotCache";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));

const captured: number[] = [];
const capture = async (hwnd: number) => {
  captured.push(hwnd);
  return `data:image/jpeg;base64,shot-${hwnd}`;
};

const target = (hwnd: number, over: Partial<CaptureTarget> = {}): CaptureTarget => ({
  hwnd,
  identity_key: `c:\\app${hwnd}.exe|Class`,
  minimized: false,
  ...over,
});

function Row({ selected }: { selected: CaptureTarget | null }) {
  const shot = useRowCapture(selected, capture);
  return <span data-testid="shot">{shot ?? ""}</span>;
}

beforeEach(() => {
  captured.length = 0;
  forgetAll();
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const tick = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));

describe("the capture dwell (WS-26)", () => {
  it("captures nothing while the selection is still moving", async () => {
    const view = render(<Row selected={target(1)} />);
    // Twenty rows, each held for less than the dwell — which is what holding
    // the Down key actually looks like.
    for (let hwnd = 2; hwnd <= 21; hwnd += 1) {
      await tick(DWELL_MS - 20);
      view.rerender(<Row selected={target(hwnd)} />);
    }
    expect(captured).toEqual([]);
  });

  it("captures exactly one window once the selection settles", async () => {
    render(<Row selected={target(7)} />);
    await tick(DWELL_MS + 1);
    expect(captured).toEqual([7]);

    // Resting longer does not photograph it again: one dwell, one capture.
    await tick(5_000);
    expect(captured).toEqual([7]);
  });

  it("paints the captured shot", async () => {
    const view = render(<Row selected={target(7)} />);
    await tick(DWELL_MS + 1);
    expect(view.getByTestId("shot").textContent).toBe("data:image/jpeg;base64,shot-7");
  });

  /** The 400 ms floor, independent of the dwell: two rows each settled on for
   *  just over the dwell must not both be photographed. */
  it("holds a 400 ms floor between two captures", async () => {
    const view = render(<Row selected={target(1)} />);
    await tick(DWELL_MS + 1);
    view.rerender(<Row selected={target(2)} />);
    await tick(DWELL_MS + 1);
    expect(captured).toEqual([1]);

    // And it is a floor, not a refusal: a selection still being rested on when
    // the floor lifts is photographed then.
    await tick(CAPTURE_EVERY_MS);
    expect(captured).toEqual([1, 2]);
  });

  it("captures nothing for a row that is not a window", async () => {
    render(<Row selected={null} />);
    await tick(5_000);
    expect(captured).toEqual([]);
  });

  /** WS-28: a minimized window has nothing on screen to copy, so its last
   *  remembered picture is the final answer. */
  it("never captures a minimized window, and paints what it remembers", async () => {
    const minimized = target(9, { minimized: true });
    remember(shotKey({ hwnd: 9, identity_key: minimized.identity_key }), "data:remembered");
    const view = render(<Row selected={minimized} />);
    await tick(5_000);
    expect(captured).toEqual([]);
    expect(view.getByTestId("shot").textContent).toBe("data:remembered");
  });

  it("states the floor as arithmetic, not as a timer", () => {
    expect(captureAllowed(0, null)).toBe(true);
    expect(captureAllowed(CAPTURE_EVERY_MS - 1, 0)).toBe(false);
    expect(captureAllowed(CAPTURE_EVERY_MS, 0)).toBe(true);
  });
});
