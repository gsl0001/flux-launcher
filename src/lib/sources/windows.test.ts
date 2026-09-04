import { describe, expect, it, vi } from "vitest";

import {
  appLookup,
  MAX_PROMOTED_WINDOWS,
  TITLE_PROMOTE_MARGIN,
  WINDOW_INHERIT,
  appNameFor,
  badges,
  collapseWindowGroups,
  displayTitle,
  groupKeyFor,
  resolveAppKey,
  switchMessage,
  windowKey,
  windowMruBonus,
  windowRankSignature,
  windowSource,
} from "./windows";
import { buildResults, usageKeyOf, type Result } from "../buildResults";
import { appSource } from "./apps";
import { appKey } from "../frecency";
import { windowFixture } from "../__fixtures__/window";
import type { AppEntry, WindowInfo } from "../commands";
import type { ScoredRow } from "./types";

const CHROME: AppEntry = {
  name: "Google Chrome",
  path: "C:\\Apps\\Chrome.lnk",
  target: "C:\\Program Files\\Google\\Chrome\\chrome.exe",
  icon: null,
  kind: "win32",
};

const chromeWindow = (over: Partial<WindowInfo> = {}) =>
  windowFixture({
    exe: "C:\\Program Files\\Google\\Chrome\\chrome.exe",
    exe_name: "chrome",
    class_name: "Chrome_WidgetWin_1",
    title: "New Tab - Google Chrome",
    ...over,
  });

describe("identity and the app join (SI-5, SI-7)", () => {
  it("keys a window in the win: namespace, on the exe and the handle", () => {
    expect(windowKey(chromeWindow({ hwnd: 0x5041a }))).toBe(
      "win:c:\\program files\\google\\chrome\\chrome.exe#0x5041a",
    );
  });

  it("joins a win32 window to its shortcut and a packaged one to its aumid", () => {
    expect(resolveAppKey(chromeWindow(), appLookup([CHROME]))).toBe(appKey(CHROME.path));

    const store: AppEntry = {
      name: "Settings",
      path: "windows.immersivecontrolpanel_cw5n1h2txyewy!microsoft.windows.immersivecontrolpanel",
      target: "windows.immersivecontrolpanel_cw5n1h2txyewy!microsoft.windows.immersivecontrolpanel",
      icon: null,
      kind: "packaged",
    };
    const uwp = windowFixture({
      exe: "C:\\Windows\\ImmersiveControlPanel\\SystemSettings.exe",
      aumid: store.target.toUpperCase(),
    });
    expect(resolveAppKey(uwp, appLookup([store]))).toBe(appKey(store.path));
  });

  /** SI-22: a window must never depend on the index to appear. */
  it("stands on its own executable when the app is not in the index", () => {
    const portable = windowFixture({ exe: "D:\\tools\\ripgrep-gui.exe", exe_name: "ripgrep-gui" });
    expect(resolveAppKey(portable, appLookup([CHROME]))).toBeNull();
    expect(appNameFor(portable, appLookup([CHROME]))).toBe("ripgrep-gui");
    expect(groupKeyFor(portable, appLookup([CHROME]))).toBe("d:\\tools\\ripgrep-gui.exe");
  });
});

describe("what a row says (SI-8, SI-30, SI-32, SI-34)", () => {
  it("strips a trailing app-name suffix the subtitle already carries", () => {
    expect(displayTitle("Foo - Google Chrome", "Google Chrome")).toBe("Foo");
    expect(displayTitle("Foo — Google Chrome", "Google Chrome")).toBe("Foo");
    // Not a separator: the dash belongs to the filename.
    expect(displayTitle("report-3 - final", "Google Chrome")).toBe("report-3 - final");
    // Nothing would be left, so nothing is stripped.
    expect(displayTitle("Google Chrome", "Google Chrome")).toBe("Google Chrome");
  });

  it("names the monitor only when there is more than one", () => {
    const w = windowFixture({ monitor_id: "\\\\.\\DISPLAY2" });
    expect(badges(w, { monitors: 1 })).toEqual([]);
    expect(badges(w, { monitors: 2 })).toEqual(["Display 2"]);
  });

  it("badges minimized, elevated and another desktop", () => {
    expect(badges(windowFixture({ minimized: true }))).toEqual(["Minimized"]);
    // SI-34: enumerated, ranked and badged, never hidden.
    expect(badges(windowFixture({ restricted: true, exe: "" }))).toEqual(["Elevated"]);
    expect(badges(windowFixture({ cloaked: true, on_current_desktop: false }))).toEqual([
      "Another desktop",
    ]);
  });

  /**
   * SI-32: `off_screen` is Rust's answer, computed against the real screen set
   * (`intersects_any`), not something the frontend re-derives.
   *
   * It used to be inferred here from a zero `monitor` rect — which
   * `MONITOR_DEFAULTTONEAREST` never produces, so the badge could not fire at
   * all. The rect the badge cares about and the rect the frontend has are not
   * the same question, and this is the field that says so.
   */
  it("labels a window the backend says intersects no monitor", () => {
    expect(badges(windowFixture({ off_screen: true }))).toContain("Off-screen");
    expect(badges(windowFixture({ off_screen: false }))).not.toContain("Off-screen");
    // Even a plausible-looking monitor rect does not override the backend.
    expect(
      badges(windowFixture({ off_screen: true, monitor: [0, 0, 1920, 1080] })),
    ).toContain("Off-screen");
  });
});

