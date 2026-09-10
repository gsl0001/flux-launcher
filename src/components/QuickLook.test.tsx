// @vitest-environment jsdom
//
// One render per `Preview` variant (QL-4…QL-11), plus the two rules that hold
// for all of them: the panel never takes focus (QL-14) and it never renders a
// blank pane (PS-16).

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";

import QuickLook from "./QuickLook";
import { MotionProvider } from "../lib/MotionProvider";
import { HIGHLIGHT_CAP, type Preview, type PreviewBody, type PreviewTarget } from "../lib/preview";
import type { ClipPreview } from "../lib/commands";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));

/** The shell-launch path, which is the one thing a preview must not be able to
 *  aim (QL-15). Spied on rather than stubbed out, so a test can say exactly
 *  what reached it. */
const openPath = vi.hoisted(() => vi.fn(async (_path: string) => {}));
vi.mock("../lib/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/commands")>()),
  openPath,
}));

const meta = (over: Partial<Preview["meta"]> = {}): Preview["meta"] => ({
  path: "C:\\Users\\me\\notes.txt",
  name: "notes.txt",
  extension: "txt",
  size_bytes: 1234,
  created_ms: Date.UTC(2026, 0, 1),
  modified_ms: Date.UTC(2026, 7, 12),
  accessed_ms: null,
  read_only: false,
  hidden: false,
  system: false,
  is_dir: false,
  icon_data_url: null,
  product_name: null,
  product_version: null,
  ...over,
});

/** Renders the panel over one already-resolved preview. */
function show(body: PreviewBody, over: Partial<Preview["meta"]> = {}) {
  const preview: Preview = { meta: meta(over), body };
  const view = render(
    <MotionProvider name="instant">
      <QuickLook
        targets={[{ path: preview.meta.path, name: preview.meta.name }]}
        load={async () => preview}
      />
    </MotionProvider>,
  );
  return { ...view, preview };
}

const panel = () => screen.getByRole("dialog");

afterEach(cleanup);

