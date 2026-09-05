import { describe, expect, it } from "vitest";

import { buildResults } from "./buildResults";
import { appSource, defaultSources, recentSource, settingsSource, toolKey, toolSource } from "./sources";
import { createActionSource } from "./sources/actions";
import { snippetSource } from "./sources/snippets";
import type { ToggleGroup } from "./commands";
import type { ToolEntry } from "./sources";
import type { ResultKind } from "./kinds";
import type { SettingEntry } from "./commands";
import type { AppEntry, RecentFile, Snippet, WindowInfo } from "./commands";
import { windowFixture } from "./__fixtures__/window";
import { windowSource } from "./sources/windows";
import { buildClipResults, clipTitle } from "./sources/clips";
import { fixtureClips } from "./__fixtures__";
import type { Usage } from "./frecency";
import appsFixture from "./__fixtures__/apps.json";
import usageFixture from "./__fixtures__/usage.json";
import shippedCatalogue from "../../src-tauri/resources/settings-index.json";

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
  /**
   * Which driver answers this row.
   *
   * Clipboard mode is not the pool: CL-16 keeps clips out of it entirely, and
   * `buildResults` cannot drive the mode anyway because it returns `[]` for the
   * empty query that is the mode's resting state. `"clip"` sends the row
   * through `buildClipResults` over the `clips.json` corpus instead, which is
   * what makes SI-90's clipboard-mode row an assertion rather than a note.
   */
  mode?: "clip";
  topName?: string;
  topKind?: ResultKind;
  rowCount?: number;
  maxOfKind?: { kind: ResultKind; cap: number };
  /**
   * The machinery this row needs has not landed, and why.
   *
   * The row stays in the table rather than being deleted or left as a loose
   * `it.todo` beside it, because SI-90 says the table *is* the specification of
   * the ranking: a spec row that lives in a comment is a row that gets
   * implemented and never re-checked. A pending row is reported as todo and is
   * excluded from the coverage derivation below, so it can never stand in for a
   * kind that nothing actually asserts.
   */
  pending?: string;
}

/** SI-89's ~200 clipboard entries, for the clipboard-mode golden row. */
const CLIPS = fixtureClips();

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

/**
 * Two snippets, so the `snippet` kind has golden rows of its own (SI-16).
 *
 * `Signature` carries the trigger `sig` and `Address` does not, which is what
 * makes the pair test SI-16's claim rather than just the presence of a row: a
 * query that is a trigger has to reach the snippet whose trigger it is, and a
 * query that is a name has to reach the snippet by name at the same weight.
 */
/**
 * Notepad, open (SI-20).
 *
 * The corpus's Notepad entry is `C:\Windows\system32\notepad.exe`, and the
 * window has to carry that as its `exe` to join it — the join itself is tested
 * in `sources/windows.test.ts`; what this is for is the pair of golden rows
 * either side of it, `notepad` running and `notepad` not.
 */
const NOTEPAD_WINDOW: WindowInfo = windowFixture({
  hwnd: 0x200,
  z_order: 0,
  // Its own name and nothing else: SI-90's expected top row is `window ·
  // Notepad`, and a window titled "Untitled - Notepad" is displayed by its
  // document (SI-24 strips the app suffix), so the row would be named
  // "Untitled" and the golden row would be pinning the wrong thing.
  title: "Notepad",
  exe: (appsFixture as Array<{ name: string; path: string }>).find((a) => a.name === "Notepad")
    ?.path,
  exe_name: "notepad",
  class_name: "Notepad",
});

