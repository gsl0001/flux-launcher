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

/** A source whose two verbs are spies and whose list is fixed. */
const build = (
  items: Snippet[],
  over: Partial<Parameters<typeof snippetSource>[1]> = {},
) => {
  const expand = vi.fn(async (): Promise<ExpandOutcome> => expanded);
  const copy = vi.fn(async (): Promise<ExpandOutcome> => ({ outcome: "copied" }));
  const source = snippetSource(items, { expand, copy, ...over });
  return { source, expand, copy };
};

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
    expect(expand).toHaveBeenCalledWith("sn-1", {});
    expect(copy).not.toHaveBeenCalled();

    await row.alternates?.ctrl?.run();
    expect(copy).toHaveBeenCalledWith("sn-1", {});
  });

  it("has no Shift+Enter verb until the editor exists", () => {
    const { source } = build([]);
    expect(source.toResult(snippet()).alternates?.shift).toBeUndefined();
  });

  it("reports an exclusion as an error the notify channel can show", async () => {
    const { source } = build([], {
      expand: async () => ({ outcome: "excluded", reason: "no password fields" }),
    });
    await expect(source.toResult(snippet()).primary()).rejects.toThrow("no password fields");
  });

  // --- SN-3 and SN-9, the named fills --------------------------------------

  it("prompts for named fills in order of first appearance and calls again", async () => {
    const seen: string[] = [];
    let round = 0;
    const expand = vi.fn(async (_id: string, fills: Record<string, string>) => {
      round++;
      const names = ["first", "last"].filter((n) => !(n in fills));
      return (names.length
        ? { outcome: "needsFill", names }
        : { outcome: "expanded", chars: 4 }) as ExpandOutcome;
    });
    const source = snippetSource([], {
      expand,
      promptFill: async (name) => {
        seen.push(name);
        return name.toUpperCase();
      },
    });

    await source.toResult(snippet()).primary();
    expect(seen).toEqual(["first", "last"]);
    expect(round).toBe(3);
    expect(expand).toHaveBeenLastCalledWith("sn-1", { first: "FIRST", last: "LAST" });
  });

  it("treats a cancelled prompt as a no-op rather than a failure", async () => {
    const expand = vi.fn(async (): Promise<ExpandOutcome> => ({
      outcome: "needsFill",
      names: ["first"],
    }));
    const source = snippetSource([], { expand, promptFill: async () => null });
    await expect(source.toResult(snippet()).primary()).resolves.toBeUndefined();
    expect(expand).toHaveBeenCalledTimes(1);
  });

  it("says what it needs when there is nowhere to ask", async () => {
    const source = snippetSource([], {
      expand: async () => ({ outcome: "needsFill", names: ["first"] }),
    });
    await expect(source.toResult(snippet()).primary()).rejects.toThrow("{first}");
  });

  it("gives up rather than looping on a backend that keeps asking", async () => {
    let asked = 0;
    const source = snippetSource([], {
      expand: async () => ({ outcome: "needsFill", names: [`n${asked++}`] }),
      promptFill: async () => "x",
    });
    await expect(source.toResult(snippet()).primary()).rejects.toThrow("too many values");
  });
});
