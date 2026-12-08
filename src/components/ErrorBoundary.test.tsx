// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const hide = vi.fn(() => Promise.resolve());
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ hide }),
}));

const listeners = new Map<string, () => void>();
vi.mock("@tauri-apps/api/event", () => ({
  listen: (name: string, fn: () => void) => {
    listeners.set(name, fn);
    return Promise.resolve(() => listeners.delete(name));
  },
}));

const clearPriorWindow = vi.fn(() => Promise.resolve());
vi.mock("../lib/commands", () => ({
  clearPriorWindow: () => clearPriorWindow(),
}));

import ErrorBoundary, { claimReload } from "./ErrorBoundary";

function Broken(): never {
  throw new Error("boom");
}

const memoryStorage = () => {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  };
};

/** Spends the automatic reloads, so the next failure shows the fallback. */
const exhaustReloads = () => {
  while (claimReload(Date.now(), window.sessionStorage)) {
    // Until refused.
  }
};

describe("ErrorBoundary", () => {
  const reload = vi.fn();

  beforeEach(() => {
    hide.mockClear();
    clearPriorWindow.mockClear();
    reload.mockClear();
    listeners.clear();
    window.sessionStorage.clear();
    vi.spyOn(console, "error").mockImplementation(() => {});
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...window.location, reload },
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("draws its children when nothing fails", () => {
    render(
      <ErrorBoundary kind="launcher">
        <p>fine</p>
      </ErrorBoundary>,
    );
    expect(screen.getByText("fine")).toBeTruthy();
    expect(hide).not.toHaveBeenCalled();
  });

  it("hides the launcher, clears the paste target, and reloads once the hide lands", async () => {
    let landed: () => void = () => {};
    hide.mockImplementationOnce(() => new Promise<void>((resolve) => (landed = resolve)));
    render(
      <ErrorBoundary kind="launcher">
        <Broken />
      </ErrorBoundary>,
    );
    expect(hide).toHaveBeenCalledTimes(1);
    expect(clearPriorWindow).toHaveBeenCalledTimes(1);
    // Nothing is drawn while the reload is on its way.
    expect(screen.queryByRole("alert")).toBeNull();

    // Still waiting on the hide, well past a microtask.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(reload).not.toHaveBeenCalled();

    landed();
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });

  it("reloads anyway when the hide never answers", async () => {
    vi.useFakeTimers();
    try {
      hide.mockImplementationOnce(() => new Promise<void>(() => {}));
      render(
        <ErrorBoundary kind="launcher">
          <Broken />
        </ErrorBoundary>,
      );
      await vi.advanceTimersByTimeAsync(399);
      expect(reload).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2);
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("hides the launcher on a click outside the card, and not on one inside", () => {
    exhaustReloads();
    render(
      <ErrorBoundary kind="launcher">
        <Broken />
      </ErrorBoundary>,
    );
    hide.mockClear();
    screen.getByText(/could not draw the launcher/).click();
    expect(hide).not.toHaveBeenCalled();
    screen.getByRole("alert").click();
    expect(hide).toHaveBeenCalledTimes(1);
  });

  it("reloads a failed widget without hiding its window", async () => {
    render(
      <ErrorBoundary kind="widget">
        <Broken />
      </ErrorBoundary>,
    );
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(hide).not.toHaveBeenCalled();
  });

  it("shows the way out once the automatic reloads are spent", async () => {
    exhaustReloads();
    render(
      <ErrorBoundary kind="launcher">
        <Broken />
      </ErrorBoundary>,
    );
    expect(screen.getByRole("alert")).toBeTruthy();

    hide.mockClear();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(hide).toHaveBeenCalledTimes(1);

    // Alt+F4, which Rust turns into a request to hide.
    await waitFor(() => expect(listeners.has("flux:dismiss")).toBe(true));
    listeners.get("flux:dismiss")?.();
    expect(hide).toHaveBeenCalledTimes(2);

    expect(reload).not.toHaveBeenCalled();
    screen.getByText("Reload").click();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("leaves a failed widget's window alone and offers a reload", () => {
    exhaustReloads();
    render(
      <ErrorBoundary kind="widget">
        <Broken />
      </ErrorBoundary>,
    );
    expect(screen.queryByText("Close")).toBeNull();
    expect(screen.getByText("Reload")).toBeTruthy();

    // A widget's window is never hidden: not by Esc, a click, or a dismiss.
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    screen.getByRole("alert").click();
    expect(listeners.has("flux:dismiss")).toBe(false);
    expect(hide).not.toHaveBeenCalled();
  });
});

describe("claimReload", () => {
  const minute = 60_000;

  it("grants two reloads in ten minutes, however far apart, then refuses", () => {
    const storage = memoryStorage();
    expect(claimReload(0, storage)).toBe(true);
    expect(claimReload(3 * minute, storage)).toBe(true);
    expect(claimReload(6 * minute, storage)).toBe(false);
  });

  it("forgets reloads older than the window", () => {
    const storage = memoryStorage();
    expect(claimReload(0, storage)).toBe(true);
    expect(claimReload(3 * minute, storage)).toBe(true);
    expect(claimReload(11 * minute, storage)).toBe(true);
    expect(claimReload(12 * minute, storage)).toBe(false);
  });

  it("treats unreadable history as none", () => {
    const storage = memoryStorage();
    storage.setItem("flux:error-reloads", "not json");
    expect(claimReload(0, storage)).toBe(true);
  });
});
