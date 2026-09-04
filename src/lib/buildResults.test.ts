import { describe, expect, it, vi } from "vitest";

import {
  buildResults,
  collapseExact,
  dirname,
  LIMITS,
  POOL_CANDIDATES,
  QueryAborted,
  resetSearchCaches,
  warmSources,
  weigh,
  type Result,
} from "./buildResults";
import { score as matchScore } from "./fuzzy";
import { boost } from "./frecency";
import { KIND_TIEBREAK, kindPrior, type ResultKind } from "./kinds";
import { appSource, recentSource, toolSource, type ToolEntry } from "./sources";
import type { AnySource } from "./sources";
import type { Usage } from "./frecency";
import type { AppEntry, RecentFile } from "./commands";

const NOW = 1_700_000_000_000;

const app = (name: string, path = `C:\\Apps\\${name}.lnk`): AppEntry => ({
  name,
  path,
  target: path,
  icon: null,
  kind: "win32",
});

const file = (name: string, path = `C:\\Docs\\${name}`): RecentFile => ({
  name,
  path,
  icon: null,
  last_used_ms: NOW,
  kind: "file",
});

const tool = (name: string): ToolEntry => ({
  key: `tool:${name}`,
  name,
  detail: "Tool",
  run: () => {},
});

interface BuildOver {
  query?: string;
  apps?: AppEntry[];
  recents?: RecentFile[];
  tools?: ToolEntry[];
  usage?: Usage;
  addMode?: boolean;
  indexing?: boolean;
  expanded?: boolean;
  fileFilter?: boolean;
  extra?: AnySource[];
  launchApp?: (path: string) => void | Promise<void>;
  openPath?: (path: string) => void | Promise<void>;
  clipFallback?: (query: string) => Promise<Result | null>;
}

/** Everything the seam needs, with the sources empty unless a test fills them. */
const build = ({
  query = "",
  apps = [],
  recents = [],
  tools = [],
  usage = {},
  addMode = false,
  indexing = false,
  expanded = false,
  fileFilter = false,
  extra = [],
  launchApp = () => {},
  openPath = () => {},
  clipFallback,
}: BuildOver = {}) =>
  buildResults({
    query,
    // The registration order `defaultSources` uses: apps, tools, files.
    sources: [appSource(apps, launchApp), toolSource(tools), recentSource(recents, openPath), ...extra],
    usage,
    now: NOW,
    addMode,
    indexing,
    expanded,
    fileFilter,
    openPath,
    clipFallback,
  });

