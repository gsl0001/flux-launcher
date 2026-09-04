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
