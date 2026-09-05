// KB-8's matrix, cell by cell, at the level the verbs are declared: a source
// says what `Shift+Enter` and `Ctrl+Enter` do on its rows, and `SearchBar`'s
// `activate` binds the modifier to whatever it finds. The keys themselves are
// asserted in `SearchBar.actions.test.tsx`; this is the other half — that the
// cells the table fills are filled, and the cells it leaves as "—" are empty.

import { describe, expect, it, vi } from "vitest";

import { appSource } from "./apps";
import { recentSource } from "./recents";
import {
  launchAsAdministrator,
  openInstallFolder,
  openTerminalAt,
  openWith,
  revealInExplorer,
  searchPrivately,
  setNoticeSink,
} from "./shell";
import { snippetSource } from "./snippets";
import { webSearch, webSearchUrl } from "../buildResults";
import {
  editSnippetInSettings,
  peekSettingsSnippet,
  setSettingsOpener,
  takeSettingsSnippet,
} from "../openView";
import type { AppEntry, RecentFile, Snippet } from "../commands";

const shell = () => {
  const run = vi.fn<(path: string, args: string[]) => void>();
  const terminalAt = vi.fn<(dir: string) => void>();
  const openWithSpy = vi.fn<(path: string) => void>();
  const reveal = vi.fn<(path: string) => void>();
  const elevate = vi.fn<(path: string, args: string[]) => void>();
  return {
    verbs: { run, terminalAt, openWith: openWithSpy, reveal, elevate },
    run,
    terminalAt,
    openWith: openWithSpy,
    reveal,
    elevate,
  };
};

const app = (over: Partial<AppEntry> = {}): AppEntry => ({
  name: "Google Chrome",
  path: "C:\\Start Menu\\Chrome.lnk",
  target: "C:\\Program Files\\Google\\Chrome\\chrome.exe",
  icon: null,
  kind: "win32",
  ...over,
});

const file = (over: Partial<RecentFile> = {}): RecentFile => ({
  name: "report.pdf",
  path: "C:\\Users\\me\\Docs\\report.pdf",
  icon: null,
  kind: "file",
  last_used_ms: 0,
  ...over,
});

