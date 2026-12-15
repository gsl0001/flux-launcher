// @vitest-environment jsdom
//
// KB-10: Esc peels exactly one layer per press, innermost first, and the
// overlay survives every press but the last.
//
// One session rather than nine tests, which is what the requirement asks for and
// also what makes it worth writing: each layer is handled by a different piece
// of code — the actions menu by `SearchBar`, add-mode by `Overlay`'s capture
// listener, the preview by the panel's owner, the mode and the query by the
// field, a drag, the Add control sheet and edit mode by the right column's
// capture listener, and the last press by App's window listener — and the way
// this breaks is two of them answering the same press.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Overlay from "./Overlay";
import { MotionProvider } from "../lib/MotionProvider";
import type { FluxConfig } from "../lib/commands";

const RECENT = {
  name: "report.pdf",
  path: "C:\\Users\\me\\Docs\\report.pdf",
  icon: null,
  kind: "file",
  last_used_ms: 0,
};

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string) => {
    if (cmd === "get_recent_files") return [RECENT];
    if (cmd === "get_usage") return {};
    if (cmd === "clipboard_status") return { enabled: false, items: 0 };
    return /^(list_|index_|get_settings|snippets_list|toggles)/.test(cmd) ? [] : null;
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
    sidebar: [],
  }) as unknown as FluxConfig;

/** App's own window listener — layer 9, and the thing the first eight presses
 *  must never reach. Registered the way App registers it: bubble phase. */
const hidden = vi.fn();

beforeEach(() => {
  hidden.mockClear();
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

describe("KB-10: Esc, layer by layer, in one session", () => {
  it("peels exactly one layer per press and hides only on the ninth", async () => {
    render(
      <MotionProvider name="instant">
        <Overlay config={config()} onUpdate={vi.fn()} onOpenSettings={vi.fn()} />
      </MotionProvider>,
    );
    const onEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") hidden();
    };
    window.addEventListener("keydown", onEscape);

    const input = () => screen.getByRole("combobox") as HTMLInputElement;
    // On whatever holds focus, which is the whole point: the actions menu takes
    // focus when it opens, so its Esc is a press on the menu and not on the
    // field. Firing every press at the input would test a keyboard nobody has.
    const escape = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    const type = async (text: string) => {
      fireEvent.change(input(), { target: { value: text } });
      await act(async () => {});
    };

    try {
      await waitFor(() => expect(document.activeElement).toBe(input()));

      // Layer 1 — an open actions menu.
      await type("report.pdf");
      await waitFor(() => expect(screen.queryAllByRole("option").length).toBeGreaterThan(0));
      fireEvent.keyDown(input(), { key: "Tab" });
      await waitFor(() => expect(screen.queryByRole("menu")).not.toBeNull());
      escape();
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      expect(input().value).toBe("report.pdf");
      expect(hidden).not.toHaveBeenCalled();

      // Layer 4 — a mode. (Layers 2 and 3 are armed further down: add-mode
      // clears the query and the preview needs a row under the caret, so the
      // session arms each layer where it can be armed. What the requirement is
      // about is that one press removes one layer, which every step asserts.)
      await type("//re");
      await waitFor(() =>
        expect(screen.getByRole("combobox").getAttribute("aria-label")).toContain("clipboard"),
      );
      // OB-7's consent question takes focus when the mode opens with capture
      // off, so this press lands on a button rather than on the field — which
      // is exactly the case that used to walk past every layer and hide.
      expect((document.activeElement as HTMLElement)?.tagName).toBe("BUTTON");
      escape();
      // The mode is peeled and what the user typed survives as an ordinary
      // search — "return to ordinary search", literally.
      await waitFor(() => expect(input().value).toBe("re"));
      expect(hidden).not.toHaveBeenCalled();

      // Layer 3 — an open preview. KB-9: Space previews when the query is
      // exactly the highlighted row's name.
      await type("report.pdf");
      await waitFor(() => expect(screen.queryAllByRole("option").length).toBeGreaterThan(0));
      input().setSelectionRange("report.pdf".length, "report.pdf".length);
      fireEvent.keyDown(input(), { key: " " });
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeNull());
      escape();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(input().value).toBe("report.pdf");
      expect(hidden).not.toHaveBeenCalled();

      // Layer 2 — add-mode, which Overlay swallows in the capture phase so it
      // is cancellable from anywhere, not only from the field.
      fireEvent.click(screen.getByRole("button", { name: "+ Add" }));
      await waitFor(() => expect(screen.getByText(/press Esc to cancel/)).not.toBeNull());
      escape();
      await waitFor(() => expect(screen.queryByText(/press Esc to cancel/)).toBeNull());
      expect(hidden).not.toHaveBeenCalled();

      // Layer 8 — a query with something in it.
      await type("report");
      escape();
      await waitFor(() => expect(input().value).toBe(""));
      expect(hidden).not.toHaveBeenCalled();

      // Layers 5 to 7 belong to the right column, and it answers only a press
      // made inside it, so the session moves there: Edit is focused as well as
      // clicked, as a click on a button focuses it in the browser.
      const edit = screen.getByRole("button", { name: "Edit controls" }) as HTMLButtonElement;
      // Disabled until the quick toggles load, so an edit cannot drop them.
      await waitFor(() => expect(edit.disabled).toBe(false));
      edit.focus();
      fireEvent.click(edit);
      const editing = () => screen.queryByRole("button", { name: "Done editing controls" }) !== null;
      expect(editing()).toBe(true);

      // Layer 5 — a module being dragged.
      const terminal = () => document.querySelector<HTMLElement>('[data-module-id="tool:terminal"]')!;
      const lifted = () => document.querySelector("[data-module-id].cursor-grabbing") !== null;
      const pointerAt = (x: number) => ({ pointerId: 1, button: 0, buttons: 1, clientX: x, clientY: 10 });
      fireEvent.pointerDown(terminal(), pointerAt(10));
      fireEvent.pointerMove(terminal(), pointerAt(40));
      await waitFor(() => expect(lifted()).toBe(true));
      escape();
      await waitFor(() => expect(lifted()).toBe(false));
      expect(editing()).toBe(true);
      expect(hidden).not.toHaveBeenCalled();

      // Layer 6 — the Add control sheet, which takes focus when it opens.
      fireEvent.click(screen.getByRole("button", { name: "Add control" }));
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add a control" })).not.toBeNull());
      escape();
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add a control" })).toBeNull());
      expect(editing()).toBe(true);
      expect(hidden).not.toHaveBeenCalled();

      // Layer 7 — edit mode. The overlay stays.
      escape();
      await waitFor(() => expect(editing()).toBe(false));
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit controls" }));
      expect(hidden).not.toHaveBeenCalled();

      // Layer 9 — nothing left to peel. Leaving edit mode put focus on Edit,
      // nothing in the overlay answers there, and the press reaches the window,
      // where App hides the window.
      escape();
      expect(hidden).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("keydown", onEscape);
    }
    // Nine layers in one session: well under a second alone, but past the 5 s
    // default on the CI runner while it shares the PC with other work.
  }, 20_000);
});

