import { describe, expect, it, vi } from "vitest";

import {
  ago,
  buildClipResults,
  clipFallbackRow,
  clipSource,
  clipSubtitle,
  clipTitle,
  oneLine,
  refusal,
  CLIP_MIN_QUERY,
  CLIP_FALLBACK_KEY,
  type ClipEffects,
} from "./clips";
import type { ClipRow } from "../commands";

const NOW = 1_000_000;

function clip(over: Partial<ClipRow> = {}): ClipRow {
  return {
    id: "01",
    created_ms: NOW,
    last_used_ms: NOW,
    use_count: 0,
    pinned: false,
    source_exe: "Code",
    source_title: null,
    kinds: ["text"],
    preview: "const code = require('./code')",
    files: null,
    thumb: null,
    width: null,
    height: null,
    bytes: 30,
    truncated: false,
    truncated_by_cap: false,
    truncated_by_deadline: false,
    unavailable: false,
    ...over,
  };
}

function effects(rows: ClipRow[], over: Partial<ClipEffects> = {}): ClipEffects {
  return {
    load: async () => rows,
    paste: async () => {},
    copy: async () => {},
    now: NOW,
    ...over,
  };
}

describe("the clipboard row (SI-14)", () => {
  it("collapses the first line and caps it", () => {
    expect(oneLine("  hello \n   world  ")).toBe("hello world");
    expect(oneLine("x".repeat(200))).toHaveLength(120);
    expect(oneLine("x".repeat(200)).endsWith("…")).toBe(true);
  });

  /** A cut in UTF-16 units leaves half a surrogate pair, which draws as the
   *  replacement character — one row of a copied message ending in "�". */
  it("cuts on characters rather than through one", () => {
    const cut = oneLine(`${"x".repeat(9)}🙂 and more`, 10);
    expect(cut).toBe("xxxxxxxxx…");
    expect(cut).not.toContain("�");
    expect([...oneLine("🙂".repeat(200))]).toHaveLength(120);
    expect(oneLine("🙂".repeat(200))).not.toContain("�");
    // Under the cap, an emoji costs one character rather than two.
    expect(oneLine("🙂🙂🙂", 3)).toBe("🙂🙂🙂");
  });

  it("titles an image by its dimensions and a file list by its count", () => {
    expect(clipTitle(clip())).toBe("const code = require('./code')");
    expect(
      clipTitle(clip({ preview: "", kinds: ["image"], width: 1280, height: 720 })),
    ).toBe("Image 1280×720");
    expect(
      clipTitle(clip({ preview: "", kinds: ["files"], files: ["C:\\a\\report.pdf"] })),
    ).toBe("report.pdf");
    expect(
      clipTitle(clip({ preview: "", kinds: ["files"], files: ["a", "b", "c"] })),
    ).toBe("3 files");
  });

  it("says when and where it was copied", () => {
    expect(clipSubtitle(clip({ last_used_ms: NOW - 4 * 60_000 }), NOW)).toBe(
      "Copied 4m ago · from Code",
    );
    // No source app is the ordinary case for a copy from a process Flux could
    // not open, and a dangling "· from" would be worse than saying less.
    expect(clipSubtitle(clip({ source_exe: null }), NOW)).toBe("Copied just now");
  });

  it("rounds the age to the largest unit that is still at least one", () => {
    expect(ago(NOW, NOW)).toBe("just now");
    expect(ago(NOW - 90_000, NOW)).toBe("2m ago");
    expect(ago(NOW - 3 * 3_600_000, NOW)).toBe("3h ago");
    expect(ago(NOW - 50 * 3_600_000, NOW)).toBe("2d ago");
  });
});

