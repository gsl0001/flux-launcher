// @vitest-environment jsdom
//
// Clipboard mode, through the real search bar (CL-15 – CL-20, SI-13 – SI-15,
// KB-10, KB-11, KB-14).
//
// The source and its ranking are tested next door in `sources/clips.test.ts`;
// what this adds is that the component enters the mode on `//`, asks the store
// rather than the pool, binds CL-17's keys to the right verbs, peels the mode
// before the query on Esc, and shows the right one of four empty states.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import SearchBar from "./SearchBar";
import { MotionProvider } from "../lib/MotionProvider";
import type { AppEntry, ClipRow } from "../lib/commands";

const NOW = 1_700_000_000_000;

const backend = vi.hoisted(() => ({
  calls: [] as Array<{ cmd: string; args: Record<string, unknown> }>,
  clips: [] as unknown[],
  status: {} as Record<string, unknown>,
  /** Commands the test wants to fail, by name. */
  fails: new Map<string, string>(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    backend.calls.push({ cmd, args });
    const failure = backend.fails.get(cmd);
    if (failure) throw new Error(failure);
    if (cmd === "clipboard_list") {
      const query = String(args.query ?? "").toLowerCase();
      return backend.clips.filter(
        (row) =>
          !query ||
          String((row as ClipRow).preview)
            .toLowerCase()
            .includes(query),
      );
    }
    if (cmd === "clipboard_status") return backend.status;
    return null;
  },
}));

const events = vi.hoisted(() => ({
  handlers: new Map<string, (event: { payload: unknown }) => void>(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, handler: (event: { payload: unknown }) => void) => {
    events.handlers.set(name, handler);
    return () => events.handlers.delete(name);
  },
}));

/**
 * `hold` is what makes CL-18's ordering testable: with it set, `hideAndSettle`
 * stays pending until the test releases it, so "the paste waits for the hide"
 * is an assertion about what has *not* happened yet rather than about the order
 * two already-finished calls were logged in.
 */
const hidden = vi.hoisted(() => ({
  count: 0,
  hold: false,
  release: () => {},
}));
vi.mock("../lib/hide", async () => {
  const HIDE_SETTLED_EVENT = "flux:hide-settled";
  return {
    HIDE_SETTLED_EVENT,
    default: () => {
      hidden.count += 1;
    },
    hideAndSettle: () => {
      hidden.count += 1;
      if (!hidden.hold) return Promise.resolve();
      return new Promise<void>((resolve) => {
        hidden.release = resolve;
      });
    },
  };
});

const notified = vi.hoisted(() => ({ messages: [] as string[] }));
vi.mock("../lib/notify", () => ({
  useNotify: () => (message: string) => notified.messages.push(message),
}));
vi.mock("../lib/RefreshProvider", () => ({ useRefresh: () => 0 }));

function clip(over: Partial<ClipRow> = {}): ClipRow {
  return {
    id: "01",
    created_ms: NOW,
    last_used_ms: NOW,
    use_count: 0,
    pinned: false,
    source_exe: "Code",
    source_title: null,
    kinds: ["text"],
    preview: "invoice #4471",
    files: null,
    thumb: null,
    width: null,
    height: null,
    bytes: 13,
    truncated: false,
    truncated_by_cap: false,
    truncated_by_deadline: false,
    unavailable: false,
    ...over,
  };
}

const apps: AppEntry[] = [
  { name: "Google Chrome", path: "C:\\chrome.exe", target: "C:\\chrome.exe", icon: null, kind: "win32" },
];

/** The bar with a real query state, so a test can type and press keys the way
 *  a user does rather than re-rendering with a new prop each time. */
function Harness({ initial }: { initial: string }) {
  const [query, setQuery] = useState(initial);
  return (
    <MotionProvider name="instant">
      <SearchBar
        apps={apps}
        commands={[]}
        recents={[]}
        usage={{}}
        indexing={false}
        query={query}
        onQueryChange={setQuery}
        addMode={false}
        onPin={() => {}}
        onOpenSettings={() => {}}
        inputRef={createRef<HTMLInputElement>()}
      />
    </MotionProvider>
  );
}

