import { validateTheme } from "../../lib/themeValidate";
import { THEME_REFUSAL_TEXT } from "../../lib/widgetTheme";
import { slugFor } from "../themeFile";

export type DownloadResult = { ok: true; fileName: string } | { ok: false; reason: string };

/** Saves the file unless Flux would refuse it, by the same validator Flux runs. */
export function downloadTheme(name: string, text: string, save = saveBlob): DownloadResult {
  const fileName = `${slugFor(name)}.css`;
  const verdict = validateTheme(slugFor(name), new TextEncoder().encode(text));
  if (verdict.refused) return { ok: false, reason: THEME_REFUSAL_TEXT[verdict.refused] };
  save(fileName, new Blob([text], { type: "text/css;charset=utf-8" }));
  return { ok: true, fileName };
}

function saveBlob(fileName: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Flux's limit (`MAX_BYTES` in `themeValidate.ts`) plus one byte. */
const READ_LIMIT = 256 * 1024 + 1;

/** A chosen file's text, at most 256 KB + 1 byte read, so an oversized file is
 *  still refused by size rather than read whole. */
export async function readThemeFile(file: File): Promise<string> {
  return file.slice(0, READ_LIMIT).text();
}
