import { describe, expect, it } from "vitest";
import { moveSelection } from "./gridNav";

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
