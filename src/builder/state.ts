import { LAUNCHER_REGIONS, WIDGET_CARDS, WIDGET_REGIONS, type WidgetCard } from "../lib/themeContract";
import { WIDGET_THEMES, type WidgetTheme } from "../lib/widgetTheme";

/**
 * What the builder's controls hold, and the one way it is read back from a
 * file: `/* flux-builder: {…} *\/`, directly after the header. A file is
 * someone else's text, so every field is checked on its own and copied into a
 * fresh object; anything unknown or malformed falls back to the default.
 */

export const COLOR_TOKENS = [
  "--w-bg", "--w-text", "--w-text-2", "--w-text-3", "--w-line", "--w-tile",
  "--w-field", "--accent", "--w-live", "--w-warn", "--w-alert", "--w-mark",
] as const;
export type ColorToken = (typeof COLOR_TOKENS)[number];

/** The variable families Flux bundles (`src/index.css`). */
export const FONTS = [
  "Inter Variable", "Space Grotesk Variable", "JetBrains Mono Variable", "Workbench Variable",
  "Doto Variable", "Saira Variable", "Tektur Variable", "Geist Variable", "Geist Mono Variable",
] as const;
export type Font = (typeof FONTS)[number];
export const FONT_SLOTS = ["text", "num", "label"] as const;
export type FontSlot = (typeof FONT_SLOTS)[number];

export const EDGES = ["theme", "none", "hairline", "double", "glow"] as const;
export const BACKDROPS = ["theme", "deep", "soft", "tint"] as const;
export const SHAPES = ["rect", "rounded", "circle"] as const;
export const RADIUS_MAX = 40;

export type Grid = string[][];

export interface BuilderState {
  v: 1;
  name: string;
  hint: string;
  base: WidgetTheme;
  colors: Partial<Record<ColorToken, string>>;
  fonts: Partial<Record<FontSlot, Font>>;
  radius: number | null;
  edge: (typeof EDGES)[number];
  backdrop: (typeof BACKDROPS)[number];
  shapes: Partial<Record<WidgetCard, (typeof SHAPES)[number]>>;
  workbench: Grid | null;
  sheet: Grid | null;
  cards: Partial<Record<WidgetCard, Grid>>;
}

export const DEFAULT_STATE: BuilderState = Object.freeze({
  v: 1,
  name: "My theme",
  hint: "Made in the Flux theme builder",
  base: "slate",
  colors: {},
  fonts: {},
  radius: null,
  edge: "theme",
  backdrop: "theme",
  shapes: {},
  workbench: null,
  sheet: null,
  cards: {},
}) as BuilderState;

/** The comment's JSON, in UTF-8 bytes. */
export const STATE_MAX_BYTES = 16 * 1024;

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const AREA = /^(?:\.|[a-z][a-z0-9-]*)$/;
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T =>
  typeof v === "string" && (list as readonly string[]).includes(v);
const text = (v: unknown, max: number) => (typeof v === "string" && v.length <= max ? v : null);

/** A rectangular grid of 1–8 rows and 1–9 columns whose names are `.` or one of `regions`. */
export function parseGrid(v: unknown, regions: readonly string[]): Grid | null {
  if (!Array.isArray(v) || v.length < 1 || v.length > 8) return null;
  const width = Array.isArray(v[0]) ? v[0].length : 0;
  if (width < 1 || width > 9) return null;
  const rows: Grid = [];
  for (const row of v) {
    if (!Array.isArray(row) || row.length !== width) return null;
    const cells: string[] = [];
    for (const cell of row) {
      if (typeof cell !== "string" || !AREA.test(cell)) return null;
      if (cell !== "." && !regions.includes(cell)) return null;
      cells.push(cell);
    }
    rows.push(cells);
  }
  return rows;
}

export function parseState(input: unknown): BuilderState {
  const s: BuilderState = { ...DEFAULT_STATE, colors: {}, fonts: {}, shapes: {}, cards: {} };
  if (!isRecord(input)) return s;
  s.name = text(input.name, 80) || s.name;
  s.hint = text(input.hint, 120) ?? s.hint;
  if (oneOf(WIDGET_THEMES, input.base)) s.base = input.base;
  if (isRecord(input.colors))
    for (const t of COLOR_TOKENS) {
      const c = own(input.colors, t) ? input.colors[t] : undefined;
      if (typeof c === "string" && HEX.test(c)) s.colors[t] = c;
    }
  if (isRecord(input.fonts))
    for (const slot of FONT_SLOTS) {
      const f = own(input.fonts, slot) ? input.fonts[slot] : undefined;
      if (oneOf(FONTS, f)) s.fonts[slot] = f;
    }
  if (typeof input.radius === "number" && Number.isInteger(input.radius) && input.radius >= 0 && input.radius <= RADIUS_MAX)
    s.radius = input.radius;
  if (oneOf(EDGES, input.edge)) s.edge = input.edge;
  if (oneOf(BACKDROPS, input.backdrop)) s.backdrop = input.backdrop;
  if (isRecord(input.shapes))
    for (const card of WIDGET_CARDS) {
      const shape = own(input.shapes, card) ? input.shapes[card] : undefined;
      if (oneOf(SHAPES, shape)) s.shapes[card] = shape;
    }
  s.workbench = parseGrid(input.workbench, LAUNCHER_REGIONS.workbench);
  s.sheet = parseGrid(input.sheet, LAUNCHER_REGIONS.sheet);
  if (isRecord(input.cards))
    for (const card of WIDGET_CARDS) {
      const grid = own(input.cards, card) ? parseGrid(input.cards[card], WIDGET_REGIONS[card]) : null;
      if (grid) s.cards[card] = grid;
    }
  return s;
}

const PREFIX = "/* flux-builder: ";

/** The comment as written: `*\/` is legal JSON for `*\/`, so the escape
 *  survives `JSON.parse` and the comment can never end early. */
export function stateComment(state: BuilderState): string {
  return `${PREFIX}${JSON.stringify(state).split("*/").join("*\\/")} */`;
}

/** The end of the header comment, or -1 when the file does not start with one. */
export function headerEnd(file: string): number {
  const start = file.search(/\S/);
  if (start === -1 || !file.startsWith("/*", start)) return -1;
  const close = file.indexOf("*/", start + 2);
  return close === -1 ? -1 : close + 2;
}

/** The state, if the first thing after the header is a state comment. */
export function readStateComment(file: string): BuilderState | null {
  const end = headerEnd(file);
  if (end === -1) return null;
  const rest = file.slice(end).replace(/^\s+/, "");
  if (!rest.startsWith(PREFIX)) return null;
  const close = rest.indexOf("*/", PREFIX.length);
  if (close === -1) return null;
  const json = rest.slice(PREFIX.length, close).trim();
  if (new TextEncoder().encode(json).length > STATE_MAX_BYTES) return null;
  try {
    return parseState(JSON.parse(json));
  } catch {
    return null;
  }
}
