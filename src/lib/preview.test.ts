import { describe, expect, it } from "vitest";

import {
  clipPreviewBody,
  externalHref,
  formatBytes,
  previewTargetFor,
  spacePreviews,
  summarise,
  type Preview,
} from "./preview";

/**
 * KB-9 — the space bar rule, as a pure function of the three things the search
 * field already holds: the query, the caret, and the highlighted row's name.
 *
 * The acceptance cases are 05's own: typing `visual studio` then Space types a
 * space; pressing Space again previews; typing `report.pdf` where the top row is
 * `report.pdf` previews on the first press.
 */
describe("KB-9, the space bar rule", () => {
  const row = "report.pdf";

  it("types a space in the middle of a word", () => {
    expect(spacePreviews({ query: "visual studio", caret: 13, rowName: row })).toBe(false);
  });

  it("previews once the query already ends in a space", () => {
    expect(spacePreviews({ query: "visual studio ", caret: 14, rowName: row })).toBe(true);
  });

  it("previews on an empty query", () => {
    expect(spacePreviews({ query: "", caret: 0, rowName: row })).toBe(true);
  });

  it("previews when the query is exactly the highlighted row", () => {
    expect(spacePreviews({ query: "report.pdf", caret: 10, rowName: row })).toBe(true);
    // Case-folded: nobody types a row's capitals to reach it.
    expect(spacePreviews({ query: "REPORT.PDF", caret: 10, rowName: row })).toBe(true);
  });

  it("types a space when the caret is not at the end", () => {
    expect(spacePreviews({ query: "report.pdf", caret: 3, rowName: row })).toBe(false);
    // A range selection has no single end-of-query caret either.
    expect(spacePreviews({ query: "a ", caret: 1, rowName: row })).toBe(false);
  });

  it("never previews with nothing highlighted", () => {
    expect(spacePreviews({ query: "", caret: 0, rowName: null })).toBe(false);
    expect(spacePreviews({ query: "", caret: 0, rowName: null, always: true })).toBe(false);
  });

  /** QL-1's `quicklook_space_always`: the condition is removed, not the row. */
  it("previews unconditionally under quicklook_space_always", () => {
    expect(spacePreviews({ query: "visual studio", caret: 13, rowName: row, always: true })).toBe(
      true,
    );
  });
});

describe("what a row can be previewed from", () => {
  it("takes the path off a file row's key", () => {
    expect(previewTargetFor({ key: "file:C:\\a\\b.txt", name: "b.txt" })).toEqual({
      path: "C:\\a\\b.txt",
      name: "b.txt",
    });
  });

  it("refuses every other namespace", () => {
    expect(previewTargetFor({ key: "app:C:\\chrome.exe", name: "Chrome" })).toBeNull();
    expect(previewTargetFor({ key: "win:1234", name: "Downloads" })).toBeNull();
    expect(previewTargetFor({ key: "web", name: "Search" })).toBeNull();
    expect(previewTargetFor(undefined)).toBeNull();
    // A `file:` key with nothing after it is not a path.
    expect(previewTargetFor({ key: "file:", name: "" })).toBeNull();
  });

  /** CL-17: a clip row previews its payload, not a file. */
  it("points a clip row at its payload", () => {
    expect(previewTargetFor({ key: "clip:9f3a", name: "invoice #4471" })).toEqual({
      path: "clip:9f3a",
      name: "invoice #4471",
      clipId: "9f3a",
      clipThumb: null,
    });
    // CL-11: an image past the blob cap kept only its thumbnail, and Quick Look
    // shows that rather than refusing.
    expect(
      previewTargetFor({ key: "clip:9f3a", name: "Image 8×8", clip: { thumb: "data:image/jpeg;base64,zz" } }),
    ).toMatchObject({ clipId: "9f3a", clipThumb: "data:image/jpeg;base64,zz" });
    expect(previewTargetFor({ key: "clip:", name: "" })).toBeNull();
  });
});

/** §4's renderers, routed over a clipboard payload rather than a file (CL-17). */
describe("what a clip previews as", () => {
  const content = {
    text: null as string | null,
    files: null as string[] | null,
    image: null as string | null,
    unavailable: false,
  };

  it("routes text, and splits a lone URL out as a link", () => {
    expect(clipPreviewBody({ ...content, text: "const a = 1" })).toEqual({
      type: "text",
      text: "const a = 1",
    });
    expect(clipPreviewBody({ ...content, text: "  https://example.com/a?b=c " })).toEqual({
      type: "link",
      url: "https://example.com/a?b=c",
    });
    // A URL inside a sentence is text: the link renderer offers to open what it
    // shows, and it must not offer to open a fragment of a paragraph.
    expect(clipPreviewBody({ ...content, text: "see https://example.com for more" }).type).toBe(
      "text",
    );
    // Nothing but http(s) — a `file:` or `javascript:` payload is text.
    expect(clipPreviewBody({ ...content, text: "javascript:alert(1)" }).type).toBe("text");
  });

  it("prefers the file list, and falls back to the thumbnail for an image", () => {
    expect(
      clipPreviewBody({ ...content, text: "C:\\a\\b.txt", files: ["C:\\a\\b.txt"] }),
    ).toEqual({ type: "files", files: ["C:\\a\\b.txt"] });
    expect(clipPreviewBody({ ...content, image: "data:image/png;base64,aa" })).toEqual({
      type: "image",
      url: "data:image/png;base64,aa",
    });
    expect(clipPreviewBody({ ...content }, "data:image/jpeg;base64,zz")).toEqual({
      type: "image",
      url: "data:image/jpeg;base64,zz",
    });
  });

  /** CL-14: the panel says what is wrong rather than painting nothing. */
  it("names an unavailable payload", () => {
    expect(clipPreviewBody({ ...content, text: "still here", unavailable: true })).toEqual({
      type: "unavailable",
      reason: "content unavailable",
    });
    expect(clipPreviewBody({ ...content }).type).toBe("unavailable");
  });
});