describe("buildResults", () => {
  it("is empty for a blank query, so the dropdown stays shut", async () => {
    expect(await build({ query: "   ", apps: [app("Notepad")] })).toEqual([]);
  });

  it("ranks a well-matching recent file above a poorly-matching app", async () => {
    // "notes" starts a word in the file name and is only a scattered
    // subsequence inside the app name. This is the case the old
    // apps-then-tools-then-files order got wrong: the app won on being an app.
    const results = await build({
      query: "notes",
      apps: [app("OneNote Sync")],
      recents: [file("budget notes.md")],
    });

    expect(results.map((r) => r.name)).toEqual(["budget notes.md", "OneNote Sync"]);
    expect(results[0].kind).toBe("file");
  });

  it("still lets a much better app match beat a weak file match", async () => {
    // The ordering follows match quality, not source, in both directions.
    const results = await build({
      query: "note",
      apps: [app("Notepad")],
      recents: [file("annotate-later.log")],
    });

    expect(results.map((r) => r.name)).toEqual(["Notepad", "annotate-later.log"]);
  });

  it("merges all three sources into one pool rather than grouping by kind", async () => {
    const results = await build({
      query: "cal",
      apps: [app("Calculator")],
      recents: [file("calendar.ics")],
      tools: [tool("Calculator Tool")],
    });

    expect(new Set(results.map((r) => r.kind))).toEqual(new Set(["app", "file", "tool"]));
  });

  it("offers the web fallback only when every other source came up empty", async () => {
    const nothing = await build({ query: "zzzqqq" });
    expect(nothing.map((r) => r.key)).toEqual(["web"]);

    const something = await build({ query: "note", apps: [app("Notepad")] });
    expect(something.map((r) => r.key)).not.toContain("web");
  });

  /**
   * CL-16. Clipboard entries never join the pool; what joins it is one row,
   * on the same shown-only-when-empty rule the web fallback follows and
   * ranked exactly where the web fallback ranks — above it, because a match in
   * your own history is a better answer than a search engine.
   */
  describe("the pool's single clipboard row (CL-16)", () => {
    const clipRow = () => ({
      key: "clip-search",
      kind: "tool" as const,
      name: 'Search clipboard history for "zzzqqq" — 2 matches',
      detail: "Clipboard",
      icon: null,
      keepOpen: true,
      run: () => {},
    });

    it("appears above the web row, and only when nothing else matched", async () => {
      const clipFallback = vi.fn(async () => clipRow());

      const nothing = await build({ query: "zzzqqq", clipFallback });
      expect(nothing.map((r) => r.key)).toEqual(["clip-search", "web"]);

      const something = await build({ query: "note", apps: [app("Notepad")], clipFallback });
      expect(something.map((r) => r.key)).not.toContain("clip-search");
      // Asked once, for the empty query only: an ordinary keystroke must not
      // pay a round trip to the clipboard store.
      expect(clipFallback).toHaveBeenCalledOnce();
    });

    /** SI-13: with capture off the source is not registered at all, so there
     *  is no resolver to ask and the pool is unchanged. */
    it("is absent when there is nothing to offer", async () => {
      const empty = await build({ query: "zzzqqq", clipFallback: async () => null });
      expect(empty.map((r) => r.key)).toEqual(["web"]);
      const off = await build({ query: "zzzqqq" });
      expect(off.map((r) => r.key)).toEqual(["web"]);
    });

    /** A clipboard store that will not answer must not also cost the user the
     *  web row, which is the fallback that was there before this one. */
    it("keeps the web row when the clipboard store fails", async () => {
      const results = await build({
        query: "zzzqqq",
        clipFallback: async () => {
          throw new Error("store is locked");
        },
      });
      expect(results.map((r) => r.key)).toEqual(["web"]);
    });

    it("is not offered while the index is still being read", async () => {
      const clipFallback = vi.fn(async () => clipRow());
      const results = await build({ query: "chrome", indexing: true, clipFallback });
      expect(results.map((r) => r.key)).toEqual(["indexing"]);
      expect(clipFallback).not.toHaveBeenCalled();
    });
  });

  it("says it is still indexing rather than offering the web mid-scan", async () => {
    // The bug: typing "chrome" in the first frames of a showing hit an index
    // that was still empty, and the fallback then offered to google an app the
    // user has installed.
    const results = await build({ query: "chrome", indexing: true });

    expect(results.map((r) => r.key)).toEqual(["indexing"]);
    expect(results[0].hint).toBe(true);
  });

  it("keeps the rows it can already answer with while indexing", async () => {
    // Only the fallback is held back: a recent file or a tool that matches is a
    // real answer whatever the app scan is doing.
    const results = await build({
      query: "notes",
      indexing: true,
      recents: [file("budget notes.md")],
    });

    expect(results.map((r) => r.key)).toEqual(["file:C:\\Docs\\budget notes.md"]);
  });

  it("falls back to the web once the index has genuinely matched nothing", async () => {
    expect((await build({ query: "zzzqqq", indexing: false })).map((r) => r.key)).toEqual(["web"]);
  });

  it("offers the indexing row in add-mode too, where the web never applies", async () => {
    expect(
      (await build({ query: "chrome", addMode: true, indexing: true })).map((r) => r.key),
    ).toEqual(["indexing"]);
    expect(await build({ query: "chrome", addMode: true, indexing: false })).toEqual([]);
  });

  it("shows the containing folder, not a second copy of the name", async () => {
    const [row] = await build({
      query: "gola",
      recents: [file("gola.m4v", "D:\\vids\\mini\\gola.m4v")],
    });

    expect(row.detail).toBe("D:\\vids\\mini");
    expect(row.title).toBe("gola.m4v\nD:\\vids\\mini\\gola.m4v");
  });

  it("keeps the drive root readable and leaves a separatorless path alone", () => {
    expect(dirname("C:\\notes.txt")).toBe("C:\\");
    expect(dirname("Microsoft.WindowsCalculator_8wekyb3d8bbwe!App")).toBe(
      "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App",
    );
  });

  it("percent-encodes the whole multi-word query into the fallback URL", async () => {
    // The bug this covers: a single-token test query encodes to nothing, so
    // spaces went untested and the launcher refused the `%20` it never saw.
    const openPath = vi.fn();
    const [web] = await build({ query: "budget spreadsheet notes", openPath });

    void web.run();

    expect(openPath).toHaveBeenCalledWith(
      "https://www.google.com/search?q=budget%20spreadsheet%20notes",
    );
  });

  it("yields apps only in add-mode, and never the web fallback", async () => {
    const results = await build({
      query: "cal",
      addMode: true,
      apps: [app("Calculator")],
      recents: [file("calendar.ics")],
      tools: [tool("Calculator Tool")],
    });

    expect(results.map((r) => r.name)).toEqual(["Calculator"]);
    expect(results[0].pinPath).toBe("C:\\Apps\\Calculator.lnk");

    expect(await build({ query: "zzzqqq", addMode: true })).toEqual([]);
  });

  it("lets usage break a tie without overturning a clearly better match", async () => {
    const usage: Usage = { "app:C:\\Apps\\Slack.lnk": { count: 50, last_used_ms: NOW } };

    const tie = await build({
      query: "s",
      apps: [app("Signal"), app("Slack")],
      usage,
    });
    expect(tie[0].name).toBe("Slack");

    // Slack is not even a subsequence match for "sig", so no boost applies.
    const better = await build({ query: "sig", apps: [app("Signal"), app("Slack")], usage });
    expect(better.map((r) => r.name)).toEqual(["Signal"]);
  });

  it("caps the pool at one shared limit instead of per-kind ones", async () => {
    const results = await build({
      query: "a",
      apps: Array.from({ length: 20 }, (_, i) => app(`App ${i}`, `C:\\Apps\\a${i}.lnk`)),
    });

    expect(results).toHaveLength(LIMITS.total);
  });

  it("puts an app above a file when nothing else separates them", async () => {
    const rows = await build({
      query: "report",
      apps: [app("report", "C:\\r.exe")],
      recents: [file("report", "C:\\docs\\report")],
    });

    expect(rows.map((r) => r.kind)).toEqual(["app", "file"]);
  });

  it("keeps a recent's type icon and marks folders as folders", async () => {
    const rows = await build({
      query: "x",
      recents: [
        { name: "x.mp4", path: "C:\\x.mp4", icon: "C:\\icons\\mp4.png", last_used_ms: 2, kind: "file" },
        { name: "xdir", path: "C:\\xdir", icon: null, last_used_ms: 1, kind: "folder" },
      ],
    });

    const found = rows.find((r) => r.name === "x.mp4");
    const folder = rows.find((r) => r.name === "xdir");
    expect(found?.icon).toBe("C:\\icons\\mp4.png");
    expect(found?.glyph).toBeUndefined();
    expect(folder?.glyph).toBe("folder");
  });

  it("labels a packaged app rather than repeating its AUMID", async () => {
    const aumid = "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App";
    const launchApp = vi.fn();
    const [result] = await build({
      query: "calc",
      apps: [{ name: "Calculator", path: aumid, target: aumid, icon: null, kind: "packaged" }],
      launchApp,
    });

    expect(result.detail).toBe("Store app");
    void result.run();
    expect(launchApp).toHaveBeenCalledWith(aumid);
  });
});

