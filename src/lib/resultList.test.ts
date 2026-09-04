import { describe, expect, it } from "vitest";

import type { Result } from "./buildResults";
import {
  emptyList,
  freeze,
  markStale,
  moveSelection,
  receive,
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

  it("never re-freezes onto a longer prefix", () => {
    let list = receive(emptyList(1), 1, [row("a"), row("b")]);
    list = freeze(list);
    list = receive(list, 1, [row("a"), row("b"), row("c")]);
    list = freeze(list);
    expect(list.committed).toBe(2);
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
