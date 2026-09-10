import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { SURFACES, SURFACE_DIM_FLOOR, ACCENTS, type Surface } from "../appearance";
import { BARS, composite, contrastRatio, parseColor, round2, type Rgba } from "./contrast";

/**
 * AX-4's full matrix: every text tier and non-text indicator, on every surface,
 * across the dim range each surface allows, over the four wallpaper extremes.
 *
 * The token values are read out of `theme.css` rather than copied here. A
 * fixture holding its own copy of `--text-tertiary` measures a palette that
 * exists only in the fixture, and the one thing this has to prove is that the
 * *shipped* palette clears the bar.
 */

const THEME = fileURLToPath(new URL("../../theme.css", import.meta.url));

/** The wallpaper extremes AX-4 names, as the bottom of every stack. */
export const WALLPAPERS: Record<string, string> = {
  black: "#000000",
  white: "#ffffff",
  "mid-grey": "#808080",
  // "a saturated photograph", as its worst pixel: a bright warm colour is what
  // lifts a thin panel furthest, and a real photograph never beats pure white.
  saturated: "#e8a020",
};

/** How far apart the sampled dims are. The floor and 1.0 are always sampled. */
const DIM_STEP = 0.05;

export type Bar = keyof typeof BARS;

export interface Role {
  /** The token whose value is the ink. */
  token: string;
  bar: Bar;
  note: string;
}

/**
 * What is drawn on a panel, and which bar each has to clear.
 *
 * The three text tiers and `--danger-text` are read as words, so 4.5:1. The
 * telemetry colours, `--accent` and `--focus` are indicators rather than text
 * and take WCAG 1.4.11's 3:1 — `--accent-text` is in the text list because it
 * is the tier that sets *words* in the accent hue.
 */
export const ROLES: Role[] = [
  { token: "--text-primary", bar: "text", note: "names, values, headings" },
  { token: "--text-secondary", bar: "text", note: "second-tier prose" },
  { token: "--text-tertiary", bar: "text", note: "paths, hints, subtitles" },
  { token: "--danger-text", bar: "text", note: "inline warnings" },
  { token: "--accent-text", bar: "text", note: "accent-coloured words" },
  { token: "--accent", bar: "nonText", note: "fills and borders" },
  { token: "--focus", bar: "nonText", note: "the focus ring" },
  { token: "--nominal", bar: "nonText", note: "healthy telemetry" },
  { token: "--caution", bar: "nonText", note: "caution telemetry" },
  { token: "--warning", bar: "nonText", note: "warning telemetry" },
];

export interface Tokens {
  root: Record<string, string>;
  accents: Record<string, Record<string, string>>;
  surfaces: Record<string, Record<string, string>>;
}

/**
 * The declarations of one block, by exact selector.
 *
 * A small parser rather than a CSS library: the blocks this needs are flat
 * lists of custom properties, and the alternative is a dependency for one file.
 * But it is the *shipped* palette this measures, so every way it could quietly
 * measure something else is an error rather than a default:
 *
 *   - the selector is anchored to its own opening brace, so `:root` finds the
 *     bare block and never `:root[data-surface="glass"]`, and a selector that
 *     is a prefix of a longer one cannot borrow the longer one's declarations;
 *   - the block ends at the *matching* brace, so a nested rule cannot cut the
 *     body short at its own;
 *   - a block that parses to nothing throws. That is the one the `??` below
 *     depends on: an accent that declares properties and simply does not
 *     override this role falls back to `:root`, which is right, and an accent
 *     block nobody could read falls back to `:root` for every role, which is a
 *     whole matrix measured against the wrong palette and passing.
 */