/** A source that answers from a literal list of rows, for the pool rules. */
const fakeSource = (
  kind: ResultKind,
  rows: Array<{ key: string; title: string; searchText?: string[]; weights?: number[] }>,
  { delay = 0, minQueryLength }: { delay?: number; minQueryLength?: number } = {},
): AnySource => ({
  kind,
  minQueryLength,
  load: async () => {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    return rows;
  },
  fields: (item) => {
    const row = item as (typeof rows)[number];
    return { searchText: row.searchText ?? [row.title], weights: row.weights };
  },
  toResult: (item) => {
    const row = item as (typeof rows)[number];
    return {
      key: row.key,
      kind,
      title: row.title,
      searchText: row.searchText ?? [row.title],
      weights: row.weights,
      primary: async () => {},
    };
  },
});

describe("the kind prior (SI-66)", () => {
  it("lets an open window beat an equally-matching app", async () => {
    const rows = await build({
      query: "notepad",
      // Collapse would otherwise fire on the exact name, and this is about
      // ordering rather than about SI-70.
      expanded: true,
      apps: [app("Notepad")],
      extra: [fakeSource("window", [{ key: "win:c:\\notepad.exe#0x1", title: "Notepad" }])],
    });

    expect(rows.map((r) => r.kind)).toEqual(["window", "app"]);
  });

  it("is small enough that a materially better match still wins", async () => {
    const rows = await build({
      query: "note",
      apps: [app("Notepad")],
      extra: [fakeSource("window", [{ key: "win:c:\\x.exe#0x1", title: "Quarterly note review" }])],
    });

    expect(rows[0].name).toBe("Notepad");
  });
});

describe("the tiebreak (SI-67)", () => {
  it("orders a genuine tie by kind and ignores input order", async () => {
    const forward = await build({
      query: "report",
      apps: [app("report", "C:\\r.exe")],
      tools: [{ key: "tool:report", name: "report", detail: "Tool", run: () => {} }],
      recents: [file("report", "C:\\docs\\report")],
    });
    expect(forward.map((r) => r.kind)).toEqual(["app", "tool", "file"]);

    // The same rows, registered the other way round.
    const reversed = await buildResults({
      query: "report",
      sources: [
        recentSource([file("report", "C:\\docs\\report")], () => {}),
        toolSource([{ key: "tool:report", name: "report", detail: "Tool", run: () => {} }]),
        appSource([app("report", "C:\\r.exe")], () => {}),
      ],
      usage: {},
      now: NOW,
      openPath: () => {},
    });
    expect(reversed.map((r) => r.kind)).toEqual(["app", "tool", "file"]);
  });
});

describe("the diversity quota (SI-68)", () => {
  const manyFiles = Array.from({ length: 40 }, (_, i) =>
    file(`report-${i}.txt`, `C:\\Docs\\report-${i}.txt`),
  );

  it("caps files at three when another kind matched", async () => {
    const rows = await build({
      query: "report",
      recents: manyFiles,
      apps: [app("Reporter"), app("Reportinator")],
    });

    expect(rows.filter((r) => r.kind === "file")).toHaveLength(3);
  });

  it("lifts the cap when a file filter token is present", async () => {
    const rows = await build({
      query: "report",
      fileFilter: true,
      recents: manyFiles,
      apps: [app("Reporter")],
    });

    expect(rows.filter((r) => r.kind === "file").length).toBeGreaterThan(3);
  });

  it("lifts the cap when nothing but files matched", async () => {
    const rows = await build({ query: "report", recents: manyFiles });

    expect(rows).toHaveLength(LIMITS.total);
    expect(rows.every((r) => r.kind === "file")).toBe(true);
  });

  it("does not cap apps, because five matching apps means five rows", async () => {
    const rows = await build({
      query: "app",
      apps: Array.from({ length: 5 }, (_, i) => app(`App ${i}`, `C:\\Apps\\a${i}.lnk`)),
    });

    expect(rows.filter((r) => r.kind === "app")).toHaveLength(5);
  });

  it("tells each source the candidate limit, and still renders eight", async () => {
    // The argument, not the constant: a source that queries out of process can
    // only honour "asked for at most 50" if the number reaches it (SI-69).
    const limits: Array<number | undefined> = [];
    const deep: AnySource = {
      kind: "file",
      load: async (_signal, limit) => {
        limits.push(limit);
        return Array.from({ length: 500 }, (_, i) => ({
          key: `file:C:\\Docs\\alpha-${i}.txt`,
          title: `alpha-${i}.txt`,
        }));
      },
      fields: (item) => ({ searchText: [(item as { title: string }).title] }),
      toResult: (item) => {
        const r = item as { key: string; title: string };
        return {
          key: r.key,
          kind: "file",
          title: r.title,
          searchText: [r.title],
          primary: async () => {},
        };
      },
    };

    const many = Array.from({ length: 500 }, (_, i) => app(`Alpha ${i}`, `C:\\Apps\\a${i}.lnk`));
    const rows = await buildResults({
      query: "a",
      sources: [appSource(many, () => {}), deep],
      usage: {},
      now: NOW,
      openPath: () => {},
    });

    expect(limits).toEqual([POOL_CANDIDATES]);
    expect(rows).toHaveLength(LIMITS.total);
  });
});

