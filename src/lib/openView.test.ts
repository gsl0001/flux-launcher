import { describe, expect, it } from "vitest";

import { resolveViewRequest, VIEWS, type FluxView } from "./openView";

describe("resolveViewRequest", () => {
  describe("while the overlay is down", () => {
    it("stores the request for the showing Rust is about to perform", () => {
      expect(resolveViewRequest("mission", "overlay", false)).toEqual({
        kind: "pending",
        view: "mission",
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
      expect(resolveViewRequest("mission", "overlay", true)).toEqual({
        kind: "switch",
        view: "mission",
      });
      expect(resolveViewRequest("overlay", "mission", true)).toEqual({
        kind: "switch",
        view: "overlay",
      });
      expect(resolveViewRequest("settings", "mission", true)).toEqual({
        kind: "switch",
        view: "settings",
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
      expect(resolveViewRequest("mission", "onboarding", true)).toEqual({ kind: "hide" });
      expect(resolveViewRequest("overlay", "onboarding", true)).toEqual({ kind: "hide" });
    });
  });

  describe("before anything has been decided", () => {
    // `loading` is the config-not-read-yet blank. Same reasoning as onboarding:
    // nothing is drawn to switch away from, and the branch behind it is unknown.
    it("toggles when up and does nothing when down", () => {
      expect(resolveViewRequest("mission", "loading", true)).toEqual({ kind: "hide" });
      expect(resolveViewRequest("mission", "loading", false)).toEqual({ kind: "ignore" });
    });
  });

  it("covers every view Rust can ask for", () => {
    // Guards against a view added to the union but never routed here.
    expect([...VIEWS]).toEqual(["overlay", "mission", "settings"] satisfies FluxView[]);
  });
});