describe("KB-8: an app row", () => {
  /**
   * The table's *not running* row. SI-20 suppresses an app whose window is
   * within six points of it, and the window row carries SI-28's "launch a new
   * instance", so an app row that survives to be pressed is the one with
   * nothing to switch to.
   */
  it("runs it as administrator on Shift+Enter", async () => {
    const { verbs, elevate } = shell();
    const row = appSource([app()], vi.fn(), verbs).toResult(app());
    expect(row.alternates?.shift?.label).toBe("Run Google Chrome as administrator");
    await row.alternates?.shift?.run();
    // The target, not the `.lnk`: `runas` on a shortcut is resolved into an
    // ordinary launch often enough that the key would silently do the
    // unprivileged thing.
    expect(elevate).toHaveBeenCalledWith(
      "C:\\Program Files\\Google\\Chrome\\chrome.exe",
      [],
    );
  });

  it("does not launch the app unelevated as well", async () => {
    const { verbs, run } = shell();
    const launch = vi.fn();
    const row = appSource([app()], launch, verbs).toResult(app());
    await row.alternates?.shift?.run();
    expect(launch).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("opens the install folder on Ctrl+Enter — the target's folder, not the shortcut's", async () => {
    const { verbs, run } = shell();
    const row = appSource([app()], vi.fn(), verbs).toResult(app());
    await row.alternates?.ctrl?.run();
    expect(run).toHaveBeenCalledWith("explorer.exe", ["C:\\Program Files\\Google\\Chrome"]);
  });

  it("offers no folder for a packaged app, whose target is an AUMID", () => {
    const packaged = app({ kind: "packaged", target: "Microsoft.Todos_8wek!App" });
    const row = appSource([packaged], vi.fn()).toResult(packaged);
    expect(row.alternates?.ctrl).toBeUndefined();
    expect(row.alternates?.shift).toBeDefined();
  });

  it("keeps SI-28's verb on a packaged app, which has no elevated mode", async () => {
    const packaged = app({ kind: "packaged", target: "Microsoft.Todos_8wek!App" });
    const { verbs, elevate } = shell();
    const launch = vi.fn();
    const row = appSource([packaged], launch, verbs).toResult(packaged);
    expect(row.alternates?.shift?.label).toBe("Launch a new Google Chrome window");
    await row.alternates?.shift?.run();
    expect(launch).toHaveBeenCalledWith("C:\\Start Menu\\Chrome.lnk");
    // `runas` on an AUMID is not something the shell can do at all.
    expect(elevate).not.toHaveBeenCalled();
  });
});

describe("KB-8 / SI-12: a file row", () => {
  it("opens the chooser on Shift+Enter", async () => {
    const { verbs, run, openWith: chooser } = shell();
    const row = recentSource([file()], vi.fn(), verbs).toResult(file());
    expect(row.alternates?.shift?.label).toBe("Open with…");
    await row.alternates?.shift?.run();
    // The path is a value the command carries, not a fragment of a `rundll32`
    // command line that `rundll32` would split again.
    expect(chooser).toHaveBeenCalledWith("C:\\Users\\me\\Docs\\report.pdf");
    expect(run).not.toHaveBeenCalled();
  });

  it("reveals it in Explorer on Ctrl+Enter, with the file selected", async () => {
    const { verbs, run, reveal } = shell();
    const row = recentSource([file()], vi.fn(), verbs).toResult(file());
    await row.alternates?.ctrl?.run();
    expect(reveal).toHaveBeenCalledWith("C:\\Users\\me\\Docs\\report.pdf");
    expect(run).not.toHaveBeenCalled();
  });
});

describe("KB-8: a folder row is its own line in the table", () => {
  const folder = file({ name: "Docs", path: "C:\\Users\\me\\Docs", kind: "folder" });

  it("opens a terminal there on Shift+Enter", async () => {
    const { verbs, run, terminalAt } = shell();
    const row = recentSource([folder], vi.fn(), verbs).toResult(folder);
    await row.alternates?.shift?.run();
    expect(terminalAt).toHaveBeenCalledWith("C:\\Users\\me\\Docs");
    expect(run).not.toHaveBeenCalled();
  });

  // The three shapes `cmd /c start cmd /d /k "cd /d <path>"` broke on: a space
  // split the command line, `&` ran the rest of it, and `cd` cannot enter a UNC
  // root at all. Nothing builds a command line now, so each arrives whole —
  // `shellverbs.rs` asserts the same three at the other end of the bridge.
  it.each([
    ["a space", "C:\\Program Files\\a b"],
    ["a cmd metacharacter", "C:\\dir&name"],
    ["a UNC root", "\\\\server\\share\\f"],
  ])("carries a folder path with %s through untouched", async (_shape, path) => {
    const { verbs, terminalAt } = shell();
    const item = file({ name: "f", path, kind: "folder" });
    const row = recentSource([item], vi.fn(), verbs).toResult(item);
    await row.alternates?.shift?.run();
    expect(terminalAt).toHaveBeenCalledWith(path);
  });

  it("copies the path on Ctrl+Enter", async () => {
    const written: string[] = [];
    Object.assign(navigator, {
      clipboard: { writeText: async (text: string) => void written.push(text) },
    });
    const row = recentSource([folder], vi.fn()).toResult(folder);
    await row.alternates?.ctrl?.run();
    expect(written).toEqual(["C:\\Users\\me\\Docs"]);
  });
});

describe("the shell verbs", () => {
  it("each reach their own half of the bridge, and only the folder verb runs a program", async () => {
    const { verbs, run, reveal, openWith: chooser, terminalAt, elevate } = shell();
    await revealInExplorer(verbs, "C:\\a.txt");
    await openWith(verbs, "C:\\a.txt");
    await openTerminalAt(verbs, "C:\\dir");
    await openInstallFolder(verbs, "C:\\dir\\app.exe");
    await launchAsAdministrator(verbs, "C:\\dir\\app.exe");
    expect(elevate).toHaveBeenCalledWith("C:\\dir\\app.exe", []);
    expect(reveal).toHaveBeenCalledWith("C:\\a.txt");
    expect(chooser).toHaveBeenCalledWith("C:\\a.txt");
    expect(terminalAt).toHaveBeenCalledWith("C:\\dir");
    // The one verb left whose argument is a path Explorer takes as a path.
    expect(run.mock.calls).toEqual([["explorer.exe", ["C:\\dir"]]]);
  });

  it("closes no window, on any row — 03's non-goal 6", () => {
    const rows = [
      appSource([app()], vi.fn()).toResult(app()),
      recentSource([file()], vi.fn()).toResult(file()),
    ];
    const labels = rows.flatMap((row) => [
      row.alternates?.shift?.label ?? "",
      row.alternates?.ctrl?.label ?? "",
    ]);
    expect(labels.some((label) => /close|quit|kill|end task/i.test(label))).toBe(false);
  });
});

describe("KB-8: the web-search fallback row", () => {
  const url = webSearchUrl("gizmo &co");

  it("spawns the browser with its private switch and the URL as argv", async () => {
    const run = vi.fn<(path: string, args: string[]) => void>();
    const open = vi.fn<(url: string) => void>();
    const got = await searchPrivately(url, open, {
      browser: async () => ({
        progid: "ChromeHTML",
        program: "C:\\Program Files\\Google\\Chrome\\chrome.exe",
        flag: "--incognito",
      }),
      run,
    });
    expect(got).toBe("private");
    // Two argv entries, not a command line: the query carries an `&`, and a
    // command line would end the search at it.
    expect(run).toHaveBeenCalledWith("C:\\Program Files\\Google\\Chrome\\chrome.exe", [
      "--incognito",
      url,
    ]);
    expect(open).not.toHaveBeenCalled();
  });

  it("opens an ordinary window for a browser it has no switch for, and says so", async () => {
    const notices: string[] = [];
    const previous = setNoticeSink((text) => void notices.push(text));
    const run = vi.fn<(path: string, args: string[]) => void>();
    const open = vi.fn<(url: string) => void>();
    const got = await searchPrivately(url, open, {
      browser: async () => ({ progid: "SeaMonkeyURL", program: "C:\\sm.exe", flag: null }),
      run,
    });
    setNoticeSink(previous);
    expect(got).toBe("ordinary");
    expect(run).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith(url);
    // A private window that is quietly not private is the one outcome here
    // worth interrupting for, so the fallback is announced rather than silent.
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("SeaMonkeyURL");
    expect(notices[0]).toContain("ordinary window");
  });

  it("still performs the search when the browser cannot be read at all", async () => {
    const notices: string[] = [];
    const previous = setNoticeSink((text) => void notices.push(text));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const open = vi.fn<(url: string) => void>();
    const got = await searchPrivately(url, open, {
      browser: async () => {
        throw new Error("no UserChoice");
      },
      run: vi.fn(),
    });
    setNoticeSink(previous);
    vi.mocked(console.error).mockRestore();
    expect(got).toBe("ordinary");
    expect(open).toHaveBeenCalledWith(url);
    expect(notices[0]).toContain("could not tell which browser");
  });

  it("is the row's Shift+Enter, beside the copy on Ctrl+Enter", () => {
    const row = webSearch("gizmo", vi.fn());
    expect(row.alternates?.shift?.label).toBe("Search in a private window");
    expect(row.alternates?.ctrl?.label).toBe("Copy the search link");
  });
});

describe("KB-8 / SI-17: a snippet row", () => {
  const snippet = (over: Partial<Snippet> = {}): Snippet => ({
    id: "sn-1",
    trigger: ";sig",
    name: "Signature",
    body: "Kind regards",
    case_sensitive: false,
    word_boundary: true,
    enabled: true,
    created_ms: 0,
    last_used_ms: 0,
    use_count: 0,
    ...over,
  });

  it("opens it in Settings on Shift+Enter", async () => {
    const editInSettings = vi.fn();
    const row = snippetSource([snippet()], { editInSettings }).toResult(snippet());
    expect(row.alternates?.shift?.label).toBe("Edit in Settings");
    await row.alternates?.shift?.run();
    expect(editInSettings).toHaveBeenCalledWith("sn-1");
  });

  it("keeps the overlay up, because Settings is a view of the same window", () => {
    const row = snippetSource([snippet()], { editInSettings: vi.fn() }).toResult(snippet());
    expect(row.meta?.keepOpen).toBe(true);
  });

  it("stages the id before the view swaps, so Settings opens on the right page", () => {
    const opened: string[] = [];
    const previous = setSettingsOpener(() => {
      // The page decides which section to draw as it mounts, so the id has to
      // be readable by the time the opener runs — not one render later.
      opened.push(peekSettingsSnippet() ?? "");
    });
    editSnippetInSettings("sn-7");
    setSettingsOpener(previous);
    expect(opened).toEqual(["sn-7"]);
    // Taken once: a second visit to Settings must not re-select a row the user
    // has since navigated away from.
    expect(takeSettingsSnippet()).toBe("sn-7");
    expect(takeSettingsSnippet()).toBeNull();
  });

  it("refuses rather than silently doing nothing when no opener is installed", () => {
    const previous = setSettingsOpener(null);
    expect(() => editSnippetInSettings("sn-1")).toThrow(/Settings/);
    setSettingsOpener(previous);
  });
});
