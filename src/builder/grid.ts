import { LAUNCHER_REGIONS, WIDGET_REGIONS, type WidgetCard } from "../lib/themeContract";
import type { BuilderState, Grid } from "./state";

/** Which grid an editor edits. */
export type GridKey = "workbench" | "sheet" | WidgetCard;

/** Flux's Workbench template with Quick Look closed (`src/launcher-parts.css`,
 *  held to it by a test). Its tracks stay Flux's; the builder only moves names. */
export const FLUX_WORKBENCH: Grid = [
  ["nav", ".", "search", "search", "search", ".", "tools"],
  ["nav", ".", ".", ".", ".", ".", "tools"],
  ["nav", ".", "pinned", ".", "workspaces", ".", "tools"],
  ["nav", ".", ".", ".", ".", ".", "tools"],
  ["nav", ".", "recent", "recent", "recent", ".", "tools"],
  ["nav", ".", ".", ".", ".", ".", "tools"],
  ["nav", ".", "windows", "windows", "windows", ".", "tools"],
];

export const MAX_ROWS = 8;
export const MAX_COLUMNS = 4;

export function regionsOf(key: GridKey): readonly string[] {
  return key === "workbench" || key === "sheet" ? LAUNCHER_REGIONS[key] : WIDGET_REGIONS[key];
}

export function defaultGrid(key: GridKey): Grid {
  if (key === "workbench") return FLUX_WORKBENCH.map((r) => [...r]);
  return regionsOf(key).map((r) => [r]);
}

/** Why CSS would throw this template away, or null when it is valid. */
export function gridProblem(grid: Grid): string | null {
  const seen = new Map<string, { top: number; left: number; bottom: number; right: number; count: number }>();
  grid.forEach((row, y) =>
    row.forEach((name, x) => {
      if (name === ".") return;
      const box = seen.get(name) ?? { top: y, left: x, bottom: y, right: x, count: 0 };
      box.top = Math.min(box.top, y);
      box.left = Math.min(box.left, x);
      box.bottom = Math.max(box.bottom, y);
      box.right = Math.max(box.right, x);
      box.count += 1;
      seen.set(name, box);
    }),
  );
  for (const [name, b] of seen)
    if (b.count !== (b.bottom - b.top + 1) * (b.right - b.left + 1)) return `"${name}" is not a rectangle`;
  return null;
}

export function templateAreas(grid: Grid): string {
  return grid.map((row) => `\n    "${row.join(" ")}"`).join("");
}

export const setCell = (g: Grid, y: number, x: number, name: string): Grid =>
  g.map((row, ry) => (ry === y ? row.map((c, rx) => (rx === x ? name : c)) : [...row]));
export const addRow = (g: Grid): Grid =>
  g.length >= MAX_ROWS ? g.map((r) => [...r]) : [...g.map((r) => [...r]), g[0].map(() => ".")];
export const removeRow = (g: Grid, y: number): Grid =>
  g.length <= 1 ? g.map((r) => [...r]) : g.filter((_, ry) => ry !== y).map((r) => [...r]);
export const addColumn = (g: Grid): Grid =>
  g[0].length >= MAX_COLUMNS ? g.map((r) => [...r]) : g.map((r) => [...r, "."]);
export const removeColumn = (g: Grid, x: number): Grid =>
  g[0].length <= 1 ? g.map((r) => [...r]) : g.map((r) => r.filter((_, rx) => rx !== x));

/** The author's template for a grid, or null for Flux's own. */
export function gridIn(s: BuilderState, key: GridKey): Grid | null {
  return key === "workbench" ? s.workbench : key === "sheet" ? s.sheet : (s.cards[key] ?? null);
}

/** `s` with one grid set, or removed (back to Flux's) when `grid` is null. */
export function withGrid(s: BuilderState, key: GridKey, grid: Grid | null): BuilderState {
  if (key === "workbench") return { ...s, workbench: grid };
  if (key === "sheet") return { ...s, sheet: grid };
  const cards = { ...s.cards };
  if (grid) cards[key] = grid;
  else delete cards[key];
  return { ...s, cards };
}
