// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LAUNCHER_PARTS, WIDGET_CARDS, WIDGET_PARTS } from "../lib/themeContract";
import { installFrameSelect, keyFor, OVERLAY_TAG, renderedKeys } from "./frameSelect";
import { partSelector } from "./partCss";
import type { PartKey } from "./parts";
import { HIGHLIGHT_MESSAGE, KEY_MESSAGE, MODE_MESSAGE, PARTS_MESSAGE, SELECT_MESSAGE } from "./selectMessages";

const CARD = `
  <div data-widget-theme="slate">
    <div id="root" data-card="clock" data-part="card">
      <span data-part="surface"></span>
      <div data-part="face">
        <p id="time" data-part="time"><b id="digits">12:00</b><span id="ampm" data-part="meridiem">PM</span></p>
        <div id="date" data-part="date"></div>
      </div>
      <div id="nope" data-part="nope"></div>
      <div id="multi" data-part="tile workspace"></div>
    </div>
  </div>
  <p id="outside">caption</p>`;

const CLOCK_KEYS = ["clock/card", "clock/surface", "clock/face", "clock/time", "clock/meridiem", "clock/date", "clock/tile"];

let parent: { postMessage: ReturnType<typeof vi.fn> };
let stop: (() => void) | undefined;

const fromShell = (data: unknown, source: unknown = parent) =>
  window.dispatchEvent(new MessageEvent("message", { data, origin: location.origin, source: source as Window }));
const sent = (type: string) => parent.postMessage.mock.calls.map((c) => c[0]).filter((m) => m.type === type);
const el = (id: string) => document.getElementById(id)!;
const click = (target: Element) => target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
const move = (target: Element) => target.dispatchEvent(new Event("pointermove", { bubbles: true }));
const overlay = () => document.querySelector<HTMLElement>(OVERLAY_TAG);

beforeEach(() => {
  document.body.innerHTML = CARD;
  parent = { postMessage: vi.fn() };
  vi.spyOn(window, "parent", "get").mockReturnValue(parent as unknown as Window);
});

