/**
 * The seam between the preview panel and its two lazy chunks (QL-6, QL-7).
 *
 * Two, not one: the highlighter and the Markdown renderer have separate budgets
 * (≤ 132 KiB raw / ≤ 45 KiB gzipped, and ≤ 47 KiB gzipped) and separate reasons
 * to load, so a
 * Markdown preview does not pull 23 grammars in with it and a code preview does
 * not pull a Markdown parser.
 *
 * One module-level promise each, so a chunk is fetched once per session and
 * every later preview resolves against the same instance. Nothing here imports
 * either statically — that is the whole point, and it is what keeps them out of
 * the entry bundle (PA-30).
 */
export type Highlighter = typeof import("./previewHighlight");
export type MarkdownRenderer = typeof import("./previewMarkdown");

/** What the panel renders with once both halves it needs have landed. */
export interface Renderers {
  highlight: Highlighter["highlight"];
  renderMarkdown: MarkdownRenderer["renderMarkdown"];
}

let highlighter: Promise<Highlighter> | null = null;
let markdown: Promise<MarkdownRenderer> | null = null;

export function loadHighlighter(): Promise<Highlighter> {
  highlighter ??= import("./previewHighlight");
  return highlighter;
}

export function loadMarkdown(): Promise<MarkdownRenderer> {
  markdown ??= import("./previewMarkdown");
  return markdown;
}

/**
 * Both renderers, for a panel that does not know yet which one it needs.
 *
 * A Markdown preview needs both — the raw toggle renders the source through the
 * highlighter's code path (QL-7) — and a code preview only needs the first, so
 * the caller says which by passing `withMarkdown`.
 */
export async function loadRenderers(withMarkdown = true): Promise<Renderers> {
  const [hl, md] = await Promise.all([
    loadHighlighter(),
    withMarkdown ? loadMarkdown() : Promise.resolve(null),
  ]);
  return {
    highlight: hl.highlight,
    renderMarkdown: md ? md.renderMarkdown : () => "",
  };
}

/** Test seam: forget the chunks so a later test can observe a fresh load. */
export function resetRenderers() {
  highlighter = null;
  markdown = null;
}
