// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * CL-21's acceptance, frontend half: "the tools-grid test asserts clicking
 * Clipboard changes view rather than invoking a Tauri command."
 *
 * The backend half — `resolve("clipboard")` and `resolve("windows_clipboard")`
 * both yielding `WinChord(VK_V)` — is `actions.rs`'s own test. This is the one
 * that was missing, and it is the half that can regress silently: a tile whose
 * `action` was filled back in would go on looking exactly the same and would
 * quietly start sending Win+V to Windows' own 25-item history again.
 */

const invoked: Array<{ cmd: string; args: unknown }> = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: unknown) => {
    invoked.push({ cmd, args });
    return null;
  },
}));

const hidden = vi.fn();
vi.mock("../lib/hide", () => ({
  default: () => hidden(),
  hideAndSettle: async () => hidden(),
  HIDE_SETTLED_EVENT: "flux:hide-settled",
  VISIBILITY_EVENT: "flux:visibility",
}));

import ToolsGrid from "./ToolsGrid";

const grid = () => {
  const onOpenSettings = vi.fn();
  const onOpenClipboard = vi.fn();
  render(<ToolsGrid onOpenSettings={onOpenSettings} onOpenClipboard={onOpenClipboard} />);
  return { onOpenSettings, onOpenClipboard };
};

afterEach(cleanup);

describe("the Clipboard tile (CL-21)", () => {
  it("swaps the view and invokes nothing", async () => {
    invoked.length = 0;
    hidden.mockClear();
    const { onOpenClipboard, onOpenSettings } = grid();

    await userEvent.click(screen.getByRole("button", { name: "Open Flux clipboard history" }));

    expect(onOpenClipboard).toHaveBeenCalledTimes(1);
    // Not Settings, which is the other tile that swaps a view.
    expect(onOpenSettings).not.toHaveBeenCalled();
    // No `run_action`, and no Win+V: this is the whole point of the retarget.
    expect(invoked).toEqual([]);
    // And the overlay stays: a view swap takes no foreground, so there is
    // nothing to get out of the way of.
    expect(hidden).not.toHaveBeenCalled();
  });

  it("still launches the tiles that launch something, and then gets out of the way", async () => {
    invoked.length = 0;
    hidden.mockClear();
    grid();

    await userEvent.click(screen.getByRole("button", { name: "Open Terminal" }));

    expect(invoked.map((call) => call.cmd)).toEqual(["run_action"]);
    expect(invoked[0].args).toEqual({ id: "terminal" });
    expect(hidden).toHaveBeenCalledTimes(1);
  });

  it("names the view each swapping tile opens, rather than calling both Settings", () => {
    grid();
    expect(screen.getByRole("button", { name: "Open Flux clipboard history" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open Flux settings" })).toBeTruthy();
  });
});
