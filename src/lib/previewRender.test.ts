// @vitest-environment jsdom
//
// QL-6's other acceptance: the highlighter chunk is not requested until the
// first code preview. `previewBundle.test.ts` asserts the chunk exists and is
// out of the entry bundle; this asserts nothing *fetches* it before a file
// needs it, which is the half a bundle-size check cannot see.
//
// Laziness is observed through each chunk's own side effect on evaluation —
// `previewHighlight` registers grammars, `previewMarkdown` constructs a
// parser — because that is what a dynamic `import()` actually costs. Both
// libraries are stubbed so the test pays neither.
//
// One test, walking the sequence in order: a module is evaluated once per run,
// so the "before" and "after" of that single evaluation cannot be split into
// separate cases without lying about what is being observed.

import { describe, expect, it, vi } from "vitest";

const registerLanguage = vi.hoisted(() => vi.fn());
const registerAliases = vi.hoisted(() => vi.fn());
const newParser = vi.hoisted(() => vi.fn());

vi.mock("highlight.js/lib/core", () => ({
  default: {
    registerLanguage,
    registerAliases,
    getLanguage: () => undefined,
    highlight: (code: string) => ({ value: code }),
    highlightAuto: (code: string) => ({ value: code }),
  },
}));

vi.mock("markdown-it", () => ({
  default: class {
    constructor() {
      newParser();
    }
    render(source: string) {
      return source;
    }
  },
}));

describe("the lazy chunks (QL-6, QL-7)", () => {
  it("fetches each chunk on its first use, once, and never the other's", async () => {
    // Importing the seam is what the overlay does at startup, and nothing else.
    const { loadHighlighter, loadMarkdown, loadRenderers } = await import("./previewRender");
    expect(registerLanguage).not.toHaveBeenCalled();
    expect(newParser).not.toHaveBeenCalled();

    // The first code preview.
    await loadHighlighter();
    const grammars = registerLanguage.mock.calls.length;
    expect(grammars).toBeGreaterThan(0);
    // Two chunks, not one: a code preview must not pull a Markdown parser.
    expect(newParser).not.toHaveBeenCalled();

    // Every later preview resolves against the same instance — the module is
    // evaluated once per session, so nothing registers a second time.
    await loadHighlighter();
    await loadRenderers(false);
    expect(registerLanguage.mock.calls.length).toBe(grammars);
    expect(newParser).not.toHaveBeenCalled();

    // The first Markdown preview loads the second chunk, and only then.
    await loadMarkdown();
    expect(newParser).toHaveBeenCalledTimes(1);
    await loadRenderers(true);
    expect(newParser).toHaveBeenCalledTimes(1);
    expect(registerLanguage.mock.calls.length).toBe(grammars);
  });
});
