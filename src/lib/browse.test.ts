import { describe, expect, it } from "vitest";

import { filterRecents, groupApps } from "./browse";
import type { AppEntry, RecentFile } from "./commands";

const app = (name: string): AppEntry => ({
  name,
  path: `C:\\${name}.lnk`,
  target: `C:\\${name}.lnk`,
  icon: null,
  kind: "win32",
});

const file = (name: string, kind: RecentFile["kind"] = "file"): RecentFile => ({
  name,
  path: `C:\\${name}`,
  icon: null,
  last_used_ms: 1,
  kind,
});

describe("groupApps", () => {
  it("groups alphabetically with digits and symbols under #", () => {
    const groups = groupApps([app("Zed"), app("7-Zip"), app("Claude"), app("Chrome")], "");

    expect(groups.map((g) => g.letter)).toEqual(["#", "C", "Z"]);
    expect(groups[1].apps.map((a) => a.name)).toEqual(["Chrome", "Claude"]);
  });

  it("collapses to one ranked group while filtering", () => {
    const groups = groupApps([app("Zed"), app("Claude"), app("Chrome")], "cla");

    expect(groups).toHaveLength(1);
    expect(groups[0].apps[0].name).toBe("Claude");
  });

  it("is empty when nothing matches, not a # group of everything", () => {
    expect(groupApps([app("Zed")], "xyz")).toEqual([]);
  });
});

describe("filterRecents", () => {
  const recents = [
    file("report.pdf"),
    file("clip.mp4"),
    file("Downloads", "folder"),
    file("README"),
  ];

  it("splits by chip", () => {
    expect(filterRecents(recents, "all")).toHaveLength(4);
    expect(filterRecents(recents, "folders").map((r) => r.name)).toEqual(["Downloads"]);
    expect(filterRecents(recents, "media").map((r) => r.name)).toEqual(["clip.mp4"]);
    // The extensionless file is a document, not homeless.
    expect(filterRecents(recents, "documents").map((r) => r.name)).toEqual([
      "report.pdf",
      "README",
    ]);
  });
});
