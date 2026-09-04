import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * What a screen reader would say, as a thing a test can record.
 *
 * KB-13 and KB-15 both ask for transcripts, and a transcript captured by hand
 * from NVDA is a screenshot of one afternoon: it cannot fail when the wording
 * changes, and nothing stops it drifting from the build. This reads the two
 * places a reader gets its words from — the accessible name of what is focused
 * or active, and the polite live region — after each step of a scripted
 * sequence, and writes them out.
 *
 * It is not a substitute for hearing the real thing on the real screen reader
 * (that stays in the manual matrix, M-3 and M-8). It is the part that can be
 * kept honest between those runs.
 */

export interface Line {
  /** What the user just did. */
  did: string;
  /** The accessible name of the combobox, which is the mode's own label. */
  field: string;
  /** The accessible name of the option `aria-activedescendant` points at. */
  option: string;
  /** The polite region's text, if it changed. */
  said: string;
}

const nameOf = (node: Element | null): string =>
  node?.getAttribute("aria-label") ?? node?.textContent?.trim() ?? "";

/**
 * One line of transcript, read out of the rendered DOM exactly the way a reader
 * would find it: the combobox by role, the active option by the id the combobox
 * points at, the announcement from the polite region.
 */
export function capture(root: ParentNode, did: string): Line {
  const field = root.querySelector('[role="combobox"]');
  const activeId = field?.getAttribute("aria-activedescendant");
  // By attribute rather than by `#id`: an id selector would have to be escaped,
  // and jsdom has no `CSS.escape` to do it with.
  const option = activeId ? root.querySelector(`[id="${activeId}"] button`) : null;
  return {
    did,
    field: nameOf(field),
    option: nameOf(option),
    said: root.querySelector('[role="status"]')?.textContent?.trim() ?? "",
  };
}

/** The recorded expectation, as the document checked in beside the test. */
export function transcriptMarkdown(title: string, note: string, lines: Line[]): string {
  const rows = lines.map(
    (line) =>
      `| ${line.did} | ${line.field || "—"} | ${line.option || "—"} | ${line.said || "—"} |`,
  );
  return [
    `# ${title}`,
    "",
    note,
    "",
    "| Step | Field | Highlighted row | Announced |",
    "| --- | --- | --- | --- |",
    ...rows,
    "",
  ].join("\n");
}

export function writeTranscript(path: string, contents: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents, "utf8");
}
