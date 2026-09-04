// @vitest-environment jsdom
//
// PA-55's point 3, from the frontend side: the overlay going down drops every
// asset-protocol grant Quick Look issued, because a hidden overlay is the
// moment none of them can still be on screen.

import { afterEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn(async () => null));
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
  it("clears the preview grant ledger (PA-55)", async () => {
    const { hide, VISIBILITY_EVENT } = await import("./hide");
    const seen: boolean[] = [];
    const listener = (e: Event) => seen.push((e as CustomEvent<boolean>).detail);
    window.addEventListener(VISIBILITY_EVENT, listener);
    try {
      hide();
      // Announced hidden, and the grant ledger cleared in the same breath.
      expect(seen).toEqual([false]);
      expect(invoke).toHaveBeenCalledWith("clear_preview_grants");
      await Promise.resolve();
      expect(hideWindow).toHaveBeenCalled();
    } finally {
      window.removeEventListener(VISIBILITY_EVENT, listener);
    }
  });
});
