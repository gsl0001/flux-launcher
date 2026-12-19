// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HIGHLIGHT_MESSAGE, KEY_MESSAGE, MODE_MESSAGE, PARTS_MESSAGE, SELECT_MESSAGE, type Mode } from "../selectMessages";
import type { Painted } from "../shared";
import { useSelection } from "./useSelection";

const PAINTED: Painted = {
  color: "rgb(16, 32, 48)", background: "rgba(0, 0, 0, 0)", border: "rgb(0, 0, 0)", backdrop: null, behind: null,
  font: "Inter Variable", size: 16, weight: 600, radius: 0, opacity: 1,
};

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const setup = (mode: Mode = "select") => {
  const make = () => {
    const f = document.createElement("iframe");
    document.body.append(f);
    return f;
  };
  const launcher = make();
  const cards = make();
  const posts = {
    launcher: vi.spyOn(launcher.contentWindow!, "postMessage"),
    cards: vi.spyOn(cards.contentWindow!, "postMessage"),
  };
  const launcherRef = { current: launcher };
  const cardsRef = { current: cards };
  const onKey = vi.fn();
  const hook = renderHook(({ m }: { m: Mode }) => useSelection(launcherRef, cardsRef, m, onKey), { initialProps: { m: mode } });
  const from = (frame: HTMLIFrameElement | Window, data: unknown, origin = location.origin) =>
    act(() => {
      const source = frame instanceof HTMLIFrameElement ? frame.contentWindow : frame;
      window.dispatchEvent(new MessageEvent("message", { data, origin, source }));
    });
  return { launcher, cards, posts, hook, from, onKey };
};
const pick = (key: string) => ({ type: SELECT_MESSAGE, key, shared: [], painted: PAINTED });

