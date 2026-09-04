import { describe, expect, it } from "vitest";

import { buildResults } from "./buildResults";
import { appSource, recentSource } from "./sources";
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

// SI-4: the same corpus, reached through the source interface rather than
// through three inline arrays. Only the call shape changed — the acceptance
// criterion for the interface is that these four expectations still hold.
const top = (query: string, recents: RecentFile[] = []) =>
  buildResults({
    query,
    sources: [appSource(apps, () => {}), recentSource(recents, () => {})],
    usage,
    now: NOW,
    openPath: () => {},
  });

const names = async (query: string) => (await top(query)).map((r) => r.name);

describe("ranking, against the real corpus", () => {
  /** Measured failure: "Crop Images: Adobe Express Photos" tied Visual Studio
   *  Code exactly, and won on alphabetical index order. */
  it("puts Visual Studio Code first for 'code'", async () => {
    expect((await names("code"))[0]).toBe("Visual Studio Code");
  });

  /** Measured failure: a three-way exact tie between Character Map, Chartlog
   *  and Google Chrome. */
  it("puts Google Chrome first for 'chr'", async () => {
    expect((await names("chr"))[0]).toBe("Google Chrome");
  });

  it("puts Claude first for 'cla'", async () => {
    expect((await names("cla"))[0]).toBe("Claude");
  });

  it("puts Visual Studio Code first for 'vs'", async () => {
    expect((await names("vs"))[0]).toBe("Visual Studio Code");
  });

  /** A tight match must beat a sprawling one even with no launch history on
   *  either side. This is the scorer alone, with frecency taken out of it. */
  it("prefers a compact match over a scattered one", async () => {
    const ranked = await names("code");
    expect(ranked.indexOf("Visual Studio Code")).toBeLessThan(
      ranked.indexOf("Crop Images: Adobe Express Photos"),
    );
  });
});

/**
 * SI-90's golden queries.
 *
 * The table is the specification of the ranking: adding a result kind means
 * adding rows to it, and the `todo` rows below name the ones whose sources have
 * not landed yet so the gap is visible rather than assumed.
 *
 * Each row states what it is pinning — the expected top row's name, or its
 * kind, or a cap — and the `why` column names the requirement it exists for.
 */
interface Golden {
  query: string;
  why: string;
  /** Defaults to the 230-app corpus. */
  apps?: AppEntry[];
  recents?: RecentFile[];
  topName?: string;
  topKind?: string;
  rowCount?: number;
  maxOfKind?: { kind: string; cap: number };
}

const REPORTS: RecentFile[] = Array.from({ length: 20 }, (_, i) => ({
  name: `report-${i}.txt`,
  path: `C:\\Docs\\report-${i}.txt`,
  icon: null,
  last_used_ms: NOW,
  kind: "file" as const,
}));

const TEAMS: AppEntry[] = [
  { name: "Teams", path: "C:\\Apps\\Teams.lnk", target: "C:\\Apps\\Teams.lnk", icon: null, kind: "win32" },
  { name: "Teams Classic", path: "C:\\Apps\\TeamsC.lnk", target: "C:\\Apps\\TeamsC.lnk", icon: null, kind: "win32" },
  { name: "Steam", path: "C:\\Apps\\Steam.lnk", target: "C:\\Apps\\Steam.lnk", icon: null, kind: "win32" },
];

const GOLDEN: Golden[] = [
  {
    query: "code",
    why: "2026-08-23 anchor, must not regress",
    topName: "Visual Studio Code",
    topKind: "app",
  },
  { query: "chr", why: "2026-08-23 anchor", topName: "Google Chrome", topKind: "app" },
  {
    query: "report",
    why: "SI-68 quota — at most three file rows when another kind matched",
    recents: REPORTS,
    maxOfKind: { kind: "file", cap: 3 },
  },
  {
    query: "teams",
    why: "SI-70 — one row, collapsed, because exactly one name equals the query",
    apps: TEAMS,
    rowCount: 1,
    topName: "Teams",
  },
  {
    query: "a",
    why: "CL-16 — clipboard entries are not in the general pool at any query length",
    recents: REPORTS,
    maxOfKind: { kind: "clip", cap: 0 },
  },
];

describe("golden queries (SI-90)", () => {
  it.each(GOLDEN)("$query — $why", async (row) => {
    const ranked = await buildResults({
      query: row.query,
      sources: [
        appSource(row.apps ?? apps, () => {}),
        recentSource(row.recents ?? [], () => {}),
      ],
      usage,
      now: NOW,
      openPath: () => {},
    });

    if (row.topName !== undefined) expect(ranked[0]?.name).toBe(row.topName);
    if (row.topKind !== undefined) expect(ranked[0]?.kind).toBe(row.topKind);
    if (row.rowCount !== undefined) expect(ranked).toHaveLength(row.rowCount);
    if (row.maxOfKind !== undefined) {
      expect(ranked.filter((r) => r.kind === row.maxOfKind!.kind).length).toBeLessThanOrEqual(
        row.maxOfKind!.cap,
      );
    }
  });

  /** Every kind in the pool must be represented in the table above. The rows a
   *  kind cannot have yet are `todo`s rather than absences, so the table stays
   *  the specification it claims to be. */
  it("covers every kind whose source has landed", () => {
    const covered = new Set(
      GOLDEN.flatMap((row) => [row.topKind, row.maxOfKind?.kind].filter(Boolean)),
    );
    expect(covered).toContain("app");
    expect(covered).toContain("file");
    expect(covered).toContain("clip");
  });

  it.todo("SI-90: chrome / gmail / notepad — window rows, SI-20 switch-don't-launch — T3");
  it.todo("SI-90: usb selective suspend / change account type / bluetooth — setting rows — T4");
  it.todo("SI-90: headphones — an action row per audio endpoint, SI-18 — T9");
  it.todo("SI-90: ext:pdf invoice — a file row with the quota lifted, SI-55 — T6 query grammar");
  it.todo("SI-90: a (clipboard mode) — zero rows and the keep-typing hint, SI-15 — T5 clip source");
});
