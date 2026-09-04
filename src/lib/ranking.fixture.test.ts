import { describe, expect, it } from "vitest";

import { buildResults } from "./buildResults";
import { appSource, defaultSources, recentSource, settingsSource, toolKey, toolSource } from "./sources";
import { createActionSource } from "./sources/actions";
import type { ToggleGroup } from "./commands";
import type { ToolEntry } from "./sources";
import type { ResultKind } from "./kinds";
import settingsFixture from "./__fixtures__/settings.json";
import type { SettingEntry } from "./commands";
import type { AppEntry, RecentFile, WindowInfo } from "./commands";
import { windowFixture } from "./__fixtures__/window";
import { windowSource } from "./sources/windows";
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
 * adding rows to it. The coverage assertion below derives what must be covered
 * from the registry itself, so a source registered without a golden row fails
 * here rather than passing unnoticed.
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
  /** The open windows the pool is asked about (SI-5). Empty by default, which
   *  is what keeps every pre-T3 row in this table answering as it did. */
  windows?: WindowInfo[];
  /** `registry` (the default) asks every registered source. `apps-only` is the
   *  SI-89 anchor corpus, and exactly one row needs it — see the conflict test
   *  below the table. */
  pool?: "registry" | "apps-only";
  topName?: string;
  topKind?: ResultKind;
  rowCount?: number;
  maxOfKind?: { kind: ResultKind; cap: number };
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

/** One built-in tool, so the `tool` kind has a golden row of its own. `Flux
 *  Settings` is the one tool name no installed app can collide with. */
const TOOLS: ToolEntry[] = [
  { key: toolKey("flux-settings"), name: "Flux Settings", detail: "Flux", run: () => {}, keepOpen: true },
];

/**
 * A desk with Chrome open (SI-20, SI-25, SI-26).
 *
 * The corpus's `target` is its `path`, so a window joins it by carrying that
 * value as its `exe` — the join itself is exercised properly in
 * `sources/windows.test.ts`; what this fixture is for is the *ranking*.
 */
const CHROME_WINDOWS: WindowInfo[] = [
  "New Tab - Google Chrome",
  "Inbox — Gmail",
  "Docs - Google Chrome",
  "Flux — GitHub",
  "Maps - Google Chrome",
  "Calendar - Google Chrome",
].map((title, i) =>
  windowFixture({
    hwnd: 0x100 + i,
    z_order: i,
    title,
    exe: "Chrome",
    exe_name: "chrome",
    class_name: "Chrome_WidgetWin_1",
  }),
);

const GOLDEN: Golden[] = [
  {
    query: "code",
    why: "2026-08-23 anchor, must not regress",
    topName: "Visual Studio Code",
    topKind: "app",
  },
  {
    query: "chr",
    // Apps-only, and the one row in the table that is: with the settings
    // catalogue in the pool this anchor no longer holds. That is a real
    // finding, not a fixture artefact, and it is asserted as its own test
    // below rather than quietly dropped.
    why: "2026-08-23 anchor, against the SI-89 app corpus",
    pool: "apps-only",
    topName: "Google Chrome",
    topKind: "app",
  },
  {
    query: "usb selective suspend",
    why: "SI-38 — an alias is a full alternative title and matches at full weight",
    topName: "Power Options (advanced)",
    topKind: "setting",
  },
  {
    query: "bluetooth",
    why: "SI-11 — a plain title match on the settings catalogue",
    topName: "Bluetooth & devices",
    topKind: "setting",
  },
  {
    query: "flux settings",
    why: "the built-in tools are one source in the same pool",
    topName: "Flux Settings",
    topKind: "tool",
  },
  {
    query: "headphones",
    why: "SI-18 / AU-4 — one action row per audio endpoint, matched on the device name",
    topName: "Switch audio output to Headphones (Arctis Nova)",
    topKind: "action",
  },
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
  {
    query: "chrome",
    why: "SI-20 — the window wins and the app row is suppressed: switch, don't launch",
    windows: CHROME_WINDOWS,
    topKind: "window",
    maxOfKind: { kind: "window", cap: 1 },
  },
  {
    query: "gmail",
    why: "SI-26 — the title-distinct Chrome window is its own row",
    windows: CHROME_WINDOWS,
    topName: "Inbox — Gmail",
    topKind: "window",
  },
  {
    query: "notepad",
    why: "SI-21 — an app with no open window keeps its ordinary row",
    windows: CHROME_WINDOWS,
    topName: "Notepad",
    topKind: "app",
    maxOfKind: { kind: "window", cap: 0 },
  },
];

/**
 * The shipped settings catalogue, trimmed to the entries the goldens name.
 *
 * The real `settingsSource` reaches Tauri for its catalogue, so only `load` is
 * replaced — `toResult` is the production one, which is what makes the alias
 * weighting in SI-38 the thing under test rather than a copy of it.
 */
const settings = {
  ...settingsSource,
  load: async () => settingsFixture as SettingEntry[],
};

/**
 * A sound card and a radio, so the `action` kind has a golden row (SI-18). The
 * deps are injected — `createActionSource` never reaches Tauri in this test —
 * and `toResult` is the production one, so AU-4's wording is under test.
 */
const actions = createActionSource({
  listAudioDevices: async () => ({
    switching_available: true,
    endpoints: [
      { id: "{0.0.0.00000000}.{a1}", name: "Speakers (Realtek)", adapter: "Realtek", direction: "render", default_console: true, default_multimedia: true, default_communications: true },
      { id: "{0.0.0.00000000}.{b2}", name: "Headphones (Arctis Nova)", adapter: "SteelSeries", direction: "render", default_console: false, default_multimedia: false, default_communications: false },
    ],
  }),
  listToggles: async () => [
    { id: "wifi", label: "Wi-Fi", group: "radios" as ToggleGroup, on: true, available: true, unavailable_reason: null },
  ],
  setDefaultAudioDevice: async () => undefined,
  setToggle: async () => undefined,
});

