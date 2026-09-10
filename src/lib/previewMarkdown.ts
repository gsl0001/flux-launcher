/**
 * Quick Look's Markdown renderer — its own lazy chunk (QL-7).
 *
 * Separate from the highlighter next door because the two have separate
 * budgets (≤ 45 KiB gzipped for the highlighter, ≤ 47 KiB for this) and a
 * Markdown preview should not pull 25 grammars in with it. Neither is imported
 * at module scope anywhere; `previewRender.ts` is the only door in.
 */
import MarkdownIt from "markdown-it";

/**
 * Markdown → HTML with raw HTML disabled (QL-7).
 *
 * `html: false` is a security requirement, not a preference: with it off, raw
 * HTML never enters the pipeline at all — a `<script>` in a `.md` file comes
 * out as the visible text `<script>` — which is why no sanitizer dependency is
 * needed to hand the result to `dangerouslySetInnerHTML`.
 *
 * `linkify` turns bare URLs into links; the panel intercepts every click and
 * routes it through the opener, so no link ever navigates the webview (QL-15).
 */
const md = new MarkdownIt({ html: false, linkify: true, typographer: false });

export function renderMarkdown(source: string): string {
  return md.render(source);
}
