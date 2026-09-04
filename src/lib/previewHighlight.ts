/**
 * Quick Look's renderers for text and Markdown — the lazy chunk (QL-6, QL-7).
 *
 * Nothing imports this at module scope. `previewRender.ts` reaches it through a
 * dynamic `import()`, so Vite emits it as its own file and the highlighter's
 * weight lands on the first code preview rather than on every showing of the
 * overlay (PA-30). Budget: ≤ 132 KiB raw / ≤ 45 KiB gzipped for this chunk, and
 * ≤ 47 KiB gzipped for the Markdown renderer in the chunk beside it — both
 * amended to the measurement on 2026-09-04 (QL-6, QL-7), which is why adding a
 * language means re-measuring and amending the spec rather than raising the
 * constant in `previewBundle.test.ts`.
 *
 * The language list is curated rather than `highlight.js`'s default bundle,
 * which is 190-odd grammars and several hundred kilobytes. These 25 are the
 * file types a launcher plausibly previews, and the same list is mirrored in
 * `preview.rs::language_hint`, which names which of them a given extension
 * reaches.
 */
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import go from "highlight.js/lib/languages/go";
import ini from "highlight.js/lib/languages/ini";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import kotlin from "highlight.js/lib/languages/kotlin";
import php from "highlight.js/lib/languages/php";
import powershell from "highlight.js/lib/languages/powershell";
import python from "highlight.js/lib/languages/python";
import ruby from "highlight.js/lib/languages/ruby";
import rust from "highlight.js/lib/languages/rust";
import scss from "highlight.js/lib/languages/scss";
import sql from "highlight.js/lib/languages/sql";
import swift from "highlight.js/lib/languages/swift";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";


/**
 * The curated set. `toml` rides on `ini` and `html` on `xml` — the same grammar
 * under a second name, which is how the 25 names in QL-6 come out of 23
 * modules rather than 25.
 */
const LANGUAGES: Array<[string, Parameters<typeof hljs.registerLanguage>[1]]> = [
  ["javascript", javascript],
  ["typescript", typescript],
  ["json", json],
  ["rust", rust],
  ["python", python],
  ["go", go],
  ["c", c],
  ["cpp", cpp],
  ["csharp", csharp],
  ["java", java],
  ["kotlin", kotlin],
  ["swift", swift],
  ["ruby", ruby],
  ["php", php],
  ["sql", sql],
  ["bash", bash],
  ["powershell", powershell],
  ["yaml", yaml],
  ["ini", ini],
  ["xml", xml],
  ["css", css],
  ["scss", scss],
  ["diff", diff],
];

for (const [name, language] of LANGUAGES) hljs.registerLanguage(name, language);
hljs.registerAliases(["toml"], { languageName: "ini" });
hljs.registerAliases(["html", "htm"], { languageName: "xml" });
hljs.registerAliases(["tsx"], { languageName: "typescript" });
hljs.registerAliases(["jsx"], { languageName: "javascript" });

/**
 * QL-6's list, verbatim, as the names a preview can ask for.
 *
 * The requirement calls it "~25 languages" and then names 27; they come out of
 * the 23 modules above plus the aliases, and this array is what a test checks
 * the registrations against — a name here that no grammar answers to is a
 * language the spec promised and the chunk does not have.
 */
export const CURATED = [
  "javascript", "typescript", "tsx", "jsx", "json", "rust", "python", "go", "c", "cpp",
  "csharp", "java", "kotlin", "swift", "ruby", "php", "sql", "bash", "powershell", "yaml",
  "toml", "xml", "html", "css", "scss", "diff", "ini",
] as const;

/** True when every name in `CURATED` resolves to a registered grammar. */
export const allRegistered = () => CURATED.every((name) => !!hljs.getLanguage(name));

/**
 * The most auto-detection is ever given.
 *
 * `highlightAuto` runs every registered grammar over the text and keeps the
 * best score, so it costs 23 passes rather than one — affordable over the first
 * few kilobytes, which is all it needs to tell Python from PowerShell, and not
 * over a slice that has no hint because nobody named the file.
 */
export const AUTO_CAP = 8 * 1024;

/**
 * Highlighted HTML for one slice of a file.
 *
 * The hint comes off the extension on the Rust side; auto-detection is the
 * fallback and is limited to the registered set, so it cannot pull in a
 * grammar the chunk does not have. `ignoreIllegals` because a *slice* of a file
 * is routinely not a parseable whole (QL-11's head and tail both are), and the
 * alternative is throwing away the highlight of a 1 MiB head over one brace.
 *
 * Past `AUTO_CAP` an unhinted slice is escaped rather than detected, which
 * renders as the plain text it already would have been.
 */
export function highlight(code: string, language: string | null): string {
  try {
    if (language && hljs.getLanguage(language)) {
      return hljs.highlight(code, { language, ignoreIllegals: true }).value;
    }
    return code.length > AUTO_CAP ? escapeHtml(code) : hljs.highlightAuto(code).value;
  } catch {
    return escapeHtml(code);
  }
}

/** The escape the highlighter would have applied, for the path where it threw. */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
