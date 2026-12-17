import { describe, expect, it } from "vitest";
import { JankMeter, WINDOW_MS } from "./themeWatchdog";

const busyWindow = (m: JankMeter, n: number) => {
  let tripped = false;
  for (let i = 0; i < 6; i++) tripped = m.add(n * WINDOW_MS + i * 1_500, 1_000) || tripped;
  return tripped;
};

describe("JankMeter", () => {
  it("never trips on sparse long tasks", () => {
    const m = new JankMeter();
    for (let i = 0; i < 100; i++) expect(m.add(i * 1_000, 80)).toBe(false);
  });

  it("does not trip on one busy window followed by a quiet one", () => {
    const m = new JankMeter();
    expect(busyWindow(m, 0)).toBe(false);
    expect(m.add(WINDOW_MS + 100, 50)).toBe(false);
    expect(m.add(2 * WINDOW_MS + 100, 50)).toBe(false);
  });

  it("trips on two consecutive busy windows", () => {
    const m = new JankMeter();
    expect(busyWindow(m, 0)).toBe(false);
    expect(busyWindow(m, 1)).toBe(true);
  });

  it("resets after a gap of more than one window", () => {
    const m = new JankMeter();
    busyWindow(m, 0);
    expect(busyWindow(m, 2)).toBe(false);
    expect(busyWindow(m, 3)).toBe(true);
  });
});
