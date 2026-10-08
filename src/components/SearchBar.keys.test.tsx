// @vitest-environment jsdom
//
// The keyboard model: KB-5's `Ctrl+,`, KB-6's `Ctrl+C`, KB-12's promise that
// the in-app help and the bindings cannot disagree, AX-3's debounced count and
// KB-15's per-outcome announcements.
//
// The help fixture is imported here rather than described again, which is the
// requirement: a key added to one side and not the other fails this file.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import SearchBar, { CLIP_MODE_CHORDS, COUNT_MS, SEARCH_BAR_CHORDS } from "./SearchBar";
import { MotionProvider } from "../lib/MotionProvider";
import KEYS from "../lib/keys.json";
import { resetCopySink } from "../lib/sources/shell";
import type { AppEntry, RecentFile, WindowInfo } from "../lib/commands";
import { windowFixture } from "../lib/__fixtures__/window";

const calls = vi.hoisted(() => ({
  list: [] as Array<{ cmd: string; args: Record<string, unknown> }>,
  /** Whether the store is on. Off by default, because a status that arrives
   *  while a count is being announced re-runs KB-14's effect and clears it. */
  clipboard: false,
}));

/** One clipboard item, so CL-17's keys have a row to act on. */
const CLIP = {
  id: "clip-1",
  created_ms: 0,
  last_used_ms: 0,
  use_count: 0,
  pinned: false,
  source_exe: "notepad",
  source_title: "notes.txt - Notepad",
  kinds: ["text"],
  preview: "a copied line",
  files: null,
  thumb: null,
  width: null,
  height: null,
  bytes: 13,
  truncated: false,
  truncated_by_cap: false,
  truncated_by_deadline: false,
  unavailable: false,
};

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    calls.list.push({ cmd, args });
    if (cmd === "list_windows") return [];
    if (cmd === "clipboard_list") return calls.clipboard ? [CLIP] : [];
    if (cmd === "clipboard_status") return calls.clipboard ? { enabled: true, items: 1 } : null;
    // WS-5's chain, as its happy answer: the row's own verb reads this, and a
    // `null` here would look to it like a switch that came back with nothing.
    if (cmd === "switch_to_window") return { outcome: "focused", steps: 1 };
    return null;
  },
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: async () => () => {},
}));

vi.mock("../lib/hide", () => ({
  default: () => {},
  hideAndSettle: async () => {},
  HIDE_SETTLED_EVENT: "flux:hide-settled",
}));
const notified = vi.hoisted(() => vi.fn<(message: string) => void>());
vi.mock("../lib/notify", () => ({ useNotify: () => notified }));
vi.mock("../lib/RefreshProvider", () => ({ useRefresh: () => 0, useVisibility: () => true }));

const apps: AppEntry[] = [
  {
    name: "Google Chrome",
    path: "C:\\chrome.lnk",
    target: "C:\\Program Files\\Chrome\\chrome.exe",
    icon: null,
    kind: "win32",
  },
];
const recents: RecentFile[] = [
  {
    name: "report.pdf",
    path: "C:\\Users\\me\\Docs\\report.pdf",
    icon: null,
    kind: "file",
    last_used_ms: 0,
  },
  // A folder, because KB-8 gives it a different `Ctrl+Enter`: copy the path.
  {
    name: "Ledger",
    path: "C:\\Users\\me\\Ledger",
    icon: null,
    kind: "folder",
    last_used_ms: 0,
  },
];

const written: string[] = [];

function show(query: string, over: Partial<Parameters<typeof SearchBar>[0]> = {}) {
  return render(
    <MotionProvider name="instant">
      <SearchBar
        apps={apps}
        commands={[]}
        recents={recents}
        usage={{}}
        indexing={false}
        query={query}
        onQueryChange={() => {}}
        addMode={false}
        onPin={() => {}}
        onOpenSettings={() => {}}
        inputRef={createRef<HTMLInputElement>()}
        {...over}
      />
    </MotionProvider>,
  );
}

const input = () => screen.getByRole("combobox");
const announced = () => screen.getByRole("status").textContent ?? "";
const rowNames = () => screen.queryAllByRole("option").map((row) => row.textContent ?? "");

beforeEach(() => {
  calls.list.length = 0;
  calls.clipboard = false;
  written.length = 0;
  notified.mockClear();
  // The copy sink is a module global that `SearchBar` installs on mount and
  // puts back on unmount, so a render that never unmounts cleanly leaves the
  // last test's sink in place and `written` fills up from somewhere else.
  resetCopySink();
  Object.assign(navigator, {
    clipboard: {
      writeText: async (text: string) => {
        written.push(text);
      },
    },
  });
});

