import { describe, expect, it, vi } from "vitest";

import type { ExpandOutcome, Snippet } from "../commands";
import { KEY_PREFIX } from "../kinds";
import {
  NAME_WEIGHT,
  SUBTITLE_CAP,
  TRIGGER_WEIGHT,
  snippetKey,
  snippetSource,
  snippetSubtitle,
  snippetTitle,
} from "./snippets";

const snippet = (over: Partial<Snippet> = {}): Snippet => ({
  id: "sn-1",
  trigger: ";sig",
  name: "Signature",
  body: "Kind regards,\nAda",
  case_sensitive: false,
  word_boundary: true,
  enabled: true,
  created_ms: 0,
  last_used_ms: 0,
  use_count: 0,
  ...over,
});

const expanded: ExpandOutcome = { outcome: "expanded", chars: 17 };

/**
 * A source whose verbs are spies and whose list is fixed.
 *
 * `needsFill`, `priorWindow` and `hide` are FR-2's ordering made injectable:
 * the fill loop asks the first while the overlay is up, then the handle is read
 * and the overlay hides, and only then does anything inject. `order` records
 * that sequence so a test can assert it rather than assert each call alone.
 */
const build = (
  items: Snippet[],
  over: Partial<Parameters<typeof snippetSource>[1]> = {},
) => {
  const order: string[] = [];
  const expand = vi.fn(async (): Promise<ExpandOutcome> => {
    order.push("expand");
    return expanded;
  });
  const copy = vi.fn(async (): Promise<ExpandOutcome> => {
    order.push("copy");
    return { outcome: "copied" };
  });
  const hide = vi.fn(async () => {
    order.push("hide");
  });
  const priorWindow = vi.fn(async () => {
    order.push("priorWindow");
    return 0x1234;
  });
  const needsFill = vi.fn(async () => {
    order.push("needsFill");
    return [] as string[];
  });
  const editInSettings = vi.fn(() => {
    order.push("editInSettings");
  });
  const source = snippetSource(items, {
    expand,
    copy,
    hide,
    priorWindow,
    needsFill,
    editInSettings,
    ...over,
  });
  return { source, expand, copy, hide, priorWindow, needsFill, editInSettings, order };
};

/** The three ordering deps, for a test that only cares about the fill loop. */
const plumbing = (needsFill: (id: string, fills: Record<string, string>) => Promise<string[]>) => ({
  needsFill,
  priorWindow: async () => 0x1234,
  hide: async () => {},
  expand: async (): Promise<ExpandOutcome> => expanded,
});

