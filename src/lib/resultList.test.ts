import { describe, expect, it } from "vitest";

import type { Result } from "./buildResults";
import {
  emptyList,
  freeze,
  markStale,
  moveSelection,
  receive,
  removeRows,
  selectKey,
  selectedIndex,
  selectedRow,
  startEpoch,
} from "./resultList";

const row = (key: string, over: Partial<Result> = {}): Result => ({
  key,
  kind: "app",
  name: key,
  detail: "",
  icon: null,
  run: () => {},
  ...over,
});

const keys = (rows: Result[]) => rows.map((r) => r.key);

/** The four tests PA-34 names, in its order. */
describe("PA-34, the committed prefix", () => {
  it("1. lets a late high-ranking result take index 0 before commitment", () => {
    let list = receive(emptyList(1), 1, [row("a"), row("b")]);
    expect(list.state).toBe("fluid");

    list = receive(list, 1, [row("z"), row("a"), row("b")]);

    expect(keys(list.rows)).toEqual(["z", "a", "b"]);
    expect(selectedIndex(list)).toBe(0);
    expect(list.selectedKey).toBe("z");
  });

  it("2. appends a late winner last after one ArrowDown, keeping the selected key", () => {
    let list = receive(emptyList(1), 1, [row("a"), row("b")]);
    list = moveSelection(list, 1);
    expect(list.state).toBe("frozen");
    expect(list.selectedKey).toBe("b");

    // "z" outranks every displayed row and is appended anyway.
    list = receive(list, 1, [row("z"), row("a"), row("b")]);

    expect(keys(list.rows)).toEqual(["a", "b", "z"]);
    expect(list.selectedKey).toBe("b");
    expect(selectedIndex(list)).toBe(1);
  });

  it("3. merges a duplicate key in place, updating the subtitle and not the position", () => {
    let list = receive(emptyList(1), 1, [row("a"), row("b", { detail: "" })]);
    list = moveSelection(list, 1);

    list = receive(list, 1, [row("b", { detail: "C:\\now known" }), row("a")]);

    expect(keys(list.rows)).toEqual(["a", "b"]);
    expect(list.rows[1].detail).toBe("C:\\now known");
    expect(list.selectedKey).toBe("b");
  });

  it("4. clears the freeze when the query changes, and re-ranks fully", () => {
    let list = receive(emptyList(1), 1, [row("a"), row("b")]);
    list = moveSelection(list, 1);

    list = startEpoch(list, 2);
    expect(list.state).toBe("fluid");
    expect(list.committed).toBe(0);

    list = receive(list, 2, [row("z"), row("a")]);
    expect(keys(list.rows)).toEqual(["z", "a"]);
    expect(list.selectedKey).toBe("z");
  });
});

describe("epochs (SI-72)", () => {
  it("discards rows stamped with a superseded epoch without rendering them", () => {
    const list = receive(emptyList(2), 1, [row("stale")]);
    expect(list.rows).toEqual([]);
  });
});

describe("the freeze triggers (SI-73, SI-74)", () => {
  it("re-sorts while fluid — a late source with the user idle", () => {
    let list = receive(emptyList(1), 1, [row("a")]);
    list = receive(list, 1, [row("z"), row("a")]);
    expect(keys(list.rows)).toEqual(["z", "a"]);
  });

  it("appends once the settle has frozen it, with no key pressed", () => {
    // The component owns the 250 ms clock; `freeze` is what it calls.
    let list = receive(emptyList(1), 1, [row("a")]);
    list = freeze(list);
    list = receive(list, 1, [row("z"), row("a")]);
    expect(keys(list.rows)).toEqual(["a", "z"]);
  });

  it("treats a pointer hover as a commitment", () => {
    let list = receive(emptyList(1), 1, [row("a"), row("b")]);
    list = selectKey(list, "b");
    expect(list.state).toBe("frozen");

    list = receive(list, 1, [row("z"), row("a"), row("b")]);
    expect(keys(list.rows)).toEqual(["a", "b", "z"]);
  });

  /**
   * Once frozen, a row that has been painted is committed — including one that
   * arrived as an append. SI-73 puts a late batch "below the last rendered
   * row", so the batch after it goes below that, and a second slow source can
   * never slot itself between two rows the user is already reading.
   */
  it("commits each batch as it is painted, so the next one goes below it", () => {
    let list = receive(emptyList(1), 1, [row("a")]);
    list = freeze(list);
    expect(list.committed).toBe(1);

    // First late batch: two rows, ranked against each other, below "a".
    list = receive(list, 1, [row("a"), row("m"), row("n")]);
    expect(keys(list.rows)).toEqual(["a", "m", "n"]);
    expect(list.committed).toBe(3);

    // Second late batch, outranking everything: it still goes last.
    list = receive(list, 1, [row("z"), row("a"), row("m"), row("n")]);
    expect(keys(list.rows)).toEqual(["a", "m", "n", "z"]);
  });
});