describe("the single-result collapse (SI-70, SI-71)", () => {
  const corpus = {
    apps: [app("Notepad"), app("Notepad++"), app("Note Station")],
  };

  it("collapses to the one row whose name is exactly the query", async () => {
    const rows = await build({ query: "notepad", ...corpus });

    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe("Notepad");
    expect(rows[0].collapsedOf).toBeGreaterThan(1);
  });

  it("collapses on a row's declared exact alias, not just its name (SI-16)", () => {
    const row = (name: string, exact?: string[]) => ({
      key: `k:${name}`,
      kind: "snippet" as const,
      name,
      detail: "",
      icon: null,
      run: () => {},
      exact,
    });
    // ";sig" is nobody's *name*, and it is what the user typed in full.
    const ranked = [row("Signature", [";sig"]), row("Signature block"), row("Sign out")];

    const collapsed = collapseExact(ranked, ";sig");
    expect(collapsed).toHaveLength(1);
    expect(collapsed![0].name).toBe("Signature");
    expect(collapsed![0].collapsedOf).toBe(3);
  });

  it("does not collapse when two rows claim the same exact string", () => {
    const row = (name: string, exact?: string[]) => ({
      key: `k:${name}`,
      kind: "snippet" as const,
      name,
      detail: "",
      icon: null,
      run: () => {},
      exact,
    });
    // One by name, one by alias: ambiguous, so the list stays a list.
    expect(collapseExact([row("sig"), row("Signature", ["sig"])], "sig")).toBeNull();
  });

  it("expands to the ordinary list once → has been pressed", async () => {
    const rows = await build({ query: "notepad", expanded: true, ...corpus });

    expect(rows.length).toBeGreaterThan(1);
    expect(rows[0].name).toBe("Notepad");
  });

  it("does not collapse when two candidates share the exact name", async () => {
    const rows = await build({
      query: "settings",
      apps: [app("Settings", "C:\\Apps\\s1.lnk"), app("Settings", "C:\\Apps\\s2.lnk")],
    });

    expect(rows.length).toBe(2);
  });

  it("does not collapse on a partial name", async () => {
    const rows = await build({ query: "note", ...corpus });

    expect(rows.length).toBeGreaterThan(1);
  });
});

describe("weighted search fields (SI-16, SI-23)", () => {
  it("takes the best field rather than the first", async () => {
    const rows = await build({
      query: ";sig",
      extra: [
        fakeSource("snippet", [
          { key: "snip:sig-work", title: "Work signature", searchText: ["Work signature", ";sig"] },
        ]),
      ],
    });

    expect(rows.map((r) => r.key)).toEqual(["snip:sig-work"]);
  });

  it("scales a field by its weight", async () => {
    const rows = await build({
      query: "gmail",
      extra: [
        fakeSource("window", [
          // The title matches at full weight; the app name only at a fifth.
          { key: "win:a#1", title: "Inbox — Gmail", searchText: ["Inbox — Gmail", "Chrome"], weights: [1, 0.2] },
          { key: "win:b#2", title: "Other", searchText: ["Other", "Gmail"], weights: [1, 0.2] },
        ]),
      ],
      expanded: true,
    });

    expect(rows[0].key).toBe("win:a#1");
  });
});

describe("cancellation (PA-33, SI-72, SI-76)", () => {
  it("refuses to answer once the epoch has been superseded", async () => {
    const controller = new AbortController();
    const pending = buildResults({
      query: "note",
      sources: [appSource([app("Notepad")], () => {})],
      usage: {},
      now: NOW,
      openPath: () => {},
      signal: controller.signal,
    });
    controller.abort();

    await expect(pending).rejects.toThrow(/aborted/);
  });

  it("hands the signal to every source it asks", async () => {
    const controller = new AbortController();
    const seen: Array<AbortSignal | undefined> = [];
    const spy: AnySource = {
      kind: "tool",
      load: async (signal) => {
        seen.push(signal);
        return [];
      },
      fields: () => ({ searchText: ["x"] }),
      toResult: () => ({ key: "tool:x", kind: "tool", title: "x", searchText: ["x"], primary: async () => {} }),
    };

    await buildResults({
      query: "x",
      sources: [spy],
      usage: {},
      now: NOW,
      openPath: () => {},
      signal: controller.signal,
    });

    expect(seen).toEqual([controller.signal]);
  });

  it("does not ask a source below its minimum query length", async () => {
    let asked = 0;
    const clipish: AnySource = {
      kind: "clip",
      minQueryLength: 3,
      load: async () => {
        asked += 1;
        return [];
      },
      fields: () => ({ searchText: ["x"] }),
      toResult: () => ({ key: "clip:x", kind: "clip", title: "x", searchText: ["x"], primary: async () => {} }),
    };

    await buildResults({ query: "ap", sources: [clipish], usage: {}, now: NOW, openPath: () => {} });
    expect(asked).toBe(0);

    await buildResults({ query: "api", sources: [clipish], usage: {}, now: NOW, openPath: () => {} });
    expect(asked).toBe(1);
  });

  it("emits what it already has before a slow source answers", async () => {
    const partials: string[][] = [];
    const rows = await buildResults({
      query: "note",
      sources: [
        appSource([app("Notepad")], () => {}),
        fakeSource("file", [{ key: "file:C:\\note.txt", title: "note.txt" }], { delay: 5 }),
      ],
      usage: {},
      now: NOW,
      openPath: () => {},
      onPartial: (partial) => partials.push(partial.map((r) => r.key)),
    });

    expect(partials[0]).toEqual(["app:C:\\Apps\\Notepad.lnk"]);
    expect(rows.map((r) => r.key)).toEqual(["app:C:\\Apps\\Notepad.lnk", "file:C:\\note.txt"]);
  });
});

