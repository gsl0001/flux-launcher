// @vitest-environment jsdom
//
// Slash mode, through the real search bar rather than through `buildResults`
// alone: the pure builder is tested next door, and what this adds is that the
// component actually asks it, renders what it returns, and runs the right thing
// when a row is picked.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import SearchBar from "./SearchBar";
import { MotionProvider } from "../lib/MotionProvider";
import useWindowList from "../lib/useWindowList";
import type { AppEntry, CustomCommand, RecentFile, WindowInfo } from "../lib/commands";
import type { AnySource } from "../lib/sources";
import { SETTLE_MS } from "../lib/resultList";
import { windowFixture } from "../lib/__fixtures__/window";

const calls = vi.hoisted(() => ({ list: [] as Array<{ cmd: string; args: Record<string, unknown> }> }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    calls.list.push({ cmd, args });
    // `useWindowList` calls this on every showing (WS-22: the store emits
    // nothing while nothing is watching, so the first list must not be an hour
    // old). Everything after it arrives on the event.
    return cmd === "list_windows" ? [] : null;
  },
}));

/** The store's change event, held so a test can fire it (SI-6, SI-75). */
const events = vi.hoisted(() => ({
  handlers: new Map<string, (event: { payload: unknown }) => void>(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, handler: (event: { payload: unknown }) => void) => {
    events.handlers.set(name, handler);
    return () => events.handlers.delete(name);
  },
}));

// The overlay's own plumbing, none of which this is about.
vi.mock("../lib/hide", () => ({
  default: () => {},
  hideAndSettle: async () => {},
  HIDE_SETTLED_EVENT: "flux:hide-settled",
}));
vi.mock("../lib/notify", () => ({ useNotify: () => () => {} }));
vi.mock("../lib/RefreshProvider", () => ({
  useRefresh: () => 0,
  // `useWindowList` reads this to decide whether to re-read on a showing; the
  // overlay it stands in for is up for the whole of every test here.
  useVisibility: () => true,
}));

const apps: AppEntry[] = [
  { name: "Google Chrome", path: "C:\\chrome.exe", target: "C:\\chrome.exe", icon: null, kind: "win32" },
];
const recents: RecentFile[] = [];
const gh: CustomCommand = {
  id: "a",
  name: "gh",
  kind: "url",
  target: "https://github.com/search?q={query}",
  description: "Search GitHub",
};

function show(query: string, commands: CustomCommand[] = [gh]) {
  return render(
    // The real vocabulary rather than a hand-built stand-in: its shape is
    // detailed enough that a fake is a fake of something, and getting it wrong
    // fails in a way that says nothing about slash mode.
    <MotionProvider name="instant">
    <SearchBar
      apps={apps}
      commands={commands}
      recents={recents}
      usage={{}}
      indexing={false}
      query={query}
      onQueryChange={() => {}}
      addMode={false}
      onPin={() => {}}
      onOpenSettings={() => {}}
      inputRef={createRef<HTMLInputElement>()}
    />
    </MotionProvider>,
  );
}

/** The dropdown is a listbox of `option`s, not a plain list — the explicit
 *  roles are what make it announce as a combobox's popup. */
const rowNames = () =>
  screen.queryAllByRole("option").map((row) => within(row).getByRole("button").textContent ?? "");

beforeEach(() => {
  calls.list.length = 0;
});

afterEach(cleanup);

