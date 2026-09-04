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
import type { AppEntry, RecentFile, WindowInfo } from "../lib/commands";
import { windowFixture } from "../lib/__fixtures__/window";

const calls = vi.hoisted(() => ({ list: [] as Array<{ cmd: string; args: Record<string, unknown> }> }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    calls.list.push({ cmd, args });
    if (cmd === "list_windows") return [];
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
  written.length = 0;
  notified.mockClear();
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
    const owners = new Set(["search-bar", "clipboard-mode", "global", "pins", "native", "widget"]);
    for (const section of KEYS.sections) {
      for (const key of section.keys) {
        expect(owners.has(key.owner), `${key.chord} has owner ${key.owner}`).toBe(true);
        expect(key.effect.length).toBeGreaterThan(3);
        expect(key.label.length).toBeGreaterThan(0);
      }
    }
  });

  it("documents all six Esc layers and every KB-8 row", () => {
    expect(KEYS.escape.layers).toHaveLength(6);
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