/**
 * QL-7 / QL-15: a Markdown link is a string out of a previewed file, and the
 * opener it would reach hands its argument to the shell. Only the schemes a
 * document legitimately links out with may get that far.
 */
describe("which links Quick Look will open", () => {
  it("admits the three schemes a document links out with", () => {
    expect(externalHref("https://example.com/docs")).toBe("https://example.com/docs");
    expect(externalHref("http://example.com/")).toBe("http://example.com/");
    expect(externalHref("mailto:me@example.com")).toBe("mailto:me@example.com");
  });

  it("refuses anything that would reach the shell or the disk", () => {
    // The two that used to launch a program on one click.
    expect(externalHref("C:/Windows/System32/calc.exe")).toBeNull();
    expect(externalHref("//10.0.0.5/share/payload.exe")).toBeNull();
    expect(externalHref("\\\\10.0.0.5\\share\\payload.exe")).toBeNull();
    expect(externalHref("file:///C:/Windows/System32/calc.exe")).toBeNull();
    expect(externalHref("javascript:alert(1)")).toBeNull();
    expect(externalHref("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(externalHref("ms-settings:privacy")).toBeNull();
    // A relative reference resolves against nothing, so it parses as nothing.
    expect(externalHref("./sibling.md")).toBeNull();
    expect(externalHref("#heading")).toBeNull();
    expect(externalHref("")).toBeNull();
  });
});

describe("the curated highlighter (QL-6)", () => {
  it("registers every language QL-6 names", async () => {
    const { CURATED, allRegistered, highlight } = await import("./previewHighlight");
    expect(allRegistered()).toBe(true);
    expect(CURATED).toHaveLength(27);
    // A hint outside the set falls back to auto-detection over the registered
    // grammars rather than throwing or pulling one in.
    expect(highlight("SELECT 1", "sql")).toContain("hljs-keyword");
    expect(typeof highlight("plain words", "klingon")).toBe("string");
  });

  /** Auto-detection runs every grammar, so it is given a few kilobytes and no
   *  more; past that the slice is escaped, which renders as the plain text it
   *  would otherwise have been. */
  it("never auto-detects more than a few kilobytes", async () => {
    const { AUTO_CAP, highlight } = await import("./previewHighlight");
    const small = "def f():\n    return 1\n".repeat(4);
    expect(highlight(small, null)).toContain("hljs-");

    const huge = `${"x".repeat(AUTO_CAP)}\n<b>&</b>`;
    const out = highlight(huge, null);
    expect(out).not.toContain("hljs-");
    expect(out).toContain("&lt;b&gt;&amp;&lt;/b&gt;");

    // A named grammar is still highlighted at any size: it is one pass.
    expect(highlight(`${"a ".repeat(AUTO_CAP)}SELECT 1`, "sql")).toContain("hljs-keyword");
  });

  /** QL-7: raw HTML never enters the pipeline, so a `<script>` is text. */
  it("renders Markdown with raw HTML disabled", async () => {
    const { renderMarkdown } = await import("./previewMarkdown");
    const html = renderMarkdown("# Hi\n\n<script>alert(1)</script>\n\n<img onerror=x>");
    expect(html).toContain("<h1>");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    // The `<img onerror>` fixture is visible text too, not an element.
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img onerror=x&gt;");
  });
});

describe("the metadata card's formatting", () => {
  it("reads sizes in the unit a human would", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
  });

  /** QL-14: the one line a screen reader says when the preview opens. */
  it("summarises a preview in one line", () => {
    const preview: Preview = {
      meta: {
        path: "C:\\a\\shot.png",
        name: "shot.png",
        extension: "png",
        size_bytes: 2411724,
        created_ms: null,
        modified_ms: Date.UTC(2026, 8, 2, 12),
        accessed_ms: null,
        read_only: false,
        hidden: false,
        system: false,
        is_dir: false,
        icon_data_url: null,
        product_name: null,
        product_version: null,
      },
      body: { type: "image", url: "http://asset.localhost/x" },
    };
    const line = summarise(preview);
    expect(line).toContain("shot.png");
    expect(line).toContain("PNG file");
    expect(line).toContain("2.3 MB");
    expect(line).toContain("modified");
  });
});