describe("slash mode", () => {
  it("offers a command the user wrote", () => {
    show("/gh");
    expect(rowNames().some((n) => n.includes("/gh"))).toBe(true);
  });

  it("offers the built-in catalogue too", () => {
    show("/play");
    expect(rowNames().some((n) => n.includes("/play"))).toBe(true);
  });

  /** The whole value of a command prefix is knowing what you are looking at
   *  before you finish typing, so `/` must not also be searching apps. */
  it("shows no apps at all, even when the name would match one", () => {
    show("/chrome");
    expect(rowNames().some((n) => n.includes("Google Chrome"))).toBe(false);
  });

  /** `await` rather than a bare assertion because PA-33 made the general pool
   *  async: every keystroke starts an epoch, hands each source an `AbortSignal`
   *  and renders whatever answers for the current epoch. Slash mode above still
   *  paints synchronously — it answers from memory and has nothing to cancel. */
  it("still searches normally without the slash", async () => {
    show("chrome");
    await waitFor(() =>
      expect(rowNames().some((n) => n.includes("Google Chrome"))).toBe(true),
    );
  });

  it("opens the expanded URL when a command is picked", async () => {
    show("/gh tauri window");
    fireEvent.click(screen.getAllByRole("option")[0].querySelector("button")!);

    await waitFor(() =>
      expect(calls.list.some((c) => c.cmd === "open_path")).toBe(true),
    );
    const opened = calls.list.find((c) => c.cmd === "open_path");
    expect(opened?.args.path).toBe("https://github.com/search?q=tauri%20window");
  });

  /** The media transport, not `run_action` — `/play` reaches the same WinRT
   *  session the Sound widget drives. */
  it("routes a built-in media command to the media session", async () => {
    show("/play");
    fireEvent.click(screen.getAllByRole("option")[0].querySelector("button")!);

    await waitFor(() => expect(calls.list.some((c) => c.cmd === "media_control")).toBe(true));
    expect(calls.list.find((c) => c.cmd === "media_control")?.args.action).toBe("playpause");
  });
});

/**
 * Lets the in-memory sources resolve without advancing the clock.
 *
 * `advanceTimersByTimeAsync(0)` rather than a hand-counted stack of
 * `Promise.resolve()`s: it drains the microtask queue to exhaustion, so a
 * pipeline that grows one more `then` does not silently stop being flushed.
 */
const flush = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
};

/**
 * A source that answers at a chosen point on the fake clock.
 *
 * `setTimeout` rather than a manual deferred, so `vi.advanceTimersByTime` is
 * what makes it arrive: SI-91 asks for these cases to run against a fake clock
 * with no real timers, and the 250 ms figure has to be exercised rather than
 * declared.
 */
const arrivingAt = (ms: number, rows: Array<{ key: string; title: string }>): AnySource => ({
  kind: "window",
  load: () => new Promise((resolve) => setTimeout(() => resolve(rows), ms)),
  fields: (item) => ({ searchText: [(item as { title: string }).title] }),
  toResult: (item) => {
    const row = item as { key: string; title: string };
    return {
      key: row.key,
      kind: "window",
      title: row.title,
      searchText: [row.title],
      primary: async () => {},
    };
  },
});

const teaApps: AppEntry[] = [
  { name: "Teams", path: "C:\\teams.exe", target: "C:\\teams.exe", icon: null, kind: "win32" },
  { name: "TeaTimer", path: "C:\\tea.exe", target: "C:\\tea.exe", icon: null, kind: "win32" },
];

function showTea(extra: AnySource[] = []) {
  return render(
    <MotionProvider name="instant">
      <SearchBar
        apps={teaApps}
        commands={[]}
        recents={[]}
        usage={{}}
        indexing={false}
        query="tea"
        onQueryChange={() => {}}
        addMode={false}
        onPin={() => {}}
        onOpenSettings={() => {}}
        inputRef={createRef<HTMLInputElement>()}
        extraSources={extra}
      />
    </MotionProvider>,
  );
}

/**
 * SI-91's settle cases, against a fake clock.
 *
 * The window row is an exact match for `tea` and carries the +2 window prior,
 * so it outranks every app row: whether it lands first or last is entirely a
 * question of whether the list had frozen when it arrived. That makes
 * `SETTLE_MS = 250` the thing under test — at 200 ms the list is still fluid
 * and re-sorts, at 300 ms it has settled and the row appends.
 */
