// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Overlay from "./Overlay";
import { CLIPBOARD_NOTE } from "../lib/clipboardNote";
import type { FluxConfig } from "../lib/commands";

/**
 * OB-8, in both layouts.
 *
 * The note was rendered by the workbench only, so a user on the Command sheet
 * was never told that their clipboard is being kept or which key opens it —
 * which is the one thing the note exists to say. This renders the real
 * `Overlay` at each layout rather than the note in isolation: what broke was
 * the wiring, and a test of the component alone would have passed throughout.
 *
 * The panels below the field are mocked away. They fetch, listen and animate,
 * and none of that is what this asserts.
 */

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async () => null,
}));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "0.1.0" }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async () => () => {},
  emit: async () => {},
}));

vi.mock("../components/SearchBar", () => ({ default: () => <div>search</div> }));
vi.mock("../components/RecentFiles", () => ({ default: () => <div>recent</div> }));
vi.mock("../components/PinStrip", () => ({
  default: () => <div>pins</div>,
  usePinHotkeys: () => {},
}));
vi.mock("../components/SystemRings", () => ({ default: () => <div>rings</div> }));
vi.mock("../components/LiveWindows", () => ({ default: () => <div>windows</div> }));
vi.mock("../components/QuickActions", () => ({ default: () => <div>actions</div> }));
vi.mock("../components/ToolsGrid", () => ({ default: () => <div>tools</div> }));
vi.mock("../components/WorkspaceBar", () => ({ default: () => <div>workspaces</div> }));
vi.mock("../components/WorkbenchTabs", () => ({
  AllAppsView: () => <div>apps</div>,
  FilesView: () => <div>files</div>,
  WorkspacesView: () => <div>workspaces view</div>,
}));
vi.mock("../lib/useWindowList", () => ({
  default: () => [],
  useMonitorCount: () => 1,
}));
vi.mock("../lib/RefreshProvider", () => ({ useRefresh: () => 0 }));
vi.mock("../lib/MotionProvider", () => ({ useMotion: () => ({ section: {} }) }));

const config = (over: Partial<FluxConfig> = {}): FluxConfig =>
  ({
    schema: 2,
    onboarded: true,
    layout: "workbench",
    pins: [],
    workspaces: [],
    commands: [],
    sources: { apps: true, windows: true, settings: true, snippets: true, web: true },
    clipboard_enabled: true,
    audio_keep_comms_device: false,
    quicklook_space_always: false,
    ...over,
  }) as FluxConfig;

const overlay = (layout: string) =>
  render(
    <Overlay config={config({ layout } as Partial<FluxConfig>)} onUpdate={vi.fn()} onOpenSettings={vi.fn()} />,
  );

/** This jsdom build ships no `localStorage`, so the flags need a store — the
 *  same minimal one `clipboardNote.test` and `Onboarding.steps.test` install. */
beforeEach(() => {
  const store = new Map<string, string>();
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
    },
  });
  // Capture was turned on and the note has not been shown: the debt OB-8 says
  // is paid on the next showing, whichever layout that showing uses.
  window.localStorage.setItem("flux.clipboard_note_armed", "1");
});

afterEach(cleanup);

describe("OB-8's one-time note", () => {
  it("is on the Command sheet when the flags say it is owed", () => {
    overlay("sheet");
    expect(screen.getByText(CLIPBOARD_NOTE)).toBeTruthy();
  });

  it("is on the workbench when the flags say it is owed", () => {
    overlay("workbench");
    expect(screen.getByText(CLIPBOARD_NOTE)).toBeTruthy();
  });

  it("is on neither layout once it has been shown", () => {
    window.localStorage.setItem("flux.clipboard_note_shown", "1");

    overlay("sheet");
    expect(screen.queryByText(CLIPBOARD_NOTE)).toBeNull();

    cleanup();
    overlay("workbench");
    expect(screen.queryByText(CLIPBOARD_NOTE)).toBeNull();
  });
});
