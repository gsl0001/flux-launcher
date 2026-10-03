// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FluxConfig, SidebarEntry } from "../../lib/commands";

/**
 * The tool and action modules — CL-21's tests, ported from the old Tools
 * card — and the Now Playing module, over a fake backend. The overlay is
 * pinned visible so the polls run.
 */

vi.mock("../../lib/RefreshProvider", () => ({
  useVisibility: () => true,
  useRefresh: () => 0,
  useIsShowing: () => () => true,
  useRecheckVisibility: () => () => {},
}));

const invoked: Array<{ cmd: string; args: unknown }> = [];
let playing: unknown = null;

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: unknown) => {
    invoked.push({ cmd, args });
    if (cmd === "list_toggles") return [];
    if (cmd === "get_audio_state") return { volume: 0.5, muted: false, mic_muted: false };
    if (cmd === "get_now_playing") return playing;
    return null;
  },
}));

const hidden = vi.fn();
vi.mock("../../lib/hide", () => ({
  default: () => hidden(),
  hideAndSettle: async () => hidden(),
  HIDE_SETTLED_EVENT: "flux:hide-settled",
  VISIBILITY_EVENT: "flux:visibility",
}));

import Sidebar from "./Sidebar";

const show = (sidebar: SidebarEntry[] = []) => {
  const onOpenSettings = vi.fn();
  const onOpenClipboard = vi.fn();
  render(
    <Sidebar
      config={{ sidebar, quick_toggles: [] } as unknown as FluxConfig}
      onUpdate={async () => true}
      onOpenSettings={onOpenSettings}
      onOpenClipboard={onOpenClipboard}
    />,
  );
  return { onOpenSettings, onOpenClipboard };
};

const ran = () => invoked.filter((c) => c.cmd === "run_action");

/** The column's background polls. Everything else invoked is something a
 *  press did. */
const READS = new Set(["list_toggles", "get_audio_state", "get_stats", "get_now_playing", "get_media_art"]);
const commands = () => invoked.filter((c) => !READS.has(c.cmd));

beforeEach(() => {
  invoked.length = 0;
  hidden.mockClear();
  playing = null;
});

afterEach(cleanup);

describe("the Clipboard tool (CL-21)", () => {
  it("swaps the view and runs nothing", async () => {
    const { onOpenClipboard, onOpenSettings } = show();

    await userEvent.click(screen.getByRole("button", { name: "Open Flux clipboard history" }));

    expect(onOpenClipboard).toHaveBeenCalledTimes(1);
    expect(onOpenSettings).not.toHaveBeenCalled();
    // No Tauri command at all, not just no `run_action`.
    expect(commands()).toEqual([]);
    expect(hidden).not.toHaveBeenCalled();
  });

  it("still launches the tools that launch something, then gets out of the way", async () => {
    show();

    await userEvent.click(screen.getByRole("button", { name: "Open Terminal" }));

    expect(commands()).toEqual([{ cmd: "run_action", args: { id: "terminal" } }]);
    await waitFor(() => expect(hidden).toHaveBeenCalledTimes(1));
  });

  it("names the view each swapping tool opens, rather than calling both Settings", () => {
    show();
    expect(screen.getByRole("button", { name: "Open Flux clipboard history" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open Flux settings" })).toBeTruthy();
  });
});

describe("the click-away contract", () => {
  /** App dismisses the overlay on a press outside every `data-flux-surface`, so
   *  a press anywhere on a module must land inside one. */
  it("puts every module inside a surface", () => {
    show();

    const items = screen.getAllByRole("listitem");
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(item.closest("[data-flux-surface]")).not.toBeNull();
    }
  });
});

describe("the power actions", () => {
  it("asks before shutting down, and runs only on confirm", async () => {
    show([{ id: "action:shutdown", size: "small" }]);

    await userEvent.click(screen.getByRole("button", { name: "Shut down" }));
    expect(ran()).toEqual([]);

    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Shut down" }));

    expect(ran()).toEqual([{ cmd: "run_action", args: { id: "shutdown" } }]);
  });
});

describe("the Now Playing module", () => {
  it("says so when nothing is playing", async () => {
    show([{ id: "media", size: "wide" }]);
    expect(await screen.findByText("Nothing playing")).toBeTruthy();
  });

  it("shows the track and sends play/pause", async () => {
    playing = {
      title: "Midnight City",
      artist: "M83",
      playing: true,
      can_next: true,
      can_previous: true,
      source: "Spotify.exe",
      position_s: 10,
      duration_s: 200,
    };
    show([{ id: "media", size: "wide" }]);

    expect(await screen.findByText("Midnight City")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Pause" }));

    expect(invoked.find((c) => c.cmd === "media_control")?.args).toEqual({ action: "playpause" });
  });
});
