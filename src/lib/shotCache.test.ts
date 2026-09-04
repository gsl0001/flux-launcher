import { afterEach, describe, expect, it } from "vitest";

import {
  asked,
  forgetAll,
  markAsked,
  recall,
  remember,
  shotKey,
  RECAPTURE_FLOOR_MS,
} from "./shotCache";

afterEach(forgetAll);

const window = (over: Partial<{ hwnd: number; exe: string }> = {}) => ({
  hwnd: 0x1234,
  exe: "C:\\Program Files\\Chrome\\chrome.exe",
  ...over,
});

describe("the shot cache's key", () => {
  /** WS-28's acceptance: the recycled-handle hazard the cache's old note
   *  recorded. Windows hands the same HWND to a new window, and its picture
   *  must not be the previous tenant's. */
  it("does not return one window's picture for another at the same handle", () => {
    remember(shotKey(window()), "data:image/jpeg;base64,chrome");

    // Same handle, a different program: a stranger.
    expect(recall(shotKey(window({ exe: "C:\\Windows\\explorer.exe" })))).toBeNull();
    // The window it was actually taken of.
    expect(recall(shotKey(window()))).toBe("data:image/jpeg;base64,chrome");
  });

  /** WS-41 keeps the title out of an identity key, and this is why it matters
   *  here: a browser's title is its current tab and an editor's is its current
   *  file, so a title in the key would make a window that has been used at all
   *  miss its own picture — and a minimized tile that had a good one would fall
   *  back to a bare icon. */
  it("still returns a window's picture after its title has changed", () => {
    // Callers hand `shotKey` a whole window, title and all; it must not read it.
    type Window = { hwnd: number; exe: string; title: string };
    const onGitHub: Window = { hwnd: 0x1234, exe: "C:\\chrome.exe", title: "GitHub" };
    const onGmail: Window = { ...onGitHub, title: "Gmail" };

    remember(shotKey(onGitHub), "data:image/jpeg;base64,chrome");

    expect(recall(shotKey(onGmail))).toBe("data:image/jpeg;base64,chrome");
  });

  it("does not return the same window's picture at a different handle", () => {
    remember(shotKey(window()), "data:image/jpeg;base64,chrome");
    expect(recall(shotKey(window({ hwnd: 0x9999 })))).toBeNull();
  });

  /** The executable half is case-folded: Windows paths are, and the same window
   *  reported as `C:\` once and `c:\` the next time is still the same window. */
  it("ignores the case of the executable path", () => {
    remember(shotKey(window()), "data:image/jpeg;base64,chrome");
    expect(recall(shotKey(window({ exe: "c:\\program files\\chrome\\CHROME.EXE" })))).toBe(
      "data:image/jpeg;base64,chrome",
    );
  });

});

describe("the re-capture floor", () => {
  /** Bounded by age, not by count. A count would silently un-floor the oldest
   *  entries on a desk with more windows than the cap — which is exactly the
   *  desk where a refresh pass costs the most. */
  it("floors every window on a desk with more of them than the picture cache holds", () => {
    const now = Date.now();
    const keys = Array.from({ length: 70 }, (_, i) => shotKey(window({ hwnd: i })));
    for (const key of keys) markAsked(key, now);

    expect(asked().size).toBe(70);
    for (const key of keys) {
      expect(now - (asked().get(key) ?? -Infinity)).toBeLessThan(RECAPTURE_FLOOR_MS);
    }
  });

  it("forgets a stamp that is too old to say no to anything", () => {
    const stale = shotKey(window({ hwnd: 1 }));
    const fresh = shotKey(window({ hwnd: 2 }));
    const now = Date.now();

    markAsked(stale, now - RECAPTURE_FLOOR_MS);
    markAsked(fresh, now - 100);
    // Any later stamp sweeps what the floor can no longer hold back.
    markAsked(shotKey(window({ hwnd: 3 })), now);

    expect(asked().has(stale)).toBe(false);
    expect(asked().has(fresh)).toBe(true);
  });
});

describe("the shot cache", () => {
  it("recalls nothing for a window it has never seen", () => {
    expect(recall(shotKey(window()))).toBeNull();
  });

  it("replaces a window's picture rather than keeping both", () => {
    const key = shotKey(window());
    remember(key, "data:image/jpeg;base64,first");
    remember(key, "data:image/jpeg;base64,second");
    expect(recall(key)).toBe("data:image/jpeg;base64,second");
  });

  /** Bounded, so a long session churning windows cannot hold hundreds of
   *  JPEGs. The oldest capture is the one that goes. */
  it("evicts the least recently captured window once it is full", () => {
    const keys = Array.from({ length: 61 }, (_, i) => shotKey(window({ hwnd: i })));
    for (const key of keys) remember(key, "data:image/jpeg;base64,x");

    expect(recall(keys[0])).toBeNull();
    expect(recall(keys[1])).toBe("data:image/jpeg;base64,x");
    expect(recall(keys[60])).toBe("data:image/jpeg;base64,x");
  });
});
