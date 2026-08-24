import { describe, expect, it } from "vitest";

import { buildResults } from "./buildResults";
import type { AppEntry, RecentFile } from "./commands";
import type { Usage } from "./frecency";
import appsFixture from "./__fixtures__/apps.json";
import usageFixture from "./__fixtures__/usage.json";

/**
 * A frozen snapshot of one real machine: 230 apps and its launch history.
 *
 * It will drift from that machine and that is intended. Its value is as a fixed
 * corpus that makes two scoring changes comparable, not as a description of any
 * current install.
 */
const apps: AppEntry[] = (appsFixture as Array<{ name: string; path: string; kind: string }>).map(
  (a) => ({
    name: a.name,
    path: a.path,
    target: a.path,
    icon: null,
    kind: a.kind as AppEntry["kind"],
  }),
);

const usage = usageFixture as unknown as Usage;
const NOW = 1_787_600_000_000;

const top = (query: string, recents: RecentFile[] = []) =>
  buildResults({
    query,
    apps,
    recents,
    tools: [],
    usage,
    addMode: false,
    indexing: false,
    now: NOW,
    launchApp: () => {},
    openPath: () => {},
  });

const names = (query: string) => top(query).map((r) => r.name);

describe("ranking, against the real corpus", () => {
  /** Measured failure: "Crop Images: Adobe Express Photos" tied Visual Studio
   *  Code exactly, and won on alphabetical index order. */
  it("puts Visual Studio Code first for 'code'", () => {
    expect(names("code")[0]).toBe("Visual Studio Code");
  });

  /** Measured failure: a three-way exact tie between Character Map, Chartlog
   *  and Google Chrome. */
  it("puts Google Chrome first for 'chr'", () => {
    expect(names("chr")[0]).toBe("Google Chrome");
  });

  it("puts Claude first for 'cla'", () => {
    expect(names("cla")[0]).toBe("Claude");
  });

  it("puts Visual Studio Code first for 'vs'", () => {
    expect(names("vs")[0]).toBe("Visual Studio Code");
  });

  /** A tight match must beat a sprawling one even with no launch history on
   *  either side. This is the scorer alone, with frecency taken out of it. */
  it("prefers a compact match over a scattered one", () => {
    const ranked = names("code");
    expect(ranked.indexOf("Visual Studio Code")).toBeLessThan(
      ranked.indexOf("Crop Images: Adobe Express Photos"),
    );
  });
});