const SNIPPETS: Snippet[] = [
  {
    id: "sn-signature",
    trigger: "sig",
    name: "Signature",
    body: "Kind regards,\nAda",
    case_sensitive: false,
    word_boundary: true,
    enabled: true,
    created_ms: NOW,
    last_used_ms: 0,
    use_count: 0,
  },
  {
    id: "sn-address",
    trigger: "",
    name: "Address",
    body: "12 Acacia Avenue",
    case_sensitive: false,
    word_boundary: true,
    enabled: true,
    created_ms: NOW,
    last_used_ms: 0,
    use_count: 0,
  },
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
    query: "sig",
    why: "SI-16 into SI-70 — a trigger typed in full reaches its snippet and collapses to it",
    topName: "Signature",
    topKind: "snippet",
    rowCount: 1,
  },
  {
    query: "signature",
    why: "SI-16 — and so does the name, which is the other half of the max-of-fields rule",
    topName: "Signature",
    topKind: "snippet",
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
  {
    query: "notepad",
    why: "SI-20 — the same query with Notepad open switches instead of launching",
    windows: [...CHROME_WINDOWS, NOTEPAD_WINDOW],
    topName: "Notepad",
    topKind: "window",
  },
  {
    query: "change account type",
    why: "SI-36 coverage — a Control Panel task reached by the words the user knows",
    topName: "User Accounts",
    topKind: "setting",
  },
  {
    query: "ext:pdf invoice",
    why: "SI-55, SI-68 — a filter token lifts the file quota and names the extension",
    topKind: "file",
    pending: "the query grammar of SI-55 (src/lib/query.ts) is not written yet",
  },
  {
    query: "a",
    why: "SI-15 — clipboard mode below the floor is a keep-typing hint, not rows",
    mode: "clip",
    rowCount: 0,
  },
];

/**
 * Every row of the table, and the runnable subset.
 *
 * Split rather than filtered at each use, so the count assertion below can say
 * that the table still has as many rows as SI-90's table has.
 */
const RUNNABLE = GOLDEN.filter((row) => row.pending === undefined);

/**
 * The catalogue that ships, imported from `resources/` rather than trimmed.
 *
 * A hand-picked subset is not a fixture of the pool, it is a fixture of the
 * queries someone already knew about: the first version of this file carried
 * six entries and hid a second broken anchor, because the page that breaks
 * `code` was not one of the six. All 320 entries, or the table measures
 * something the user will never run.
 *
 * The build gating and the `.cpl` probe (SI-41, SI-42) are the backend's and are
 * not applied here, so this is the superset a fully-capable machine sees — the
 * worst case for collisions, which is the case worth pinning.
 *
 * Only `load` is replaced; `toResult` is the production one, so SI-38's alias
 * and keyword weighting is the thing under test rather than a copy of it.
 */
interface ShippedEntry extends Omit<SettingEntry, "command"> {
  /** The catalogue calls it `invoke`; `settings_index.rs` renames it on the way
   *  across, and this is that rename. */
  invoke: string;
}

const CATALOGUE: SettingEntry[] = (
  shippedCatalogue as unknown as { entries: ShippedEntry[] }
).entries.map(({ invoke, ...entry }) => ({ ...entry, command: invoke }));

const settings = { ...settingsSource, load: async () => CATALOGUE };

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
}: {
  query: string;
  why?: string;
  apps?: AppEntry[];
  recents?: RecentFile[];
  windows?: WindowInfo[];
  tools?: ToolEntry[];
}) =>
  buildResults({
    query,
    // Every registered source, always: an apps-only pool is what hid the
    // catalogue's collisions for two commits (SI-38).
    sources: [
      appSource(over ?? apps, () => {}),
      windowSource(windows, {
        apps: over ?? apps,
        switchTo: async () => ({ outcome: "focused", steps: 4 }),
      }),
      toolSource(tools),
      recentSource(recents, () => {}),
      settings,
      actions,
      // No `promptFill`: nothing in this file presses Enter, and a pool that
      // could prompt would be a pool that could block.
      snippetSource(SNIPPETS),
    ],
    usage,
    now: NOW,
    openPath: () => {},
  });

/**
 * Clipboard mode's own pool (SI-15, CL-17), over SI-89's `clips.json`.
 *
 * `load` is the store, so the query goes *down* to it exactly as it does in
 * production — the substring filter here is what `clipboard_store.rs` does with
 * it. That matters for the golden row: `a` matches most of a 200-entry history,
 * so a driver that returned nothing because the corpus was empty would pass the
 * row for the wrong reason. What produces zero rows is SI-15's three-character
 * floor, and only that.
 */
