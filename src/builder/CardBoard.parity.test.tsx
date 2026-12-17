// @vitest-environment jsdom
//
// The card board repeats WidgetWindow's paint path without its window code. A
// new attribute on one wrapper must fail here until the other has it.
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WidgetWindow } from "../views/WidgetWindow";
import { CardBoard } from "./CardBoard";
import { installFakeBackend } from "./fakeBackend";

const names = (el: Element, prefix: string) =>
  el.getAttributeNames().filter((n) => n.startsWith(prefix)).sort();

describe("CardBoard against WidgetWindow", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
        unobserve() {}
      },
    );
    installFakeBackend({
      theme: "user:builder",
      userThemes: [
        { id: "user:builder", name: "b", hint: "", base: "carbon", css: "", format: 2, refused: null },
      ],
    });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it("sets the same data attributes on a card's wrapper and root", async () => {
    const win = render(<WidgetWindow />);
    await waitFor(() => expect(win.container.querySelector('[data-user-theme="builder"]')).not.toBeNull());
    const windowWrapper = win.container.querySelector("[data-widget-theme]")!;
    const windowRoot = win.container.querySelector('[data-card="clock"]')!;
    const windowPart = win.container.querySelector('[data-card="clock"] [data-part~="card"], [data-part~="card"][data-card="clock"]')!;
    const windowAttrs = {
      wrapper: names(windowWrapper, "data-"),
      root: names(windowRoot, "data-"),
      part: names(windowPart, "data-"),
    };
    win.unmount();

    const board = render(<CardBoard />);
    await waitFor(() => expect(board.container.querySelector('[data-user-theme="builder"]')).not.toBeNull());
    const boardWrapper = board.container.querySelector('[data-widget-theme]')!;
    const boardRoot = board.container.querySelector('[data-card="clock"]')!;
    const boardPart = board.container.querySelector('[data-card="clock"] [data-part~="card"], [data-part~="card"][data-card="clock"]')!;

    // The window's wrapper also carries the key-equivalent marker for its click
    // handling; the board has no click handling to mark.
    const wrapperOnly = windowAttrs.wrapper.filter((n) => n !== "data-flux-key-equivalent");
    for (const required of ["data-widget-theme", "data-user-theme", "data-shape"]) {
      expect(wrapperOnly).toContain(required);
    }
    expect(names(boardWrapper, "data-")).toEqual(wrapperOnly);
    expect(names(boardRoot, "data-")).toEqual(windowAttrs.root);
    expect(names(boardPart, "data-")).toEqual(windowAttrs.part);
  });
});