afterEach(cleanup);

describe("KB-12: the help page and the bindings are one list", () => {
  /** Every chord the fixture attributes to a module, by owner. */
  const owned = (owner: string) =>
    new Set(
      KEYS.sections.flatMap((section) =>
        section.keys.filter((key) => key.owner === owner).map((key) => key.chord),
      ),
    );

  it("registers exactly the search-field chords the help page shows", () => {
    expect([...owned("search-bar")].sort()).toEqual([...SEARCH_BAR_CHORDS].sort());
  });

  it("registers exactly the clipboard-mode chords the help page shows", () => {
    expect([...owned("clipboard-mode")].sort()).toEqual([...CLIP_MODE_CHORDS].sort());
  });

  it("gives every documented key an owner and a sentence", () => {
    const owners = new Set([
      "search-bar",
      "clipboard-mode",
      "global",
      "pins",
      "native",
      "widget",
      "sidebar",
    ]);
    for (const section of KEYS.sections) {
      for (const key of section.keys) {
        expect(owners.has(key.owner), `${key.chord} has owner ${key.owner}`).toBe(true);
        expect(key.effect.length).toBeGreaterThan(3);
        expect(key.label.length).toBeGreaterThan(0);
      }
    }
  });

  /**
   * The chord as the event that reaches the field. A single-letter key is
   * lower-cased because that is what a keyboard sends; `Space` is a space.
   */
  const eventFor = (chord: string) => {
    const parts = chord.split("+");
    const key = parts[parts.length - 1];
    return {
      key: key === "Space" ? " " : key.length === 1 ? key.toLowerCase() : key,
      ctrlKey: parts.includes("Ctrl"),
      shiftKey: parts.includes("Shift"),
    };
  };

  /** Two windows of one app, which is what SI-25 collapses into a group row —
   *  the state `→` opens and `←` closes. */
  const grouped: WindowInfo[] = [
    windowFixture({ hwnd: 31, title: "one.txt - Notepad", z_order: 0 }),
    windowFixture({ hwnd: 32, title: "two.txt - Notepad", z_order: 1 }),
  ];

  /**
   * The state that chord is documented to work in, since most of them are
   * conditional: `Home` needs the caret at the start, `Ctrl+↑` needs an open
   * preview, `→` needs something to expand.
   */
  async function stage(chord: string) {
    const scrolled = vi.fn();
    const changed = vi.fn();
    const settings = vi.fn();
    const arrows = chord === "ArrowRight" || chord === "ArrowLeft";
    const preview = chord.startsWith("Ctrl+") && /Arrow|Home|End/.test(chord);
    // KB-9 binds Space only where a space cannot be part of the query, and a
    // query that is exactly the highlighted row's name is one of the three.
    const query = chord === "Space" ? "report.pdf" : arrows ? "notepad" : "report";
    show(query, {
      onQueryChange: changed,
      onOpenSettings: settings,
      onPreviewScroll: scrolled,
      onPreviewChange: vi.fn(),
      previewOpen: preview,
      windows: arrows ? grouped : undefined,
    });
    await waitFor(() => expect(rowNames().length).toBeGreaterThan(0));
    // AX-3's count lands 250 ms after the last source, so a run that has seen
    // it has a list that has stopped moving. The sweep samples nothing until
    // then, because a press measured against a surface still filling in is a
    // press measured against the sources' timing.
    await waitFor(() => expect(announced()).toMatch(/^\d+ results?$/), { timeout: 4000 });
    const field = input() as HTMLInputElement;
    // Something highlighted, for the chords whose verb is about a row.
    fireEvent.keyDown(field, { key: "ArrowDown" });
    await waitFor(() => expect(field.getAttribute("aria-activedescendant")).toBeTruthy());
    const caret = chord === "Home" ? 0 : query.length;
    field.setSelectionRange(caret, caret);
    return { field, spies: { scrolled, changed, settings } };
  }

  /** What one press did, sampled after it. */
  interface Press {
    /** The dispatched event was cancelled, which is what handling a key in
     *  this field means: the character never reaches the query. */
    prevented: boolean;
    scrolled: number;
    changed: number;
    settings: number;
    written: number;
  }

  /**
   * What each chord is expected to have done, one press at a time.
   *
   * The oracle used to be the whole document plus a few counters, stringified
   * before and after. That is not an oracle: a source landing late or a
   * re-render moved it on its own, so a press that did nothing looked like a
   * press that did something and the negative control below failed two runs in
   * five. Every entry here is a fact about the press itself.
   *
   * `prevented` is the default because that is what the handler does with a
   * chord it answers. `Escape` is the exception — it clears the query and lets
   * the default through — so it is pinned to the effect it actually has.
   */
  type Oracle = (press: Press) => boolean;
  const prevented: Oracle = (press) => press.prevented;
  const EFFECT: Record<string, Oracle> = {
    "Ctrl+,": (press) => press.prevented && press.settings === 1,
    "Ctrl+C": (press) => press.prevented && press.written === 1,
    "Ctrl+ArrowUp": (press) => press.prevented && press.scrolled === 1,
    "Ctrl+ArrowDown": (press) => press.prevented && press.scrolled === 1,
    "Ctrl+Home": (press) => press.prevented && press.scrolled === 1,
    "Ctrl+End": (press) => press.prevented && press.scrolled === 1,
    Escape: (press) => press.changed === 1,
  };
  const oracleFor = (chord: string): Oracle => EFFECT[chord] ?? prevented;

  type Spies = Awaited<ReturnType<typeof stage>>["spies"];

  /** Dispatch the chord and return a sampler, so `waitFor` can re-read the
   *  counters for the handlers that finish on a microtask. */
  function press(field: HTMLInputElement, event: ReturnType<typeof eventFor>, spies: Spies) {
    const before = { written: written.length };
    const cancelled = fireEvent.keyDown(field, event) === false;
    return (): Press => ({
      prevented: cancelled,
      scrolled: spies.scrolled.mock.calls.length,
      changed: spies.changed.mock.calls.length,
      settings: spies.settings.mock.calls.length,
      written: written.length - before.written,
    });
  }

  // A documented chord that nothing binds — a key removed from the handler and
  // left in `keys.json`, or a `SEARCH_BAR_CHORDS` entry that was only ever a
  // list — passes the two set comparisons above and fails here. The lists say
  // the same thing; this says the thing is true.
  it.each([...SEARCH_BAR_CHORDS])("binds %s in the search field", async (chord) => {
    const { field, spies } = await stage(chord);
    const sample = press(field, eventFor(chord), spies);
    await waitFor(() => expect(oracleFor(chord)(sample()), `${chord} did nothing`).toBe(true));
  });

  // The control for the two sweeps above. Without it an oracle that answered
  // "yes" to everything — a `prevented` read off the wrong object, a counter
  // that something else bumps — would pass every chord whether it was bound or
  // not, and the sweeps would assert nothing.
  it("reports a key nothing binds", async () => {
    const { field, spies } = await stage("F7");
    const sample = press(field, { key: "F7", ctrlKey: false, shiftKey: false }, spies);
    await act(async () => {});
    const after = sample();
    expect(prevented(after)).toBe(false);
    expect([after.scrolled, after.changed, after.settings, after.written]).toEqual([0, 0, 0, 0]);
  });

  it.each([...CLIP_MODE_CHORDS])("binds %s in clipboard history", async (chord) => {
    const spies: Spies = { scrolled: vi.fn(), changed: vi.fn(), settings: vi.fn() };
    calls.clipboard = true;
    show("//", { onQueryChange: spies.changed });
    await waitFor(() => expect(rowNames().length).toBeGreaterThan(0));
    // KB-14's own announcement is this mode's settled marker: the count above
    // is not announced in clipboard mode.
    await waitFor(() => expect(announced()).toMatch(/^Clipboard history\./), { timeout: 4000 });
    const field = input() as HTMLInputElement;
    fireEvent.keyDown(field, { key: "ArrowDown" });
    await waitFor(() => expect(field.getAttribute("aria-activedescendant")).toBeTruthy());
    const sample = press(field, eventFor(chord), spies);
    // Every one of CL-17's keys means something else outside the mode, so all
    // five are answered here rather than let through to the field.
    await waitFor(() => expect(sample().prevented, `${chord} did nothing`).toBe(true));
  });

  it("documents all nine Esc layers and every KB-8 row", () => {
    expect(KEYS.escape.layers).toHaveLength(9);
    expect(KEYS.enter.rows.map((row) => row.kind)).toContain("Folder");
  });
});