describe("what a clipboard row will and will not do", () => {
  it("refuses to paste an item Flux does not wholly hold", () => {
    expect(refusal(clip())).toBeNull();
    // A deadline-truncated item is still whole in every class it kept, so it
    // pastes; only the badge differs.
    expect(refusal(clip({ truncated_by_deadline: true }))).toBeNull();
    expect(refusal(clip({ unavailable: true }))).toMatch(/no longer available/);
    // CL-11's wording, which is `clipboard.rs`'s own, so the row's refusal and
    // the store's are the same sentence.
    expect(refusal(clip({ truncated_by_cap: true }))).toBe(
      "this clipboard entry was too large to keep in full",
    );
  });

  /** CL-11's "two badges, not one": truncated is damaged, unavailable is gone. */
  it("keeps the truncated, partial and unavailable badges apart (CL-11, CL-14)", () => {
    const source = clipSource("", effects([]));
    expect(source.toResult(clip({ pinned: true })).meta?.clip).toMatchObject({
      pinned: true,
      partial: false,
      truncated: false,
      unavailable: false,
    });
    expect(source.toResult(clip({ truncated_by_deadline: true })).meta?.clip).toMatchObject({
      partial: true,
      truncated: false,
      unavailable: false,
    });
    expect(source.toResult(clip({ truncated_by_cap: true })).meta?.clip).toMatchObject({
      truncated: true,
      unavailable: false,
    });
    expect(source.toResult(clip({ unavailable: true })).meta?.clip).toMatchObject({
      truncated: false,
      unavailable: true,
    });
  });

  /** CL-14: the row *reads* "content unavailable" — it is not only a badge. */
  it("titles an unavailable item with what is wrong with it (CL-14)", () => {
    expect(clipTitle(clip({ unavailable: true }))).toBe("content unavailable");
    expect(clipSource("", effects([])).toResult(clip({ unavailable: true })).title).toBe(
      "content unavailable",
    );
  });

  /** SI-14: the source app's cached icon, and a type glyph when it is unknown. */
  it("draws the source app's icon, falling back to a type glyph (SI-14)", () => {
    const icons = new Map([["code.exe", "C:\\cache\\code.png"]]);
    const source = clipSource(
      "",
      effects([], { appIcon: (exe) => (exe ? (icons.get(exe.toLowerCase()) ?? null) : null) }),
    );

    const known = source.toResult(clip({ source_exe: "Code.exe" }));
    expect(known.icon).toBe("C:\\cache\\code.png");

    // An exe the app index never saw, and a copy with no source at all.
    expect(source.toResult(clip({ source_exe: "portable.exe" })).icon).toBeUndefined();
    expect(source.toResult(clip({ source_exe: null })).icon).toBeUndefined();

    // The glyph is the class, and it is carried whether or not the icon landed.
    expect(known.meta?.glyph).toBe("clip-text");
    expect(source.toResult(clip({ preview: "https://example.com/a" })).meta?.glyph).toBe(
      "clip-link",
    );
    expect(
      source.toResult(clip({ preview: "", kinds: ["image"] })).meta?.glyph,
    ).toBe("clip-image");
    expect(
      source.toResult(clip({ preview: "", kinds: ["files"], files: ["C:\\a\\b.txt"] })).meta
        ?.glyph,
    ).toBe("clip-files");

    // SI-14 gives the row the app's icon, not the clip's thumbnail — the
    // thumbnail is Quick Look's, and it is carried there instead.
    const image = source.toResult(clip({ preview: "", kinds: ["image"], thumb: "data:image/jpeg;base64,zz" }));
    expect(image.icon).toBeUndefined();
    expect(image.meta?.clip?.thumb).toBe("data:image/jpeg;base64,zz");
  });

  it("offers Shift+Enter always and Ctrl+Enter only where there is text (CL-19)", async () => {
    const paste = vi.fn(async () => {});
    const copy = vi.fn(async () => {});
    const source = clipSource("", effects([], { paste, copy }));

    const text = source.toResult(clip());
    await text.alternates?.ctrl?.run();
    expect(paste).toHaveBeenCalledWith(expect.objectContaining({ id: "01" }), true);
    await text.alternates?.shift?.run();
    expect(copy).toHaveBeenCalledOnce();

    // A pure image has no plain-text form, so the cell is a "—" rather than a
    // second way of doing what Enter does.
    const image = source.toResult(clip({ preview: "", kinds: ["image"] }));
    expect(image.alternates?.ctrl).toBeUndefined();
    expect(image.alternates?.shift).toBeDefined();

    // A file list does have one: the newline-joined paths.
    const files = source.toResult(clip({ preview: "", kinds: ["files"], files: ["a"] }));
    expect(files.alternates?.ctrl).toBeDefined();
  });

  it("throws rather than pasting an unavailable item, so the strip explains", async () => {
    const paste = vi.fn(async () => {});
    const source = clipSource("", effects([], { paste }));
    const row = source.toResult(clip({ unavailable: true }));
    await expect(row.primary()).rejects.toThrow(/no longer available/);
    expect(paste).not.toHaveBeenCalled();
  });

  it("never records a launch under a clip key (SI-14)", () => {
    // Frecency is bumped on paste by the store, not by the pool: capture is not
    // a choice the user made about the entry.
    expect(clipSource("", effects([])).toResult(clip()).meta?.frecency).toEqual({ key: null });
  });
});