export function block(css: string, selector: string): Record<string, string> {
  const anchored = new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{`);
  const at = anchored.exec(css);
  if (!at) throw new Error(`theme.css has no ${selector} block`);
  const open = at.index + at[0].length - 1;
  let depth = 0;
  let close = -1;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    else if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) {
        close = i;
        break;
      }
    }
  }
  if (close < 0) throw new Error(`theme.css: the ${selector} block is never closed`);
  const out: Record<string, string> = {};
  for (const line of css.slice(open + 1, close).split(";")) {
    const match = /(--[a-z-]+)\s*:\s*([^;]+)/i.exec(line);
    if (match) out[match[1]] = match[2].trim();
  }
  if (Object.keys(out).length === 0) {
    throw new Error(`theme.css: the ${selector} block declares no custom properties`);
  }
  return out;
}

export function readTokens(css = readFileSync(THEME, "utf8")): Tokens {
  return {
    root: block(css, ":root"),
    accents: Object.fromEntries(
      ACCENTS.map((accent) => [accent, block(css, `:root[data-accent="${accent}"]`)]),
    ),
    surfaces: Object.fromEntries(
      SURFACES.map((surface) => [surface, block(css, `:root[data-surface="${surface}"]`)]),
    ),
  };
}

/** `--dim-rgb: 6 7 10` plus a dim value, as the layer actually painted. */
const dimLayer = (tokens: Tokens, dim: number): Rgba => {
  const [r, g, b] = tokens.root["--dim-rgb"].split(/\s+/).map(Number);
  return { r, g, b, a: dim };
};

export interface Cell {
  surface: Surface | "popover";
  wallpaper: string;
  dim: number;
  accent: string;
  role: string;
  bar: Bar;
  ratio: number;
  passes: boolean;
}

/** The dims a surface can actually be set to, floor included, 1.0 included. */
export function dimsFor(surface: Surface): number[] {
  const floor = SURFACE_DIM_FLOOR[surface];
  const out: number[] = [];
  for (let dim = floor; dim < 1; dim = round2(dim + DIM_STEP)) out.push(round2(dim));
  out.push(1);
  return out;
}

export function buildMatrix(tokens = readTokens()): Cell[] {
  const cells: Cell[] = [];
  for (const surface of SURFACES) {
    for (const [wallpaper, colour] of Object.entries(WALLPAPERS)) {
      for (const dim of dimsFor(surface)) {
        const panel = composite([
          parseColor(colour),
          dimLayer(tokens, dim),
          parseColor(tokens.surfaces[surface]["--panel-bg"]),
        ]);
        for (const accent of ACCENTS) {
          for (const role of ROLES) {
            const ink = tokens.accents[accent][role.token] ?? tokens.root[role.token];
            if (!ink) throw new Error(`theme.css has no ${role.token}`);
            const ratio = round2(contrastRatio(parseColor(ink), panel));
            cells.push({
              surface,
              wallpaper,
              dim,
              accent,
              role: role.token,
              bar: role.bar,
              ratio,
              passes: ratio >= BARS[role.bar],
            });
          }
        }
      }
    }
  }
  // The popover is opaque and outside the surface sets on purpose (`theme.css`
  // says so), so the wallpaper and the dim cannot reach it — one row per role.
  const popover = parseColor(tokens.root["--popover"]);
  for (const accent of ACCENTS) {
    for (const role of ROLES) {
      const ink = tokens.accents[accent][role.token] ?? tokens.root[role.token];
      if (!ink) throw new Error(`theme.css has no ${role.token}`);
      const ratio = round2(contrastRatio(parseColor(ink), popover));
      cells.push({
        surface: "popover",
        wallpaper: "n/a",
        dim: 1,
        accent,
        role: role.token,
        bar: role.bar,
        ratio,
        passes: ratio >= BARS[role.bar],
      });
    }
  }
  return cells;
}

/**
 * The matrix as the document checked in beside it.
 *
 * The worst cell of each surface × wallpaper × role, because the dim range and
 * the six accents move a figure without changing which combination is the
 * dangerous one: the worst dim is always the floor and the worst accent is
 * always the darkest of the six. Quoting 6,060 cells would bury that.
 */
export function matrixMarkdown(cells: Cell[]): string {
  const worst = new Map<string, Cell>();
  for (const cell of cells) {
    const id = `${cell.surface}|${cell.wallpaper}|${cell.role}`;
    const held = worst.get(id);
    if (!held || cell.ratio < held.ratio) worst.set(id, cell);
  }
  const lines = [
    "# Contrast matrix (AX-4, ST-13)",
    "",
    "Generated by `src/lib/a11y/contrast.test.ts` from `src/theme.css`. Do not",
    "hand-edit: change a token and re-run the suite.",
    "",
    "Every figure is the *worst* cell of its surface, wallpaper and role — the",
    "lowest dim that surface allows (ST-13's floor) and the darkest of the six",
    "accents. Bars: 4.5:1 for text, 3:1 for a non-text indicator.",
    "",
    `Surfaces sampled at dim ${SURFACES.map((s) => `${s} ≥ ${SURFACE_DIM_FLOOR[s]}`).join(", ")}.`,
    "",
    "| Surface | Wallpaper | Role | Bar | Worst ratio | Dim | Accent | |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const cell of worst.values()) {
    lines.push(
      `| ${cell.surface} | ${cell.wallpaper} | \`${cell.role}\` | ${BARS[cell.bar]}:1 | ` +
        `${cell.ratio.toFixed(2)}:1 | ${cell.dim} | ${cell.accent} | ${cell.passes ? "pass" : "FAIL"} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}