const goldenPool = ({
  query,
  apps: over,
  recents = [],
  windows = [],
  tools = TOOLS,
  pool = "registry",
}: {
  query: string;
  why?: string;
  apps?: AppEntry[];
  recents?: RecentFile[];
  windows?: WindowInfo[];
  tools?: ToolEntry[];
  pool?: "registry" | "apps-only";
}) =>
  buildResults({
    query,
    sources:
      pool === "apps-only"
        ? [appSource(over ?? apps, () => {})]
        : [
            appSource(over ?? apps, () => {}),
            windowSource(windows, { apps: over ?? apps, switchTo: async () => ({ outcome: "focused", steps: 4 }) }),
            toolSource(tools),
            recentSource(recents, () => {}),
            settings,
            actions,
          ],
    usage,
    now: NOW,
    openPath: () => {},
  });

describe("golden queries (SI-90)", () => {
  it.each(GOLDEN)("$query — $why", async (row) => {
    const ranked = await goldenPool(row);

    if (row.topName !== undefined) expect(ranked[0]?.name).toBe(row.topName);
    if (row.topKind !== undefined) expect(ranked[0]?.kind).toBe(row.topKind);
    if (row.rowCount !== undefined) expect(ranked).toHaveLength(row.rowCount);
    if (row.maxOfKind !== undefined) {
      expect(ranked.filter((r) => r.kind === row.maxOfKind!.kind).length).toBeLessThanOrEqual(
        row.maxOfKind!.cap,
      );
    }
  });

  /**
   * Every kind the pool can actually produce must appear in the table above.
   *
   * Derived from the registry rather than listed by hand: registering a source
   * for a new kind and not adding a golden row for it fails here, which is what
   * SI-90's "adding a kind means adding rows to it" is asking for. `clip` is
   * derived too, from the opposite direction — CL-16 keeps it out of the
   * registry, so its golden row asserts a cap of zero.
   */
  it("covers every kind whose source is registered", () => {
    const registered = defaultSources({
      apps: [],
      recents: [],
      tools: [],
      launchApp: () => {},
      openPath: () => {},
    }).map((source) => source.kind);
    // CL-16: never registered, and never in the pool — which is itself a claim
    // the table has to keep making.
    const mustCover = new Set<ResultKind>([...registered, "clip"]);

    const covered = new Set(
      GOLDEN.flatMap((row) => [row.topKind, row.maxOfKind?.kind]).filter(
        (kind): kind is ResultKind => kind !== undefined,
      ),
    );

    expect([...mustCover].filter((kind) => !covered.has(kind))).toEqual([]);
  });

  it.todo("SI-90: ext:pdf invoice — a file row with the quota lifted, SI-55 — T6 query grammar");
  it.todo("SI-90: a (clipboard mode) — zero rows and the keep-typing hint, SI-15 — T5 clip source");
});

/**
 * A measured conflict between SI-38 and SI-90, recorded rather than resolved.
 *
 * SI-38 matches a settings alias at full weight, because "a user typing `usb
 * selective suspend` means exactly one page and it must win outright". But an
 * alias is a whole phrase, and a three-character query is a subsequence of a
 * great many phrases: `chr` grazes `change my resolution` and Display beats
 * Google Chrome by one point.
 *
 * Both requirements are as written, and which gives is not this task's call:
 * SI-90 pins `chr` to the Chrome app row, SI-89 keeps it as a regression
 * anchor, and SI-38 is T4's. The behaviour is pinned here so the next change to
 * either lands against a test that names the trade rather than against silence.
 */
describe("a short query grazing a settings alias (SI-38 vs SI-90)", () => {
  it("lets a full-weight alias outrank the anchor app by a hair", async () => {
    const ranked = await goldenPool({ query: "chr" });

    expect(ranked[0]?.name).toBe("Display");
    expect(ranked[1]?.name).toBe("Google Chrome");
  });

  it.todo(
    "SI-38/SI-90: rule on whether an alias should match at full weight for a query shorter than the alias' first word — options are a length floor on alias matching, or accepting that `chr` now answers Display",
  );
});

/**
 * SI-1's acceptance pair: kind does not decide, the score does.
 *
 * Both queries run against the same corpus and the same two competitors — the
 * `Power Automate` app and the Power Options settings rows — so the only thing
 * that changes between them is which one the query actually names.
 */
describe("a setting and an app compete on score alone (SI-1)", () => {
  it("puts the setting first when the query names the setting", async () => {
    const ranked = await goldenPool({ query: "power o" });
    const setting = ranked.findIndex((row) => row.kind === "setting");
    const app = ranked.findIndex((row) => row.kind === "app");

    expect(setting).toBeGreaterThanOrEqual(0);
    expect(app).toBeGreaterThanOrEqual(0);
    expect(setting).toBeLessThan(app);
  });

  it("puts the app first when the query names the app", async () => {
    // `power a` rather than `power au`: with `au` no setting matches at all,
    // and a contest needs both kinds in the list.
    const ranked = await goldenPool({ query: "power a" });
    const setting = ranked.findIndex((row) => row.kind === "setting");
    const app = ranked.findIndex((row) => row.kind === "app");

    expect(setting).toBeGreaterThanOrEqual(0);
    expect(app).toBeGreaterThanOrEqual(0);
    expect(app).toBeLessThan(setting);
  });
});
