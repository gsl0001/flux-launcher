/**
 * The pool's scoring half, tested beside the module it belongs to.
 *
 * These blocks lived in `buildResults.test.ts`, which is the dispatch half's
 * suite: the narrowing, the corpus preparation and the top-K selection are all
 * `scorePool.ts`, and a test of a cache that lives here is much easier to find
 * a mistake in when it sits next to the cache.
 *
 * They go through `buildResults` all the same, rather than calling `scoreItems`
 * directly. What is asserted is that the caches are invisible in the rows a
 * keystroke produces, and the rows are what the pool returns — a test that
 * asserted the survivor positions would be asserting the implementation the
 * caches are free to change.
 */
import { describe, expect, it } from "vitest";

import { buildResults, type Result } from "./buildResults";
import { POOL_CANDIDATES, resetSearchCaches } from "./scorePool";
import type { AnySource } from "./sources";
import type { Usage } from "./frecency";

const NOW = 1_700_000_000_000;

/** One epoch over one source, with everything else the pool takes left at what
 *  a keystroke would give it. */
const build = (query: string, source: AnySource, usage: Usage = {}): Promise<Result[]> =>
  buildResults({
    query,
    sources: [source],
    usage,
    now: NOW,
    openPath: () => {},
  });

interface Row {
  key: string;
  title: string;
}

const appSourceOver = (items: Row[], fields?: AnySource["fields"]): AnySource => ({
  kind: "app",
  synchronous: true,
  load: async () => items,
  fields: fields ?? ((item) => ({ searchText: [(item as Row).title] })),
  toResult: (item) => {
    const row = item as Row;
    return {
      key: row.key,
      kind: "app",
      title: row.title,
      searchText: [row.title],
      primary: async () => {},
    };
  },
});

/**
 * The narrowing (SI-84): a growing query re-scores the previous epoch's
 * survivors rather than the whole corpus.
 *
 * It rests on a property of the scorer rather than on a measurement: neither a
 * subsequence match nor SI-38's word anchoring can start succeeding as the
 * query grows, so what is asserted here is the property, not the saving. If it
 * is ever false, the narrowed run and a cold one disagree, and this says which
 * prefix they disagreed on.
 */
