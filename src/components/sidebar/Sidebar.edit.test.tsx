// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FluxConfig, SidebarEntry } from "../../lib/commands";
import type { UseConfig } from "../../lib/useConfig";

vi.mock("../../lib/RefreshProvider", () => ({
  useVisibility: () => true,
  useRefresh: () => 0,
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

const show = (sidebar: SidebarEntry[] = LAYOUT) => {
  onUpdate = vi.fn<UseConfig["update"]>(async () => true);
  return render(
    <Sidebar
      config={{ sidebar, quick_toggles: [] } as unknown as FluxConfig}
      onUpdate={onUpdate}
      onOpenSettings={() => {}}
      onOpenClipboard={() => {}}
    />,
  );
};

const cell = (id: string) => document.querySelector<HTMLElement>(`[data-module-id="${id}"]`)!;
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
    fireEvent.contextMenu(cell("tool:terminal"));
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

  it("modules do not run while editing", () => {
    show();
    enter();
    fireEvent.click(cell("tool:terminal").querySelector("button")!);
    expect(invoked).not.toContain("run_action");
    expect(hidden).not.toHaveBeenCalled();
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
});

describe("editing", () => {
  it("moves a module one place with the arrow keys", () => {
    show();
    enter();
    fireEvent.keyDown(cell("action:lock"), { key: "ArrowLeft" });
    expect(lastSaved().map((e) => e.id)).toEqual(["action:lock", "tool:terminal", "tool:calculator"]);
  });

  it("does nothing at the ends of the list", () => {
    show();
    enter();
    fireEvent.keyDown(cell("tool:terminal"), { key: "ArrowUp" });
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("removes a module with Delete", () => {
    show();
    enter();
    fireEvent.keyDown(cell("tool:terminal"), { key: "Delete" });
    expect(lastSaved().map((e) => e.id)).toEqual(["action:lock", "tool:calculator"]);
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
  });

  it("keeps a module this build cannot draw when it saves", () => {
    show([...LAYOUT, { id: "future:widget", size: "small" }]);
    enter();
    fireEvent.keyDown(cell("tool:terminal"), { key: "Delete" });
    expect(lastSaved().map((e) => e.id)).toEqual(["action:lock", "tool:calculator", "future:widget"]);
  });
});
