// scripts/move-widget-overrides.mjs
// One-off (theme contract, plan 2): moves every rule inline-overrides.css keeps
// only to beat a WidgetCards inline style into the end of widget-themes.css,
// dropping its !important and its keep-important note. A rule's leading
// comment moves with it.
import { readFileSync, writeFileSync } from "node:fs";

const SRC = "src/inline-overrides.css";
const DEST = "src/widget-themes.css";
// Git checks these out with CRLF on Windows; the files are LF in the repo.
const text = readFileSync(SRC, "utf8").replace(/\r\n/g, "\n");

// Split into top-level chunks: any comments and whitespace, then one rule up
// to its closing brace. Comments inside a rule never contain braces here.
const chunks = [];
let start = 0;
let depth = 0;
for (let i = 0; i < text.length; i++) {
  if (text.startsWith("/*", i)) {
    i = text.indexOf("*/", i + 2) + 1;
    continue;
  }
  if (text[i] === "{") depth++;
  if (text[i] === "}" && --depth === 0) {
    chunks.push(text.slice(start, i + 1));
    start = i + 1;
  }
}
const tail = text.slice(start);

const isWidget = (c) => c.includes("keep-important: WidgetCards");
const moved = chunks.filter(isWidget).map((c) =>
  c
    .replace(/\s*!important/g, "")
    .replace(/ *\/\* keep-important:[^*]*\*\//g, "")
    // A section marker ("/* From widget-themes.css. */") is not a reason.
    .replace(/\/\* From [a-z-]+\.css\. \*\/\n?/g, ""),
);
const kept = chunks.filter((c) => !isWidget(c));

if (moved.length === 0) throw new Error("nothing to move");
writeFileSync(SRC, kept.join("") + tail);
writeFileSync(
  DEST,
  readFileSync(DEST, "utf8").replace(/\r\n/g, "\n").trimEnd() +
    "\n\n/* Rules that used to sit in inline-overrides.css as important ones, to beat\n" +
    "   an inline style WidgetCards no longer sets (theme contract, plan 2). Last\n" +
    "   in the layer, so they still win over the theme blocks above at equal\n" +
    "   specificity, as they did when they were important. */\n" +
    moved.join("") +
    "\n",
);
console.log(`moved ${moved.length} rules, kept ${kept.length}`);
