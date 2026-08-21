import { describe, expect, it } from "vitest";

import { toggleSelection } from "./selection";

describe("toggleSelection", () => {
  it("appends a new choice at the end, preserving pick order", () => {
    expect(toggleSelection(["a"], "b", 9)).toEqual(["a", "b"]);
    expect(toggleSelection(["a", "b"], "c", 9)).toEqual(["a", "b", "c"]);
  });

  it("removes an already-chosen path and closes the gap", () => {
    expect(toggleSelection(["a", "b", "c"], "b", 9)).toEqual(["a", "c"]);
  });

  it("refuses to add past the cap", () => {
    const full = ["a", "b", "c"];
    expect(toggleSelection(full, "d", 3)).toEqual(full);
  });

  it("still lets a chosen tile out when the list is full", () => {
    expect(toggleSelection(["a", "b", "c"], "a", 3)).toEqual(["b", "c"]);
  });

  it("makes room for one after a removal at the cap", () => {
    const freed = toggleSelection(["a", "b", "c"], "c", 3);
    expect(toggleSelection(freed, "d", 3)).toEqual(["a", "b", "d"]);
  });

  it("leaves the list untouched rather than cloning it on a no-op", () => {
    const full = ["a", "b"];
    expect(toggleSelection(full, "c", 2)).toBe(full);
  });

  it("never yields duplicates", () => {
    expect(toggleSelection(["a"], "a", 9)).toEqual([]);
  });
});