const clipPool = ({ query }: { query: string }) =>
  buildClipResults({
    query,
    effects: {
      load: async (asked) => {
        const needle = asked.trim().toLowerCase();
        return needle.length === 0
          ? CLIPS
          : CLIPS.filter((row) => clipTitle(row).toLowerCase().includes(needle));
      },
      paste: async () => {},
      copy: async () => {},
      now: NOW,
    },
  });

describe("golden queries (SI-90)", () => {
  it.each(RUNNABLE)("$query — $why", async (row) => {
    const ranked = row.mode === "clip" ? await clipPool(row) : await goldenPool(row);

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
      snippets: [],
    }).map((source) => source.kind);
    // CL-16: never registered, and never in the pool — which is itself a claim
    // the table has to keep making.
    const mustCover = new Set<ResultKind>([...registered, "clip"]);

    const covered = new Set(
      // The runnable rows only: a pending row asserts nothing, and letting one
      // satisfy the coverage rule would be exactly the "kind added without a
      // golden row" this test exists to catch, wearing a row's clothes.
      RUNNABLE.flatMap((row) => [row.topKind, row.maxOfKind?.kind]).filter(
        (kind): kind is ResultKind => kind !== undefined,
      ),
    );

    expect([...mustCover].filter((kind) => !covered.has(kind))).toEqual([]);
  });

  // The rows SI-90 specifies whose machinery is not written. They are in the
  // table above, not in a comment, so the day the machinery lands the row is
  // already there waiting for its `pending` to be deleted.
  for (const row of GOLDEN.filter((r) => r.pending !== undefined)) {
    it.todo(`${row.query} — ${row.why} (${row.pending})`);
  }

  /** SI-90's table has fifteen rows; this one has to hold all of them. */
  it("encodes every row of SI-90's table", () => {
    expect(GOLDEN.length).toBeGreaterThanOrEqual(15);
  });

  /**
   * And exactly one of them is still pending.
   *
   * Named rather than counted: a bare count would go green again if a row that
   * runs today were quietly given a `pending` while another lost one. The row
   * that remains is `ext:pdf invoice`, which needs SI-55's filter tokens and
   * `src/lib/query.ts` — Horizon 2 in the coverage audit, and absent from this
   * build — so it is the one row here that cannot be made to assert anything
   * yet.
   */
  it("has one row left that nothing can assert, and it is SI-55's", () => {
    expect(GOLDEN.filter((row) => row.pending !== undefined).map((row) => row.query)).toEqual([
      "ext:pdf invoice",
    ]);
  });
});

/**
 * SI-89's four anchors, against the pool that ships (SI-38's acceptance).
 *
 * They ran apps-only for two commits, because the settings catalogue took
 * `code` and `chr`: `Connected devices` reached `code` on a title subsequence
 * and `change my resolution` reached `chr` on an alias. Word-anchored matching
 * for `setting` rows refuses both — a query token must be a prefix of a whole
 * word — and the anchors hold in the ordinary pool again.
 *
 * Kept as its own block rather than folded back into the golden table: the
 * table asserts the top row, and what this needs to say is that all four hold
 * *together, with every registered source asked*, which is the thing that was
 * not true before.
 */
describe("the SI-89 anchors, in the registry pool (SI-38)", () => {
  it.each([
    { query: "code", top: "Visual Studio Code" },
    { query: "chr", top: "Google Chrome" },
    { query: "cla", top: "Claude" },
    { query: "vs", top: "Visual Studio Code" },
  ])("$query still answers $top with the catalogue in the pool", async ({ query, top }) => {
    expect((await goldenPool({ query }))[0]?.name).toBe(top);
  });

  /** The two that never broke, asserted alongside the two that did, so a future
   *  change to the rule cannot fix one pair by breaking the other. */
  it("keeps the settings rows the catalogue is there for", async () => {
    expect((await goldenPool({ query: "usb selective suspend" }))[0]?.name).toBe(
      "Power Options (advanced)",
    );
    expect((await goldenPool({ query: "display" }))[0]?.name).toBe("Display");
  });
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