describe("frecency (SI-7, SI-10)", () => {
  const source = windowSource([chromeWindow({ z_order: 0 })], { apps: [CHROME] });
  const row = source.toResult(chromeWindow({ z_order: 0 }));

  it("inherits the owning app's history at 0.85 and adds the z-order bonus", () => {
    expect(row.meta?.frecency).toEqual({
      key: appKey(CHROME.path),
      scale: WINDOW_INHERIT,
      bonus: 4,
    });
    expect([0, 1, 2, 3, 4, 5].map(windowMruBonus)).toEqual([4, 3, 2, 1, 0, 0]);
  });

  /** SI-7's acceptance, stated as the invariant it is: no `win:` key ever
   *  reaches `record_launch`, because handles recycle within minutes. */
  it("records a launch under the app key, never under the window key", () => {
    const rendered = { key: "win:x#0x1", frecency: row.meta?.frecency } as Result;
    expect(usageKeyOf(rendered)).toBe(appKey(CHROME.path));
    expect(usageKeyOf(rendered)?.startsWith("win:")).toBe(false);
  });

  it("records nothing at all for a window with no app to record under", () => {
    const orphan = windowSource([], { apps: [] }).toResult(
      windowFixture({ exe: "", restricted: true }),
    );
    expect(usageKeyOf({ key: "win:#0x1", frecency: orphan.meta?.frecency } as Result)).toBeNull();
  });
});

/**
 * SI-74: what the ranker actually reads off a window.
 *
 * The window store emits ten times a second while a window is dragged, and the
 * ranker must not be able to tell — see `useRankerWindows`, whose whole job is
 * to compare these strings.
 */
describe("the ranker's signature", () => {
  const desk = [windowFixture({ hwnd: 0x1 }), windowFixture({ hwnd: 0x2, title: "Other" })];

  it("is unchanged by a drag", () => {
    const dragged = desk.map((w) => ({
      ...w,
      rect: [w.rect[0] + 37, w.rect[1] + 4, w.rect[2], w.rect[3]] as [number, number, number, number],
      window_rect: [1, 2, 3, 4] as [number, number, number, number],
      monitor: [0, 0, 3840, 2160] as [number, number, number, number],
      maximized: !w.maximized,
      last_focused_at: w.last_focused_at + 1000,
    }));
    expect(windowRankSignature(dragged)).toBe(windowRankSignature(desk));
  });

  it("changes for everything a row draws or ranks on", () => {
    const differing = [
      { title: "renamed" },
      { z_order: 3 },
      { minimized: true },
      { restricted: true },
      { on_current_desktop: false },
      { monitor_id: "\\\\.\\DISPLAY2" },
      { icon: "data:image/png;base64,x" },
      { hwnd: 0x9 },
    ];
    for (const over of differing) {
      const changed = [{ ...desk[0], ...over }, desk[1]];
      expect(windowRankSignature(changed), JSON.stringify(over)).not.toBe(
        windowRankSignature(desk),
      );
    }
  });

  it("distinguishes a window closing from a window renaming", () => {
    expect(windowRankSignature(desk.slice(0, 1))).not.toBe(windowRankSignature(desk));
    expect(windowRankSignature([])).toBe("");
  });
});

