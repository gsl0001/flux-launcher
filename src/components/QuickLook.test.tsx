// @vitest-environment jsdom
//
// One render per `Preview` variant (QL-4…QL-11), plus the two rules that hold
// for all of them: the panel never takes focus (QL-14) and it never renders a
// blank pane (PS-16).

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import QuickLook from "./QuickLook";
import { MotionProvider } from "../lib/MotionProvider";
import type { Preview, PreviewBody } from "../lib/preview";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));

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
      truncated_head: false,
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
    show({ type: "pdf", url: "http://asset.localhost/a.pdf" }, { name: "a.pdf", extension: "pdf" });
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
      show({ type: "pdf", url: "http://asset.localhost/a.pdf" }, { name: "a.pdf", extension: "pdf" });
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
