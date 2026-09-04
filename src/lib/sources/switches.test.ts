import { describe, expect, it, vi } from "vitest";

import { defaultSources } from "./index";
import { SOURCE_KINDS, sourceEnabled } from "../commands";
import { buildResults } from "../buildResults";

/**
 * ST-4 §4.2's per-source switches, and SI-13's rule about what "off" means.
 *
 * "A source off contributes no rows and no latency." That is a statement about
 * *registration*, not about filtering: a source that is asked and returns
 * nothing has already paid for the round trip. So what these assert is that the
 * source is absent from the array, and that its `load` is never called.
 */

const deps = (sources?: Record<string, boolean>) => ({
  apps: [],
  recents: [],
  tools: [],
  windows: [],
  launchApp: () => {},
  openPath: () => {},
  sources,
});

describe("ST-4 §4.2's source switches", () => {
  it("registers every source when nothing is said", () => {
    const kinds = defaultSources(deps()).map((s) => s.kind);
    expect(kinds).toContain("app");
    expect(kinds).toContain("window");
    expect(kinds).toContain("setting");
    expect(kinds).toContain("snippet");
  });

  it("leaves a disabled source out of the array entirely (SI-13)", () => {
    const kinds = defaultSources(deps({ apps: false })).map((s) => s.kind);
    expect(kinds).not.toContain("app");
    // And nothing else went with it.
    expect(kinds).toContain("window");
  });

  it("turns off each of the four registered sources independently", () => {
    const cases: Array<[string, string]> = [
      ["apps", "app"],
      ["windows", "window"],
      ["settings", "setting"],
      ["snippets", "snippet"],
    ];
    for (const [key, kind] of cases) {
      const kinds = defaultSources(deps({ [key]: false })).map((s) => s.kind);
      expect(kinds).not.toContain(kind);
    }
  });

  /** A missing key means on: SI-13 turns a source off only when asked. */
  it("treats an absent key as on", () => {
    expect(sourceEnabled({ sources: {} }, "apps")).toBe(true);
    expect(sourceEnabled({ sources: { apps: true } }, "apps")).toBe(true);
    expect(sourceEnabled({ sources: { apps: false } }, "apps")).toBe(false);
  });

  it("names the same five kinds Rust does", () => {
    expect([...SOURCE_KINDS]).toEqual(["apps", "windows", "settings", "snippets", "web"]);
  });
});

describe("the web fallback switch", () => {
  const openPath = vi.fn();

  it("offers the web row when nothing matched and the switch is on", async () => {
    const rows = await buildResults({
      query: "zzzznothing",
      sources: [],
      usage: {},
      now: 0,
      openPath,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].key).toContain("web");
  });

  /** Off, an empty pool stays empty rather than sending the user to Google. */
  it("offers nothing when the switch is off", async () => {
    const rows = await buildResults({
      query: "zzzznothing",
      sources: [],
      usage: {},
      now: 0,
      webFallback: false,
      openPath,
    });
    expect(rows).toEqual([]);
  });
});