describe("the multi-window collapse (SI-25, SI-26, SI-27)", () => {
  const scored = (
    n: number,
    over: (i: number) => Partial<Result> = () => ({}),
  ): ScoredRow[] =>
    Array.from({ length: n }, (_, i) => ({
      score: 10,
      row: {
        key: `win:chrome#${i}`,
        kind: "window",
        name: `Tab ${i}`,
        detail: "Google Chrome",
        icon: null,
        run: async () => {},
        leadFieldScore: 10,
        window: {
          hwnd: i,
          z: i,
          group: "app:chrome",
          identityKey: "chrome|Chrome_WidgetWin_1",
          minimized: false,
        },
        ...over(i),
      } as Result,
    }));

  it("leaves a single window alone", () => {
    const out = collapseWindowGroups(scored(1));
    expect(out).toHaveLength(1);
    expect(out[0].row.window?.groupSize).toBeUndefined();
  });

  it("collapses three windows to the frontmost, subtitled with the count", () => {
    const out = collapseWindowGroups(scored(3));
    expect(out).toHaveLength(1);
    expect(out[0].row.name).toBe("Tab 0");
    expect(out[0].row.detail).toBe("Google Chrome · 3 windows");
    expect(out[0].row.window?.groupSize).toBe(3);
  });

  it("expands in place, in z-order, once the group is opened", () => {
    const out = collapseWindowGroups(scored(3), new Set(["app:chrome"]));
    expect(out.map((entry) => entry.row.name)).toEqual(["Tab 0", "Tab 1", "Tab 2"]);
    expect(out.every((entry) => entry.row.window?.indented)).toBe(true);
    // An expanded group is a list of windows, not a group with a count on it.
    expect(out.some((entry) => entry.row.window?.groupSize !== undefined)).toBe(false);
  });

  /** SI-26: `gmail` with six Chrome windows gives the Gmail window its own row
   *  and `Google Chrome · 5 windows` below it. */
  it("promotes a title-distinct window alongside the collapsed row", () => {
    const rows = scored(6, (i) =>
      i === 4
        ? { name: "Inbox — Gmail", leadFieldScore: 10 + TITLE_PROMOTE_MARGIN }
        : {},
    );
    const out = collapseWindowGroups(rows);
    expect(out).toHaveLength(2);
    expect(out[0].row.window?.groupSize).toBe(6);
    expect(out[1].row.name).toBe("Inbox — Gmail");
  });

  it("does not promote a window that only ties the collapsed row", () => {
    const out = collapseWindowGroups(
      scored(6, (i) => (i === 4 ? { leadFieldScore: 10 + TITLE_PROMOTE_MARGIN - 1 } : {})),
    );
    expect(out).toHaveLength(1);
  });

  /**
   * SI-26 measures a title against a title.
   *
   * The margin used to be compared against `head.score` — the whole row, with
   * its frecency and its kind prior in it — so whether a sibling could be
   * promoted depended on how well the *group* ranked for reasons that had
   * nothing to do with anyone's title. A group that ranks *poorly* as a row
   * used to promote a sibling whose title had not earned it at all.
   */
  it("measures the margin against the head's title, not against its row score", () => {
    // Every title scores 10; the sibling beats the head by one short of the
    // margin. The group as a whole ranks poorly, which is what the old
    // comparison was reading and what has nothing to do with any title.
    const rows = scored(6, (i) =>
      i === 4 ? { leadFieldScore: 10 + TITLE_PROMOTE_MARGIN - 1 } : {},
    ).map((entry) => ({ ...entry, score: 0 }));
    const out = collapseWindowGroups(rows);
    expect(out).toHaveLength(1);
    expect(out[0].row.window?.groupSize).toBe(6);
  });

  /** SI-27: *"If I write teams, I want to get a single result."* */
  it("promotes at most three windows of one app", () => {
    const out = collapseWindowGroups(
      scored(8, (i) => (i > 0 && i <= 5 ? { leadFieldScore: 100 } : {})),
    );
    expect(out.filter((entry) => entry.row.window?.groupSize === undefined)).toHaveLength(
      MAX_PROMOTED_WINDOWS,
    );
  });

  it("keeps two different apps in two different groups", () => {
    const mixed = [
      ...scored(2),
      ...scored(2).map((entry, i) => ({
        ...entry,
        row: {
          ...entry.row,
          key: `win:code#${i}`,
          name: `Doc ${i}`,
          detail: "Visual Studio Code",
          window: { ...entry.row.window!, group: "app:code" },
        },
      })),
    ];
    const out = collapseWindowGroups(mixed);
    expect(out.map((entry) => entry.row.detail)).toEqual([
      "Google Chrome · 2 windows",
      "Visual Studio Code · 2 windows",
    ]);
  });
});