/**
 * PA-33's criterion, approximated by call counts rather than by a CPU clock:
 * the work attributable to search after the last keystroke must stay near the
 * cost of one query, not eight.
 */
describe("bounded work after the last keystroke (PA-33, SI-91)", () => {
  it("scores exactly one epoch when eight keystrokes arrive in a row", async () => {
    let scored = 0;
    const resolveLoad: Array<() => void> = [];
    const counting: AnySource = {
      kind: "app",
      load: (signal) =>
        new Promise((resolve) => {
          resolveLoad.push(() => resolve(signal?.aborted ? [] : [{ key: "app:a", title: "alpha" }]));
        }),
      // The counter is on `fields` rather than on `toResult`, because `fields`
      // is what the pool asks of every corpus item: `toResult` is now only
      // reached by an item that matched, and this query's last keystroke
      // matches nothing, which would have counted the live epoch as no work.
      fields: (item) => {
        scored += 1;
        return { searchText: [(item as { title: string }).title] };
      },
      toResult: (item) => {
        const row = item as { key: string; title: string };
        return {
          key: row.key,
          kind: "app",
          title: row.title,
          searchText: [row.title],
          primary: async () => {},
        };
      },
    };

    const settled: Array<Promise<unknown>> = [];
    const controllers: AbortController[] = [];
    for (const query of ["a", "al", "alp", "alph", "alpha", "alphab", "alphabe", "alphabet"]) {
      // A keystroke: cancel the epoch before it, hard (SI-76).
      controllers[controllers.length - 1]?.abort();
      const controller = new AbortController();
      controllers.push(controller);
      settled.push(
        buildResults({
          query,
          sources: [counting],
          usage: {},
          now: NOW,
          openPath: () => {},
          signal: controller.signal,
        }).catch(() => "aborted"),
      );
    }

    // Every source answers at once, seven of them already cancelled.
    for (const resolve of resolveLoad) resolve();
    const outcomes = await Promise.all(settled);

    expect(outcomes.filter((o) => o === "aborted")).toHaveLength(7);
    expect(Array.isArray(outcomes[outcomes.length - 1])).toBe(true);
    // One row, scored once: the seven superseded epochs abandoned their work
    // rather than finishing it and discarding the result.
    expect(scored).toBe(1);
  });
});

/**
 * SI-65's named acceptance test: the total is the sum of exactly three terms.
 *
 * Reconstructed from the outside — `matchScore` from `fuzzy`, `boost` from
 * `frecency`, `kindPrior` from `kinds` — and compared against the order the
 * pool actually produced. A fourth term anywhere in the stack changes the order
 * and fails this.
 */
