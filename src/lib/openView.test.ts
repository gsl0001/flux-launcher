import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The bridge is faked at module scope so `rememberView` can be asserted on the
 * invoke it makes — which is the whole of PA-49's frontend half.
 */
const calls: Array<{ cmd: string; args: unknown }> = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: unknown) => {
    calls.push({ cmd, args });
    return null;
  },
}));

import {
  parseViewRequest,
  rememberView,
  resolveViewRequest,
  stageIsConsumed,
  stageSnippet,
  takeStagedSnippet,
  VIEWS,
  type FluxView,
} from "./openView";

beforeEach(() => {
  calls.length = 0;
});

/**
 * PA-49: "Flux listens for the webview's process-failed condition and recreates
 * the main window, **preserving the current view**."
 *
 * Rust's record of the current view only ever saw the hotkey and tray requests
 * it made itself, so a user who pressed Ctrl+Space and then clicked through to
 * Settings came back to the launcher after a crash. This is the correction.
 */
describe("PA-49, telling Rust which view is on screen", () => {
  it("sends the view to set_current_view", async () => {
    rememberView("settings");
    await Promise.resolve();
    expect(calls).toEqual([{ cmd: "set_current_view", args: { view: "settings" } }]);
  });

  it("sends every view the union carries", async () => {
    for (const view of VIEWS) rememberView(view);
    await Promise.resolve();
    expect(calls.map((c) => (c.args as { view: string }).view)).toEqual([...VIEWS]);
  });
});

describe("the open-view payload (SN-10)", () => {
  it("still reads the bare view string builds sent before staging existed", () => {
    expect(parseViewRequest("overlay")).toEqual({ view: "overlay" });
    expect(parseViewRequest("settings")).toEqual({ view: "settings" });
  });

  it("reads the staged form Rust sends now", () => {
    expect(parseViewRequest({ view: "overlay", stage: { snippet: "sn-1" } })).toEqual({
      view: "overlay",
      stage: { snippet: "sn-1" },
    });
  });

  it("keeps the showing and drops a stage it cannot use", () => {
    // The view is still valid; only the extra is wrong. Opening nothing would
    // be the worse failure.
    for (const stage of [null, 7, "sn-1", {}, { snippet: 3 }, { snippet: "" }]) {
      expect(parseViewRequest({ view: "overlay", stage })).toEqual({ view: "overlay" });
    }
  });

  it("refuses a payload that names no view this build knows", () => {
    for (const payload of [null, undefined, 7, "workbench", {}, { view: "nope" }]) {
      expect(parseViewRequest(payload)).toBeNull();
    }
  });
});

describe("the staged snippet", () => {
  it("is taken once and then gone", () => {
    stageSnippet("sn-1");
    expect(takeStagedSnippet()).toBe("sn-1");
    // A showing consumes it; the next one must not re-ask the same question.
    expect(takeStagedSnippet()).toBeNull();
  });

  it("is empty when nothing staged one", () => {
    stageSnippet(null);
    expect(takeStagedSnippet()).toBeNull();
  });

  it("is discarded when the request it arrived on shows nothing", () => {
    stageSnippet(null);

    // The two requests that put nothing in front of the user.
    const hide = resolveViewRequest("overlay", "overlay", true);
    const ignore = resolveViewRequest("overlay", "onboarding", false);
    expect(hide.kind).toBe("hide");
    expect(ignore.kind).toBe("ignore");

    for (const action of [hide, ignore]) {
      expect(stageIsConsumed(action)).toBe(false);
      if (stageIsConsumed(action)) stageSnippet("sn-1");
    }
    // Nothing was staged, so the next unrelated showing opens on the launcher
    // rather than on a fill prompt for a snippet nobody just asked about.
    expect(takeStagedSnippet()).toBeNull();
  });

  it("is kept for the requests that do lead to a showing", () => {
    const pending = resolveViewRequest("overlay", "loading", false);
    const switched = resolveViewRequest("settings", "overlay", true);
    expect(pending.kind).toBe("pending");
    expect(switched.kind).toBe("switch");
    expect(stageIsConsumed(pending)).toBe(true);
    expect(stageIsConsumed(switched)).toBe(true);
  });
});

