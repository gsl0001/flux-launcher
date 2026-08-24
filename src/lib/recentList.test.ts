import { describe, expect, it } from "vitest";

import { mergeRecents } from "./recentList";
import type { AppEntry, RecentFile } from "./commands";

const app = (name: string, path: string): AppEntry => ({
  name,
  path,
  target: path,
  icon: null,
  kind: "win32",
});

const file = (name: string, at: number, kind: RecentFile["kind"] = "file"): RecentFile => ({
  name,
  path: `C:\\${name}`,
  icon: null,
  last_used_ms: at,
  kind,
});

describe("mergeRecents", () => {
  it("orders every kind together by recency", () => {
    const merged = mergeRecents({
      apps: [app("Claude", "C:\\claude.exe")],
      usage: { "app:C:\\claude.exe": { count: 4, last_used_ms: 200 } },
      recents: [file("notes.txt", 300), file("Downloads", 100, "folder")],
    });

    expect(merged.map((r) => r.name)).toEqual(["notes.txt", "Claude", "Downloads"]);
    expect(merged.map((r) => r.kind)).toEqual(["file", "app", "folder"]);
  });

  it("ignores usage entries with no app in the index", () => {
    const merged = mergeRecents({
      apps: [],
      usage: { "app:C:\\gone.exe": { count: 9, last_used_ms: 500 } },
      recents: [file("notes.txt", 100)],
    });

    expect(merged.map((r) => r.name)).toEqual(["notes.txt"]);
  });

  it("ignores non-app usage keys", () => {
    const merged = mergeRecents({
      apps: [],
      usage: { web: { count: 9, last_used_ms: 500 }, "tool:Settings": { count: 3, last_used_ms: 400 } },
      recents: [],
    });

    expect(merged).toEqual([]);
  });
});