describe("score composition (SI-65)", () => {
  const usage: Usage = {
    "app:C:\\Apps\\Slack.lnk": { count: 50, last_used_ms: NOW },
    "app:C:\\Apps\\Signal.lnk": { count: 2, last_used_ms: NOW - 40 * 86_400_000 },
  };

  /** Every row in the table, with the three terms named separately. */
  const table = [
    { key: "app:C:\\Apps\\Slack.lnk", kind: "app" as const, name: "Slack" },
    { key: "app:C:\\Apps\\Signal.lnk", kind: "app" as const, name: "Signal" },
    { key: "app:C:\\Apps\\Simple Sticky Notes.lnk", kind: "app" as const, name: "Simple Sticky Notes" },
    { key: "win:c:\\slack.exe#0x1", kind: "window" as const, name: "Slack | general" },
    { key: "file:C:\\Docs\\summary.md", kind: "file" as const, name: "summary.md" },
  ];

  const reconstruct = (query: string) =>
    table
      .map((row) => {
        const match = matchScore(query, row.name);
        return {
          name: row.name,
          match,
          boost: boost(usage[row.key], NOW),
          prior: kindPrior(row.kind),
        };
      })
      .filter((row): row is typeof row & { match: number } => row.match !== null)
      .map((row) => ({ ...row, total: row.match + row.boost + row.prior }))
      .sort((a, b) => b.total - a.total || KIND_TIEBREAK_OF(a.name) - KIND_TIEBREAK_OF(b.name));

  /** The rows' kinds, by name, so the reconstruction can apply SI-67 too. */
  const KIND_TIEBREAK_OF = (name: string) =>
    KIND_TIEBREAK[table.find((row) => row.name === name)!.kind];

  const pool = (query: string) =>
    buildResults({
      query,
      expanded: true,
      sources: [
        appSource(
          [
            app("Slack", "C:\\Apps\\Slack.lnk"),
            app("Signal", "C:\\Apps\\Signal.lnk"),
            app("Simple Sticky Notes", "C:\\Apps\\Simple Sticky Notes.lnk"),
          ],
          () => {},
        ),
        fakeSource("window", [{ key: "win:c:\\slack.exe#0x1", title: "Slack | general" }]),
        recentSource([file("summary.md", "C:\\Docs\\summary.md")], () => {}),
      ],
      usage,
      now: NOW,
      openPath: () => {},
    });

  it("orders by match + boost + kindPrior and by nothing else", async () => {
    for (const query of ["s", "sl", "slack", "si"]) {
      const expected = reconstruct(query).map((row) => row.name);
      const actual = (await pool(query)).map((row) => row.name);
      expect(actual, `query ${query}`).toEqual(expected);
    }
  });

  it("names the three terms for each row, so the sum is inspectable", () => {
    const rows = reconstruct("slack");
    for (const row of rows) expect(row.total).toBe(row.match + row.boost + row.prior);

    const window = rows.find((row) => row.name === "Slack | general")!;
    const appRow = rows.find((row) => row.name === "Slack")!;

    // The window carries the one non-zero prior; the app carries a boost from
    // its 50 launches; and neither carries anything else.
    expect(window.prior).toBe(2);
    expect(appRow.prior).toBe(0);
    expect(appRow.boost).toBeGreaterThan(0);
    // +2 is deliberately small: the app's tighter match still wins, which is
    // SI-66's "cannot beat a materially better match" stated as a number.
    expect(appRow.total).toBeGreaterThan(window.total);
  });

  it("follows the sum when the boost term changes, and by nothing else", async () => {
    // The same rows with and without Slack's launch history. The order changes,
    // and it changes to exactly what match + boost + kindPrior predicts — which
    // is what rules out a fourth term.
    const withHistory = (await pool("s")).map((row) => row.name);
    const withoutHistory = (
      await buildResults({
        query: "s",
        expanded: true,
        sources: [
          appSource(
            [
              app("Slack", "C:\\Apps\\Slack.lnk"),
              app("Signal", "C:\\Apps\\Signal.lnk"),
              app("Simple Sticky Notes", "C:\\Apps\\Simple Sticky Notes.lnk"),
            ],
            () => {},
          ),
          fakeSource("window", [{ key: "win:c:\\slack.exe#0x1", title: "Slack | general" }]),
          recentSource([file("summary.md", "C:\\Docs\\summary.md")], () => {}),
        ],
        usage: {},
        now: NOW,
        openPath: () => {},
      })
    ).map((row) => row.name);

    expect(withHistory).not.toEqual(withoutHistory);
    // With every boost at zero the prior is the only thing left above the
    // match, so the window row rises.
    expect(withoutHistory.indexOf("Slack | general")).toBeLessThan(
      withHistory.indexOf("Slack | general"),
    );
  });
});

// SI-1's setting-vs-app pair now that `settingsSource` is registered: see
// "a setting and an app compete on score alone (SI-1)" in
// `ranking.fixture.test.ts`, which runs it against the real 230-app corpus and
// the shipped settings catalogue rather than against hand-built rows.

describe("a source that throws (quality review)", () => {
  const angry: AnySource = {
    kind: "setting",
    load: async () => {
      throw new Error("get_settings_index: backend not ready");
    },
    fields: () => ({ searchText: ["never"] }),
    toResult: () => ({
      key: "set:never",
      kind: "setting",
      title: "never",
      searchText: ["never"],
      primary: async () => {},
    }),
  };

  it("does not take the epoch down with it", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const rows = await build({ query: "note", apps: [app("Notepad")], extra: [angry] });

    expect(rows.map((r) => r.name)).toEqual(["Notepad"]);
    expect(logged).toHaveBeenCalledWith(
      "flux: search source failed",
      "setting",
      expect.any(Error),
    );
    logged.mockRestore();
  });

  it("names the failing source, so a silent one is not mistaken for an empty one", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    // Every source fails: the pool is empty, which is a different thing from
    // "nothing matched", and the log is the only place that difference lives.
    await buildResults({
      query: "note",
      sources: [angry],
      usage: {},
      now: NOW,
      openPath: () => {},
    });

    expect(logged).toHaveBeenCalledTimes(1);
    logged.mockRestore();
  });

  it("still throws for a superseded epoch, which is not a failure", async () => {
    const controller = new AbortController();
    const pending = buildResults({
      query: "note",
      sources: [angry],
      usage: {},
      now: NOW,
      openPath: () => {},
      signal: controller.signal,
    });
    controller.abort();

    await expect(pending).rejects.toBeInstanceOf(QueryAborted);
  });

  it("does not log a source that rejected only because its epoch was superseded", async () => {
    // Sources that honour the signal reject with an AbortError on cancel; that
    // is the pool doing its job, not a failure to name.
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const controller = new AbortController();
    const obedient: AnySource = {
      kind: "app",
      load: (signal?: AbortSignal) =>
        new Promise((_, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason));
        }),
      fields: () => {
        throw new Error("never reached");
      },
      toResult: () => {
        throw new Error("never reached");
      },
    };
    const pending = buildResults({
      query: "note",
      sources: [obedient],
      usage: {},
      now: NOW,
      openPath: () => {},
      signal: controller.signal,
    });
    controller.abort();

    await expect(pending).rejects.toBeInstanceOf(QueryAborted);
    expect(logged).not.toHaveBeenCalled();
    logged.mockRestore();
  });
});