describe("stale rows (SI-75)", () => {
  it("dims a vanished row and moves nothing", () => {
    let list = receive(emptyList(1), 1, [row("a"), row("b"), row("c"), row("d")]);
    list = moveSelection(list, 2);
    expect(list.selectedKey).toBe("c");

    list = markStale(list, ["b"]);

    expect(keys(list.rows)).toEqual(["a", "b", "c", "d"]);
    expect(list.rows[1].stale).toBe(true);
    expect(selectedIndex(list)).toBe(2);
    expect(selectedRow(list)?.key).toBe("c");
  });
});

describe("selection by key", () => {
  it("wraps at both ends", () => {
    let list = receive(emptyList(1), 1, [row("a"), row("b")]);
    list = moveSelection(list, -1);
    expect(list.selectedKey).toBe("b");
    list = moveSelection(list, 1);
    expect(list.selectedKey).toBe("a");
  });

  it("clamps rather than wraps when asked not to wrap", () => {
    let list = receive(emptyList(1), 1, [row("a"), row("b"), row("c")]);
    list = moveSelection(list, 5, { wrap: false });
    expect(list.selectedKey).toBe("c");
  });
});

describe("a settle that fired before any source answered", () => {
  it("still selects the first row that arrives", () => {
    let list = freeze(emptyList(1));
    list = receive(list, 1, [row("a"), row("b")]);
    expect(list.selectedKey).toBe("a");
    expect(keys(list.rows)).toEqual(["a", "b"]);
  });
});

describe("a selection whose row is gone (quality review)", () => {
  /** The settle can fire on an empty list, freezing it with `committed: 0` and
   *  a `selectedKey` of null; the sequence that bites is a key that was real
   *  and then was not. */
  it("re-anchors to the first row rather than pointing at nothing", () => {
    let list = receive(emptyList(1), 1, [row("a"), row("b")]);
    list = moveSelection(list, 1);
    expect(list.selectedKey).toBe("b");

    // A pass for the same epoch that no longer carries "b" at all. The prefix
    // keeps it, so this cannot happen through `receive` — but an epoch the
    // query did not start (an expansion, a prop arriving) restarts with the
    // list kept, and the guarantee has to hold there too.
    list = { ...list, rows: [row("a")], committed: 1 };
    list = receive(list, 1, [row("a"), row("c")]);

    expect(list.selectedKey).toBe("a");
    expect(selectedIndex(list)).toBe(0);
    expect(selectedRow(list)?.key).toBe("a");
  });

  it("never moves a selection that still exists", () => {
    let list = receive(emptyList(1), 1, [row("a"), row("b"), row("c")]);
    list = moveSelection(list, 2);
    list = receive(list, 1, [row("z"), row("a"), row("b"), row("c")]);

    expect(list.selectedKey).toBe("c");
  });
});

describe("an epoch the query did not start (SI-70, quality review)", () => {
  it("keeps the rows and the freeze when told to", () => {
    let list = receive(emptyList(1), 1, [row("a"), row("b")]);
    list = moveSelection(list, 1);

    const kept = startEpoch(list, 2, { keepList: true });

    expect(kept.epoch).toBe(2);
    expect(kept.state).toBe("frozen");
    expect(kept.committed).toBe(2);
    expect(keys(kept.rows)).toEqual(["a", "b"]);
    expect(kept.selectedKey).toBe("b");

    // And the expansion's extra rows append below the row under the cursor.
    const grown = receive(kept, 2, [row("z"), row("a"), row("b")]);
    expect(keys(grown.rows)).toEqual(["a", "b", "z"]);
    expect(grown.selectedKey).toBe("b");
  });

  it("still clears everything for a genuine new query", () => {
    let list = receive(emptyList(1), 1, [row("a"), row("b")]);
    list = moveSelection(list, 1);

    const fresh = startEpoch(list, 2);

    expect(fresh.state).toBe("fluid");
    expect(fresh.committed).toBe(0);
    expect(fresh.rows).toEqual([]);
  });
});

describe("markStale on a list that does not show the row", () => {
  it("returns the same model rather than repainting every row", () => {
    const list = receive(emptyList(1), 1, [row("a"), row("b")]);

    expect(markStale(list, ["nowhere"])).toBe(list);
    expect(markStale(list, [])).toBe(list);
    // And marking one that is already stale is not news either.
    const once = markStale(list, ["a"]);
    expect(markStale(once, ["a"])).toBe(once);
  });
});

describe("removeRows", () => {
  it("drops deleted rows from a frozen list and moves the cursor to the next one", () => {
    let m = receive(startEpoch(emptyList(), 1), 1, [row("a"), row("b"), row("c")]);
    m = selectKey(m, "b");
    const after = removeRows(m, ["b"]);
    expect(after.rows.map((r) => r.key)).toEqual(["a", "c"]);
    expect(after.committed).toBe(2);
    expect(after.selectedKey).toBe("c");
    // A later arrival must not bring the deleted row back.
    const later = receive(after, 1, [row("a"), row("c")]);
    expect(later.rows.map((r) => r.key)).toEqual(["a", "c"]);
  });

  it("keeps an untouched selection and leaves the list alone when nothing matches", () => {
    const m = selectKey(receive(startEpoch(emptyList(), 1), 1, [row("a"), row("b")]), "a");
    expect(removeRows(m, ["b"]).selectedKey).toBe("a");
    expect(removeRows(m, ["zzz"])).toBe(m);
  });
});
