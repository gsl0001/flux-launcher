import { describe, expect, it } from "vitest";

import { fuzzy } from "./fuzzy";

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

  it("does not mutate the input array", () => {
    const items = ["Notepad", "Code"];
    fuzzy("o", items, self);
    expect(items).toEqual(["Notepad", "Code"]);
  });
});