describe("what Enter does (WS-5, WS-8, SI-28)", () => {
  it("focuses through the verified chain and says nothing when it worked", async () => {
    const switchTo = vi.fn().mockResolvedValue({ outcome: "focused", steps: 4 });
    const source = windowSource([chromeWindow()], { apps: [CHROME], switchTo });
    await source.toResult(chromeWindow({ hwnd: 42 })).primary();
    expect(switchTo).toHaveBeenCalledWith(42, expect.any(String));
  });

  /** WS-8: a switch that did not change the desktop is a failure, and the row's
   *  `primary` rejects so `SearchBar`'s one notify path reports it. */
  it("rejects with the named reason when the switch was refused", async () => {
    const source = windowSource([chromeWindow()], {
      apps: [CHROME],
      switchTo: async () => ({ outcome: "refused", reason: "elevated" }),
    });
    await expect(source.toResult(chromeWindow()).primary()).rejects.toThrow(
      /administrator rights/,
    );
  });

  it("names every outcome and stays silent only on success", () => {
    expect(switchMessage("Notepad", { outcome: "focused", steps: 4 })).toBeNull();
    expect(switchMessage("Notepad", { outcome: "timedOut", steps: 6 })).toMatch(/in time/);
    expect(
      switchMessage("Notepad", { outcome: "refused", reason: "notResponding" }),
    ).toMatch(/not responding/);
    expect(switchMessage("Notepad", { outcome: "refused", reason: "unknown" })).toMatch(
      /taskbar/,
    );
  });

  /** SI-28. `Ctrl+Enter` is the placement menu, which is Horizon 2, so it is
   *  absent rather than offered as something that would do nothing. */
  it("offers Shift+Enter as a new instance of the owning app, and no Ctrl+Enter", async () => {
    const launchApp = vi.fn();
    const source = windowSource([chromeWindow()], { apps: [CHROME], launchApp });
    const row = source.toResult(chromeWindow());
    expect(row.alternates?.ctrl).toBeUndefined();
    await row.alternates?.shift?.run();
    expect(launchApp).toHaveBeenCalledWith(CHROME.path);
  });

  /** SI-28's middle case: the app is not in the index, so the window's own
   *  executable is re-run with no arguments. */
  it("re-runs the executable when the owning app is not in the index", async () => {
    const runProgram = vi.fn();
    const portable = windowFixture({
      exe: "D:\\tools\\ripgrep-gui.exe",
      exe_name: "ripgrep-gui",
    });
    const source = windowSource([portable], { apps: [CHROME], runProgram });
    const row = source.toResult(portable);

    expect(row.alternates?.shift?.label).toBe("Run ripgrep-gui");
    await row.alternates?.shift?.run();
    expect(runProgram).toHaveBeenCalledWith("D:\\tools\\ripgrep-gui.exe");
  });

  it("omits the modifier entirely when there is nothing to launch", () => {
    const runProgram = vi.fn();
    // An elevated process: no index entry and no readable exe either, so the
    // action is absent rather than offered as something that fails.
    const source = windowSource([], { apps: [], runProgram });
    const row = source.toResult(windowFixture({ exe: "", restricted: true }));
    expect(row.alternates?.shift).toBeUndefined();
    expect(runProgram).not.toHaveBeenCalled();
  });

  /** SI-5's join, folded into one map: the same answers, one pass. */
  it("resolves every window against one lookup rather than four scans", () => {
    const lookup = appLookup([CHROME]);
    expect(lookup.byTarget.size).toBe(1);
    expect(resolveAppKey(chromeWindow(), lookup)).toBe(appKey(CHROME.path));
    // Case folding, both sides: Windows paths are case-insensitive.
    expect(
      resolveAppKey(chromeWindow({ exe: CHROME.target.toUpperCase() }), lookup),
    ).toBe(appKey(CHROME.path));
  });
});

describe("switch, don't launch (SI-20, SI-21, SI-23, SI-24)", () => {
  const pool = (query: string, windows: WindowInfo[], apps = [CHROME]) =>
    buildResults({
      query,
      sources: [appSource(apps, () => {}), windowSource(windows, { apps })],
      usage: {},
      now: Date.now(),
      openPath: () => {},
    });

  it("returns one Chrome row, of kind window, when Chrome is open", async () => {
    const rows = await pool("chrome", [chromeWindow()]);
    // "Chrome-related" by identity rather than by name: the window row is
    // titled `New Tab`, because SI-8 strips the app-name suffix the subtitle
    // already carries.
    const chrome = rows.filter(
      (row) => row.key === appKey(CHROME.path) || row.frecency?.key === appKey(CHROME.path),
    );
    expect(chrome).toHaveLength(1);
    expect(chrome[0].kind).toBe("window");
    expect(chrome[0].detail).toBe("Google Chrome");
  });

  /** SI-21: suppression is per-app, never global. */
  it("leaves an app with no open window at its ordinary rank", async () => {
    const firefox: AppEntry = {
      name: "Firefox",
      path: "C:\\Apps\\Firefox.lnk",
      target: "C:\\Program Files\\Mozilla Firefox\\firefox.exe",
      icon: null,
      kind: "win32",
    };
    const rows = await pool("firefox", [chromeWindow()], [CHROME, firefox]);
    expect(rows[0]?.name).toBe("Firefox");
    expect(rows[0]?.kind).toBe("app");
  });

  /** SI-24: the base name only. */
  it("never matches a window on a directory in its exe path", async () => {
    const slack = windowFixture({
      exe: "C:\\Users\\x\\AppData\\Local\\Programs\\Slack\\slack.exe",
      exe_name: "slack",
      title: "Slack",
    });
    const rows = await pool("appdata", [slack], []);
    expect(rows.filter((row) => row.kind === "window")).toHaveLength(0);
  });
});
