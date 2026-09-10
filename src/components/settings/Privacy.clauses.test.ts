import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { PRIVACY_STATEMENT } from "./Privacy";

/**
 * PR-1's acceptance: "each sentence maps to a requirement id in a table checked
 * in alongside the copy."
 *
 * The table is `docs/PRIVACY-CLAUSES.md` and this is the half that stops it
 * becoming a document nobody updates. It reads the shipped copy — the same
 * exported constant the page renders — splits it into sentences, and requires
 * each one to appear in the table's first column against a requirement id.
 *
 * The failure this exists to prevent has already happened once: the statement
 * claimed "exactly two kinds of network request" for as long as the weather
 * card had been making a third.
 */

const TABLE = readFileSync(
  join(process.cwd(), "docs", "PRIVACY-CLAUSES.md"),
  "utf8",
);

/** One row of the table: the sentence, its requirement, how it is checked. */
interface Row {
  sentence: string;
  requirement: string;
}

/**
 * The table's body rows.
 *
 * A markdown table, parsed rather than substring-matched, because a substring
 * match would pass on a sentence that appeared in the prose around the table
 * and never made it into a row.
 */
const rows: Row[] = TABLE.split("\n")
  .filter((line) => line.startsWith("| ") && !line.startsWith("| ---"))
  .map((line) => line.slice(1, -1).split(" | ").map((cell) => cell.trim()))
  .filter((cells) => cells.length >= 3 && cells[0] !== "Sentence")
  .map(([sentence, requirement]) => ({ sentence, requirement }));

/**
 * The statement's sentences.
 *
 * Split on a full stop followed by whitespace. The copy is deliberately plain
 * — no abbreviations, no decimals, no ellipses — so this is the whole rule, and
 * a future sentence that needed a cleverer splitter would be a sentence worth
 * rewording.
 */
const sentences = PRIVACY_STATEMENT.flatMap((paragraph) =>
  paragraph
    .split(/(?<=\.)\s+/u)
    .map((sentence) => sentence.trim())
    .filter(Boolean),
);

describe("the privacy statement and its clause table (PR-1)", () => {
  it("splits into the sentences the table is keyed on", () => {
    expect(sentences.length).toBeGreaterThan(8);
    for (const sentence of sentences) {
      expect(sentence.endsWith(".")).toBe(true);
    }
  });

  it("has a table row for every sentence Flux ships", () => {
    const claimed = new Set(rows.map((row) => row.sentence));
    const missing = sentences.filter((sentence) => !claimed.has(sentence));
    expect(missing).toEqual([]);
  });

  it("has no table row that is not a sentence Flux ships", () => {
    const shipped = new Set<string>(sentences);
    const orphaned = rows.filter((row) => !shipped.has(row.sentence));
    expect(orphaned.map((row) => row.sentence)).toEqual([]);
  });

  it("names a requirement for every row", () => {
    for (const row of rows) {
      expect(row.requirement).toMatch(/(PR|PA|CL|ST|SI|SN|QA)-\d+/u);
    }
  });

  /** The clause the statement got wrong, pinned so it cannot go back. */
  it("says three kinds of network request, and names the third", () => {
    const network = sentences.filter((s) => s.includes("network request"));
    expect(network).toHaveLength(1);
    expect(network[0]).toContain("three kinds");
    expect(sentences.some((s) => s.includes("Open-Meteo"))).toBe(true);
  });
});