describe("KB-5: Ctrl+, opens Settings in place", () => {
  it("calls the view swap and types no comma", () => {
    const onOpenSettings = vi.fn();
    const onQueryChange = vi.fn();
    show("", { onOpenSettings, onQueryChange });
    const event = fireEvent.keyDown(input(), { key: ",", ctrlKey: true });
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    // `preventDefault` is what stops the comma reaching the field, and a
    // returned `false` from fireEvent is how jsdom reports it.
    expect(event).toBe(false);
    expect(onQueryChange).not.toHaveBeenCalled();
  });

  it("leaves a plain comma alone", () => {
    const onOpenSettings = vi.fn();
    show("chr", { onOpenSettings });
    fireEvent.keyDown(input(), { key: "," });
    expect(onOpenSettings).not.toHaveBeenCalled();
  });
});

describe("KB-6 / KB-15: Ctrl+C copies the row's canonical text", () => {
  it("copies a file's path, and says so once", async () => {
    show("report");
    await waitFor(() => expect(rowNames().length).toBeGreaterThan(0));
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    fireEvent.keyDown(input(), { key: "c", ctrlKey: true });
    await waitFor(() => expect(written).toEqual(["C:\\Users\\me\\Docs\\report.pdf"]));
    await waitFor(() => expect(announced()).toBe("Copied."));
  });

  it("copies the path Flux launches for an app row", async () => {
    show("chrome");
    await waitFor(() => expect(rowNames().length).toBeGreaterThan(0));
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    fireEvent.keyDown(input(), { key: "c", ctrlKey: true });
    await waitFor(() => expect(written).toEqual(["C:\\chrome.lnk"]));
  });

  it("says the same word for the copy alternates KB-8 puts on Ctrl+Enter", async () => {
    // A folder's `Ctrl+Enter` is "copy the path". It wrote to the clipboard and
    // announced nothing, so the same outcome was spoken or silent depending on
    // which key the user reached it by.
    show("Ledger");
    await waitFor(() => expect(rowNames().length).toBeGreaterThan(0));
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    fireEvent.keyDown(input(), { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(written).toEqual(["C:\\Users\\me\\Ledger"]));
    await waitFor(() => expect(announced()).toBe("Copied."));
  });

  it("stands aside for the field's own copy when text is selected", async () => {
    show("report");
    await waitFor(() => expect(rowNames().length).toBeGreaterThan(0));
    const field = input() as HTMLInputElement;
    field.setSelectionRange(0, 3);
    fireEvent.keyDown(field, { key: "c", ctrlKey: true });
    expect(written).toEqual([]);
  });

  it("reports a clipboard that refuses, through the strip rather than politely", async () => {
    Object.assign(navigator, {
      clipboard: {
        writeText: async () => {
          throw new Error("denied");
        },
      },
    });
    show("report");
    await waitFor(() => expect(rowNames().length).toBeGreaterThan(0));
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    fireEvent.keyDown(input(), { key: "c", ctrlKey: true });
    await waitFor(() => expect(notified).toHaveBeenCalledWith("That could not be copied."));
    expect(announced()).not.toBe("Copied.");
  });
});

describe("AX-3: the result count is announced, debounced at 250 ms", () => {
  it("says nothing until typing stops, then says the settled count", async () => {
    vi.useFakeTimers();
    try {
      const view = show("chrome");
      // Everything the epoch does — sources, the settle, the debounce — runs on
      // timers, so the frame is advanced rather than waited on.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(COUNT_MS - 1);
      });
      const early = view.container.querySelector('[role="status"]')?.textContent ?? "";
      expect(early).toBe("");
      // Past the debounce and past the settle: the sources answer on their own
      // timers, and each answer restarts the debounce (SI-73), so what is
      // announced is the settled count rather than the first partial one.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      const late = view.container.querySelector('[role="status"]')?.textContent ?? "";
      expect(late).toMatch(/^\d+ results?$/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says nothing at all for an empty query", async () => {
    show("");
    await new Promise((resolve) => setTimeout(resolve, COUNT_MS + 20));
    expect(announced()).toBe("");
  });
});

describe("WS-50: a switch says where it landed", () => {
  const desk: WindowInfo[] = [
    windowFixture({ hwnd: 11, title: "notes.txt - Notepad", exe_name: "notepad" }),
    windowFixture({
      hwnd: 12,
      title: "budget.xlsx - Excel",
      exe_name: "excel",
      minimized: true,
    }),
  ];

  it("announces the window it switched to", async () => {
    show("notes", { windows: desk });
    await waitFor(() => expect(rowNames().some((n) => n.includes("notes.txt"))).toBe(true));
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    fireEvent.keyDown(input(), { key: "Enter" });
    // WS-50's wording names the app and then the window: the app comes off the
    // head of the row's subtitle, which is where the window source puts it.
    await waitFor(() => expect(announced()).toBe("Switched to notepad, notes.txt."));
  });

  it("says a minimized window had to be restored first", async () => {
    show("budget", { windows: desk });
    await waitFor(() => expect(rowNames().some((n) => n.includes("budget.xlsx"))).toBe(true));
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    fireEvent.keyDown(input(), { key: "Enter" });
    await waitFor(() => expect(announced()).toBe("Restored and switched to budget.xlsx."));
  });
});