describe("KB-10: add-mode and an editing column, open together", () => {
  // Both answer Esc from a capture listener on the window, and of two listeners
  // there the one registered first runs first, so each order is driven: the
  // way this broke was one press ending both.
  const onEscape = (e: KeyboardEvent) => {
    if (e.key === "Escape") hidden();
  };
  beforeEach(() => window.addEventListener("keydown", onEscape));
  afterEach(() => window.removeEventListener("keydown", onEscape));

  const escape = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  const addMode = () => screen.queryByText(/press Esc to cancel/) !== null;
  const editing = () => screen.queryByRole("button", { name: "Done editing controls" }) !== null;
  const editButton = () => screen.getByRole("button", { name: "Edit controls" }) as HTMLButtonElement;

  async function show() {
    render(
      <MotionProvider name="instant">
        <Overlay config={config()} onUpdate={vi.fn()} onOpenSettings={vi.fn()} />
      </MotionProvider>,
    );
    // Disabled until the quick toggles load.
    await waitFor(() => expect(editButton().disabled).toBe(false));
  }
  /** Focused as well as clicked, as a click on a button focuses it. */
  async function enterEditMode() {
    const edit = editButton();
    edit.focus();
    fireEvent.click(edit);
    await waitFor(() => expect(editing()).toBe(true));
  }
  async function enterAddMode() {
    fireEvent.click(screen.getByRole("button", { name: "+ Add" }));
    await waitFor(() => expect(addMode()).toBe(true));
  }

  it("a press in the column leaves edit mode and keeps add-mode; the next ends add-mode", async () => {
    await show();
    await enterAddMode();
    await enterEditMode();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Done editing controls" }));

    escape();
    await waitFor(() => expect(editing()).toBe(false));
    expect(addMode()).toBe(true);
    expect(hidden).not.toHaveBeenCalled();

    escape();
    await waitFor(() => expect(addMode()).toBe(false));
    expect(hidden).not.toHaveBeenCalled();
  });

  it("a press in the search field ends add-mode and keeps edit mode", async () => {
    await show();
    await enterEditMode();
    // Add-mode puts focus in the search field.
    await enterAddMode();
    expect(document.activeElement).toBe(screen.getByRole("combobox"));

    escape();
    await waitFor(() => expect(addMode()).toBe(false));
    expect(editing()).toBe(true);
    expect(hidden).not.toHaveBeenCalled();
  });
});
