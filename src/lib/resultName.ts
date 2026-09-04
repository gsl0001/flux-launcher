import type { Result } from "./buildResults";
import { KEY_PREFIX, type ResultKind } from "./kinds";

/**
 * AX-7: the accessible name of one result row.
 *
 * `"{name}, {kind}, {detail}"` plus the state suffixes that matter — and the
 * suffixes are the whole reason this exists rather than letting the row's text
 * content speak for itself. `minimized`, `elevated`, `off-screen`, `stale` and
 * `previewable` are all facts the row conveys with dimming, a glyph or a
 * badge; a screen-reader user gets none of them from the two lines of text.
 *
 * The badge is `aria-hidden` because its text is already in this name, which is
 * the other half of the same requirement: a name that repeats the badge and a
 * badge that is also read out is the same word twice.
 */

/** The kind, in the word the user would use for it rather than the type name. */
const KIND_WORDS: Record<ResultKind, string> = {
  app: "app",
  window: "window",
  setting: "setting",
  file: "file",
  clip: "clipboard item",
  snippet: "snippet",
  action: "action",
  tool: "tool",
  semantic: "result",
};

export function accessibleName(row: Result, previewable = false): string {
  const parts: string[] = [row.name, KIND_WORDS[row.kind] ?? "result"];
  if (row.detail) parts.push(row.detail);

  // Then the state suffixes, in the order AX-7 lists them, so two rows in the
  // same state are always described the same way round.
  if (row.window?.minimized) parts.push("minimized");
  // The count comes before the two window states, which is AX-7's order and its
  // reason: a count is a fact about the row and `elevated` / `off-screen` are
  // facts about a window, so hearing the count first is what tells a listener
  // whether the rest of the sentence is about one window or several.
  if (row.window?.groupSize !== undefined) parts.push(`${row.window.groupSize} windows`);
  if (row.collapsedOf !== undefined) parts.push(`1 of ${row.collapsedOf}`);
  // Both are facts the row conveys with a chip in its subtitle, which a screen
  // reader reads as part of `detail` if at all — and never as the state it is.
  if (row.window?.restricted) parts.push("elevated");
  if (row.window?.offScreen) parts.push("off-screen");
  if (row.stale) parts.push("stale");
  // Last, because it is the only suffix that describes what a *key* will do
  // rather than what the row is — and Space's binding is conditional (KB-9), so
  // it is announced exactly when it is live.
  if (previewable) parts.push("previewable");

  return parts.join(", ");
}

/**
 * KB-6's "the row's canonical text": what `Ctrl+C` puts on the clipboard.
 *
 * The definition, per kind, and it is a definition rather than a preference —
 * a user who copies a row means the durable string that identifies the thing,
 * not the label the launcher happens to draw:
 *
 *   - `file` — its path, which is what SI-12 says and what a path is for.
 *   - `app` — the path Flux launches, which is the `app:` key.
 *   - `setting` — its `ms-settings:` URI or `.cpl` command line (SI-11). The
 *     source supplies it as `copyText`, because the key holds a catalogue id
 *     and an id is not something to paste anywhere.
 *   - `tool`, the web fallback — the search URL, likewise from the source.
 *   - `window` — its title. A handle recycles within minutes (SI-7) and is
 *     meaningless outside this session, so the title is the only durable thing
 *     a window row has.
 *   - everything else — the row's name, which is the whole of what it is.
 *
 * `null` for a row with nothing worth copying, which is how the key falls back
 * to the search field's own copy rather than putting a label on the clipboard.
 */
export function canonicalText(row: Result): string | null {
  if (row.copyText) return row.copyText;
  // The two kinds whose key *is* the path. A lookup rather than a loop over
  // them: the question is which prefix this row's kind uses, and the answer is
  // one index.
  const prefix = row.kind === "file" || row.kind === "app" ? KEY_PREFIX[row.kind] : null;
  if (prefix && row.key.startsWith(prefix)) return row.key.slice(prefix.length) || null;
  return row.name || null;
}

export default accessibleName;