describe("the panel itself", () => {
  /** QL-14: a dialog that is deliberately not modal — the list behind it is
   *  still being driven by the arrow keys. */
  it("is a non-modal dialog named for the file", async () => {
    show({ type: "unavailable", reason: "No preview for .psd files." });
    await waitFor(() => expect(panel().getAttribute("aria-modal")).toBe("false"));
    expect(panel().getAttribute("aria-label")).toContain("notes.txt");
  });

  /** QL-14, PS-15: focus stays in the search field. Nothing here is focusable
   *  in the tab order, and nothing calls `focus()`. */
  it("never takes focus", async () => {
    show({ type: "unavailable", reason: "No preview." });
    await waitFor(() => expect(panel()).toBeTruthy());
    expect(document.activeElement).toBe(document.body);
    for (const node of panel().querySelectorAll("button, iframe, a")) {
      expect(node.getAttribute("tabindex")).toBe("-1");
    }
  });

  /** QL-14: the summary is announced politely as the selection moves. */
  it("announces a summary through a live region", async () => {
    show({ type: "image", url: "http://asset.localhost/a.png" }, { extension: "png" });
    const region = panel().querySelector("[data-flux-quicklook-summary]");
    expect(region?.getAttribute("aria-live")).toBe("polite");
    await waitFor(() => expect(region?.textContent).toContain("PNG file"));
  });

  /** Nothing is rendered at all while there is nothing to preview — QL-13's
   *  array shape means "closed" is the empty array. */
  it("renders nothing with no targets", () => {
    render(
      <MotionProvider name="instant">
        <QuickLook targets={[]} load={async () => ({ meta: meta(), body: { type: "unavailable", reason: "x" } })} />
      </MotionProvider>,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("one renderer per variant", () => {
  it("text: renders the body, and the head-and-tail divider over the cap", async () => {
    show({
      type: "text",
      body: "first line",
      tail: "last line",
      truncated_head: true,
      truncated_tail: true,
      omitted_bytes: 3 * 1024 * 1024,
      total_bytes: 4 * 1024 * 1024,
      language_hint: null,
    });
    await screen.findByText(/first line/);
    expect(screen.getByText(/last line/)).toBeTruthy();
    // QL-11's divider, stating what is not shown.
    const divider = panel().querySelector("[data-flux-quicklook-divider]");
    expect(divider?.textContent).toContain("3.0 MB not shown");
  });

  it("markdown: renders the source before the chunk lands, and never as HTML", async () => {
    show({
      type: "markdown",
      body: "# Title\n\n<script>alert(1)</script>",
      tail: null,
      truncated_head: false,
      truncated_tail: false,
      omitted_bytes: 0,
      total_bytes: 40,
    });
    // Whether or not the lazy chunk has resolved, a `<script>` in the file is
    // visible text and never a script element (QL-7, QL-15).
    await screen.findByText(/alert\(1\)/);
    expect(panel().querySelector("script")).toBeNull();
  });

  it("image: an <img> over the asset URL, alt-texted with the file name", async () => {
    show({ type: "image", url: "http://asset.localhost/a.png" }, { name: "a.png", extension: "png" });
    const img = await screen.findByAltText("a.png");
    expect(img.getAttribute("src")).toBe("http://asset.localhost/a.png");
  });

  it("thumbnail: the shell's PNG as a data URL", async () => {
    show({ type: "thumbnail", png_data_url: "data:image/png;base64,AAA" }, { name: "deck.pptx" });
    const img = await screen.findByAltText("deck.pptx");
    expect(img.getAttribute("src")).toBe("data:image/png;base64,AAA");
  });

  /** QL-5, QL-15: WebView2's own viewer, sandboxed, with the toolbar off. */
  it("pdf: a sandboxed iframe on the asset URL", async () => {
    show(
      { type: "pdf", url: "http://asset.localhost/a.pdf", thumbnail_data_url: null },
      { name: "a.pdf", extension: "pdf" },
    );
    const frame = await screen.findByTitle("a.pdf");
    expect(frame.getAttribute("sandbox")).toBe("allow-same-origin");
    expect(frame.getAttribute("src")).toContain("#toolbar=0");
  });

  /** QL-5: with the iframe's `load` suppressed — which is what a runtime with
   *  no PDF viewer looks like — the fallback takes over inside 1500–2000 ms. */
  it("pdf: falls back when the viewer never loads", async () => {
    // jsdom fires `load` on any attached iframe, so the suppression is a
    // capture listener at the document: it runs before React's own handler on
    // the element, and stops the event ever reaching it.
    const suppress = (e: Event) => e.stopImmediatePropagation();
    document.addEventListener("load", suppress, true);
    vi.useFakeTimers();
    try {
      show(
      { type: "pdf", url: "http://asset.localhost/a.pdf", thumbnail_data_url: null },
      { name: "a.pdf", extension: "pdf" },
    );
      // Twice: the first advance is what lets the read resolve and the iframe
      // mount, so its 1500 ms timer only starts during it.
      // Two passes: the first lets the read resolve and the iframe mount — its
      // 1500 ms timer does not exist until then — and the second spends the
      // time the viewer had to answer in.
      await act(async () => {
        await Promise.resolve();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(screen.getByText(/no PDF viewer/i)).toBeTruthy();
    } finally {
      vi.useRealTimers();
      document.removeEventListener("load", suppress, true);
    }
  });

  it("media: a video element that streams rather than buffers", async () => {
    const { container } = show(
      { type: "media", url: "http://asset.localhost/a.mp4", kind: "video" },
      { name: "a.mp4", extension: "mp4" },
    );
    await waitFor(() => expect(container.querySelector("video")).toBeTruthy());
    const video = container.querySelector("video");
    expect(video?.getAttribute("preload")).toBe("metadata");
    expect(video?.hasAttribute("controls")).toBe(true);
  });

  it("media: an audio element with controls", async () => {
    const { container } = show(
      { type: "media", url: "http://asset.localhost/a.mp3", kind: "audio" },
      { name: "a.mp3", extension: "mp3" },
    );
    await waitFor(() => expect(container.querySelector("audio")).toBeTruthy());
  });

  /** QL-9: the listing, and the true total in the footer. */
  it("folder: lists its children and states the real total", async () => {
    show(
      {
        type: "folder",
        entries: [
          { name: "src", is_dir: true, size_bytes: null, modified_ms: null },
          { name: "readme.md", is_dir: false, size_bytes: 2048, modified_ms: null },
        ],
        total: 4312,
      },
      { name: "flux", is_dir: true, extension: "" },
    );
    const list = await screen.findByRole("list");
    expect(within(list).getByText("src\\")).toBeTruthy();
    expect(within(list).getByText("readme.md")).toBeTruthy();
    expect(screen.getByText("2 of 4,312 items")).toBeTruthy();
  });

  /** QL-10 / PS-16: a named refusal plus the full metadata card. Never blank. */
  it("unavailable: names the refusal and still shows the card", async () => {
    show({ type: "unavailable", reason: "No preview for .psd files." }, { extension: "psd" });
    await screen.findByText("No preview for .psd files.");
    const card = panel().querySelector("[data-flux-quicklook-meta]");
    expect(card?.textContent).toContain("C:\\Users\\me\\notes.txt");
    expect(card?.textContent).toContain("1,234 bytes");
  });
});

describe("loading", () => {
  /** QL-12: a skeleton at 120 ms, carrying the file name — never a blank pane. */
  it("shows a named skeleton for a slow read", async () => {
    vi.useFakeTimers();
    try {
      render(
        <MotionProvider name="instant">
          <QuickLook
            targets={[{ path: "C:\\a\\slow.bin", name: "slow.bin" }]}
            load={() => new Promise(() => {})}
          />
        </MotionProvider>,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(150);
      });
      expect(screen.getByText(/Loading slow\.bin/)).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  /** QL-3: a read that lands for a file the selection has already left is
   *  dropped rather than painted over the current one. */
  it("ignores an answer for a target it has moved off", async () => {
    const resolvers: Record<string, (p: Preview) => void> = {};
    const load = (path: string) =>
      new Promise<Preview>((resolve) => {
        resolvers[path] = resolve;
      });
    const view = render(
      <MotionProvider name="instant">
        <QuickLook targets={[{ path: "C:\\a\\first.txt", name: "first.txt" }]} load={load} />
      </MotionProvider>,
    );
    view.rerender(
      <MotionProvider name="instant">
        <QuickLook targets={[{ path: "C:\\a\\second.txt", name: "second.txt" }]} load={load} />
      </MotionProvider>,
    );
    // The first read finishes late.
    resolvers["C:\\a\\first.txt"]?.({
      meta: meta({ name: "first.txt", path: "C:\\a\\first.txt" }),
      body: { type: "unavailable", reason: "the stale one" },
    });
    resolvers["C:\\a\\second.txt"]?.({
      meta: meta({ name: "second.txt", path: "C:\\a\\second.txt" }),
      body: { type: "unavailable", reason: "the current one" },
    });
    await screen.findByText("the current one");
    expect(screen.queryByText("the stale one")).toBeNull();
  });
});

describe("accessibility (QL-14)", () => {
  /** The dialog is labelled by the file name and described by the summary. */
  it("points aria-describedby at the visually-hidden summary", async () => {
    show({ type: "image", url: "http://asset.localhost/a.png" }, { name: "a.png", extension: "png" });
    await waitFor(() => expect(panel()).toBeTruthy());
    const describedBy = panel().getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    const summary = document.getElementById(describedBy as string);
    expect(summary?.getAttribute("data-flux-quicklook-summary")).toBe("");
    await waitFor(() => expect(summary?.textContent).toContain("PNG file"));
  });

  /**
   * QL-14's acceptance, mechanised: an axe-core pass over each renderer's
   * rendered output.
   *
   * Scoped to the panel rather than the document, and with the rules that need
   * a whole page turned off — the panel is a fragment mounted into a bare jsdom
   * body, so "the page has a main landmark" and "content is inside a landmark"
   * are complaints about the harness rather than about the renderer.
   * `color-contrast` goes with them because jsdom has no layout and no canvas
   * to sample; QL-14's 4.5:1 is checked against the tokens, not here. And
   * `iframes: false` because jsdom cannot postMessage into QL-5's sandboxed
   * frame — its contents are WebView2's PDF viewer, not Flux's markup.
   */
  const options: axe.RunOptions = {
    iframes: false,
    rules: Object.fromEntries(
      [
        "region",
        "page-has-heading-one",
        "landmark-one-main",
        "bypass",
        "color-contrast",
      ].map((rule) => [rule, { enabled: false }]),
    ),
  };

  const cases: Array<[string, PreviewBody, Partial<Preview["meta"]>]> = [
    [
      "text",
      {
        type: "text",
        body: "const a = 1;",
        tail: null,
        truncated_head: false,
        truncated_tail: false,
        omitted_bytes: 0,
        total_bytes: 12,
        language_hint: "typescript",
      },
      { name: "a.ts", extension: "ts" },
    ],
    [
      "markdown",
      {
        type: "markdown",
        body: "# Title",
        tail: null,
        truncated_head: false,
        truncated_tail: false,
        omitted_bytes: 0,
        total_bytes: 7,
      },
      { name: "readme.md", extension: "md" },
    ],
    [
      "image",
      { type: "image", url: "http://asset.localhost/a.png" },
      { name: "a.png", extension: "png" },
    ],
    [
      "thumbnail",
      { type: "thumbnail", png_data_url: "data:image/png;base64,AAA" },
      { name: "deck.pptx", extension: "pptx" },
    ],
    [
      "pdf",
      { type: "pdf", url: "http://asset.localhost/a.pdf", thumbnail_data_url: null },
      { name: "a.pdf", extension: "pdf" },
    ],
    [
      "media",
      { type: "media", url: "http://asset.localhost/a.mp4", kind: "video" },
      { name: "a.mp4", extension: "mp4" },
    ],
    [
      "folder",
      {
        type: "folder",
        entries: [{ name: "src", is_dir: true, size_bytes: null, modified_ms: null }],
        total: 1,
      },
      { name: "flux", is_dir: true, extension: "" },
    ],
    [
      "unavailable",
      { type: "unavailable", reason: "No preview for .psd files." },
      { name: "art.psd", extension: "psd", icon_data_url: "data:image/png;base64,AAA" },
    ],
  ];

  for (const [name, body, over] of cases) {
    it(`has no axe violations rendering ${name}`, async () => {
      const { container } = show(body, over);
      await waitFor(() => expect(container.querySelector("[role=dialog]")).toBeTruthy());
      const results = await axe.run(container, options);
      expect(
        results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(" | ")}`),
      ).toEqual([]);
    });
  }
});

describe("the renderers the spec review added", () => {
  /** QL-11: an over-cap `.md` gets the head, the divider, and the tail. */
  it("markdown: head and tail with the omitted-byte divider", async () => {
    show(
      {
        type: "markdown",
        body: "# The start",
        tail: "the very end",
        truncated_head: true,
        truncated_tail: true,
        omitted_bytes: 3 * 1024 * 1024,
        total_bytes: 4 * 1024 * 1024,
      },
      { name: "book.md", extension: "md" },
    );
    await screen.findByText(/The start/);
    const divider = panel().querySelector("[data-flux-quicklook-divider]");
    expect(divider?.textContent).toContain("3.0 MB not shown");
    await waitFor(() => expect(panel().textContent).toContain("the very end"));
  });

  /** QL-5: the fallback is a picture of page 1 and an offer, not a refusal. */
  it("pdf: the fallback shows the shell thumbnail beside the offer", async () => {
    const suppress = (e: Event) => e.stopImmediatePropagation();
    document.addEventListener("load", suppress, true);
    vi.useFakeTimers();
    try {
      show(
        {
          type: "pdf",
          url: "http://asset.localhost/a.pdf",
          thumbnail_data_url: "data:image/png;base64,PAGEONE",
        },
        { name: "a.pdf", extension: "pdf" },
      );
      await act(async () => {
        await Promise.resolve();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(screen.getByAltText("a.pdf").getAttribute("src")).toBe(
        "data:image/png;base64,PAGEONE",
      );
      expect(screen.getByText(/Open a\.pdf in your PDF reader/)).toBeTruthy();
    } finally {
      vi.useRealTimers();
      document.removeEventListener("load", suppress, true);
    }
  });

  /** QL-10: the card gains the shell icon, the version resource and a copy. */
  it("metadata: the icon, the product rows, and a copy affordance", async () => {
    show(
      { type: "unavailable", reason: "No preview for .exe files." },
      {
        name: "flux.exe",
        extension: "exe",
        path: "C:\\Program Files\\Flux\\flux.exe",
        icon_data_url: "data:image/png;base64,ICON",
        product_name: "Flux",
        product_version: "0.1.0",
      },
    );
    const card = await waitFor(() => {
      const node = panel().querySelector("[data-flux-quicklook-meta]");
      expect(node).toBeTruthy();
      return node as HTMLElement;
    });
    expect(card.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,ICON");
    expect(card.textContent).toContain("Flux");
    expect(card.textContent).toContain("0.1.0");

    const copy = within(card).getByLabelText(/^Copy path of /);
    // Out of the tab order like everything else in the panel (QL-14).
    expect(copy.getAttribute("tabindex")).toBe("-1");
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await act(async () => {
      copy.click();
    });
    expect(writeText).toHaveBeenCalledWith("C:\\Program Files\\Flux\\flux.exe");
  });

  /** QL-3's backend half: a `null` answer is a cancelled read, not a failure. */
  it("paints nothing for a read the backend abandoned", async () => {
    render(
      <MotionProvider name="instant">
        <QuickLook
          targets={[{ path: "C:\\a\\gone.txt", name: "gone.txt" }]}
          load={async () => null}
        />
      </MotionProvider>,
    );
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    expect(screen.queryByText(/could not preview/i)).toBeNull();
  });

  /** The generation the panel passes is the one it drops late answers by. */
  it("passes a rising generation to the command", async () => {
    const seen: number[] = [];
    const load = async (path: string, generation: number): Promise<Preview> => {
      seen.push(generation);
      return { meta: meta({ path }), body: { type: "unavailable", reason: path } };
    };
    const view = render(
      <MotionProvider name="instant">
        <QuickLook targets={[{ path: "C:\\a\\one.txt", name: "one.txt" }]} load={load} />
      </MotionProvider>,
    );
    view.rerender(
      <MotionProvider name="instant">
        <QuickLook targets={[{ path: "C:\\a\\two.txt", name: "two.txt" }]} load={load} />
      </MotionProvider>,
    );
    await screen.findByText("C:\\a\\two.txt");
    expect(seen).toHaveLength(2);
    expect(seen[1]).toBeGreaterThan(seen[0]);
  });
});

/**
 * The three rules the spec review's second pass added: what a link may reach,
 * what a slice may cost to paint, and what a picture does when it will not
 * decode.
 */
describe("what a preview is allowed to do", () => {
  afterEach(() => openPath.mockClear());

  /** QL-7 / QL-15: the opener runs its argument through the shell, so a link
   *  out of a previewed document reaches it only if it is one of the three
   *  schemes a document legitimately links out with. */
  it("opens only http, https and mailto links", async () => {
    show(
      {
        type: "markdown",
        body: [
          "[docs](https://example.com/docs)",
          "[write](mailto:me@example.com)",
          "[calc](C:/Windows/System32/calc.exe)",
          "[payload](//10.0.0.5/share/payload.exe)",
        ].join("\n\n"),
        tail: null,
        truncated_head: false,
        truncated_tail: false,
        omitted_bytes: 0,
        total_bytes: 200,
      },
      { name: "readme.md", extension: "md" },
    );
    // The rendered branch, which is where an anchor exists at all.
    await waitFor(() => expect(panel().querySelectorAll("a")).toHaveLength(4));
    for (const anchor of panel().querySelectorAll("a")) fireEvent.click(anchor);

    expect(openPath.mock.calls.map(([href]) => href)).toEqual([
      "https://example.com/docs",
      "mailto:me@example.com",
    ]);
  });

  /** QL-11's head is a MiB, and highlighting it is one synchronous pass on the
   *  thread the arrow keys are on. Past the cap the slice is plain text. */
  it("stops highlighting past the cap", async () => {
    const code = (body: string): PreviewBody => ({
      type: "text",
      body,
      tail: null,
      truncated_head: false,
      truncated_tail: false,
      omitted_bytes: 0,
      total_bytes: body.length,
      language_hint: "javascript",
    });

    const small = show(code("const a = 1;"), { name: "a.js", extension: "js" });
    await waitFor(() => expect(panel().querySelector("pre.hljs")).toBeTruthy());
    small.unmount();

    show(code(`const a = 1;\n${"x".repeat(HIGHLIGHT_CAP)}`), { name: "big.js", extension: "js" });
    await screen.findByText(/const a = 1;/);
    await act(async () => {
      await Promise.resolve();
    });
    expect(panel().querySelector("pre.hljs")).toBeNull();
  });

  /** The same cap over the Markdown parse, which is the same one pass. */
  it("shows a markdown document past the cap as its source", async () => {
    const doc = (body: string): PreviewBody => ({
      type: "markdown",
      body,
      tail: null,
      truncated_head: false,
      truncated_tail: false,
      omitted_bytes: 0,
      total_bytes: body.length,
    });

    const small = show(doc("# Title"), { name: "a.md", extension: "md" });
    await waitFor(() => expect(panel().querySelector(".flux-markdown")).toBeTruthy());
    small.unmount();

    show(doc(`# Title\n${"x".repeat(HIGHLIGHT_CAP)}`), { name: "big.md", extension: "md" });
    // The source, `#` and all, rather than a heading.
    await screen.findByText(/# Title/);
    await act(async () => {
      await Promise.resolve();
    });
    expect(panel().querySelector(".flux-markdown")).toBeNull();
  });

  /** PS-16: a picture the decoder rejects is a named refusal and the card,
   *  never the browser's broken-image glyph. */
  it("falls back to the card when an image will not decode", async () => {
    show({ type: "image", url: "http://asset.localhost/a.png" }, { name: "a.png", extension: "png" });
    fireEvent.error(await screen.findByAltText("a.png"));
    expect(await screen.findByText(/could not decode this image/i)).toBeTruthy();
    expect(panel().querySelector("[data-flux-quicklook-meta]")).toBeTruthy();
  });
});

/** CL-17: Space over a clip row previews the payload through §4's renderers. */
describe("a clipboard payload (CL-17)", () => {
  const content = (over: Partial<ClipPreview> = {}): ClipPreview => ({
    id: "9f3a",
    text: null,
    text_truncated: false,
    files: null,
    image: null,
    image_too_large: false,
    truncated: false,
    truncated_by_cap: false,
    truncated_by_deadline: false,
    unavailable: false,
    ...over,
  });

  function showClip(over: Partial<ClipPreview> = {}, target: Partial<PreviewTarget> = {}) {
    return render(
      <MotionProvider name="instant">
        <QuickLook
          targets={[{ path: "clip:9f3a", name: "invoice #4471", clipId: "9f3a", ...target }]}
          loadClip={async () => content(over)}
        />
      </MotionProvider>,
    );
  }

  it("renders copied text monospaced and wrapped", async () => {
    showClip({ text: "SELECT *\n  FROM invoices" });
    const pre = await screen.findByText(/FROM invoices/);
    expect(pre.className).toContain("font-mono");
    expect(pre.className).toContain("whitespace-pre-wrap");
  });

  /** A link shows its URL and offers to open it. Nothing is fetched. */
  it("renders a copied link without reaching for it", async () => {
    showClip({ text: "https://example.com/invoices/4471" });
    expect(await screen.findByText("https://example.com/invoices/4471")).toBeTruthy();
    const open = screen.getByRole("button", { name: /open in your browser/i });
    // QL-14: like everything else in the panel, out of the tab order.
    expect(open.getAttribute("tabindex")).toBe("-1");
  });

  it("renders an image from the stored blob, and from the thumbnail without one", async () => {
    const full = showClip({ image: "data:image/png;base64,aa" });
    await waitFor(() =>
      expect(screen.getByRole("img").getAttribute("src")).toBe("data:image/png;base64,aa"),
    );
    full.unmount();

    showClip({}, { clipThumb: "data:image/jpeg;base64,zz" });
    await waitFor(() =>
      expect(screen.getByRole("img").getAttribute("src")).toBe("data:image/jpeg;base64,zz"),
    );
  });

  /** The file renderer's list, reused — two files of the same name included. */
  it("lists a copied file list by name", async () => {
    showClip({ files: ["C:\\a\\report.pdf", "D:\\b\\report.pdf"] });
    await waitFor(() => expect(screen.getAllByText("report.pdf")).toHaveLength(2));
    expect(screen.getByText("2 items")).toBeTruthy();
  });

  /** CL-14 / PS-16: named, never a blank pane. */
  it("names an unavailable payload rather than painting nothing", async () => {
    showClip({ unavailable: true });
    expect(await screen.findByText("content unavailable")).toBeTruthy();
  });

  /** The other refusal PS-16 needs a sentence for: an image the preview read
   *  would not carry, with no thumbnail to stand in for it. */
  it("names an image that is too large to preview", async () => {
    showClip({ image_too_large: true });
    expect(await screen.findByText("too large to preview")).toBeTruthy();
  });

  /** The preview is capped and the payload is not — so the pane says which of
   *  the two the user is looking at. */
  it("says when the preview was shortened, and does not when it was not", async () => {
    const trimmed = showClip({ text: "SELECT *", text_truncated: true });
    expect(await screen.findByText(/Preview shortened/)).toBeTruthy();
    trimmed.unmount();

    showClip({ text: "SELECT *" });
    await screen.findByText("SELECT *");
    expect(screen.queryByText(/Preview shortened/)).toBeNull();
  });

  /**
   * QL-3, on the clipboard side: the selection moves faster than a read, so a
   * pane only asks once the selection has settled, and an answer for a clip it
   * has already left is dropped rather than painted over the current one.
   */
  it("asks once the selection settles, and drops a superseded answer", async () => {
    const asked: string[] = [];
    let releaseFirst: ((value: ClipPreview) => void) | null = null;

    const slow = (id: string) =>
      new Promise<ClipPreview>((resolve) => {
        asked.push(id);
        releaseFirst = resolve;
      });
    const quick = async (id: string) => {
      asked.push(id);
      return content({ text: "the one the user is looking at" });
    };

    const target = { path: "clip:9f3a", name: "invoice #4471", clipId: "9f3a" };
    const view = render(
      <MotionProvider name="instant">
        <QuickLook targets={[target]} loadClip={slow} />
      </MotionProvider>,
    );
    // Nothing is asked for while the selection is still moving.
    expect(asked).toHaveLength(0);
    await waitFor(() => expect(asked).toEqual(["9f3a"]));

    view.rerender(
      <MotionProvider name="instant">
        <QuickLook targets={[target]} loadClip={quick} />
      </MotionProvider>,
    );
    expect(await screen.findByText("the one the user is looking at")).toBeTruthy();

    // The first read, answering late.
    await act(async () => releaseFirst?.(content({ text: "the clip left behind" })));
    expect(screen.queryByText("the clip left behind")).toBeNull();
    expect(screen.getByText("the one the user is looking at")).toBeTruthy();
  });
});
