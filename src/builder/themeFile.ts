import { WIDGET_CARDS, type WidgetCard } from "../lib/themeContract";
import { gridProblem, templateAreas } from "./grid";
import { partRules } from "./partCss";
import {
  COLOR_TOKENS, DEFAULT_STATE, headerEnd, parseState, readStateComment, stateComment,
  type BuilderState, type Grid,
} from "./state";

/** The line after the generated layer. Everything after it is the author's. */
export const END_MARKER = "/* flux-builder: end of generated section */";

const FALLBACK = { text: "system-ui, sans-serif", num: "ui-monospace, monospace", label: "system-ui, sans-serif" } as const;
const FONT_VAR = { text: "--w-font", num: "--w-font-num", label: "--w-font-label" } as const;

const EDGE_RING: Record<BuilderState["edge"], string | null> = {
  theme: null,
  none: "none",
  hairline: "inset 0 0 0 1px var(--w-line)",
  double: "inset 0 0 0 1px var(--w-line), inset 0 0 0 4px transparent, inset 0 0 0 5px var(--w-line)",
  glow: "inset 0 0 0 1px var(--w-mark), 0 0 18px -4px var(--w-mark)",
};

const DIM: Record<BuilderState["backdrop"], string | null> = {
  theme: null,
  deep: "rgb(0 0 0 / 0.62)",
  soft: "rgb(0 0 0 / 0.28)",
  tint: "color-mix(in srgb, var(--accent) 22%, rgb(0 0 0 / 0.55))",
};

function cardGrid(card: WidgetCard): string {
  return card === "clock" ? '[data-card="clock"] [data-part~="face"]' : `[data-card="${card}"][data-part~="card"]`;
}

function gridRule(selector: string, grid: Grid, columns: boolean): string {
  if (gridProblem(grid)) return "";
  const cols = columns ? `\n  grid-template-columns: repeat(${grid[0].length}, minmax(0, 1fr));` : "";
  return `${selector} {${cols}\n  grid-template-areas:${templateAreas(grid)};\n}\n`;
}

/** The `@layer flux-builder { … }` section for these controls. */
export function generateCss(s: BuilderState): string {
  const tokens: string[] = [];
  for (const t of COLOR_TOKENS) if (s.colors[t]) tokens.push(`  ${t}: ${s.colors[t]};`);
  for (const slot of ["text", "num", "label"] as const)
    if (s.fonts[slot]) tokens.push(`  ${FONT_VAR[slot]}: "${s.fonts[slot]}", ${FALLBACK[slot]};`);
  if (s.radius !== null) tokens.push(`  --w-radius: ${s.radius}px;`);
  const ring = EDGE_RING[s.edge];
  if (ring) tokens.push(`  --w-ring: ${ring};`);

  let body = "";
  if (tokens.length) body += `[data-widget-theme] {\n${tokens.join("\n")}\n}\n`;
  const dim = DIM[s.backdrop];
  if (dim) body += `[data-flux-window="launcher"] [data-lpart~="dim"] { background: ${dim}; }\n`;
  for (const card of WIDGET_CARDS) if (s.shapes[card]) body += `[data-card="${card}"] { --w-shape: ${s.shapes[card]}; }\n`;
  if (s.workbench)
    body += gridRule(
      '[data-flux-window="launcher"] [data-layout="workbench"][data-tab="workbench"]:not([data-preview="open"])',
      s.workbench,
      false,
    );
  if (s.sheet) body += gridRule('[data-flux-window="launcher"] [data-layout="sheet"]', s.sheet, true);
  for (const card of WIDGET_CARDS) {
    const grid = s.cards[card];
    if (grid) body += gridRule(cardGrid(card), grid, true);
  }
  body += partRules(s.parts);
  const indented = body.replace(/^(?=.)/gm, "  ");
  return `@layer flux-builder {\n${indented}}\n`;
}

/** Header values cannot hold a newline or end the comment. */
const headerValue = (v: string) => v.replace(/[\r\n]+/g, " ").split("*/").join("* /").trim();

export function composeFile(s: BuilderState, custom: string): string {
  const header = `/*\n * name: ${headerValue(s.name)}\n * hint: ${headerValue(s.hint)}\n * base: ${s.base}\n * format: 2\n */\n`;
  return `${header}${stateComment(s)}\n${generateCss(s)}${END_MARKER}\n${custom}`;
}

/** The header's own fields, read the way `themeValidate.ts` reads them. */
function headerFields(file: string): Record<string, string> {
  const end = headerEnd(file);
  if (end === -1) return {};
  const out: Record<string, string> = {};
  const body = file.slice(file.indexOf("/*") + 2, end - 2);
  for (const raw of body.split("\n")) {
    const line = raw.trim().replace(/^\*+/, "");
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    out[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }
  return out;
}

export function splitFile(file: string): { state: BuilderState; custom: string } {
  const saved = readStateComment(file);
  const marker = file.indexOf(END_MARKER);
  if (saved && marker !== -1) {
    const after = file.slice(marker + END_MARKER.length);
    return { state: saved, custom: after.startsWith("\n") ? after.slice(1) : after.startsWith("\r\n") ? after.slice(2) : after };
  }
  const h = headerFields(file);
  const state = parseState({ name: h.name, hint: h.hint ?? DEFAULT_STATE.hint, base: h.base?.toLowerCase() });
  const end = headerEnd(file);
  const rest = end === -1 ? file : file.slice(end);
  return { state, custom: end === -1 ? rest : rest.replace(/^\r?\n/, "") };
}

/** Reserved device names on Windows, as in `theme_import.rs`. */
const RESERVED = new Set([
  "con", "prn", "aux", "nul",
  ...Array.from({ length: 10 }, (_, i) => `com${i}`),
  ...Array.from({ length: 10 }, (_, i) => `lpt${i}`),
]);

/** The download's file name stem, by the same rule as `slug` in `theme_import.rs`:
 *  ASCII letters and digits lowercased, every other run a single dash (none
 *  leading), at most 48 characters, no trailing dash, `theme` when empty and a
 *  `-theme` suffix on a reserved device name. */
export function slugFor(name: string): string {
  let out = "";
  for (const c of name) {
    if (/^[A-Za-z0-9]$/.test(c)) out += c.toLowerCase();
    else if (out !== "" && !out.endsWith("-")) out += "-";
  }
  out = out.slice(0, 48).replace(/-+$/, "");
  if (out === "") return "theme";
  return RESERVED.has(out) ? `${out}-theme` : out;
}