describe("the clipboard mode's ranking (SI-15)", () => {
  const rows = [
    clip({ id: "old", preview: "api key", last_used_ms: NOW - 60_000 }),
    clip({ id: "new", preview: "api token", last_used_ms: NOW }),
    clip({ id: "pin", preview: "api secret", last_used_ms: NOW - 120_000, pinned: true }),
  ];

  it("lists the history by recency with pinned above it when nothing is typed", async () => {
    const results = await buildClipResults({ query: "", effects: effects(rows) });
    expect(results.map((r) => r.key)).toEqual(["clip:pin", "clip:new", "clip:old"]);
  });

  it("ranks by match once there is a query, so the pin stops deciding", async () => {
    const results = await buildClipResults({ query: "token", effects: effects(rows) });
    expect(results[0].key).toBe("clip:new");
  });

  it("returns nothing below the three-character floor, and everything above it", async () => {
    expect(await buildClipResults({ query: "a", effects: effects(rows) })).toEqual([]);
    expect(await buildClipResults({ query: "ap", effects: effects(rows) })).toEqual([]);
    const asked = await buildClipResults({ query: "api", effects: effects(rows) });
    expect(asked).toHaveLength(3);
    expect(CLIP_MIN_QUERY).toBe(3);
  });

  it("passes the query down to the store rather than filtering in the webview", async () => {
    const load = vi.fn(async () => rows);
    await buildClipResults({ query: "api", effects: effects(rows, { load }) });
    expect(load).toHaveBeenCalledWith("api", expect.any(Number));
  });
});

describe("the general pool's one clipboard row (CL-16)", () => {
  it("names the query and the number of matches, and swaps the view", () => {
    const enter = vi.fn();
    const row = clipFallbackRow("invoice", 3, enter);
    expect(row.key).toBe(CLIP_FALLBACK_KEY);
    // A `tool`, not a `clip`: nothing about this row is a clipboard entry, and
    // 02 ranks it exactly where the web fallback ranks.
    expect(row.kind).toBe("tool");
    expect(row.name).toBe('Search clipboard history for "invoice" — 3 matches');
    expect(clipFallbackRow("x", 1, enter).name).toMatch(/1 match$/);
    // SI-7: `clip-search` names a mode, not a thing that can be launched, so
    // the row inherits no usage boost and writes no usage entry.
    expect(row.frecency).toEqual({ key: null });
    // The overlay stays: taking it enters the mode rather than launching.
    expect(row.keepOpen).toBe(true);
    void row.run();
    expect(enter).toHaveBeenCalledOnce();
  });
});
