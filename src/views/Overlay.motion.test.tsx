// @vitest-environment jsdom
//
// AX-5: under an emulated `prefers-reduced-motion: reduce`, nothing in the
// overlay travels.
//
// Its own file because the stub has to be in place before the first render of
// the module graph: framer subscribes to the media query the first time
// anything calls `useReducedMotion`, and keeps that answer — so a stub
// installed inside a later test is a stub of a question already answered.
//
// The tree is wrapped in `MotionConfig reducedMotion="user"` because that is
// what `main.tsx` mounts. Testing the overlay without it would be testing a
// composition the product does not ship.

import { act, cleanup, render } from "@testing-library/react";
import { MotionConfig } from "framer-motion";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Overlay from "./Overlay";
import { MotionProvider } from "../lib/MotionProvider";
import type { FluxConfig } from "../lib/commands";

/** Every media query the render asked, so "it read the preference" is a thing
 *  this file can assert rather than assume. */
const asked: string[] = [];

vi.stubGlobal("matchMedia", (query: string) => {
  asked.push(query);
  return {
    matches: query.includes("prefers-reduced-motion"),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  };
});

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

const config = (): FluxConfig =>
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
    quick_toggles: [],
  }) as unknown as FluxConfig;

beforeEach(() => {
  const store = new Map<string, string>();
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    },
  });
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

describe("AX-5: reduced motion", () => {
  it("puts nothing in flight, on the loudest preset there is", async () => {
    const view = render(
      <MotionConfig reducedMotion="user">
        {/* Cinematic, deliberately: an assertion made on `instant` would pass
            whether or not the preference was read. */}
        <MotionProvider name="cinematic">
          <Overlay config={config()} onUpdate={vi.fn()} onOpenSettings={vi.fn()} />
        </MotionProvider>
      </MotionConfig>,
    );
    await act(async () => {});

    expect(asked.some((query) => query.includes("prefers-reduced-motion"))).toBe(true);
    // framer writes what it animates as inline style. A transform left on any
    // node is the entrance still moving; an opacity below 1 is it still
    // fading in. Reduced motion keeps the fade's *end state*, not its travel.
    const moving = Array.from(view.container.querySelectorAll<HTMLElement>("*")).filter(
      (node) => /translate|scale\(|rotate/.test(node.style.transform ?? ""),
    );
    expect(moving.map((node) => `${node.tagName}: ${node.style.transform}`)).toEqual([]);
  });
});
