// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FluxConfig, SidebarEntry } from "../../lib/commands";
import type { UseConfig } from "../../lib/useConfig";

vi.mock("../../lib/RefreshProvider", () => ({
  useVisibility: () => true,
  useRefresh: () => 0,
  useIsShowing: () => () => true,
  useRecheckVisibility: () => () => {},
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string) => {
    if (cmd === "list_toggles") return [];
    if (cmd === "get_audio_state") return { volume: 0.5, muted: false, mic_muted: false };
    return null;
  },
}));

vi.mock("../../lib/hide", () => ({
  default: () => {},
  hideAndSettle: async () => {},
  HIDE_SETTLED_EVENT: "flux:hide-settled",
  VISIBILITY_EVENT: "flux:visibility",
}));

import Sidebar from "./Sidebar";

const LAYOUT: SidebarEntry[] = [
  { id: "tool:terminal", size: "small" },
  { id: "action:lock", size: "small" },
  { id: "tool:calculator", size: "small" },
];
const START = LAYOUT.map((e) => e.id);

let onUpdate = vi.fn<UseConfig["update"]>(async () => true);

const show = () => {
  onUpdate = vi.fn<UseConfig["update"]>(async () => true);
  render(
    <Sidebar
      config={{ sidebar: LAYOUT, quick_toggles: [] } as unknown as FluxConfig}
      onUpdate={onUpdate}
      onOpenSettings={() => {}}
      onOpenClipboard={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Edit controls" }));
};

const cell = (id: string) => document.querySelector<HTMLElement>(`[data-module-id="${id}"]`)!;
const order = () =>
  Array.from(document.querySelectorAll<HTMLElement>("[data-module-id]")).map((e) => e.dataset.moduleId);
/** The module drawn lifted under the pointer, if any. */
const lifted = () =>
  document.querySelector<HTMLElement>("[data-module-id].cursor-grabbing")?.dataset.moduleId ?? null;
const lastSaved = () => {
  const calls = onUpdate.mock.calls;
  return calls[calls.length - 1][0].sidebar!.map((e) => e.id);
};

// jsdom has no layout: the module "under the pointer" is whatever this says.
let under: string | null = null;
const capture = {
  set: vi.fn<(id: number) => void>(),
  has: vi.fn<(id: number) => boolean>(() => true),
  release: vi.fn<(id: number) => void>(),
};

const press = (id: string, pointerId = 1) =>
  fireEvent.pointerDown(cell(id), { pointerId, button: 0, buttons: 1, clientX: 10, clientY: 10 });
/** Moves the pointer that is dragging `id` to `x`, over the module `over`. */
const move = (id: string, x: number, over: string | null, pointerId = 1) => {
  under = over;
  fireEvent.pointerMove(cell(id), { pointerId, button: 0, buttons: 1, clientX: x, clientY: 10 });
};
const release = (id: string, pointerId = 1) =>
  fireEvent.pointerUp(cell(id), { pointerId, button: 0, buttons: 0, clientX: 10, clientY: 10 });

beforeEach(() => {
  under = null;
  capture.set.mockClear();
  capture.has.mockReset().mockReturnValue(true);
  capture.release.mockClear();
  document.elementsFromPoint = () => (under ? [cell(under)] : []);
  HTMLElement.prototype.setPointerCapture = capture.set;
  HTMLElement.prototype.hasPointerCapture = capture.has;
  HTMLElement.prototype.releasePointerCapture = capture.release;
});

afterEach(() => {
  cleanup();
  delete (document as { elementsFromPoint?: unknown }).elementsFromPoint;
  const proto = HTMLElement.prototype as {
    setPointerCapture?: unknown;
    hasPointerCapture?: unknown;
    releasePointerCapture?: unknown;
  };
  delete proto.setPointerCapture;
  delete proto.hasPointerCapture;
  delete proto.releasePointerCapture;
});

describe("dragging a module", () => {
  it("does not start under the threshold", () => {
    show();
    press("tool:terminal");
    move("tool:terminal", 13, "action:lock");
    expect(lifted()).toBeNull();
    release("tool:terminal");
    expect(order()).toEqual(START);
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("takes the place of the module under the pointer, and the release saves it", () => {
    show();
    press("tool:terminal");
    move("tool:terminal", 40, "tool:calculator");
    expect(lifted()).toBe("tool:terminal");
    expect(order()).toEqual(["action:lock", "tool:calculator", "tool:terminal"]);

    release("tool:terminal");
    expect(lifted()).toBeNull();
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(lastSaved()).toEqual(["action:lock", "tool:calculator", "tool:terminal"]);
  });

  it("writes nothing when dropped back where it started", () => {
    show();
    press("tool:terminal");
    move("tool:terminal", 25, "action:lock");
    expect(order()).toEqual(["action:lock", "tool:terminal", "tool:calculator"]);
    move("tool:terminal", 20, null);
    move("tool:terminal", 15, "action:lock");
    expect(order()).toEqual(START);

    release("tool:terminal");
    expect(lifted()).toBeNull();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("Esc puts it back, writes nothing, and stays in edit mode", () => {
    show();
    press("tool:terminal");
    move("tool:terminal", 40, "tool:calculator");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(lifted()).toBeNull();
    expect(order()).toEqual(START);
    expect(screen.getByRole("button", { name: "Done editing controls" })).toBeTruthy();

    release("tool:terminal");
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("ignores another pointer's release, and ends on its own", () => {
    show();
    press("tool:terminal");
    move("tool:terminal", 40, "tool:calculator");
    release("tool:terminal", 2);
    expect(lifted()).toBe("tool:terminal");
    expect(onUpdate).not.toHaveBeenCalled();

    release("tool:terminal");
    expect(lifted()).toBeNull();
    expect(lastSaved()).toEqual(["action:lock", "tool:calculator", "tool:terminal"]);
  });

  it("is not broken by a second pointer pressing another module", () => {
    show();
    press("tool:terminal");
    move("tool:terminal", 40, "tool:calculator");
    press("action:lock", 2);
    release("tool:terminal");
    expect(lifted()).toBeNull();
    expect(lastSaved()).toEqual(["action:lock", "tool:calculator", "tool:terminal"]);

    release("action:lock", 2);
    expect(onUpdate).toHaveBeenCalledTimes(1);
  });

  it("takes the pointer back when a reorder released it", () => {
    show();
    press("tool:terminal");
    expect(capture.set).toHaveBeenCalledTimes(1);
    capture.has.mockReturnValue(false);
    move("tool:terminal", 40, "tool:calculator");
    expect(capture.set).toHaveBeenCalledTimes(2);
    expect(capture.set).toHaveBeenLastCalledWith(1);
    expect(capture.set.mock.contexts[1]).toBe(cell("tool:terminal"));
  });

  it("drops where it is when a mouse moves with no button down", () => {
    show();
    press("tool:terminal");
    move("tool:terminal", 40, "tool:calculator");
    fireEvent.pointerMove(cell("tool:terminal"), {
      pointerId: 1,
      pointerType: "mouse",
      buttons: 0,
      clientX: 60,
      clientY: 10,
    });
    expect(lifted()).toBeNull();
    expect(lastSaved()).toEqual(["action:lock", "tool:calculator", "tool:terminal"]);
  });
});
