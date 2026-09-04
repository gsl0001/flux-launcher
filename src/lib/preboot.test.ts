// @vitest-environment jsdom
//
// The buffer is a DOM element by construction — it has to exist in the HTML
// before any module runs — so this is one of the few suites that needs a
// document. The file-level pragma is the convention here (see
// `dragRegion.test.tsx`): the rest of the suites are pure and run in node.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { HIGH_CONTRAST_KEY, applyHighContrast } from "./appearance";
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

/**
 * AX-6's other pre-paint job. Read out of `public/preboot.js` and evaluated
 * rather than reimplemented here, because a copy of that script in this file
 * could pass while the shipped one did nothing.
 */
describe("the pre-paint high-contrast attribute", () => {
  // From the project root: vitest serves this module over http, so
  // `import.meta.url` is not a file URL to resolve against.
  const script = readFileSync(resolve(process.cwd(), "public/preboot.js"), "utf8");

  const run = () => {
    document.documentElement.removeAttribute("data-high-contrast");
    new Function(script)();
  };

  // A minimal `localStorage`, installed for the reason `Onboarding.steps`
  // installs one: this jsdom build's own is not a working Storage.
  beforeEach(() => {
    const store = new Map<string, string>();
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
        clear: () => store.clear(),
      },
    });
  });

  afterEach(() => {
    document.documentElement.removeAttribute("data-high-contrast");
  });

  it("writes the attribute before anything is fetched or mounted", () => {
    applyHighContrast(document.documentElement, "always");
    run();
    expect(document.documentElement.getAttribute("data-high-contrast")).toBe("always");
  });

  it("writes nothing when the last answer was auto", () => {
    applyHighContrast(document.documentElement, "auto");
    run();
    expect(document.documentElement.hasAttribute("data-high-contrast")).toBe(false);
  });

  it("keeps the stored answer while the config is still loading", () => {
    applyHighContrast(document.documentElement, "always");
    applyHighContrast(document.documentElement, undefined);
    expect(document.documentElement.getAttribute("data-high-contrast")).toBe("always");
    run();
    expect(document.documentElement.getAttribute("data-high-contrast")).toBe("always");
  });

  it("agrees with the key the app writes", () => {
    expect(script).toContain(HIGH_CONTRAST_KEY);
  });
});