describe("prefix narrowing is invisible in the output (SI-84)", () => {
  /** ~55 names that overlap heavily on their prefixes, so the narrowing is
   *  exercised rather than trivially empty at the second character. */
  const WORDS = [
    "Notepad", "Notepad++", "Note Taker", "Notes", "Notion", "Nova", "Novel Writer",
    "Chrome", "Chromium", "Chrome Canary", "Character Map", "Charts", "Chat", "Chess",
    "Code", "Code Runner", "Codec Pack", "Coder", "Coffee", "Command Prompt", "Compare",
    "Settings", "Sound Settings", "Set Up a Connection", "Setup", "Seven Zip", "Server",
    "Terminal", "Teams", "Tea Timer", "Text Editor", "Telnet", "Tempo", "Ten Ten",
    "Photos", "Photo Viewer", "Phone Link", "Physics Lab", "Pharmacy", "Phase Shift",
    "Calculator", "Calendar", "Calibre", "Call Recorder", "Camera", "Canvas", "Capture",
    "Mail", "Maps", "Markdown Pad", "Mars Lander", "Marker", "Marble", "Margin Note",
  ];

  const rows: Row[] = WORDS.map((title, i) => ({ key: `app:${i}`, title }));

  /** One array and one `fields` function across a whole word: the narrowing is
   *  keyed on the array's identity and guarded by the closure's. */
  const shared = [...rows];
  const fields: AnySource["fields"] = (item) => ({ searchText: [(item as Row).title] });
  const sourceOver = (items: Row[]) => appSourceOver(items, fields);

  const prefixesOf = (word: string) =>
    Array.from({ length: word.length }, (_, n) => word.slice(0, n + 1));

  it("every prefix of every query gives the rows a cold pool would have", async () => {
    for (const word of ["notepad", "chrome", "settings", "te", "cal", "mar", "photo"]) {
      resetSearchCaches();
      for (const query of prefixesOf(word)) {
        // Warm: the same array as the prefix before it, so this keystroke
        // narrows from the last one's survivors.
        const warm = await build(query, sourceOver(shared));
        // Cold: a fresh array with the caches cleared, so nothing is narrowed
        // and nothing is reused.
        resetSearchCaches();
        const cold = await build(query, sourceOver([...rows]));
        expect(warm.map((r) => r.key), `${word} at "${query}"`).toEqual(cold.map((r) => r.key));
        // Re-prime the warm chain, which the cold run's reset just dropped.
        await build(query, sourceOver(shared));
      }
    }
  });

  it("a shorter query after a longer one scans the corpus again", async () => {
    resetSearchCaches();
    await build("notepad", sourceOver(shared));
    // A backspace is not an extension of what came before, so the entry is
    // dropped: kept, `note` would be scored over `notepad`'s survivors alone
    // and would lose "Notes", "Notion" and "Note Taker".
    const back = await build("note", sourceOver(shared));
    resetSearchCaches();
    const cold = await build("note", sourceOver([...rows]));
    expect(back.map((r) => r.key)).toEqual(cold.map((r) => r.key));
  });

  /**
   * The `length` guard, which is the one thing standing between a source that
   * breaks `load`'s never-mutate rule and a crash.
   *
   * The narrowing remembers *positions* in the corpus, keyed on the array's
   * identity. A source that hands back the same array with items removed leaves
   * those positions pointing past the end, and the next epoch reads
   * `corpus[54]` out of a three-item corpus — `undefined`, and a scorer that
   * dereferences it. `load`'s contract forbids the mutation; the guard is what
   * makes breaking it cost a cache rather than the epoch.
   */
  it("rescans when the corpus changed length under the same array", async () => {
    const mutable = [...rows];
    resetSearchCaches();
    // "Margin Note" is the last of the 55, so the survivors this epoch stores
    // reach the end of the corpus.
    const before = await build("note", sourceOver(mutable));
    expect(before.map((r) => r.key)).toContain(`app:${rows.length - 1}`);

    mutable.length = 3;
    // An extension of the query, so nothing but the length guard sends this
    // epoch over the whole corpus again.
    const after = await build("notep", sourceOver(mutable));

    resetSearchCaches();
    const cold = await build("notep", sourceOver([...mutable]));
    expect(after.map((r) => r.key)).toEqual(cold.map((r) => r.key));
    expect(after.length).toBeGreaterThan(0);
  });
});

/**
 * SI-69's cap, at the one place it is a decision rather than a slice: more
 * equally-scoring items than the pool keeps.
 *
 * The selection inserts only on a strict improvement, which is the order a
 * stable sort would have left them in, so fifty-one identical scores keep
 * corpus order and the last is the one dropped. Asserted because the insertion
 * is hand-written: a `<=` where the `<` is reverses every tie in the pool.
 */
describe("the top-K selection keeps corpus order on a tie (SI-69)", () => {
  it("drops the last of 51 equal scores, not the first", async () => {
    const items: Row[] = Array.from({ length: 51 }, (_, i) => ({
      key: `app:${i}`,
      title: "equal",
    }));
    resetSearchCaches();
    // A usage boost on the last two: the fifty-first never reaches the ranker,
    // so no boost can bring it back, while the fiftieth is boosted to the top.
    const usage: Usage = {
      "app:50": { count: 50, last_used_ms: NOW },
      "app:49": { count: 40, last_used_ms: NOW },
    };
    const rows = await build("equal", appSourceOver(items), usage);
    expect(POOL_CANDIDATES).toBe(50);
    expect(rows[0].key).toBe("app:49");
    expect(rows.map((r) => r.key)).not.toContain("app:50");
  });
});
