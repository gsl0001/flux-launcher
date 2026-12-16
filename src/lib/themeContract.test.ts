// src/lib/themeContract.test.ts
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FLUX_WINDOWS, WIDGET_CARDS, WIDGET_PARTS, WIDGET_REGIONS } from "./themeContract";

const cards = readFileSync("src/components/WidgetCards.tsx", "utf8");

/** Every literal part name the card source writes, plus the two the audio
 *  transport writes through a ternary. */
function partsInSource(): Set<string> {
  const found = new Set<string>();
  for (const m of cards.matchAll(/data-part="([a-z-]+(?: [a-z-]+)*)"/g)) {
    for (const name of m[1].split(" ")) found.add(name);
  }
  for (const m of cards.matchAll(/data-part=\{[^}]*\}/g)) {
    for (const lit of m[0].matchAll(/"([a-z-]+)"/g)) found.add(lit[1]);
  }
  return found;
}

describe("the widget contract", () => {
  it("names the two kinds of window", () => {
    expect(FLUX_WINDOWS).toEqual(["launcher", "widget"]);
  });

  it("lists exactly the parts the cards write", () => {
    expect([...partsInSource()].sort()).toEqual([...WIDGET_PARTS].sort());
  });

  it("has no duplicate names", () => {
    expect(new Set(WIDGET_PARTS).size).toBe(WIDGET_PARTS.length);
    expect(new Set(WIDGET_CARDS).size).toBe(WIDGET_CARDS.length);
  });

  it("lists regions for every card and only for cards", () => {
    expect(Object.keys(WIDGET_REGIONS).sort()).toEqual([...WIDGET_CARDS].sort());
  });

  it("uses lowercase, hyphenated names everywhere", () => {
    const all = [...WIDGET_PARTS, ...WIDGET_CARDS, ...Object.values(WIDGET_REGIONS).flat()];
    for (const name of all) expect(name).toMatch(/^[a-z]+(-[a-z]+)*$/);
  });
});