describe("resolveViewRequest", () => {
  describe("while the overlay is down", () => {
    it("stores the request for the showing Rust is about to perform", () => {
      expect(resolveViewRequest("settings", "overlay", false)).toEqual({
        kind: "pending",
        view: "settings",
      });
    });

    it("stores it even when it names the view that was last drawn", () => {
      // Not a toggle: there is nothing on screen to put away, and the previous
      // showing's view says nothing about what this one should draw.
      expect(resolveViewRequest("overlay", "overlay", false)).toEqual({
        kind: "pending",
        view: "overlay",
      });
    });
  });

  describe("while the overlay is up", () => {
    it("switches when a different view is asked for", () => {
      expect(resolveViewRequest("settings", "overlay", true)).toEqual({
        kind: "switch",
        view: "settings",
      });
      expect(resolveViewRequest("overlay", "settings", true)).toEqual({
        kind: "switch",
        view: "overlay",
      });
    });

    it("reads a request for the view already drawn as 'put it away'", () => {
      // The half that makes each hotkey a toggle rather than a one-way door.
      for (const view of VIEWS) {
        expect(resolveViewRequest(view, view, true)).toEqual({ kind: "hide" });
      }
    });
  });

  describe("while onboarding is on screen", () => {
    // The wizard ignores the view state entirely, so staging a view behind it
    // would go unseen until setup finished and then drop the user somewhere they
    // never asked to be. Worse, the second press would match that staged view and
    // read as "put it away", taking the wizard down mid-setup.
    it("never switches or stages a view", () => {
      for (const view of VIEWS) {
        expect(resolveViewRequest(view, "onboarding", true)).toEqual({ kind: "hide" });
        expect(resolveViewRequest(view, "onboarding", false)).toEqual({ kind: "ignore" });
      }
    });

    it("makes every hotkey a plain toggle, since no other view is reachable", () => {
      expect(resolveViewRequest("settings", "onboarding", true)).toEqual({ kind: "hide" });
      expect(resolveViewRequest("overlay", "onboarding", true)).toEqual({ kind: "hide" });
    });
  });

  describe("before anything has been decided", () => {
    // `loading` is the config-not-read-yet blank. Unlike onboarding there is
    // nothing drawn for a staged view to surface behind, so a request arriving
    // while the window is down must still be honoured — otherwise a hotkey
    // pressed during startup silently opens the launcher instead of what was
    // asked for.
    it("stages the request when down", () => {
      expect(resolveViewRequest("settings", "loading", false)).toEqual({
        kind: "pending",
        view: "settings",
      });
    });

    it("toggles when up, since there is no drawn view to switch away from", () => {
      expect(resolveViewRequest("settings", "loading", true)).toEqual({ kind: "hide" });
    });
  });

  /**
   * CL-15 / KB-1: `Ctrl+Alt+V` is a toggle like every other global shortcut,
   * and that is the whole reason clipboard mode is a view rather than a flag on
   * the launcher — a flag would compare equal to `overlay` and re-open it.
   */
  it("makes the clipboard shortcut a toggle of its own", () => {
    expect(resolveViewRequest("clipboard", "overlay", false)).toEqual({
      kind: "pending",
      view: "clipboard",
    });
    expect(resolveViewRequest("clipboard", "overlay", true)).toEqual({
      kind: "switch",
      view: "clipboard",
    });
    // The second press of `Ctrl+Alt+V` puts it away…
    expect(resolveViewRequest("clipboard", "clipboard", true)).toEqual({ kind: "hide" });
    // …and `Ctrl+Space` over an open clipboard view returns to the launcher
    // rather than hiding, because it is a different view.
    expect(resolveViewRequest("overlay", "clipboard", true)).toEqual({
      kind: "switch",
      view: "overlay",
    });
  });

  it("covers every view Rust can ask for", () => {
    // Guards against a view added to the union but never routed here.
    expect([...VIEWS]).toEqual(["overlay", "settings", "clipboard"] satisfies FluxView[]);
  });
});
