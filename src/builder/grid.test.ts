import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { WIDGET_CARDS, WIDGET_REGIONS } from "../lib/themeContract";
import {
  addColumn, addRow, defaultGrid, FLUX_WORKBENCH, gridIn, gridProblem, removeColumn, removeRow, setCell, templateAreas, withGrid,
} from "./grid";
import { DEFAULT_STATE } from "./state";

describe("grids", () => {
  it("holds Flux's own Workbench template", () => {
    const css = readFileSync("src/launcher-parts.css", "utf8");
    const open = css.indexOf('[data-layout="workbench"] {');
    const block = css.slice(css.indexOf("grid-template-areas", open));
    const rows = [...block.slice(0, block.indexOf("}")).matchAll(/"([^"]+)"/g)].map((m) => m[1].trim().split(/\s+/));
    expect(FLUX_WORKBENCH).toEqual(rows);
  });

  it("stacks every region in DOM order by default", () => {
    expect(defaultGrid("sheet")).toEqual([["note"], ["search"], ["preview"], ["pins"], ["recent"], ["status"]]);
    for (const card of WIDGET_CARDS) expect(defaultGrid(card).map((r) => r[0])).toEqual([...WIDGET_REGIONS[card]]);
    expect(defaultGrid("workbench")).toEqual(FLUX_WORKBENCH);
  });

  it("finds areas that are not rectangles", () => {
    expect(gridProblem([["a", "a"], ["a", "b"]])).toBe('"a" is not a rectangle');
    expect(gridProblem([["a", "b"], ["c", "a"]])).toBe('"a" is not a rectangle');
    expect(gridProblem([["a", "a"], ["b", "."]])).toBeNull();
  });

  it("writes grid-template-areas, one quoted row per line", () => {
    expect(templateAreas([["a", "a"], ["b", "."]])).toBe('\n    "a a"\n    "b ."');
  });

  it("edits without mutating", () => {
    const g = [["a"], ["b"]];
    expect(setCell(g, 1, 0, "c")).toEqual([["a"], ["c"]]);
    expect(addColumn(g)).toEqual([["a", "."], ["b", "."]]);
    expect(addRow(g)).toEqual([["a"], ["b"], ["."]]);
    expect(removeRow(g, 0)).toEqual([["b"]]);
    expect(removeColumn([["a", "x"], ["b", "y"]], 1)).toEqual([["a"], ["b"]]);
    expect(removeRow([["a"]], 0)).toEqual([["a"]]);
    expect(removeColumn([["a"]], 0)).toEqual([["a"]]);
    expect(g).toEqual([["a"], ["b"]]);
  });
});

describe("grids in the state", () => {
  it("reads and writes each grid without mutating", () => {
    const s = withGrid(withGrid(DEFAULT_STATE, "sheet", [["search"]]), "clock", [["time"]]);
    expect(gridIn(s, "sheet")).toEqual([["search"]]);
    expect(gridIn(s, "clock")).toEqual([["time"]]);
    expect(gridIn(s, "system")).toBeNull();
    expect(gridIn(s, "workbench")).toBeNull();
    expect(withGrid(s, "clock", null).cards).toEqual({});
    expect(withGrid(s, "workbench", [["nav"]]).workbench).toEqual([["nav"]]);
    expect(DEFAULT_STATE.cards).toEqual({});
  });
});
