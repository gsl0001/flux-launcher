// @vitest-environment jsdom
//
// AX-1, AX-2 and AX-9, against the rendered overlay rather than against the
// pieces: all three are properties of the whole surface — where focus lands,
// where it can go, and whether anything on screen can only be reached with a
// pointer — and each was true of every component in isolation while being
// false of the assembly. AX-5 is next door in its own file, because framer
// reads the motion preference once per module graph and a later stub is a
// stub of something that has already been decided.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Overlay from "./Overlay";
import Onboarding from "./Onboarding";
import { MotionProvider } from "../lib/MotionProvider";
import { focusableWithin } from "../lib/a11y/focus";
import { hasClickHandler, unreachableClickables } from "../lib/a11y/sweep";
import type { FluxConfig } from "../lib/commands";

/**
 * A backend that answers with the *shape* each command promises.
 *
 * `null` for everything is not a neutral stub here: `index_apps` returning null
 * makes the overlay hold a null app list and the search bar map over it, and
 * the whole tree unmounts on the first render — which looks exactly like a
 * focus bug and is not one.
 */
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string) => {
    if (cmd === "get_usage") return {};
    if (cmd === "clipboard_status") return { enabled: false, items: 0 };
    return /^(list_|index_|get_recent|get_settings|snippets_list|toggles)/.test(cmd) ? [] : null;
  },
}));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "1.0.0" }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));
vi.mock("@tauri-apps/plugin-autostart", () => ({
  isEnabled: async () => false,
  enable: async () => {},
  disable: async () => {},
}));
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
    quick_toggles: [],
    sidebar: [],
    ...over,
  }) as FluxConfig;

const overlay = (over: Partial<FluxConfig> = {}) =>
  render(
    <MotionProvider name="instant">
      <Overlay config={config(over)} onUpdate={vi.fn()} onOpenSettings={vi.fn()} />
    </MotionProvider>,
  );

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

describe("AX-1: focus is in the search field the moment the overlay appears", () => {
  it("puts the caret in the input, in both layouts", async () => {
    const view = overlay();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("combobox")));
    view.unmount();

    overlay({ layout: "sheet" } as Partial<FluxConfig>);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("combobox")));
  });

  it("puts focus on the control that was asked for, and marks it as focused", async () => {
    overlay();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("combobox")));
    // Behaviour rather than the class names that implement it: a Tailwind
    // variant in a `className` string proves a stylesheet was authored, not
    // that focus lands anywhere. What AX-1 asks is that focus goes where it was
    // sent and that the platform's own focus-visible state follows it there,
    // which is the hook every one of those variants hangs on.
    for (const node of focusableWithin(document.body)) {
      node.focus();
      expect(document.activeElement, `${node.tagName} refused focus`).toBe(node);
      expect(node.matches(":focus"), `${node.tagName} is not focused`).toBe(true);
    }
  });
});

describe("AX-2: Tab cycles inside the overlay and never leaves it", () => {
  it("survives sixty presses and comes back to the input", async () => {
    const view = overlay();
    const input = screen.getByRole("combobox");
    await waitFor(() => expect(document.activeElement).toBe(input));

    const visited = new Set<Element>();
    for (let press = 0; press < 60; press += 1) {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Tab" });
      const now = document.activeElement as HTMLElement;
      // The whole requirement, asserted on every press rather than at the end:
      // one escape in sixty is one escape.
      expect(view.container.contains(now), `press ${press + 1} left the overlay`).toBe(true);
      visited.add(now);
    }
    expect(visited.has(input)).toBe(true);
  });

  it("comes back the other way too", async () => {
    const view = overlay();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("combobox")));
    for (let press = 0; press < 20; press += 1) {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Tab", shiftKey: true });
      expect(view.container.contains(document.activeElement)).toBe(true);
    }
  });

  it("leaves a Tab another handler has already answered alone", async () => {
    overlay();
    const input = screen.getByRole("combobox");
    await waitFor(() => expect(document.activeElement).toBe(input));
    // KB-6's actions menu is opened by Tab over a highlighted row, and it calls
    // `preventDefault`. The trap must not also move focus.
    const answered = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    answered.preventDefault();
    input.dispatchEvent(answered);
    expect(document.activeElement).toBe(input);
  });
});

describe("AX-9: every click handler has a way in from the keyboard", () => {
  it("sweeps the overlay", async () => {
    const view = overlay();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("combobox")));
    expect(unreachableClickables(view.container)).toEqual([]);
  });

  it("sweeps the overlay with results on screen", async () => {
    const view = overlay();
    const input = screen.getByRole("combobox");
    await waitFor(() => expect(document.activeElement).toBe(input));
    fireEvent.change(input, { target: { value: "s" } });
    await waitFor(() => expect(screen.queryAllByRole("option").length).toBeGreaterThan(0));
    expect(unreachableClickables(view.container)).toEqual([]);
  });

  // The control for every sweep in this file. The sweep reads handlers off
  // React's fiber props through a versioned `__reactProps$` key; a React
  // upgrade that renames it would make `hasClickHandler` answer "no" for
  // everything, and every assertion above would pass on an empty list. This is
  // the shape those assertions exist for, and it has to be reported.
  it("reports a div that is a button in all but name", () => {
    const view = render(
      <div>
        <div onClick={() => {}}>Clear the list</div>
      </div>,
    );
    expect(unreachableClickables(view.container)).toEqual(["<div> Clear the list"]);
  });

  it("sweeps the actions menu KB-6 opens over a row", async () => {
    const view = overlay();
    const input = screen.getByRole("combobox");
    await waitFor(() => expect(document.activeElement).toBe(input));
    fireEvent.change(input, { target: { value: "s" } });
    await waitFor(() => expect(screen.queryAllByRole("option").length).toBeGreaterThan(0));
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Tab" });
    await waitFor(() => expect(screen.getAllByRole("menuitem").length).toBeGreaterThan(0));
    expect(unreachableClickables(view.container)).toEqual([]);
  });

  it("sweeps the confirmation CL-17 puts in front of a bulk delete", async () => {
    overlay();
    const input = screen.getByRole("combobox");
    await waitFor(() => expect(document.activeElement).toBe(input));
    fireEvent.change(input, { target: { value: "//" } });
    await act(async () => {});
    fireEvent.keyDown(input, { key: "Delete", ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(screen.getByRole("alertdialog")).toBeTruthy());
    // `document.body`, not the render container: `ConfirmDialog` portals to the
    // body, so a sweep of the container walks a subtree the dialog has never
    // been in and answers `[]` whatever the dialog contains.
    const dialog = screen.getByRole("alertdialog");
    const inDialog = Array.from(dialog.querySelectorAll("*")).filter(hasClickHandler);
    // Cancel and confirm, seen by the same reader the assertion below uses —
    // otherwise a sweep that found nothing would be indistinguishable from a
    // sweep that found nothing wrong.
    expect(inDialog.map((node) => node.tagName)).toEqual(["BUTTON", "BUTTON"]);
    expect(unreachableClickables(document.body)).toEqual([]);
  });

  it("sweeps onboarding", async () => {
    const view = render(
      <MotionProvider name="instant">
        <Onboarding config={config({ onboarded: false })} onUpdate={vi.fn()} onFinished={vi.fn()} />
      </MotionProvider>,
    );
    await act(async () => {});
    expect(unreachableClickables(view.container)).toEqual([]);
  });
});
