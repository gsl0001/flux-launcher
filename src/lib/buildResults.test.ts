import { describe, expect, it, vi } from "vitest";

import { buildResults, dirname, LIMITS, type Result } from "./buildResults";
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

const tool = (name: string): Result => ({
  key: `tool:${name}`,
  kind: "tool",
  name,
  detail: "Tool",
  icon: null,
  run: () => {},
});

/** Everything the seam needs, with the sources empty unless a test fills them. */
const build = (over: Partial<Parameters<typeof buildResults>[0]> = {}) =>
  buildResults({
    query: "",
    apps: [],
    recents: [],
    tools: [],
    usage: {},
    addMode: false,
    indexing: false,
    now: NOW,
    launchApp: () => {},
    openPath: () => {},
    ...over,
  });

describe("buildResults", () => {
  it("is empty for a blank query, so the dropdown stays shut", () => {
    expect(build({ query: "   ", apps: [app("Notepad")] })).toEqual([]);
  });

  it("ranks a well-matching recent file above a poorly-matching app", () => {
    // "notes" starts a word in the file name and is only a scattered
    // subsequence inside the app name. This is the case the old
    // apps-then-tools-then-files order got wrong: the app won on being an app.
    const results = build({
      query: "notes",
      apps: [app("OneNote Sync")],
      recents: [file("budget notes.md")],
    });

    expect(results.map((r) => r.name)).toEqual(["budget notes.md", "OneNote Sync"]);
    expect(results[0].kind).toBe("file");
  });

  it("still lets a much better app match beat a weak file match", () => {
    // The ordering follows match quality, not source, in both directions.
    const results = build({
      query: "note",
      apps: [app("Notepad")],
      recents: [file("annotate-later.log")],
    });

    expect(results.map((r) => r.name)).toEqual(["Notepad", "annotate-later.log"]);
  });

  it("merges all three sources into one pool rather than grouping by kind", () => {
    const results = build({
      query: "cal",
      apps: [app("Calculator")],
      recents: [file("calendar.ics")],
      tools: [tool("Calculator Tool")],
    });

    expect(new Set(results.map((r) => r.kind))).toEqual(new Set(["app", "file", "tool"]));
  });

  it("offers the web fallback only when every other source came up empty", () => {
    const nothing = build({ query: "zzzqqq" });
    expect(nothing.map((r) => r.key)).toEqual(["web"]);

    const something = build({ query: "note", apps: [app("Notepad")] });
    expect(something.map((r) => r.key)).not.toContain("web");
  });

  it("says it is still indexing rather than offering the web mid-scan", () => {
    // The bug: typing "chrome" in the first frames of a showing hit an index
    // that was still empty, and the fallback then offered to google an app the
    // user has installed.
    const results = build({ query: "chrome", indexing: true });

    expect(results.map((r) => r.key)).toEqual(["indexing"]);
    expect(results[0].hint).toBe(true);
  });

  it("keeps the rows it can already answer with while indexing", () => {
    // Only the fallback is held back: a recent file or a tool that matches is a
    // real answer whatever the app scan is doing.
    const results = build({
      query: "notes",
      indexing: true,
      recents: [file("budget notes.md")],
    });

    expect(results.map((r) => r.key)).toEqual(["file:C:\\Docs\\budget notes.md"]);
  });

  it("falls back to the web once the index has genuinely matched nothing", () => {
    expect(build({ query: "zzzqqq", indexing: false }).map((r) => r.key)).toEqual(["web"]);
  });

  it("offers the indexing row in add-mode too, where the web never applies", () => {
    expect(build({ query: "chrome", addMode: true, indexing: true }).map((r) => r.key)).toEqual([
      "indexing",
    ]);
    expect(build({ query: "chrome", addMode: true, indexing: false })).toEqual([]);
  });

  it("shows the containing folder, not a second copy of the name", () => {
    const [row] = build({ query: "gola", recents: [file("gola.m4v", "D:\\vids\\mini\\gola.m4v")] });

    expect(row.detail).toBe("D:\\vids\\mini");
    expect(row.title).toBe("gola.m4v\nD:\\vids\\mini\\gola.m4v");
  });

  it("keeps the drive root readable and leaves a separatorless path alone", () => {
    expect(dirname("C:\\notes.txt")).toBe("C:\\");
    expect(dirname("Microsoft.WindowsCalculator_8wekyb3d8bbwe!App")).toBe(
      "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App",
    );
  });

  it("percent-encodes the whole multi-word query into the fallback URL", () => {
    // The bug this covers: a single-token test query encodes to nothing, so
    // spaces went untested and the launcher refused the `%20` it never saw.
    const openPath = vi.fn();
    const [web] = build({ query: "budget spreadsheet notes", openPath });

    void web.run();

    expect(openPath).toHaveBeenCalledWith(
      "https://www.google.com/search?q=budget%20spreadsheet%20notes",
    );
  });

  it("yields apps only in add-mode, and never the web fallback", () => {
    const results = build({
      query: "cal",
      addMode: true,
      apps: [app("Calculator")],
      recents: [file("calendar.ics")],
      tools: [tool("Calculator Tool")],
    });

    expect(results.map((r) => r.name)).toEqual(["Calculator"]);
    expect(results[0].pinPath).toBe("C:\\Apps\\Calculator.lnk");

    expect(build({ query: "zzzqqq", addMode: true })).toEqual([]);
  });

  it("lets usage break a tie without overturning a clearly better match", () => {
    const usage: Usage = { "app:C:\\Apps\\Slack.lnk": { count: 50, last_used_ms: NOW } };

    const tie = build({
      query: "s",
      apps: [app("Signal"), app("Slack")],
      usage,
    });
    expect(tie[0].name).toBe("Slack");

    // Slack is not even a subsequence match for "sig", so no boost applies.
    const better = build({ query: "sig", apps: [app("Signal"), app("Slack")], usage });
    expect(better.map((r) => r.name)).toEqual(["Signal"]);
  });

  it("caps the pool at one shared limit instead of per-kind ones", () => {
    const results = build({
      query: "a",
      apps: Array.from({ length: 20 }, (_, i) => app(`App ${i}`, `C:\\Apps\\a${i}.lnk`)),
    });

    expect(results).toHaveLength(LIMITS.total);
  });

  it("puts an app above a file when nothing else separates them", () => {
    const rows = buildResults({
      query: "report",
      apps: [{ name: "report", path: "C:\\r.exe", target: "C:\\r.exe", icon: null, kind: "win32" }],
      recents: [{ name: "report", path: "C:\\docs\\report", icon: null, last_used_ms: 1, kind: "file" }],
      tools: [],
      usage: {},
      addMode: false,
      indexing: false,
      now: 1_000,
      launchApp: () => {},
      openPath: () => {},
    });

    expect(rows.map((r) => r.kind)).toEqual(["app", "file"]);
  });

  it("keeps a recent's type icon and marks folders as folders", () => {
    const rows = build({
      query: "x",
      recents: [
        { name: "x.mp4", path: "C:\\x.mp4", icon: "C:\\icons\\mp4.png", last_used_ms: 2, kind: "file" },
        { name: "xdir", path: "C:\\xdir", icon: null, last_used_ms: 1, kind: "folder" },
      ],
    });

    const file = rows.find((r) => r.name === "x.mp4");
    const folder = rows.find((r) => r.name === "xdir");
    expect(file?.icon).toBe("C:\\icons\\mp4.png");
    expect(file?.glyph).toBeUndefined();
    expect(folder?.glyph).toBe("folder");
  });

  it("labels a packaged app rather than repeating its AUMID", () => {
    const aumid = "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App";
    const launchApp = vi.fn();
    const [result] = build({
      query: "calc",
      apps: [{ name: "Calculator", path: aumid, target: aumid, icon: null, kind: "packaged" }],
      launchApp,
    });

    expect(result.detail).toBe("Store app");
    void result.run();
    expect(launchApp).toHaveBeenCalledWith(aumid);
  });
});
