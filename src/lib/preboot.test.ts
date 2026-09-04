// @vitest-environment jsdom
//
// The buffer is a DOM element by construction — it has to exist in the HTML
// before any module runs — so this is one of the few suites that needs a
// document. The file-level pragma is the convention here (see
// `dragRegion.test.tsx`): the rest of the suites are pure and run in node.

import { afterEach, describe, expect, it } from "vitest";

import { PREBOOT_ID, drain, isArmed } from "./preboot";

interface PrebootWindow {
  __fluxPreboot?: { value: string; drained?: boolean };
}

/** Recreates what `index.html` puts in the document before any module runs. */
function arm(typed: string) {
  const input = document.createElement("input");
  input.id = PREBOOT_ID;
  input.value = typed;
  document.body.append(input);
  (window as PrebootWindow).__fluxPreboot = { value: typed };
}

afterEach(() => {
  document.getElementById(PREBOOT_ID)?.remove();
  delete (window as PrebootWindow).__fluxPreboot;
});

describe("the pre-hydration buffer", () => {
  it("replays what was typed before the app mounted", () => {
    arm("chr");
    expect(drain()).toBe("chr");
  });

  /**
   * The element must go even when it caught nothing. Left in the DOM it keeps
   * the keyboard, and every keystroke after mount lands in an invisible input
   * instead of the search field — which is a worse bug than the one the buffer
   * fixes, because it never recovers.
   */
  it("retires the element whether or not it caught anything", () => {
    arm("");
    expect(isArmed()).toBe(true);
    drain();
    expect(isArmed()).toBe(false);
  });

  it("retires the element even when it caught something", () => {
    arm("chr");
    drain();
    expect(isArmed()).toBe(false);
  });

  /**
   * React's StrictMode runs effects twice in development. A second drain must
   * not replay the same characters into a field that already has them.
   */
  it("replays once, however many times it is called", () => {
    arm("chr");
    expect(drain()).toBe("chr");
    expect(drain()).toBe("");
    expect(drain()).toBe("");
  });

  it("reports nothing when the user did not type in the gap", () => {
    arm("");
    expect(drain()).toBe("");
  });

  /** A build that lost the inline script must degrade to "no buffering", not to
   *  a crash on every showing. */
  it("survives a document with no buffer at all", () => {
    expect(drain()).toBe("");
    expect(isArmed()).toBe(false);
  });

  /** The element can be present while the script that publishes the value is
   *  not — a partially-applied edit to `index.html`. Still no crash. */
  it("survives the element without its script", () => {
    const input = document.createElement("input");
    input.id = PREBOOT_ID;
    document.body.append(input);
    expect(drain()).toBe("");
    expect(isArmed()).toBe(false);
  });
});