const show = (query = "") => render(<Harness initial={query} />);

const field = () => screen.getByRole("combobox");
const rowNames = () =>
  screen.queryAllByRole("option").map((row) => within(row).getByRole("button").textContent ?? "");
const invoked = (cmd: string) => backend.calls.filter((call) => call.cmd === cmd);

/** The list arrives from an awaited `invoke`, so every assertion about it has
 *  to let the microtask queue drain first. */
const settle = () => act(async () => {});

beforeEach(() => {
  backend.calls.length = 0;
  backend.clips = [clip()];
  backend.status = { enabled: true, items: 412, windows_history: false };
  backend.fails.clear();
  notified.messages.length = 0;
  hidden.count = 0;
  hidden.hold = false;
  hidden.release = () => {};
  events.handlers.clear();
});

afterEach(cleanup);

describe("entering and leaving the mode (CL-15, KB-10, KB-14)", () => {
  it("shows clipboard rows for `//` and never asks the pool", async () => {
    show("//");
    await settle();

    expect(rowNames().join(" ")).toContain("invoice #4471");
    // CL-16: the pool is not consulted at all in this mode.
    expect(invoked("index_apps")).toHaveLength(0);
    expect(invoked("clipboard_list")).not.toHaveLength(0);
  });

  it("passes everything after the prefix down as the clipboard query", async () => {
    show("//invoice");
    await settle();
    expect(invoked("clipboard_list")[0].args.query).toBe("invoice");
  });

  /** CL-15's acceptance: `//foo` is not a command, and `/ /foo` is not the
   *  mode. The parser test next door owns the grammar; this owns the routing. */
  it("does not treat `/ /foo` as clipboard mode", async () => {
    show("/ /foo");
    await settle();
    expect(invoked("clipboard_list")).toHaveLength(0);
  });

  it("relabels the field and announces the mode (KB-14)", async () => {
    show("//");
    await settle();
    expect(field().getAttribute("aria-label")).toBe("Search clipboard history");
    expect(screen.getByRole("status").textContent).toBe("Clipboard history. 412 items.");
  });

  /**
   * KB-10 peels innermost first, and a mode (layer 4) is inside a non-empty
   * query (layer 5). So the first Esc leaves the mode and keeps what was typed
   * as an ordinary search; the query is only cleared by the press after it.
   */
  it("peels the mode before the query on Esc", async () => {
    show("//invoice");
    await settle();

    fireEvent.keyDown(field(), { key: "Escape" });
    await settle();
    expect((field() as HTMLInputElement).value).toBe("invoice");
    expect(field().getAttribute("aria-label")).toBe("Search apps, files and tools");
  });

  /** CL-17: on an empty clipboard query, Backspace leaves the view — rather
   *  than eating one slash and dropping the user into command mode. */
  it("leaves the view on Backspace at an empty query", async () => {
    show("//");
    await settle();

    fireEvent.keyDown(field(), { key: "Backspace" });
    await settle();
    expect((field() as HTMLInputElement).value).toBe("");
  });
});