describe("field weights are monotone (quality review)", () => {
  it("never lets a sub-1 weight raise a score", () => {
    // `score()` goes negative on a long name whose length penalty outweighs a
    // thin match, and a negative times 0.7 is larger than the negative. That
    // let a keyword outrank a title on identical text.
    for (const raw of [-30, -12, -1, 0, 1, 25]) {
      for (const weight of [0.2, 0.7, 1]) {
        expect(weigh(raw, weight)).toBeLessThanOrEqual(raw);
      }
    }
  });

  it("ranks a title above a keyword of identical text", async () => {
    // A scattered match in a long name: two matched characters far apart, at no
    // word boundary, and a length penalty on top — `score("zq", long)` is -6.
    const long = "xxxzxxxxxxxxxxxxxxxxxxxxxxxxxxqxxx";
    const rows = await build({
      query: "zq",
      extra: [
        fakeSource("setting", [
          // The same text, matched as a title at 1.0 and as a keyword at 0.7.
          { key: "set:title", title: "T", searchText: [long], weights: [1] },
          { key: "set:keyword", title: "K", searchText: [long], weights: [0.7] },
        ]),
      ],
    });

    // -6 * 0.7 is -4.2, which is *larger* than -6: unguarded, the keyword won.
    expect(rows.map((r) => r.key)).toEqual(["set:title", "set:keyword"]);
  });
});

describe("the collapse footer counts what → will show (SI-70)", () => {
  it("counts the quota'd and capped list, not the whole pool", async () => {
    const [row] = await build({
      query: "report",
      apps: [app("report", "C:\\r.exe")],
      // 40 files, of which the quota admits 3.
      recents: Array.from({ length: 40 }, (_, i) =>
        file(`report-${i}.txt`, `C:\\Docs\\report-${i}.txt`),
      ),
    });

    expect(row.collapsedOf).toBeDefined();
    // 1 app + 3 files, not 1 + 40.
    expect(row.collapsedOf).toBe(4);

    const expandedRows = await build({
      query: "report",
      expanded: true,
      apps: [app("report", "C:\\r.exe")],
      recents: Array.from({ length: 40 }, (_, i) =>
        file(`report-${i}.txt`, `C:\\Docs\\report-${i}.txt`),
      ),
    });
    expect(expandedRows).toHaveLength(row.collapsedOf!);
  });
});

/**
 * SI-84 and SI-87, on the pool side. `deadlineMs` and `warm()` were declared on
 * `ResultSource` and honoured by no caller, which made both of them
 * documentation rather than behaviour.
 */
