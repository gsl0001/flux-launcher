import { describe, expect, it } from "vitest";

import { SUGGESTED_PINS, suggestPins } from "./suggestPins";
import type { AppEntry } from "./commands";

const app = (name: string, path = `C:\\${name}.lnk`): AppEntry => ({
  name,
  path,
  target: path,
  icon: null,
  kind: "win32",
});

describe("suggestPins", () => {
  it("matches loosely and keeps the suggestion order, not the index order", () => {
    const apps = [app("Windows Terminal"), app("Google Chrome"), app("Visual Studio Code")];
    expect(suggestPins(apps)).toEqual([
      "C:\\Visual Studio Code.lnk",
      "C:\\Google Chrome.lnk",
      "C:\\Windows Terminal.lnk",
    ]);
  });

  it("is case-insensitive against the app name", () => {
    expect(suggestPins([app("GOOGLE CHROME")])).toEqual(["C:\\GOOGLE CHROME.lnk"]);
  });

  it("skips a suggestion that is not installed rather than leaving a hole", () => {
    expect(suggestPins([app("Google Chrome")])).toEqual(["C:\\Google Chrome.lnk"]);
    expect(suggestPins([])).toEqual([]);
  });

  it("takes the first match when several apps contain the same needle", () => {
    const apps = [app("Chrome Canary"), app("Google Chrome")];
    expect(suggestPins(apps, ["chrome"])).toEqual(["C:\\Chrome Canary.lnk"]);
  });

  it("never repeats a path across two suggestions", () => {
    const terminal = app("Windows Terminal");
    expect(suggestPins([terminal], ["terminal", "windows"])).toEqual([terminal.path]);
  });

  it("offers no more pins than there are suggestions", () => {
    const apps = SUGGESTED_PINS.map((needle) => app(needle));
    expect(suggestPins(apps)).toHaveLength(SUGGESTED_PINS.length);
  });
});
