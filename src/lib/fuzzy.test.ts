import { describe, expect, it } from "vitest";

import { fuzzy, fuzzyScored, wordAnchored, words } from "./fuzzy";

const self = (s: string) => s;

describe("fuzzy", () => {
  it("matches a subsequence spread across the string", () => {
    expect(fuzzy("vsc", ["Visual Studio Code"], self)).toEqual([
      "Visual Studio Code",
    ]);
  });

  it("is case-insensitive in both directions", () => {
    expect(fuzzy("VSC", ["visual studio code"], self)).toEqual([
      "visual studio code",
    ]);
    expect(fuzzy("noteP", ["Notepad"], self)).toEqual(["Notepad"]);
  });

  it("returns the original order for an empty query", () => {
    const items = ["Zed", "Atom", "Vim"];
    expect(fuzzy("", items, self)).toEqual(items);
    expect(fuzzy("   ", items, self)).toEqual(items);
  });

  it("excludes items the query is not a subsequence of", () => {
    expect(
      fuzzy("vsc", ["Notepad", "Visual Studio Code", "Paint"], self),
    ).toEqual(["Visual Studio Code"]);
    expect(fuzzy("xyz", ["Notepad"], self)).toEqual([]);
  });

  it("ranks word-boundary matches above mid-word ones", () => {
    // "v" starts a word in "Visual Studio Code"; in "Advisory Tools" both
    // matched characters sit mid-word.
    expect(fuzzy("vs", ["Advisory Tools", "Visual Studio Code"], self)).toEqual([
      "Visual Studio Code",
      "Advisory Tools",
    ]);
  });

  it("finds the word-boundary match even when an earlier one exists", () => {
    // Greedy first-occurrence matching takes the `s` inside "Visual" and scores
    // "Visual Studio" below "Paste"; the "St" in "Studio" is the real match.
    expect(fuzzy("st", ["Paste", "Visual Studio"], self)).toEqual([
      "Visual Studio",
      "Paste",
    ]);
  });

  it("still matches when skipping to a word boundary would break the match", () => {
    // The only `b` that completes "ab" follows the mid-word `a` in "Grab";
    // jumping to the boundary `a` in "Alt" would dead-end.
    expect(fuzzy("ab", ["Grab Alt"], self)).toEqual(["Grab Alt"]);
  });

  it("ranks consecutive matches above scattered ones", () => {
    // Neither match starts a word, so only the adjacency bonus separates them:
    // "Runner" has "un" adjacent, "Ruination" spells it u-i-n.
    expect(fuzzy("un", ["Ruination", "Runner"], self)).toEqual([
      "Runner",
      "Ruination",
    ]);
  });

  it("reads the haystack through the key function", () => {
    const items = [{ label: "Steam" }, { label: "Slack" }];
    expect(fuzzy("slk", items, (i) => i.label)).toEqual([{ label: "Slack" }]);
  });

  it("keeps the input order between equally scored items", () => {
    expect(fuzzy("a", ["a b", "a c"], self)).toEqual(["a b", "a c"]);
  });

  it("ranks a compact match above one spread across a long name", () => {
    // Neither starts a word for "cd", so only how far apart the two matched
    // characters sit can separate them.
    expect(fuzzy("cd", ["Cloud Sync Daemon", "Cdx"], self)).toEqual([
      "Cdx",
      "Cloud Sync Daemon",
    ]);
  });

  it("ranks a name starting with the query above one matching mid-name", () => {
    // Both have "ex" at a word boundary; only one of them opens with it.
    expect(fuzzy("ex", ["Media Explorer", "Explorer"], self)).toEqual([
      "Explorer",
      "Media Explorer",
    ]);
  });

  it("prefers the shorter of two otherwise identical matches", () => {
    // Same match, same position, same boundaries — only length differs.
    expect(fuzzy("note", ["Notepad Configuration Utility", "Notepad"], self)).toEqual([
      "Notepad",
      "Notepad Configuration Utility",
    ]);
  });

  it("does not mutate the input array", () => {
    const items = ["Notepad", "Code"];
    fuzzy("o", items, self);
    expect(items).toEqual(["Notepad", "Code"]);
  });
});