describe("the snippet source (SI-16, SI-17)", () => {
  it("keys rows in the snip: namespace, on the id and not the name", () => {
    const { source } = build([snippet()]);
    expect(snippetKey("sn-1")).toBe(`${KEY_PREFIX.snippet}sn-1`);
    expect(source.toResult(snippet({ name: "Renamed" })).key).toBe("snip:sn-1");
  });

  it("declares the snippet kind and no minimum query length", () => {
    const { source } = build([]);
    expect(source.kind).toBe("snippet");
    expect(source.minQueryLength).toBeUndefined();
  });

  it("loads the array it was given without reaching the bridge", async () => {
    const list = vi.fn();
    const source = snippetSource([snippet()], { list });
    expect(await source.load()).toHaveLength(1);
    expect(list).not.toHaveBeenCalled();
  });

  it("asks the store when it was given no array", async () => {
    const list = vi.fn(async () => [snippet(), snippet({ id: "sn-2" })]);
    expect(await snippetSource(undefined, { list }).load()).toHaveLength(2);
    expect(list).toHaveBeenCalledTimes(1);
  });

  // --- SI-16, the weights --------------------------------------------------

  it("matches on name and trigger, both at full weight", () => {
    const { source } = build([]);
    const row = source.toResult(snippet());
    expect(row.searchText).toEqual(["Signature", ";sig"]);
    expect(row.weights).toEqual([NAME_WEIGHT, TRIGGER_WEIGHT]);
    expect(NAME_WEIGHT).toBe(TRIGGER_WEIGHT);
  });

  it("offers one field, not an empty one, when there is no trigger", () => {
    const { source } = build([]);
    const row = source.toResult(snippet({ trigger: "" }));
    expect(row.searchText).toEqual(["Signature"]);
    expect(row.weights).toEqual([NAME_WEIGHT]);
  });

  it("matches fuzzily, like every kind but setting", () => {
    const { source } = build([]);
    expect(source.toResult(snippet()).match).toBeUndefined();
  });

  // --- SI-17, the row ------------------------------------------------------

  it("titles the row with the name, falling back to the trigger", () => {
    expect(snippetTitle(snippet())).toBe("Signature");
    expect(snippetTitle(snippet({ name: "   " }))).toBe(";sig");
  });

  it("subtitles with the first line of the body and the trigger", () => {
    expect(snippetSubtitle(snippet())).toBe("Kind regards, · ;sig");
    expect(snippetSubtitle(snippet({ trigger: "" }))).toBe("Kind regards,");
    expect(snippetSubtitle(snippet({ body: "", trigger: ";x" }))).toBe(";x");
  });

  it("caps the subtitle preview at 90 characters", () => {
    const long = snippetSubtitle(snippet({ body: "x".repeat(200), trigger: "" }));
    expect(long).toHaveLength(SUBTITLE_CAP);
    expect(long.endsWith("…")).toBe(true);
  });

  it("draws the snippet glyph rather than a letter avatar", () => {
    const { source } = build([]);
    expect(source.toResult(snippet()).meta?.glyph).toBe("snippet");
  });

  // --- the verbs -----------------------------------------------------------

  it("expands into the prior window on Enter and copies on Ctrl+Enter", async () => {
    const { source, expand, copy } = build([]);
    const row = source.toResult(snippet());
    await row.primary();
    // The handle is passed down rather than looked up in Rust, because by then
    // `hide()` has cleared it (FR-1).
    expect(expand).toHaveBeenCalledWith("sn-1", {}, 0x1234);
    expect(copy).not.toHaveBeenCalled();

    await row.alternates?.ctrl?.run();
    expect(copy).toHaveBeenCalledWith("sn-1", {});
  });

  /**
   * FR-2's order, and the reason the handle is a parameter: read the target,
   * hide, *then* inject. A hide that ran after the injection would mean the
   * synthetic keystrokes went into the overlay; a read that ran after the hide
   * would find the record already cleared.
   */
  it("reads the target, hides, and only then injects", async () => {
    const { source, order } = build([]);
    await source.toResult(snippet()).primary();
    expect(order).toEqual(["needsFill", "priorWindow", "hide", "expand"]);
  });

  /** Both verbs put the overlay away themselves, so the pool must not do it a
   *  second time for a window that is already down. */
  it("keeps the pool from hiding on its behalf", async () => {
    const { source, hide } = build([]);
    const row = source.toResult(snippet());
    expect(row.meta?.keepOpen).toBe(true);
    await row.alternates?.ctrl?.run();
    expect(hide).toHaveBeenCalledOnce();
  });

  // SI-17's `Shift+Enter`, which used to be absent because the Settings editor
  // was another task's. It is a view swap rather than a Rust verb, which is why
  // the row stays `keepOpen` — Settings is a view of this same window.
  it("opens the snippet in Settings on Shift+Enter", async () => {
    const { source, editInSettings, hide } = build([]);
    const row = source.toResult(snippet());
    expect(row.alternates?.shift?.label).toBe("Edit in Settings");
    await row.alternates?.shift?.run();
    expect(editInSettings).toHaveBeenCalledWith(snippet().id);
    // Nothing hides: the window the editor is about to draw in is this one.
    expect(hide).not.toHaveBeenCalled();
  });

  it("reports an exclusion as an error the notify channel can show", async () => {
    const { source } = build([], {
      expand: async () => ({ outcome: "excluded", reason: "no password fields" }),
    });
    await expect(source.toResult(snippet()).primary()).rejects.toThrow("no password fields");
  });

  // --- SN-3 and SN-9, the named fills --------------------------------------

  /**
   * The loop runs against `needsFill`, not against `expand`, because the
   * question is put to a person looking at the overlay and the overlay is still
   * up at this point. Nothing is injected until it has finished.
   */
  it("prompts for named fills in order of first appearance and calls again", async () => {
    const seen: string[] = [];
    let rounds = 0;
    const expand = vi.fn(async (): Promise<ExpandOutcome> => expanded);
    const source = snippetSource([], {
      ...plumbing(async (_id, fills) => {
        rounds++;
        return ["first", "last"].filter((n) => !(n in fills));
      }),
      expand,
      promptFill: async (name) => {
        seen.push(name);
        return name.toUpperCase();
      },
    });

    await source.toResult(snippet()).primary();
    expect(seen).toEqual(["first", "last"]);
    expect(rounds).toBe(3);
    expect(expand).toHaveBeenLastCalledWith("sn-1", { first: "FIRST", last: "LAST" }, 0x1234);
  });

  it("treats a cancelled prompt as a no-op rather than a failure", async () => {
    const expand = vi.fn(async (): Promise<ExpandOutcome> => expanded);
    const source = snippetSource([], {
      ...plumbing(async () => ["first"]),
      expand,
      promptFill: async () => null,
    });
    await expect(source.toResult(snippet()).primary()).resolves.toBeUndefined();
    // Cancelled before anything was injected — and before the overlay hid,
    // which is what makes cancelling leave the user where they were.
    expect(expand).not.toHaveBeenCalled();
  });

  it("says what it needs when there is nowhere to ask", async () => {
    const source = snippetSource([], plumbing(async () => ["first"]));
    await expect(source.toResult(snippet()).primary()).rejects.toThrow("{first}");
  });

  it("gives up rather than looping on a backend that keeps asking", async () => {
    let asked = 0;
    const source = snippetSource([], {
      ...plumbing(async () => [`n${asked++}`]),
      promptFill: async () => "x",
    });
    await expect(source.toResult(snippet()).primary()).rejects.toThrow("too many values");
  });
});