describe("the settle, on a fake clock (SI-91, SI-74)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const late = [{ key: "win:c:\\tea.exe#0x1", title: "tea" }];

  it("re-sorts a source that arrives at 200 ms, before the settle", async () => {
    showTea([arrivingAt(200, late)]);
    await flush();
    // The apps are painted and nothing has committed.
    expect(rowNames().some((n) => n.includes("TeaTimer"))).toBe(true);

    await act(async () => {
      vi.advanceTimersByTime(200);
    });

    expect(rowNames()[0]).toContain("tea");
  });

  it("appends a source that arrives at 300 ms, after the settle", async () => {
    showTea([arrivingAt(300, late)]);
    await flush();
    const before = rowNames();

    // 250 ms: the settle fires with no key pressed and freezes what is drawn.
    await act(async () => {
      vi.advanceTimersByTime(300);
    });

    const after = rowNames();
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after[after.length - 1]).toContain("tea");
  });

  it("appends when the user pressed ArrowDown before the source arrived", async () => {
    showTea([arrivingAt(200, late)]);
    await flush();
    // Commitment at 60 ms, well inside the settle window.
    await act(async () => {
      vi.advanceTimersByTime(60);
    });
    const input = screen.getByRole("combobox");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    const before = rowNames();

    await act(async () => {
      vi.advanceTimersByTime(200);
    });

    const after = rowNames();
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after[after.length - 1]).toContain("tea");
  });
});

/**
 * PA-34's commitment list is a list of keys, not just the arrows: `Tab` opens a
 * row's action menu and `→` expands a group, and both mean the user is reading
 * the list rather than still typing at it.
 */
describe("Tab and → are commitments (SI-74, PA-34)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const late = [{ key: "win:c:\\tea.exe#0x1", title: "tea" }];

  const freezesOn = async (key: string) => {
    showTea([arrivingAt(200, late)]);
    await flush();
    fireEvent.keyDown(screen.getByRole("combobox"), { key });
    const before = rowNames();

    await act(async () => {
      vi.advanceTimersByTime(200);
    });

    const after = rowNames();
    // Frozen: the late winner appended instead of taking index 0.
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after[after.length - 1]).toContain("tea");
  };

  it("freezes on Tab", async () => {
    await freezesOn("Tab");
  });

  it("freezes on ArrowRight", async () => {
    await freezesOn("ArrowRight");
  });
});

/**
 * SI-74, end to end: a drag is not a new question.
 *
 * The store emits `flux:windows-changed` about ten times a second while a window
 * is being dragged, and `useWindowList` hands back a fresh array each time.
 * `SearchBar` memoised its source list on that array's identity, so every one of
 * those emissions started a new search epoch: each hard-cancelled the previous
 * one's out-of-process sources through their `AbortSignal`, and each cleared the
 * 250 ms settle timer before it could fire — so a list under a drag never froze
 * and kept re-sorting under the cursor.
 *
 * Wired the way the overlay wires it, because that is where the defect lived:
 * a component that owns `useWindowList` and passes the result down.
 */
