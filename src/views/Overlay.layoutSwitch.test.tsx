// @vitest-environment jsdom
/**
 * The overlay's own layout switch: the rail can take the workbench to the
 * command sheet and the sheet's strip can take it back, without a trip into
 * Settings › General (ST-1's row, which was the only way before).
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Overlay from "./Overlay";
import type { FluxConfig } from "../lib/commands";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string) => {
    if (cmd === "get_usage") return {};
    if (cmd === "clipboard_status") return { enabled: false, items: 0 };
    return /^(list_|index_|get_recent|get_settings|snippets_list|toggles)/.test(cmd) ? [] : null;
  },
}));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "1.0.0" }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));
vi.mock("../lib/useWindowList", () => ({
  default: () => ({ windows: [], refresh: async () => {} }),
  useMonitorCount: () => 1,
  useRankerWindows: (windows: unknown) => windows,
  useWindowsChanged: () => {},
}));
vi.mock("../lib/notify", () => ({ useNotify: () => () => {} }));
vi.mock("../lib/RefreshProvider", () => ({ useRefresh: () => 0, useVisibility: () => true }));
vi.mock("../lib/hide", () => ({
  default: () => {},
  hideAndSettle: async () => {},
  HIDE_SETTLED_EVENT: "flux:hide-settled",
}));

const config = (layout: "workbench" | "sheet"): FluxConfig =>
  ({
    schema: 2,
    onboarded: true,
    layout,
    pins: [],
    workspaces: [],
    commands: [],
    sources: { apps: true, windows: true, settings: true, snippets: true, web: true },
    clipboard_enabled: false,
    audio_keep_comms_device: false,
    quicklook_space_always: false,
    quick_toggles: [],
    sidebar: [],
  }) as unknown as FluxConfig;

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(cleanup);

describe("the overlay's layout switch", () => {
  it("takes the workbench to the command sheet from the rail", () => {
    const update = vi.fn(async () => true);
    render(<Overlay config={config("workbench")} onUpdate={update} onOpenSettings={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Switch to command sheet" }));
    expect(update).toHaveBeenCalledWith({ layout: "sheet" });
  });

  it("takes the command sheet back to the workbench from its strip", () => {
    const update = vi.fn(async () => true);
    render(<Overlay config={config("sheet")} onUpdate={update} onOpenSettings={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Workbench/ }));
    expect(update).toHaveBeenCalledWith({ layout: "workbench" });
  });
});
