import { describe, expect, it } from "vitest";
import { moveSelection, resolveSelection } from "./gridNav";

describe("resolveSelection", () => {
  it("finds the held window wherever the filter has moved it", () => {
    expect(resolveSelection([10, 20, 30], 30)).toBe(2);
    // The same three windows, re-ranked by a keystroke: the selection travels
    // with the window rather than staying on the tile it used to occupy.
    expect(resolveSelection([30, 10, 20], 30)).toBe(0);
  });

  it("falls back to the first tile when the filter drops the held window", () => {
    expect(resolveSelection([10, 20], 30)).toBe(0);
  });

  it("falls back to the first tile before anything has been selected", () => {
    expect(resolveSelection([10, 20], null)).toBe(0);
  });

  it("points at nothing in an empty grid", () => {
    expect(resolveSelection([], 10)).toBe(-1);
    expect(resolveSelection([], null)).toBe(-1);
  });

  it("never answers with an index the list does not have", () => {
    const ids = [10, 20, 30];
    for (const held of [null, 10, 20, 30, 40, 0]) {
      const at = resolveSelection(ids, held);
      expect(at).toBeGreaterThanOrEqual(0);
      expect(at).toBeLessThan(ids.length);
    }
  });

  it("hands moveSelection an index it can move from", () => {
    // The two compose: resolve, then step. A dropped selection re-enters the
    // grid at the top and the arrow moves on from there.
    const ids = [10, 20, 30, 40];
    const at = resolveSelection(ids, 99);
    expect(ids[moveSelection(at, { count: ids.length, columns: 2 }, "ArrowDown")]).toBe(30);
  });
});

describe("moveSelection", () => {
  // A 3-column grid holding 7 tiles: the last row is ragged (indices 6 only).
  const grid = { count: 7, columns: 3 };

  it("steps left and right through the whole list, wrapping at the ends", () => {
    expect(moveSelection(0, grid, "ArrowRight")).toBe(1);
    expect(moveSelection(6, grid, "ArrowRight")).toBe(0);
    expect(moveSelection(0, grid, "ArrowLeft")).toBe(6);
    expect(moveSelection(3, grid, "ArrowLeft")).toBe(2);
  });

  it("steps a whole row vertically", () => {
    expect(moveSelection(0, grid, "ArrowDown")).toBe(3);
    expect(moveSelection(4, grid, "ArrowUp")).toBe(1);
  });

  it("stays put rather than falling off a ragged last row", () => {
    // Index 4 + 3 columns = 7, past the end: nothing to move to.
    expect(moveSelection(4, grid, "ArrowDown")).toBe(4);
    // Top row has nothing above it.
    expect(moveSelection(1, grid, "ArrowUp")).toBe(1);
  });

  it("holds still in a single-tile grid", () => {
    const one = { count: 1, columns: 3 };
    for (const key of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"] as const) {
      expect(moveSelection(0, one, key)).toBe(0);
    }
  });

  it("returns 0 for an empty grid rather than a negative index", () => {
    const none = { count: 0, columns: 3 };
    expect(moveSelection(0, none, "ArrowRight")).toBe(0);
  });

  it("lands in range even when handed an index the list has outgrown", () => {
    // Filtering shrinks the grid before the selection is clamped, so an index
    // past the end is reachable; every key must still answer with a real tile.
    for (const key of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"] as const) {
      const landed = moveSelection(10, grid, key);
      expect(landed).toBeGreaterThanOrEqual(0);
      expect(landed).toBeLessThan(grid.count);
    }
    expect(moveSelection(-3, grid, "ArrowRight")).toBe(1);
  });
});