describe("a drag does not restart the search (SI-74)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** Two windows that match nothing typed here: what is under test is the
   *  epoch, not what the window source makes of them. */
  const desk = [
    windowFixture({ hwnd: 0x1, title: "Notepad", exe: "C:\\Windows\\notepad.exe" }),
    windowFixture({ hwnd: 0x2, title: "Explorer", exe: "C:\\Windows\\explorer.exe" }),
  ];

  /** The same list, moved. Nothing the ranker reads has changed. */
  const dragged = (frame: number) =>
    desk.map((w) => ({ ...w, rect: [frame, frame, w.rect[2], w.rect[3]] as WindowInfo["rect"] }));

  /** A source that answers after `ms` and counts how often it was asked —
   *  once per epoch, which is what makes it the epoch counter. */
  const counting = (loads: { n: number }, ms: number): AnySource => ({
    kind: "window",
    load: () => {
      loads.n += 1;
      return new Promise((resolve) =>
        setTimeout(() => resolve([{ key: "win:c:\\tea.exe#0x1", title: "tea" }]), ms),
      );
    },
    fields: (item) => ({ searchText: [(item as { title: string }).title] }),
    toResult: (item) => {
      const row = item as { key: string; title: string };
      return {
        key: row.key,
        kind: "window",
        title: row.title,
        searchText: [row.title],
        primary: async () => {},
      };
    },
  });

  /** The overlay's wiring: this component owns the store subscription, exactly
   *  as `Overlay` does, and hands the list to the bar. */
  // Every prop but `windows` is a module-level constant, and deliberately so:
  // `SearchBar` rebuilds its source list when any of them changes identity, and
  // what is under test is whether a *window* emission does. A fresh `[]` or a
  // fresh arrow per render would start epochs of its own and prove nothing.
  const stable = {
    apps: teaApps,
    commands: [] as CustomCommand[],
    recents: [] as RecentFile[],
    usage: {},
    indexing: false,
    query: "tea",
    onQueryChange: () => {},
    addMode: false,
    onPin: () => {},
    onOpenSettings: () => {},
    inputRef: createRef<HTMLInputElement>(),
  };

  function Wired({ extra }: { extra: AnySource[] }) {
    const { windows } = useWindowList();
    return <SearchBar {...stable} windows={windows} extraSources={extra} />;
  }

  it("runs one epoch for twenty rect-only emissions, and the settle still fires", async () => {
    const loads = { n: 0 };
    render(
      <MotionProvider name="instant">
        <Wired extra={[counting(loads, 300)]} />
      </MotionProvider>,
    );
    await flush();
    // The desk arrives: a real change, and a legitimate new epoch. Everything
    // measured below is what the *drag* costs on top of it.
    await act(async () => {
      events.handlers.get("flux:windows-changed")?.({ payload: dragged(0) });
      await vi.advanceTimersByTimeAsync(0);
    });
    const atRest = loads.n;
    const before = rowNames();

    // Two seconds of dragging at the store's ten emissions a second. Spread
    // across the clock on purpose: twenty emissions in the same millisecond
    // would restart a settle timer that still had its full 250 ms to run, and
    // the defect is precisely that the timer never got to the end of it.
    for (let frame = 1; frame <= 20; frame += 1) {
      await act(async () => {
        events.handlers.get("flux:windows-changed")?.({ payload: dragged(frame) });
        await vi.advanceTimersByTimeAsync(100);
      });
    }

    expect(loads.n).toBe(atRest);

    // The settle fired at 250 ms, so the source that answered at 300 ms
    // appended under the frozen rows instead of re-sorting to the top.
    const after = rowNames();
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after[after.length - 1]).toContain("tea");
  });

  /** The other half: a window that renames itself *is* a new question, and the
   *  memo must not swallow it. */
  it("still re-asks when a window renames itself", async () => {
    const loads = { n: 0 };
    render(
      <MotionProvider name="instant">
        <Wired extra={[counting(loads, 300)]} />
      </MotionProvider>,
    );
    await flush();
    const atRest = loads.n;

    await act(async () => {
      events.handlers.get("flux:windows-changed")?.({
        payload: [{ ...desk[0], title: "Notepad - untitled" }, desk[1]],
      });
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(loads.n).toBe(atRest + 1);
  });
});

/**
 * SI-75, end to end: the store says a window is gone, and the frozen list says
 * so *where the row already is*.
 *
 * `markStale` and its ordering guarantees are unit-tested in
 * `lib/resultList.test.ts`; what this adds is the wiring — that the component
 * really does subscribe to `flux:windows-changed` (SI-6) and really does mark
 * rather than rebuild. Removing the row would shift every row below it under a
 * cursor already sitting on one of them, which is the exact defect the freeze
 * exists to fix.
 */
