import { describe, expect, it, vi } from "vitest";

import { buildResults, LIMITS, type Result } from "./buildResults";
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
  last_used_ms: NOW,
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