afterEach(() => {
  stop?.();
  stop = undefined;
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("keyFor", () => {
  it("takes the nearest part and its card", () => {
    expect(keyFor(el("digits"), "widget")?.key).toBe("clock/time");
    expect(keyFor(el("ampm"), "widget")?.key).toBe("clock/meridiem");
    expect(keyFor(el("root"), "widget")?.key).toBe("clock/card");
  });

  it("uses the first of several names", () => {
    expect(keyFor(el("multi"), "widget")?.key).toBe("clock/tile");
  });

  it("ignores names outside the contract and elements outside any part", () => {
    expect(keyFor(el("nope"), "widget")).toBeNull();
    expect(keyFor(el("outside"), "widget")).toBeNull();
  });

  it("reads data-lpart in the launcher, and only there", () => {
    document.body.innerHTML = '<div data-lpart="field"><input id="in" data-lpart="field-input" /></div><i id="odd" data-lpart="nope"></i>';
    expect(keyFor(el("in"), "launcher")?.key).toBe("launcher/field-input");
    expect(keyFor(el("odd"), "launcher")).toBeNull();
    expect(keyFor(el("in"), "widget")).toBeNull();
  });
});

describe("renderedKeys", () => {
  it("lists each rendered part once, in document order", () => {
    expect(renderedKeys(document, "widget")).toEqual(CLOCK_KEYS);
  });
});

describe("installFrameSelect", () => {
  it("posts the rendered parts at once, and again when they change", async () => {
    stop = installFrameSelect("widget");
    expect(sent(PARTS_MESSAGE)).toEqual([{ type: PARTS_MESSAGE, keys: CLOCK_KEYS }]);
    const divider = document.createElement("span");
    divider.setAttribute("data-part", "divider");
    el("root").append(divider);
    await new Promise((r) => setTimeout(r, 120));
    const all = sent(PARTS_MESSAGE);
    expect(all).toHaveLength(2);
    expect(all[1].keys).toContain("clock/divider");
  });

  it("reads the backdrop from the part itself and what is behind it from its parent", () => {
    el("root").style.backgroundColor = "rgb(255, 255, 255)";
    el("time").style.backgroundColor = "rgb(0, 0, 0)";
    stop = installFrameSelect("widget");
    click(el("digits"));
    expect(sent(SELECT_MESSAGE)[0].painted).toMatchObject({ backdrop: "rgb(0, 0, 0)", behind: "rgb(255, 255, 255)" });
  });

  it("swallows a click in Select mode and posts the part it picked", () => {
    stop = installFrameSelect("widget");
    const reached = vi.fn();
    el("digits").addEventListener("click", reached);
    click(el("digits"));
    expect(reached).not.toHaveBeenCalled();
    const [picked] = sent(SELECT_MESSAGE);
    expect(picked.key).toBe("clock/time");
    expect(Array.isArray(picked.shared)).toBe(true);
    expect(typeof picked.painted.color).toBe("string");
  });

  it("passes Escape and the undo keys to the shell in Select mode, and lets other keys through", () => {
    stop = installFrameSelect("widget");
    const reached = vi.fn();
    el("digits").addEventListener("keydown", reached);
    const press = (key: string, ctrlKey = false) =>
      el("digits").dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey, bubbles: true, cancelable: true }));
    expect(press("Escape")).toBe(false);
    expect(press("z", true)).toBe(false);
    expect(press("a")).toBe(true);
    expect(reached).toHaveBeenCalledTimes(1);
    expect(sent(KEY_MESSAGE)).toEqual([{ type: KEY_MESSAGE, key: "escape" }, { type: KEY_MESSAGE, key: "undo" }]);

    fromShell({ type: MODE_MESSAGE, mode: "interact" });
    expect(press("Escape")).toBe(true);
    expect(sent(KEY_MESSAGE)).toHaveLength(2);
  });

  it("lets clicks through in Interact mode, without an overlay", () => {
    stop = installFrameSelect("widget");
    expect(overlay()).not.toBeNull();
    fromShell({ type: MODE_MESSAGE, mode: "interact" });
    expect(overlay()).toBeNull();
    const reached = vi.fn();
    el("digits").addEventListener("click", reached);
    click(el("digits"));
    expect(reached).toHaveBeenCalledTimes(1);
    expect(sent(SELECT_MESSAGE)).toEqual([]);
    fromShell({ type: MODE_MESSAGE, mode: "select" });
    expect(overlay()).not.toBeNull();
  });

  it("outlines and labels the part under the pointer", () => {
    stop = installFrameSelect("widget");
    move(el("digits"));
    const shadow = overlay()!.shadowRoot!;
    expect(shadow.querySelector('[data-fb-box="hover"]')).not.toBeNull();
    expect(shadow.textContent).toContain("Clock › time");
    move(el("outside"));
    expect(shadow.querySelector('[data-fb-box="hover"]')).toBeNull();
  });

  it("draws the overlay where no contract selector reaches it", () => {
    const before = document.querySelectorAll("[data-part]").length;
    stop = installFrameSelect("widget");
    move(el("digits"));
    const host = overlay()!;
    const keys: PartKey[] = [
      ...WIDGET_CARDS.flatMap((c) => WIDGET_PARTS.map((p) => `${c}/${p}` as PartKey)),
      ...LAUNCHER_PARTS.map((p) => `launcher/${p}` as PartKey),
    ];
    for (const key of keys) expect(host.matches(partSelector(key))).toBe(false);
    expect(host.closest("[data-part], [data-lpart], [data-card], [data-region], [data-layout], [data-widget-theme]")).toBeNull();
    expect(Array.from(host.attributes).filter((a) => a.name.startsWith("data-"))).toEqual([]);
    expect(host.shadowRoot!.querySelectorAll("[data-part], [data-lpart], [data-card], [data-region]")).toHaveLength(0);
    expect(document.querySelectorAll("[data-part]").length).toBe(before);
  });

  it("outlines every element of a part the shell names, and picks it when asked", () => {
    stop = installFrameSelect("widget");
    fromShell({ type: HIGHLIGHT_MESSAGE, key: "clock/time" });
    const shadow = overlay()!.shadowRoot!;
    expect(shadow.querySelectorAll('[data-fb-box="highlight"]')).toHaveLength(1);
    expect(sent(SELECT_MESSAGE)).toEqual([]);
    fromShell({ type: HIGHLIGHT_MESSAGE, key: "clock/time", select: true });
    expect(sent(SELECT_MESSAGE)[0].key).toBe("clock/time");
    fromShell({ type: HIGHLIGHT_MESSAGE, key: null });
    expect(shadow.querySelectorAll('[data-fb-box="highlight"]')).toHaveLength(0);
  });

  it("picks a part again quietly when the shell asks for a refresh pick, and tracks it", async () => {
    stop = installFrameSelect("widget");
    const scrolled = vi.fn();
    el("time").scrollIntoView = scrolled;
    fromShell({ type: HIGHLIGHT_MESSAGE, key: "clock/time", select: true, refresh: true });
    expect(sent(SELECT_MESSAGE)).toEqual([expect.objectContaining({ key: "clock/time", refresh: true })]);
    expect(scrolled).not.toHaveBeenCalled();
    const style = document.createElement("style");
    style.textContent = "#time { color: rgb(255, 0, 0); }";
    document.body.append(style);
    await new Promise((r) => setTimeout(r, 50));
    expect(sent(SELECT_MESSAGE)[1]).toMatchObject({ key: "clock/time", refresh: true, painted: { color: "rgb(255, 0, 0)" } });
  });

  describe("when the theme changes under a picked part", () => {
    const frame = () => new Promise((r) => setTimeout(r, 50));
    const restyle = (css: string) => {
      const style = document.createElement("style");
      style.textContent = css;
      document.body.append(style);
      return style;
    };

    it("reads the part again and posts it as a refresh of the same pick", async () => {
      stop = installFrameSelect("widget");
      click(el("digits"));
      const style = restyle("#time { color: rgb(255, 0, 0); }");
      await frame();
      const [, again] = sent(SELECT_MESSAGE);
      expect(again).toMatchObject({ key: "clock/time", refresh: true, painted: { color: "rgb(255, 0, 0)" } });

      style.textContent = "#time { color: rgb(0, 0, 255); }";
      await frame();
      expect(sent(SELECT_MESSAGE)[2].painted.color).toBe("rgb(0, 0, 255)");
    });

    it("posts nothing when the part reads the same", async () => {
      stop = installFrameSelect("widget");
      click(el("digits"));
      restyle("#date { color: rgb(255, 0, 0); }");
      await frame();
      expect(sent(SELECT_MESSAGE)).toHaveLength(1);
    });

    it("posts nothing once the pick is in another frame or gone", async () => {
      stop = installFrameSelect("widget");
      fromShell({ type: HIGHLIGHT_MESSAGE, key: "clock/time", select: true });
      fromShell({ type: HIGHLIGHT_MESSAGE, key: null });
      restyle("#time { color: rgb(255, 0, 0); }");
      await frame();
      expect(sent(SELECT_MESSAGE)).toHaveLength(1);
    });

    it("keeps the pick while the shell outlines a hovered part", async () => {
      stop = installFrameSelect("widget");
      click(el("digits"));
      fromShell({ type: HIGHLIGHT_MESSAGE, key: "clock/date" });
      restyle("#time { color: rgb(255, 0, 0); }");
      await frame();
      expect(sent(SELECT_MESSAGE)[1]).toMatchObject({ key: "clock/time", refresh: true });
    });
  });

  it("ignores another frame's parts and other senders", () => {
    stop = installFrameSelect("widget");
    fromShell({ type: HIGHLIGHT_MESSAGE, key: "launcher/field", select: true });
    fromShell({ type: HIGHLIGHT_MESSAGE, key: "clock/time", select: true }, window);
    fromShell({ type: MODE_MESSAGE, mode: "interact" }, {});
    expect(sent(SELECT_MESSAGE)).toEqual([]);
    expect(overlay()).not.toBeNull();
  });

  it("stops cleanly", () => {
    stop = installFrameSelect("widget");
    stop();
    stop = undefined;
    expect(overlay()).toBeNull();
    const reached = vi.fn();
    el("digits").addEventListener("click", reached);
    click(el("digits"));
    expect(reached).toHaveBeenCalledTimes(1);
  });
});