describe("stale rows in the rendered list (SI-75)", () => {
  // Eight windows of eight different programs, so the SI-25 collapse leaves
  // each one its own row and the list is the eight rows LIMITS.total allows.
  const desk = Array.from({ length: 8 }, (_, i) =>
    windowFixture({
      hwnd: 0x100 + i,
      z_order: i,
      title: `tea ${i}`,
      exe: `C:\\prog${i}\\tea${i}.exe`,
      exe_name: `tea${i}`,
      class_name: `Class${i}`,
    }),
  );

  const showDesk = () =>
    render(
      <MotionProvider name="instant">
        <SearchBar
          apps={[]}
          commands={[]}
          recents={[]}
          windows={desk}
          usage={{}}
          indexing={false}
          query="tea"
          onQueryChange={() => {}}
          addMode={false}
          onPin={() => {}}
          onOpenSettings={() => {}}
          inputRef={createRef<HTMLInputElement>()}
        />
      </MotionProvider>,
    );

  const selectedName = () =>
    screen.queryAllByRole("option").find((row) => row.getAttribute("aria-selected") === "true")
      ?.textContent ?? null;

  it("dims the row whose window closed and moves nothing else", async () => {
    showDesk();
    await waitFor(() => expect(rowNames().length).toBe(8));

    // Commitment: the selection moves to row 2, which freezes the list.
    const input = screen.getByRole("combobox");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    const before = rowNames();
    const selectedBefore = selectedName();
    // Which window actually backs row 2 is the ranker's business, so it is read
    // off the rendered row rather than assumed.
    const gone = desk.find((w) => before[1].includes(w.title))!;
    await act(async () => {
      events.handlers.get("flux:windows-changed")?.({
        payload: desk.filter((w) => w.hwnd !== gone.hwnd),
      });
    });

    // Rows 3-8 keep their indices, the selection has not moved, and the row is
    // still there — dimmed and marked, not removed. AX-10 is the `Gone` on the
    // one row: dimming alone is a colour-only distinction.
    expect(rowNames()).toEqual(before.map((name, i) => (i === 1 ? `${name}Gone` : name)));
    expect(selectedName()).toBe(`${selectedBefore}Gone`);
    const row = screen.queryAllByRole("option")[1].querySelector("button")!;
    expect(row.className).toContain("opacity-50");
  });

  it("reports a stale row rather than launching something else", async () => {
    showDesk();
    await waitFor(() => expect(rowNames().length).toBe(8));
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" });

    await act(async () => {
      const gone = desk.find((w) => rowNames()[1].includes(w.title))!;
      events.handlers.get("flux:windows-changed")?.({
        payload: desk.filter((w) => w.hwnd !== gone.hwnd),
      });
    });

    const stale = desk.find((w) => rowNames()[1].includes(w.title))!;
    expect(stale).toBeDefined();
    const before = calls.list.length;
    fireEvent.click(screen.queryAllByRole("option")[1].querySelector("button")!);
    await act(async () => {
      await Promise.resolve();
    });
    expect(calls.list.length).toBe(before);
  });
});

/**
 * SI-70's collapse, through the component (quality review).
 *
 * `Teams` is exactly one app's name, so the list collapses to that row and the
 * footer offers `→`. What the review caught is what happens next: a late source
 * appending under a footer that still claims one row, and `→` starting an epoch
 * that threw away the freeze it had just taken.
 */