describe("useSelection", () => {
  it("tells both frames the pointer mode, and again when it changes", () => {
    const { posts, hook } = setup();
    expect(posts.launcher).toHaveBeenCalledWith({ type: MODE_MESSAGE, mode: "select" }, location.origin);
    expect(posts.cards).toHaveBeenCalledWith({ type: MODE_MESSAGE, mode: "select" }, location.origin);
    hook.rerender({ m: "interact" });
    expect(posts.launcher).toHaveBeenLastCalledWith({ type: MODE_MESSAGE, mode: "interact" }, location.origin);
    expect(posts.cards).toHaveBeenLastCalledWith({ type: MODE_MESSAGE, mode: "interact" }, location.origin);
  });

  it("keeps the part a frame picks, and outlines it in that frame only", () => {
    const { cards, posts, hook, from } = setup();
    from(cards, pick("clock/time"));
    expect(hook.result.current.selection?.key).toBe("clock/time");
    expect(posts.cards).toHaveBeenLastCalledWith({ type: HIGHLIGHT_MESSAGE, key: "clock/time" }, location.origin);
    expect(posts.launcher).toHaveBeenLastCalledWith({ type: HIGHLIGHT_MESSAGE, key: null }, location.origin);
  });

  it("ignores a pick from the wrong frame or from another sender", () => {
    const { launcher, hook, from } = setup();
    from(launcher, pick("clock/time"));
    from(window, pick("clock/time"));
    expect(hook.result.current.selection).toBeNull();
  });

  it("lists each frame's parts, and repeats the mode and the outline to it", () => {
    const { cards, posts, hook, from } = setup();
    from(cards, pick("clock/time"));
    posts.cards.mockClear();
    from(cards, { type: PARTS_MESSAGE, keys: ["clock/time", "clock/date", "launcher/field"] });
    expect(hook.result.current.parts.cards).toEqual(["clock/time", "clock/date"]);
    expect(posts.cards).toHaveBeenCalledWith({ type: MODE_MESSAGE, mode: "select" }, location.origin);
    expect(posts.cards).toHaveBeenCalledWith({ type: HIGHLIGHT_MESSAGE, key: "clock/time", select: true, refresh: true }, location.origin);
  });

  it("asks the frame that owns the selection to pick it again when that frame lists its parts after a reload", () => {
    const { launcher, cards, posts, from } = setup();
    from(launcher, pick("launcher/field"));
    posts.launcher.mockClear();
    posts.cards.mockClear();
    from(launcher, { type: PARTS_MESSAGE, keys: ["launcher/field", "launcher/results"] });
    expect(posts.launcher).toHaveBeenCalledWith(
      { type: HIGHLIGHT_MESSAGE, key: "launcher/field", select: true, refresh: true },
      location.origin,
    );
    from(cards, { type: PARTS_MESSAGE, keys: ["clock/time"] });
    const highlights = posts.cards.mock.calls.map((c) => c[0]).filter((m) => m.type === HIGHLIGHT_MESSAGE);
    expect(highlights).toEqual([]);
  });

  it("only outlines the selection when the reloaded frame no longer renders it", () => {
    const { launcher, posts, from } = setup();
    from(launcher, pick("launcher/field"));
    posts.launcher.mockClear();
    from(launcher, { type: PARTS_MESSAGE, keys: ["launcher/results"] });
    expect(posts.launcher).toHaveBeenCalledWith({ type: HIGHLIGHT_MESSAGE, key: "launcher/field" }, location.origin);
    const picks = posts.launcher.mock.calls.map((c) => c[0]).filter((m) => m.select);
    expect(picks).toEqual([]);
  });

  it("asks the frame that renders a part to pick it", () => {
    const { posts, hook } = setup();
    act(() => hook.result.current.pick("launcher/field"));
    expect(posts.launcher).toHaveBeenLastCalledWith({ type: HIGHLIGHT_MESSAGE, key: "launcher/field", select: true }, location.origin);
  });

  it("outlines a hovered part in its frame, and keeps the selection's outline in the other", () => {
    const { cards, posts, hook, from } = setup();
    from(cards, pick("clock/time"));
    act(() => hook.result.current.hover("launcher/field"));
    expect(posts.launcher).toHaveBeenLastCalledWith({ type: HIGHLIGHT_MESSAGE, key: "launcher/field" }, location.origin);
    expect(posts.cards).toHaveBeenLastCalledWith({ type: HIGHLIGHT_MESSAGE, key: "clock/time" }, location.origin);
    act(() => hook.result.current.hover(null));
    expect(posts.launcher).toHaveBeenLastCalledWith({ type: HIGHLIGHT_MESSAGE, key: null }, location.origin);
  });

  it("answers a shell key a frame passes on, from either frame and nowhere else", () => {
    const { launcher, cards, from, onKey } = setup();
    from(cards, { type: KEY_MESSAGE, key: "escape" });
    from(launcher, { type: KEY_MESSAGE, key: "undo" });
    from(window, { type: KEY_MESSAGE, key: "redo" });
    from(cards, { type: KEY_MESSAGE, key: "redo" }, "https://example.invalid");
    from(cards, { type: KEY_MESSAGE, key: "paste" });
    expect(onKey.mock.calls).toEqual([["escape"], ["undo"]]);
  });

  it("takes a refresh of the picked part's values without touching the outlines, and drops one for any other part", () => {
    const { cards, posts, hook, from } = setup();
    from(cards, pick("clock/time"));
    posts.cards.mockClear();
    const red = { ...PAINTED, color: "rgb(255, 0, 0)" };
    from(cards, { ...pick("clock/time"), painted: red, shared: [{ kind: "color", token: "--w-text" }], refresh: true });
    expect(hook.result.current.selection).toEqual({ key: "clock/time", painted: red, shared: [{ kind: "color", token: "--w-text" }] });
    expect(posts.cards).not.toHaveBeenCalled();

    from(cards, { ...pick("clock/date"), refresh: true });
    expect(hook.result.current.selection?.key).toBe("clock/time");
    act(() => hook.result.current.clear());
    from(cards, { ...pick("clock/time"), refresh: true });
    expect(hook.result.current.selection).toBeNull();
  });

  it("forgets the selection and every outline on clear", () => {
    const { cards, posts, hook, from } = setup();
    from(cards, pick("clock/time"));
    act(() => hook.result.current.clear());
    expect(hook.result.current.selection).toBeNull();
    expect(posts.cards).toHaveBeenLastCalledWith({ type: HIGHLIGHT_MESSAGE, key: null }, location.origin);
  });
});