describe("the mode's states that are not a list (OB-7, SI-15)", () => {
  it("asks OB-7's question while capture is off, and turns it on", async () => {
    backend.status = { enabled: false, items: 0, windows_history: false };
    show("//");
    await settle();

    expect(screen.getByText("Keep a clipboard history?")).toBeTruthy();
    // SI-13: a disabled source is not registered at all rather than registered
    // and returning nothing.
    expect(invoked("clipboard_list")).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Turn on clipboard history" }));
    await settle();
    expect(invoked("clipboard_set_capture")[0].args).toMatchObject({ enabled: true });
  });

  it("does not ask once capture is on", async () => {
    show("//");
    await settle();
    expect(screen.queryByText("Keep a clipboard history?")).toBeNull();
  });

  it('"Not now" leaves the mode without turning anything on', async () => {
    backend.status = { enabled: false, items: 0, windows_history: false };
    show("//");
    await settle();

    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    await settle();
    expect((field() as HTMLInputElement).value).toBe("");
    expect(invoked("clipboard_set_capture")).toHaveLength(0);
  });

  /** SI-15: one or two characters match almost everything in a 2,000-entry
   *  history, which is worse than saying so. */
  it("shows the keep-typing hint below the floor and asks for nothing", async () => {
    show("//ap");
    await settle();

    expect(screen.getByText(/Keep typing/)).toBeTruthy();
    expect(rowNames()).toHaveLength(0);
    expect(invoked("clipboard_list")).toHaveLength(0);
  });

  it("distinguishes an empty history from a query that matched nothing", async () => {
    backend.clips = [];
    const empty = show("//");
    await settle();
    expect(screen.getByText(/Nothing copied yet/)).toBeTruthy();
    empty.unmount();

    backend.clips = [clip()];
    show("//zzzqqq");
    await settle();
    expect(screen.getByText(/Nothing in your clipboard history matches/)).toBeTruthy();
  });

  /** CL-20 scopes the coexistence line to Settings on first enable. The mode
   *  itself never says it, on or off — a sentence about another app's clipboard
   *  on every showing is noise where the user came to pick something. */
  it("never mentions Win+V inside the mode", async () => {
    const off = show("//");
    await settle();
    expect(screen.queryByText(/Win\+V/)).toBeNull();
    off.unmount();

    backend.status = { enabled: true, items: 1, windows_history: true };
    show("//");
    await settle();
    expect(screen.queryByText(/Win\+V/)).toBeNull();
  });
});

