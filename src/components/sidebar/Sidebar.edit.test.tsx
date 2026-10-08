// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FluxConfig, SidebarEntry } from "../../lib/commands";
import { catalogue } from "../../lib/sidebarModules";
import type { UseConfig } from "../../lib/useConfig";

/** Bumped to stand in for the overlay hiding and showing again. */
let refreshKey = 0;
/** Cleared to stand in for the overlay hiding. */
let visible = true;
vi.mock("../../lib/RefreshProvider", () => ({
  useVisibility: () => visible,
  useRefresh: () => refreshKey,
  useIsShowing: () => () => true,
  useRecheckVisibility: () => () => {},
}));

const invoked: string[] = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string) => {
    invoked.push(cmd);
    if (cmd === "list_toggles") return [];
    if (cmd === "get_audio_state") return { volume: 0.5, muted: false, mic_muted: false };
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

const LAYOUT: SidebarEntry[] = [
  { id: "tool:terminal", size: "small" },
  { id: "action:lock", size: "small" },
  { id: "tool:calculator", size: "small" },
];

let onUpdate = vi.fn<UseConfig["update"]>(async () => true);

const column = (sidebar: SidebarEntry[]) => (
  <Sidebar
    config={{ sidebar, quick_toggles: [] } as unknown as FluxConfig}
    onUpdate={onUpdate}
    onOpenSettings={() => {}}
    onOpenClipboard={() => {}}
  />
);

const show = (sidebar: SidebarEntry[] = LAYOUT) => {
  onUpdate = vi.fn<UseConfig["update"]>(async () => true);
  return render(column(sidebar));
};

const cell = (id: string) => document.querySelector<HTMLElement>(`[data-module-id="${id}"]`)!;
const order = () =>
  Array.from(document.querySelectorAll<HTMLElement>("[data-module-id]")).map((e) => e.dataset.moduleId);
const editing = () => screen.queryByRole("button", { name: "Remove Terminal" }) !== null;
const enter = () => fireEvent.click(screen.getByRole("button", { name: "Edit controls" }));
// Index arithmetic, not `.at()`: the tsconfig targets ES2020.
const lastSaved = () => {
  const calls = onUpdate.mock.calls;
  return calls[calls.length - 1][0].sidebar!;
};

beforeEach(() => {
  invoked.length = 0;
  hidden.mockClear();
  refreshKey = 0;
  visible = true;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("entering and leaving edit mode", () => {
  it("Edit enters it and Done leaves it", () => {
    show();
    expect(editing()).toBe(false);
    enter();
    expect(editing()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Done editing controls" }));
    expect(editing()).toBe(false);
  });

  it("a right-click enters it without running the module", () => {
    show();
    // `false`: the browser's own context menu was prevented.
    expect(fireEvent.contextMenu(cell("tool:terminal"))).toBe(false);
    expect(editing()).toBe(true);
    expect(invoked).not.toContain("run_action");
  });

  it("a long press enters it, and the click that ends the press runs nothing", () => {
    vi.useFakeTimers();
    show();
    fireEvent.pointerDown(cell("tool:terminal"), { button: 0, clientX: 10, clientY: 10 });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(editing()).toBe(true);

    fireEvent.pointerUp(cell("tool:terminal"));
    fireEvent.click(cell("tool:terminal").querySelector("button")!);
    expect(invoked).not.toContain("run_action");
  });

  it("a short press does not enter it", () => {
    vi.useFakeTimers();
    show();
    fireEvent.pointerDown(cell("tool:terminal"), { button: 0, clientX: 10, clientY: 10 });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    fireEvent.pointerUp(cell("tool:terminal"));
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(editing()).toBe(false);
  });

  it("a press held on the volume slider does not enter it", () => {
    vi.useFakeTimers();
    show([{ id: "volume", size: "wide" }, ...LAYOUT]);
    fireEvent.pointerDown(cell("volume").querySelector("input")!, { button: 0, clientX: 5, clientY: 5 });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(editing()).toBe(false);
  });

  it("modules do not run while editing", () => {
    show();
    enter();
    fireEvent.click(cell("tool:terminal").querySelector("button")!);
    expect(invoked).not.toContain("run_action");
    expect(hidden).not.toHaveBeenCalled();
  });

  it("the overlay hiding leaves edit mode at once", () => {
    const view = show();
    enter();
    visible = false;
    view.rerender(column(LAYOUT));
    expect(editing()).toBe(false);
  });

  it("a click on the grid between modules leaves edit mode", () => {
    show();
    enter();
    fireEvent.click(screen.getByRole("list", { name: "Controls" }));
    expect(editing()).toBe(false);
  });

  it("Esc leaves edit mode before it reaches the overlay; the next Esc reaches it", () => {
    const overlayEsc = vi.fn();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") overlayEsc();
    };
    window.addEventListener("keydown", onKey);
    try {
      show();
      enter();
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(editing()).toBe(false);
      expect(overlayEsc).not.toHaveBeenCalled();

      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(overlayEsc).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("keydown", onKey);
    }
  });

  it("Esc in a field outside the column is that field's, not edit mode's", () => {
    const field = document.createElement("input");
    document.body.appendChild(field);
    try {
      show();
      enter();
      // `true`: nothing prevented it, so the search layers still see it.
      expect(fireEvent.keyDown(field, { key: "Escape" })).toBe(true);
      expect(editing()).toBe(true);
    } finally {
      field.remove();
    }
  });
});

describe("focus", () => {
  it("entering from a module's own button moves focus to its cell", () => {
    show();
    const button = cell("tool:terminal").querySelector("button")!;
    button.focus();
    fireEvent.contextMenu(button);
    expect(document.activeElement).toBe(cell("tool:terminal"));
  });

  it("leaving from a focused cell moves focus to Edit", () => {
    show();
    enter();
    cell("action:lock").focus();
    fireEvent.keyDown(cell("action:lock"), { key: "Escape" });
    expect(editing()).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit controls" }));
  });

  it("the minus badge hands focus to the module that takes the removed one's place", () => {
    show();
    enter();
    fireEvent.click(screen.getByRole("button", { name: "Remove Terminal" }));
    expect(document.activeElement).toBe(cell("action:lock"));
  });
});

describe("editing", () => {
  it("moves a module one place with the arrow keys", () => {
    show();
    enter();
    fireEvent.keyDown(cell("action:lock"), { key: "ArrowLeft" });
    expect(lastSaved().map((e) => e.id)).toEqual(["action:lock", "tool:terminal", "tool:calculator"]);
  });

  it("moves a module one place later with ArrowDown", () => {
    show();
    enter();
    fireEvent.keyDown(cell("tool:terminal"), { key: "ArrowDown" });
    expect(lastSaved().map((e) => e.id)).toEqual(["action:lock", "tool:terminal", "tool:calculator"]);
  });

  it("draws every quick edit while the saves queue, even as the first one lands", async () => {
    const settle: Array<(ok: boolean) => void> = [];
    onUpdate = vi.fn<UseConfig["update"]>(() => new Promise((resolve) => settle.push(resolve)));
    const view = render(column([...LAYOUT, { id: "action:sleep", size: "small" }]));
    enter();

    fireEvent.keyDown(cell("tool:terminal"), { key: "ArrowRight" });
    fireEvent.keyDown(cell("tool:terminal"), { key: "ArrowRight" });
    const both = ["action:lock", "tool:calculator", "tool:terminal", "action:sleep"];
    expect(lastSaved().map((e) => e.id)).toEqual(both);
    expect(order()).toEqual(both);

    // useConfig's queue lands the first save's config while the second waits.
    view.rerender(column(onUpdate.mock.calls[0][0].sidebar!));
    expect(order()).toEqual(both);

    // The first save settling alone must not drop the second move.
    await act(async () => {
      settle[0](true);
    });
    expect(order()).toEqual(both);

    view.rerender(column(lastSaved()));
    await act(async () => {
      settle[1](true);
    });
    expect(order()).toEqual(both);
  });

  it("does nothing at the ends of the list", () => {
    show();
    enter();
    fireEvent.keyDown(cell("tool:terminal"), { key: "ArrowUp" });
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("ignores modified keys, and a held Delete or S", () => {
    show();
    enter();
    fireEvent.keyDown(cell("action:lock"), { key: "ArrowLeft", ctrlKey: true });
    fireEvent.keyDown(cell("action:lock"), { key: "Delete", repeat: true });
    fireEvent.keyDown(cell("action:lock"), { key: "s", repeat: true });
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("removes a module with Delete", () => {
    show();
    enter();
    fireEvent.keyDown(cell("tool:terminal"), { key: "Delete" });
    expect(lastSaved().map((e) => e.id)).toEqual(["action:lock", "tool:calculator"]);
  });

  it("removes a module with Backspace", () => {
    show();
    enter();
    fireEvent.keyDown(cell("tool:terminal"), { key: "Backspace" });
    expect(lastSaved().map((e) => e.id)).toEqual(["action:lock", "tool:calculator"]);
  });

  it("draws the removed module again when the save fails", async () => {
    let settle: (ok: boolean) => void = () => {};
    // `update` resolves false on a failure and leaves the config as it was.
    onUpdate = vi.fn<UseConfig["update"]>(() => new Promise((resolve) => (settle = resolve)));
    render(column(LAYOUT));
    enter();

    fireEvent.keyDown(cell("tool:terminal"), { key: "Delete" });
    expect(order()).toEqual(["action:lock", "tool:calculator"]);

    await act(async () => {
      settle(false);
    });
    expect(order()).toEqual(["tool:terminal", "action:lock", "tool:calculator"]);
  });

  it("cycles a module's size with S", () => {
    show();
    enter();
    fireEvent.keyDown(cell("tool:calculator"), { key: "s" });
    expect(lastSaved().find((e) => e.id === "tool:calculator")?.size).toBe("wide");
  });

  it("the badges remove and resize", () => {
    show();
    enter();
    fireEvent.click(screen.getByRole("button", { name: "Change size of Lock, now small" }));
    expect(lastSaved().find((e) => e.id === "action:lock")?.size).toBe("wide");

    fireEvent.click(screen.getByRole("button", { name: "Remove Calculator" }));
    expect(lastSaved().map((e) => e.id)).toEqual(["tool:terminal", "action:lock"]);
    // The second edit built on the first, not on the config that predates it.
    expect(lastSaved().find((e) => e.id === "action:lock")?.size).toBe("wide");
  });

  it("keeps a module this build cannot draw when it saves", () => {
    show([...LAYOUT, { id: "future:widget", size: "small" }]);
    enter();
    fireEvent.keyDown(cell("tool:terminal"), { key: "Delete" });
    expect(lastSaved().map((e) => e.id)).toEqual(["action:lock", "tool:calculator", "future:widget"]);
  });
});

describe("the gallery", () => {
  const openGallery = () => {
    enter();
    fireEvent.click(screen.getByRole("button", { name: "Add control" }));
    return screen.getByRole("dialog", { name: "Add a control" });
  };

  it("offers only what is not on the column, grouped by family, and focuses the first", () => {
    show();
    const sheet = openGallery();
    const snipping = within(within(sheet).getByRole("region", { name: "Tools" })).getByRole("button", {
      name: "Snipping",
    });
    expect(document.activeElement).toBe(snipping);

    const names = within(sheet)
      .getAllByRole("button")
      .map((b) => b.textContent);
    expect(names).not.toContain("Terminal");
    expect(within(sheet).getByRole("region", { name: "Media" })).toBeTruthy();
  });

  it("with nothing to add, focuses its Close button", () => {
    show(catalogue([]).map((s) => ({ id: s.id, size: s.sizes[0] })));
    const sheet = openGallery();
    expect(sheet.querySelector("button[data-add]")).toBeNull();
    expect(document.activeElement).toBe(within(sheet).getByRole("button", { name: "Close" }));
  });

  it("says so while the quick toggles are still loading", async () => {
    show();
    const sheet = openGallery();
    expect(within(sheet).getByText("Loading the quick toggles…")).toBeTruthy();
    await waitFor(() => expect(within(sheet).queryByText("Loading the quick toggles…")).toBeNull());
  });

  it("leaves the column behind it inert while it is open", () => {
    show();
    const sheet = openGallery();
    expect(cell("tool:terminal").closest("[inert]")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Done editing controls" }).closest("[inert]")).not.toBeNull();
    expect(sheet.closest("[inert]")).toBeNull();

    fireEvent.keyDown(cell("tool:terminal"), { key: "Delete" });
    expect(onUpdate).not.toHaveBeenCalled();

    fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    expect(cell("tool:terminal").closest("[inert]")).toBeNull();
  });

  it("is not open when edit mode comes back after the overlay hid with it open", () => {
    const view = show();
    openGallery();
    refreshKey += 1;
    view.rerender(column(LAYOUT));
    expect(editing()).toBe(false);

    enter();
    expect(screen.queryByRole("dialog", { name: "Add a control" })).toBeNull();
  });

  it("adds at the module's default size and closes", () => {
    show();
    const sheet = openGallery();
    fireEvent.click(within(sheet).getByRole("button", { name: "Now playing" }));

    const saved = lastSaved();
    expect(saved[saved.length - 1]).toEqual({ id: "media", size: "wide" });
    expect(screen.queryByRole("dialog", { name: "Add a control" })).toBeNull();
    expect(document.activeElement).toBe(cell("media"));
  });

  it("Esc closes the gallery first, then edit mode", () => {
    show();
    openGallery();

    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Add a control" })).toBeNull();
    expect(editing()).toBe(true);

    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(editing()).toBe(false);
  });

  it("Esc hands focus back to Add control", () => {
    show();
    openGallery();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add control" }));
  });

  it("its Close button hands focus back to Add control", () => {
    show();
    const sheet = openGallery();
    fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "Add a control" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add control" }));
  });
});