describe("fuzzyScored", () => {
  const items = ["Visual Studio Code", "Discord", "Paste"];

  it("returns each surviving item with the score that ranked it", () => {
    const scored = fuzzyScored("code", items, (s) => s);
    expect(scored).toHaveLength(1);
    expect(scored[0].item).toBe("Visual Studio Code");
    expect(scored[0].score).toBeGreaterThan(0);
  });

  it("orders by score, best first", () => {
    const scored = fuzzyScored("st", ["Paste", "Visual Studio"], (s) => s);
    expect(scored.map((s) => s.item)).toEqual(["Visual Studio", "Paste"]);
    expect(scored[0].score).toBeGreaterThan(scored[1].score);
  });

  it("passes everything through at score 0 for an empty query", () => {
    // Score 0 rather than a match score: nothing was matched, so a later
    // frecency boost is the only thing that should order these.
    const scored = fuzzyScored("  ", items, (s) => s);
    expect(scored.map((s) => s.item)).toEqual(items);
    expect(scored.every((s) => s.score === 0)).toBe(true);
  });

  it("still backs fuzzy(), which keeps returning bare items", () => {
    expect(fuzzy("code", items, (s) => s)).toEqual(["Visual Studio Code"]);
  });
});

/**
 * SI-38's word-anchored predicate: every query token must be a prefix of a
 * whole word of the field, tokens consuming words strictly left to right.
 *
 * It decides whether a `setting` row's field is matched at all. The two cases
 * that motivated it are the two that broke SI-89's anchors — `code` reaching
 * `Connected devices` on a title subsequence, and `chr` reaching
 * `change my resolution` on an alias — and both are refused below.
 */
describe("word-anchored matching (SI-38)", () => {
  it("splits a field into maximal runs of letters and digits", () => {
    expect(words("Power Options (advanced)")).toEqual(["power", "options", "advanced"]);
    // `&`, `—` and `›` separate exactly as a space does, so the words either
    // side of them stay matchable.
    expect(words("Bluetooth & devices")).toEqual(["bluetooth", "devices"]);
    expect(words("System › Power & sleep")).toEqual(["system", "power", "sleep"]);
    expect(words("Wi-Fi")).toEqual(["wi", "fi"]);
    expect(words("")).toEqual([]);
  });

  it("refuses a query that is only a subsequence of the words", () => {
    // The two anchors this rule exists for.
    expect(wordAnchored("code", "Connected devices")).toBe(false);
    expect(wordAnchored("chr", "change my resolution")).toBe(false);
    expect(wordAnchored("chr", "Advanced display")).toBe(false);
    expect(wordAnchored("vs", "Visual effects")).toBe(false);
  });

  it("accepts a query whose tokens each open a word", () => {
    expect(wordAnchored("code", "Visual Studio Code")).toBe(true);
    expect(wordAnchored("usb selective suspend", "usb selective suspend")).toBe(true);
    expect(wordAnchored("bluetooth", "Bluetooth & devices")).toBe(true);
    // A prefix of a word, not only a whole word.
    expect(wordAnchored("blue", "Bluetooth & devices")).toBe(true);
  });

  it("lets tokens skip words, but only forwards", () => {
    expect(wordAnchored("power adv", "Power Options (advanced)")).toBe(true);
    expect(wordAnchored("power applet", "Power Options (applet)")).toBe(true);
    // Strictly left to right: the field has the words, in the wrong order.
    expect(wordAnchored("advanced power", "Power Options (advanced)")).toBe(false);
    // Two tokens may not both land on one word.
    expect(wordAnchored("po po", "Power")).toBe(false);
  });

  it("keeps a parenthesised suffix matchable as its own words", () => {
    // What tells a `cpl-canonical` row from its `cpl-file` twin.
    expect(wordAnchored("region applet", "Region (applet)")).toBe(true);
    expect(wordAnchored("display control panel", "Display (Control Panel)")).toBe(true);
  });

  it("matches every field on an empty query, as ordinary matching does", () => {
    expect(wordAnchored("", "Anything at all")).toBe(true);
    expect(wordAnchored("   ", "Anything at all")).toBe(true);
  });

  it("is the authoring consequence the catalogue has to carry", () => {
    // `Wi-Fi` splits to `wi` + `fi`, so the query `wifi` reaches the page only
    // through its `wifi` alias — which the shipped catalogue carries.
    expect(wordAnchored("wifi", "Wi-Fi")).toBe(false);
    expect(wordAnchored("wifi", "wifi")).toBe(true);
  });
});