describe("the row and its verbs (CL-17, CL-18, CL-19)", () => {
  it("draws the pinned, partial, truncated and unavailable badges", async () => {
    backend.clips = [
      clip({ id: "a", preview: "pinned one", pinned: true }),
      clip({ id: "b", preview: "partial one", truncated_by_deadline: true }),
      clip({ id: "c", preview: "big one", truncated_by_cap: true }),
      clip({ id: "d", preview: "gone one", unavailable: true }),
    ];
    show("//");
    await settle();

    const rows = rowNames().join(" | ");
    expect(rows).toContain("Pinned");
    expect(rows).toContain("Partial");
    // CL-11's cap and CL-14's missing payload are two states, two badges.
    expect(rows).toContain("Truncated");
    expect(rows).toContain("Unavailable");
    // CL-14: and the unavailable row says so as its *text*, not only its badge.
    expect(rows).toContain("content unavailable");
    expect(rows).not.toContain("gone one");
  });

  /** CL-11: a truncated item still shows what was kept, and refuses to paste
   *  with the store's own sentence. */
  it("refuses to paste a truncated item in the store's words (CL-11)", async () => {
    backend.clips = [clip({ truncated_by_cap: true, preview: "half a log file" })];
    show("//");
    await settle();

    fireEvent.keyDown(field(), { key: "ArrowDown" });
    fireEvent.keyDown(field(), { key: "Enter" });
    await settle();

    expect(invoked("clipboard_write")).toHaveLength(0);
    expect(notified.messages).toEqual(["this clipboard entry was too large to keep in full"]);
    expect(hidden.count).toBe(0);
  });

  /** CL-19: the cell stays, disabled and explained, rather than disappearing. */
  it("disables and explains the plain-text cell on a row with no text", async () => {
    const withText = show("//");
    await settle();
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    expect(screen.getByText(/⌃↵ paste as text/)).toBeTruthy();
    withText.unmount();

    backend.clips = [clip({ preview: "", kinds: ["image"], width: 8, height: 8 })];
    show("//");
    await settle();
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    expect(screen.getByText(/⌃↵ no text to paste plain/)).toBeTruthy();
    expect(screen.queryByText(/⌃↵ paste as text/)).toBeNull();
  });

  /** CL-17: Space Quick Looks the clip's payload, under KB-9's rule — which on
   *  an empty clipboard query is live, because a space cannot join it. */
  it("opens Quick Look on Space over a clip row (CL-17)", async () => {
    const previews: Array<{ path: string; clipId?: string } | null> = [];
    render(
      <MotionProvider name="instant">
        <SearchBar
          apps={apps}
          commands={[]}
          recents={[]}
          usage={{}}
          indexing={false}
          query="//"
          onQueryChange={() => {}}
          addMode={false}
          onPin={() => {}}
          onOpenSettings={() => {}}
          inputRef={createRef<HTMLInputElement>()}
          onPreviewChange={(target) => previews.push(target)}
        />
      </MotionProvider>,
    );
    await settle();

    fireEvent.keyDown(field(), { key: "ArrowDown" });
    fireEvent.keyDown(field(), { key: " ", target: { selectionStart: 2 } });
    await settle();

    expect(previews).toHaveLength(1);
    expect(previews[0]).toMatchObject({ clipId: "01", path: "clip:01", name: "invoice #4471" });
  });

  /**
   * CL-18's order is the requirement: the clipboard is written while the
   * overlay is still up — so a failure there has somewhere to be reported and
   * the user has lost nothing — and only then does Flux stand aside.
   */
  it("writes, hides, then pastes (CL-18)", async () => {
    // The hide is held open, so each step can be asserted while the next one
    // has provably not happened.
    hidden.hold = true;
    show("//");
    await settle();

    fireEvent.keyDown(field(), { key: "ArrowDown" });
    fireEvent.keyDown(field(), { key: "Enter" });
    await settle();

    // The write finished — and it finished before the overlay stood aside,
    // which is why a failing write still has a strip to report itself in.
    expect(invoked("clipboard_write")[0].args).toMatchObject({ id: "01", plainText: false });
    expect(hidden.count).toBe(1);
    // And the paste is still waiting on the hide, rather than racing a window
    // that is on its way down.
    expect(invoked("paste_into_prior")).toHaveLength(0);

    await act(async () => hidden.release());
    expect(invoked("paste_into_prior")).toHaveLength(1);
    const order = backend.calls.map((c) => c.cmd);
    expect(order.indexOf("clipboard_write")).toBeLessThan(order.indexOf("paste_into_prior"));
  });

  it("pastes plain text on Ctrl+Enter and copies without pasting on Shift+Enter", async () => {
    const plain = show("//");
    await settle();
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    fireEvent.keyDown(field(), { key: "Enter", ctrlKey: true });
    await settle();
    expect(invoked("clipboard_write")[0].args).toMatchObject({ plainText: true });
    plain.unmount();

    backend.calls.length = 0;
    hidden.count = 0;
    show("//");
    await settle();
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    fireEvent.keyDown(field(), { key: "Enter", shiftKey: true });
    await settle();
    expect(invoked("clipboard_write")[0].args).toMatchObject({ plainText: false });
    // Copied and closed — never pasted.
    expect(invoked("paste_into_prior")).toHaveLength(0);
    expect(hidden.count).toBe(1);
  });

  /** CL-18: if the write fails the overlay stays up and the strip explains,
   *  because the user has lost nothing and there is still somewhere to say so. */
  it("keeps the overlay up and names a failed write", async () => {
    backend.fails.set("clipboard_write", "the clipboard is locked by another app");
    show("//");
    await settle();

    fireEvent.keyDown(field(), { key: "ArrowDown" });
    fireEvent.keyDown(field(), { key: "Enter" });
    await settle();

    expect(notified.messages).toEqual(["the clipboard is locked by another app"]);
    expect(hidden.count).toBe(0);
    expect(invoked("paste_into_prior")).toHaveLength(0);
  });

  /** FR-4: past the hide there is no strip left, so the failure is Rust's to
   *  raise — through the tray now and the queued strip on the next showing.
   *  What the component must not do is pop the overlay back up to complain. */
  it("does not re-open the overlay when the paste itself fails", async () => {
    backend.fails.set("paste_into_prior", "could not switch back to Notepad");
    show("//");
    await settle();

    fireEvent.keyDown(field(), { key: "ArrowDown" });
    fireEvent.keyDown(field(), { key: "Enter" });
    await settle();

    expect(hidden.count).toBe(1);
    expect(notified.messages).toEqual([]);
  });

  it("refuses to paste an item Flux does not wholly hold", async () => {
    backend.clips = [clip({ unavailable: true })];
    show("//");
    await settle();

    fireEvent.keyDown(field(), { key: "ArrowDown" });
    fireEvent.keyDown(field(), { key: "Enter" });
    await settle();

    expect(invoked("clipboard_write")).toHaveLength(0);
    expect(notified.messages[0]).toMatch(/no longer available/);
    expect(hidden.count).toBe(0);
  });

  /** KB-11's single carve-out: one row, immediately, no confirmation. */
  it("deletes the selected row on Delete with no dialog", async () => {
    show("//");
    await settle();

    fireEvent.keyDown(field(), { key: "ArrowDown" });
    fireEvent.keyDown(field(), { key: "Delete" });
    await settle();

    expect(invoked("clipboard_delete")[0].args).toMatchObject({ id: "01" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  /**
   * KB-14: two deletions in a row are two announcements. The word is the same
   * both times, and text rewritten to what it already said is not a DOM change
   * — so the region said "Deleted." once and then went quiet, which reads as a
   * key that did nothing.
   */
  it("announces every deletion, not only the first (KB-14)", async () => {
    backend.clips = [clip(), clip({ id: "02", preview: "another thing" })];
    show("//");
    await settle();

    const region = screen.getByRole("status");
    const announced: string[] = [];
    const observer = new MutationObserver(() => announced.push(region.textContent ?? ""));
    observer.observe(region, { childList: true, characterData: true, subtree: true });
    try {
      fireEvent.keyDown(field(), { key: "ArrowDown" });
      fireEvent.keyDown(field(), { key: "Delete" });
      await settle();
      fireEvent.keyDown(field(), { key: "Delete" });
      await settle();

      expect(invoked("clipboard_delete")).toHaveLength(2);
      expect(announced.filter((text) => text === "Deleted.")).toHaveLength(2);
    } finally {
      observer.disconnect();
    }
  });

  it("pins and unpins on Ctrl+P", async () => {
    const first = show("//");
    await settle();
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    fireEvent.keyDown(field(), { key: "p", ctrlKey: true });
    await settle();
    expect(invoked("clipboard_pin")[0].args).toMatchObject({ id: "01", pinned: true });
    first.unmount();

    backend.calls.length = 0;
    backend.clips = [clip({ pinned: true })];
    show("//");
    await settle();
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    fireEvent.keyDown(field(), { key: "p", ctrlKey: true });
    await settle();
    expect(invoked("clipboard_pin")[0].args).toMatchObject({ pinned: false });
  });

  /** KB-11: bulk deletion is *not* the carve-out. It confirms, the dialog says
   *  pinned items go too, and cancelling leaves the store untouched. */
  it("confirms before clearing everything, and says pinned items go too", async () => {
    show("//");
    await settle();

    fireEvent.keyDown(field(), { key: "Delete", ctrlKey: true, shiftKey: true });
    await settle();
    expect(screen.getByText(/Pinned items are deleted too/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));
    await settle();
    expect(invoked("clipboard_clear")).toHaveLength(0);
  });

  it("clears everything once the question is answered", async () => {
    show("//");
    await settle();

    fireEvent.keyDown(field(), { key: "Delete", ctrlKey: true, shiftKey: true });
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Delete everything" }));
    await settle();
    expect(invoked("clipboard_clear")).toHaveLength(1);
  });
});

describe("the notice channel (FR-4)", () => {
  /**
   * The strip's two channels are `notify.tsx`'s and are asserted in its own
   * test. What the bar owns is the store's change signal, and it subscribes
   * only inside the mode: outside it, a copy the user made anywhere on the
   * machine would be a re-render for rows nobody is looking at.
   */
  it("watches the store only while the mode is open", async () => {
    const closed = show("");
    await settle();
    expect([...events.handlers.keys()]).not.toContain("clipboard://changed");
    closed.unmount();

    show("//");
    await waitFor(() => expect([...events.handlers.keys()]).toContain("clipboard://changed"));
  });
});
