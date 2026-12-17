// @vitest-environment jsdom
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WIDGET_CARDS, WIDGET_REGIONS } from "../lib/themeContract";
import { CardBoard } from "./CardBoard";
import { installFakeBackend } from "./fakeBackend";

describe("CardBoard", () => {
  beforeEach(() => {
    installFakeBackend({
      theme: "user:builder",
      userThemes: [
        { id: "user:builder", name: "b", hint: "", base: "carbon", css: '[data-card="clock"]{--w-shape:circle}', format: 2, refused: null },
      ],
    });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it("renders every card in its own wrapper, painted like a widget window", async () => {
    const { container } = render(<CardBoard />);
    await waitFor(() => expect(container.querySelectorAll("[data-widget-theme]").length).toBe(WIDGET_CARDS.length));
    for (const wrapper of container.querySelectorAll<HTMLElement>("[data-widget-theme]")) {
      expect(wrapper.dataset.widgetTheme).toBe("carbon");
      expect(wrapper.dataset.userTheme).toBe("builder");
      expect(wrapper.dataset.shape).toMatch(/^(rect|rounded|circle)$/);
    }
    expect(container.querySelectorAll("style").length).toBe(1);
  });

  it("marks each card's regions", async () => {
    const { container } = render(<CardBoard />);
    await waitFor(() => expect(container.querySelector('[data-card="clock"]')).not.toBeNull());
    for (const card of WIDGET_CARDS) {
      const root = container.querySelector(`[data-card="${card}"]`)!;
      const marked = [...root.querySelectorAll("[data-region]")].map((e) => e.getAttribute("data-region"));
      for (const name of marked) expect(WIDGET_REGIONS[card]).toContain(name);
    }
  });

  it("posts its size, each card's size and the resolved tokens to the shell", async () => {
    const parent = { postMessage: vi.fn() };
    vi.spyOn(window, "parent", "get").mockReturnValue(parent as unknown as Window);
    render(<CardBoard />);
    await waitFor(() => expect(parent.postMessage).toHaveBeenCalled());
    const [msg, origin] = parent.postMessage.mock.calls[parent.postMessage.mock.calls.length - 1];
    expect(origin).toBe(location.origin);
    expect(msg.type).toBe("flux-builder:board");
    expect(Object.keys(msg.sizes).sort()).toEqual([...WIDGET_CARDS].sort());
    expect(msg.tokens).toHaveProperty("--w-bg");
  });
});