describe("the collapsed row and its footer (SI-70)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const collapsing: AppEntry[] = [
    { name: "Teams", path: "C:\\teams.exe", target: "C:\\teams.exe", icon: null, kind: "win32" },
    { name: "Teams Classic", path: "C:\\tc.exe", target: "C:\\tc.exe", icon: null, kind: "win32" },
    { name: "Steam", path: "C:\\steam.exe", target: "C:\\steam.exe", icon: null, kind: "win32" },
  ];

  const showCollapsed = (extra: AnySource[] = [], apps: AppEntry[] = collapsing) =>
    render(
      <MotionProvider name="instant">
        <SearchBar
          apps={apps}
          commands={[]}
          recents={[]}
          usage={{}}
          indexing={false}
          query="teams"
          onQueryChange={() => {}}
          addMode={false}
          onPin={() => {}}
          onOpenSettings={() => {}}
          inputRef={createRef<HTMLInputElement>()}
          extraSources={extra}
        />
      </MotionProvider>,
    );

  const footer = () => screen.queryByText(/press → for all/);

  it("shows the footer while the list really is one row", async () => {
    showCollapsed();
    await flush();

    expect(rowNames()).toHaveLength(1);
    expect(footer()).not.toBeNull();
  });

  it("drops the footer once a late row has appended beneath it", async () => {
    // A second row named exactly `Teams` arriving late is SI-71's ambiguity
    // turning up after the collapse: the list stops collapsing, and the rows it
    // was hiding appear below the frozen one.
    showCollapsed([arrivingAt(300, [{ key: "win:c:\\teams.exe#0x1", title: "Teams" }])]);
    await flush();
    expect(rowNames()).toHaveLength(1);
    expect(footer()).not.toBeNull();

    // Settles at 250 ms, then the window row lands at 300 ms.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });

    expect(rowNames().length).toBeGreaterThan(1);
    // A footer reading "1 of 4" over a four-row list is a lie the user can see.
    expect(footer()).toBeNull();
  });

  it("drops the footer when the collapsed row itself stops matching", async () => {
    // The frozen prefix keeps a row the later pass no longer carries (PA-34),
    // so that row keeps the `collapsedOf` it was painted with. Rows appending
    // below it must not leave a footer promising a one-row list — this is the
    // path where the row's own metadata cannot correct it.
    const view = showCollapsed();
    await flush();
    expect(footer()).not.toBeNull();

    // Settle, so the collapsed row is committed and will be kept rather than
    // replaced by the pass that no longer carries it.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
    });

    // Same query, new props: an epoch the query did not start, so the freeze
    // and the committed row survive it.
    view.rerender(
      <MotionProvider name="instant">
        <SearchBar
          apps={[collapsing[1]]}
          commands={[]}
          recents={[]}
          usage={{}}
          indexing={false}
          query="teams"
          onQueryChange={() => {}}
          addMode={false}
          onPin={() => {}}
          onOpenSettings={() => {}}
          inputRef={createRef<HTMLInputElement>()}
          extraSources={[]}
        />
      </MotionProvider>,
    );
    await flush();

    expect(rowNames().length).toBeGreaterThan(1);
    expect(footer()).toBeNull();
  });

  it("expands on → without dropping the freeze it just took", async () => {
    showCollapsed([arrivingAt(300, [{ key: "win:c:\\teams.exe#0x1", title: "Teams — General" }])]);
    await flush();

    fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowRight" });
    await flush();

    // The expansion is the ordinary ranked list for the same query.
    const expanded = rowNames();
    expect(expanded.length).toBeGreaterThan(1);
    expect(expanded[0]).toContain("Teams");
    expect(footer()).toBeNull();

    // And the freeze survived the epoch the expansion started: the window row
    // outranks every app row here, and it still appends last.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    const after = rowNames();
    expect(after.slice(0, expanded.length)).toEqual(expanded);
    expect(after[after.length - 1]).toContain("Teams — General");
  });
});

/**
 * PA-34's integration test: the row under the cursor is byte-identical before
 * and after a deliberately delayed source answers.
 *
 * The four pure cases live in `src/lib/resultList.test.ts`; this is the one that
 * proves the component wired them up — that ArrowDown really does freeze the
 * list, and that a late arrival really does append rather than re-sort.
 */
describe("result stability under the cursor (PA-34)", () => {
  it("keeps the selected row identical when a slow source lands", async () => {
    // Resolved by the test, after the ArrowDown, with a row that outranks every
    // displayed one. Frozen, it must still append last.
    let answer: (() => void) | null = null;
    const slow: AnySource = {
      kind: "window",
      load: () =>
        new Promise((resolve) => {
          answer = () => resolve([{ key: "win:c:\\tea.exe#0x1", title: "tea" }]);
        }),
      fields: (item) => ({ searchText: [(item as { title: string }).title] }),
      toResult: (item) => {
        const row = item as { key: string; title: string };
        return {
          key: row.key,
          kind: "window",
          title: row.title,
          searchText: [row.title],
          primary: async () => {},
        };
      },
    };

    showTea([slow]);

    // The fast sources have answered; the slow one has not.
    await waitFor(() => expect(rowNames().some((n) => n.includes("TeaTimer"))).toBe(true));
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" });

    const before = screen.queryAllByRole("option").map((row) => row.textContent);
    const selectedBefore = screen
      .queryAllByRole("option")
      .find((row) => row.getAttribute("aria-selected") === "true")!.textContent;

    answer!();
    await waitFor(() => expect(rowNames().length).toBe(before.length + 1));

    const after = screen.queryAllByRole("option").map((row) => row.textContent);
    const selectedAfter = screen
      .queryAllByRole("option")
      .find((row) => row.getAttribute("aria-selected") === "true")!.textContent;

    // Every row that was displayed is still where it was; the late winner is
    // last; and the cursor is on the same bytes it was on.
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after[after.length - 1]).toContain("tea");
    expect(selectedAfter).toBe(selectedBefore);
  });
});
