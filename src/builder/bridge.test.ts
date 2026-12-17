// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { THEMES_CHANGED_EVENT } from "../lib/commands";
import { BOARD_MESSAGE, builderTheme, CSS_MESSAGE, listenForTheme, themeSender } from "./bridge";
import { installFakeBackend } from "./fakeBackend";

const w = window as unknown as { __fluxUserThemes: unknown[]; __fluxEmit: (e: string, p: unknown) => void };

describe("frame side", () => {
  let stop: () => void;
  beforeEach(() => {
    installFakeBackend({ theme: "user:builder", userThemes: [builderTheme("")] });
    stop = listenForTheme();
  });
  afterEach(() => {
    stop();
    vi.restoreAllMocks();
  });

  const post = (data: unknown, source: unknown = window.parent, origin = location.origin) =>
    window.dispatchEvent(new MessageEvent("message", { data, origin, source: source as Window }));

  it("validates the text, swaps it into list_widget_themes and announces it", () => {
    const emit = vi.spyOn(w, "__fluxEmit");
    post({ type: CSS_MESSAGE, text: "/*\n * base: carbon\n * format: 2\n */\n.a{color:red}" });
    expect(w.__fluxUserThemes[0]).toMatchObject({ id: "user:builder", base: "carbon", refused: null });
    expect(emit).toHaveBeenCalledWith(THEMES_CHANGED_EVENT, null);
  });

  it("paints a refused file the way Flux does: no CSS, the reason kept", () => {
    post({ type: CSS_MESSAGE, text: ".a{background:url(https://x.test/a.png)}" });
    expect(w.__fluxUserThemes[0]).toMatchObject({ css: "", refused: expect.any(String) });
  });

  it("ignores other origins, other senders and other messages", () => {
    const before = structuredClone(w.__fluxUserThemes[0]);
    post({ type: CSS_MESSAGE, text: ".b{}" }, window.parent, "https://evil.test");
    post({ type: CSS_MESSAGE, text: ".b{}" }, {});
    post({ type: "other", text: ".b{}" });
    post({ type: CSS_MESSAGE, text: 7 });
    expect(w.__fluxUserThemes[0]).toEqual(before);
  });

  it("names the board message the card board posts", () => {
    expect(BOARD_MESSAGE).toBe("flux-builder:board");
  });
});

describe("shell side", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("sends the latest text to every frame once, 250 ms after the last change", () => {
    const a = { postMessage: vi.fn() };
    const b = { postMessage: vi.fn() };
    const send = themeSender(() => [a, b] as unknown as Window[]);
    send("one");
    send("two");
    vi.advanceTimersByTime(249);
    expect(a.postMessage).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(a.postMessage).toHaveBeenCalledTimes(1);
    expect(a.postMessage).toHaveBeenCalledWith({ type: CSS_MESSAGE, text: "two" }, location.origin);
    expect(b.postMessage).toHaveBeenCalledTimes(1);
  });

  it("can send at once, for a frame that has just loaded", () => {
    const a = { postMessage: vi.fn() };
    const send = themeSender(() => [a] as unknown as Window[]);
    send.now("x");
    expect(a.postMessage).toHaveBeenCalledTimes(1);
  });
});