describe("the pool's deadlines and warm-up", () => {
  /** A source that answers after `afterMs` with one row that always matches. */
  const slow = (afterMs: number, deadlineMs?: number): AnySource => ({
    kind: "file",
    deadlineMs,
    load: () =>
      new Promise((resolve) => {
        setTimeout(() => resolve(["late.txt"]), afterMs);
      }),
    fields: (item) => ({ searchText: [item as string] }),
    toResult: (item) => ({
      key: `file:${item as string}`,
      kind: "file",
      title: item as string,
      searchText: [item as string],
      primary: async () => {},
    }),
  });

  it("paints without a source that missed its deadline (SI-84)", async () => {
    vi.useFakeTimers();
    try {
      const rows = build({
        query: "late",
        apps: [app("late helper", "C:\\late.exe")],
        extra: [slow(500, 50)],
      });
      await vi.advanceTimersByTimeAsync(600);
      expect((await rows).map((r) => r.name)).toEqual(["late helper"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits for a source that answers inside its deadline", async () => {
    vi.useFakeTimers();
    try {
      const rows = build({ query: "late", extra: [slow(10, 200)] });
      await vi.advanceTimersByTimeAsync(300);
      expect((await rows).map((r) => r.name)).toEqual(["late.txt"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits for a source that declares no deadline at all", async () => {
    vi.useFakeTimers();
    try {
      const rows = build({ query: "late", extra: [slow(5_000)] });
      await vi.advanceTimersByTimeAsync(6_000);
      expect((await rows).map((r) => r.name)).toEqual(["late.txt"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("warms every source that declares one, and survives one that throws", async () => {
    const warmed: string[] = [];
    const warming = (kind: ResultKind, fail = false): AnySource => ({
      kind,
      warm: async () => {
        warmed.push(kind);
        if (fail) throw new Error("no sound card");
      },
      load: async () => [],
      fields: () => ({ searchText: ["x"] }),
      toResult: () => ({
        key: "x",
        kind,
        title: "x",
        searchText: ["x"],
        primary: async () => {},
      }),
    });
    const noWarm: AnySource = {
      kind: "tool",
      load: async () => [],
      fields: () => ({ searchText: ["y"] }),
      toResult: () => ({
        key: "y",
        kind: "tool",
        title: "y",
        searchText: ["y"],
        primary: async () => {},
      }),
    };

    const complained = vi.spyOn(console, "error").mockImplementation(() => {});
    await warmSources([warming("action", true), noWarm, warming("app")]);
    expect(warmed).toEqual(["action", "app"]);
    expect(complained).toHaveBeenCalled();
    complained.mockRestore();
  });
});

/**
 * The narrowing (SI-84): a growing query re-scores the previous epoch's
 * survivors rather than the whole corpus.
 *
 * It rests on a property of the scorer rather than on a measurement — neither a
 * subsequence match nor SI-38's word anchoring can start succeeding as the
 * query grows — so what is asserted here is the property, not the saving. If it
 * is ever false, the narrowed run and a cold one disagree, and this says which
 * prefix they disagreed on.
 */
describe("prefix narrowing is invisible in the output (SI-84)", () => {
  /** ~55 names that overlap heavily on their prefixes, so the narrowing is
   *  exercised rather than trivially empty at the second character. */
  const WORDS = [
    "Notepad", "Notepad++", "Note Taker", "Notes", "Notion", "Nova", "Novel Writer",
    "Chrome", "Chromium", "Chrome Canary", "Character Map", "Charts", "Chat", "Chess",
    "Code", "Code Runner", "Codec Pack", "Coder", "Coffee", "Command Prompt", "Compare",
    "Settings", "Sound Settings", "Set Up a Connection", "Setup", "Seven Zip", "Server",
    "Terminal", "Teams", "Tea Timer", "Text Editor", "Telnet", "Tempo", "Ten Ten",
    "Photos", "Photo Viewer", "Phone Link", "Physics Lab", "Pharmacy", "Phase Shift",
    "Calculator", "Calendar", "Calibre", "Call Recorder", "Camera", "Canvas", "Capture",
    "Mail", "Maps", "Markdown Pad", "Mars Lander", "Marker", "Marble", "Margin Note",
  ];

  const rows = WORDS.map((title, i) => ({ key: `app:${i}`, title }));

  /** One array and one `fields` function across a whole word: the narrowing is
   *  keyed on the array's identity and guarded by the closure's. */
  const shared = [...rows];
  const fields = (item: unknown) => ({ searchText: [(item as { title: string }).title] });
  const sourceOver = (items: typeof rows): AnySource => ({
    kind: "app",
    synchronous: true,
    load: async () => items,
    fields,
    toResult: (item) => {
      const row = item as (typeof rows)[number];
      return {
        key: row.key,
        kind: "app",
        title: row.title,
        searchText: [row.title],
        primary: async () => {},
      };
    },
  });

  const prefixesOf = (word: string) =>
    Array.from({ length: word.length }, (_, n) => word.slice(0, n + 1));

  it("every prefix of every query gives the rows a cold pool would have", async () => {
    for (const word of ["notepad", "chrome", "settings", "te", "cal", "mar", "photo"]) {
      resetSearchCaches();
      for (const query of prefixesOf(word)) {
        // Warm: the same array as the prefix before it, so this keystroke
        // narrows from the last one's survivors.
        const warm = await build({ query, extra: [sourceOver(shared)] });
        // Cold: a fresh array with the caches cleared, so nothing is narrowed
        // and nothing is reused.
        resetSearchCaches();
        const cold = await build({ query, extra: [sourceOver([...rows])] });
        expect(warm.map((r) => r.key), `${word} at "${query}"`).toEqual(cold.map((r) => r.key));
        // Re-prime the warm chain, which the cold run's reset just dropped.
        await build({ query, extra: [sourceOver(shared)] });
      }
    }
  });

  it("a shorter query after a longer one scans the corpus again", async () => {
    resetSearchCaches();
    await build({ query: "notepad", extra: [sourceOver(shared)] });
    // A backspace is not an extension of what came before, so the entry is
    // dropped: kept, `note` would be scored over `notepad`'s survivors alone
    // and would lose "Notes", "Notion" and "Note Taker".
    const back = await build({ query: "note", extra: [sourceOver(shared)] });
    resetSearchCaches();
    const cold = await build({ query: "note", extra: [sourceOver([...rows])] });
    expect(back.map((r) => r.key)).toEqual(cold.map((r) => r.key));
  });
});

/**
 * SI-69's cap, at the one place it is a decision rather than a slice: more
 * equally-scoring items than the pool keeps.
 *
 * The selection inserts only on a strict improvement, which is the order a
 * stable sort would have left them in, so fifty-one identical scores keep
 * corpus order and the last is the one dropped. Asserted because the insertion
 * is hand-written: a `<=` where the `<` is reverses every tie in the pool.
 */
describe("the top-K selection keeps corpus order on a tie (SI-69)", () => {
  it("drops the last of 51 equal scores, not the first", async () => {
    const items = Array.from({ length: 51 }, (_, i) => ({ key: `app:${i}`, title: "equal" }));
    const source: AnySource = {
      kind: "app",
      synchronous: true,
      load: async () => items,
      fields: () => ({ searchText: ["equal"] }),
      toResult: (item) => {
        const row = item as (typeof items)[number];
        return {
          key: row.key,
          kind: "app",
          title: row.title,
          searchText: [row.title],
          primary: async () => {},
        };
      },
    };
    resetSearchCaches();
    // A usage boost on the last two: the fifty-first never reaches the ranker,
    // so no boost can bring it back, while the fiftieth is boosted to the top.
    const usage: Usage = {
      "app:50": { count: 50, last_used_ms: NOW },
      "app:49": { count: 40, last_used_ms: NOW },
    };
    const rows = await build({ query: "equal", usage, extra: [source] });
    expect(POOL_CANDIDATES).toBe(50);
    expect(rows[0].key).toBe("app:49");
    expect(rows.map((r) => r.key)).not.toContain("app:50");
  });
});
