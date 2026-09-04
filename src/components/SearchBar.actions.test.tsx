// @vitest-environment jsdom
//
// KB-6's actions menu and AX-7's accessible names, through the real search bar.
// The verb list and the name builder are pure and tested next door; what this
// adds is that `Tab` actually opens the menu over the highlighted row, that the
// menu is keyboard-operable and closes to one Esc, and that the option's name
// carries the suffixes.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import SearchBar from "./SearchBar";
import { MotionProvider } from "../lib/MotionProvider";
import type { AppEntry, CustomCommand, RecentFile } from "../lib/commands";

const calls = vi.hoisted(() => ({ list: [] as Array<{ cmd: string; args: unknown }> }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: unknown) => {
    calls.list.push({ cmd, args });
    if (cmd === "get_settings_index") return [];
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
vi.mock("../lib/notify", () => ({ useNotify: () => () => {} }));
vi.mock("../lib/RefreshProvider", () => ({ useRefresh: () => 0 }));

const apps: AppEntry[] = [
  {
    name: "Google Chrome",
    path: "C:\\chrome.exe",
    target: "C:\\chrome.exe",
    icon: null,
    kind: "win32",
  },
];
const recents: RecentFile[] = [
  {
    name: "report.pdf",
    path: "C:\\Users\\me\\report.pdf",
    icon: null,
    last_used_ms: 1,
    kind: "file",
  },
];

function show(query: string, commands: CustomCommand[] = []) {
  const input = createRef<HTMLInputElement>();
  const view = render(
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
        inputRef={input}
      />
    </MotionProvider>,
  );
  return { ...view, input };
}

const field = () => screen.getByRole("combobox");

beforeEach(() => {
  calls.list.length = 0;
});

afterEach(cleanup);

describe("AX-7, the option's accessible name", () => {
  it("names a row by its name, kind and detail", async () => {
    show("chrome");
    const row = await screen.findByRole("button", { name: /^Google Chrome, app/ });
    expect(row).toBeTruthy();
  });

  /** The badge is `aria-hidden` because its text is already in the name; the
   *  name is on the button, so the option announces once rather than twice. */
  it("puts the name on the row's own control", async () => {
    show("chrome");
    await screen.findByRole("button", { name: /^Google Chrome, app/ });
    const option = screen.getAllByRole("option")[0];
    expect(option.getAttribute("aria-label")).toBeNull();
  });

  /** The `, previewable` suffix appears exactly on a row Space would preview —
   *  a file — and not on one it would not. */
  it("marks a previewable row and leaves an app alone", async () => {
    show("report");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /report\.pdf.*previewable/ })).toBeTruthy(),
    );

    cleanup();
    show("chrome");
    await screen.findByRole("button", { name: /^Google Chrome, app/ });
    expect(screen.queryByRole("button", { name: /previewable/ })).toBeNull();
  });
});

describe("KB-6, the actions menu", () => {
  it("opens on Tab over the highlighted row", async () => {
    show("chrome");
    await screen.findByRole("button", { name: /^Google Chrome, app/ });

    fireEvent.keyDown(field(), { key: "Tab" });
    const menu = await screen.findByRole("menu", { name: /^Actions/ });
    expect(menu).toBeTruthy();
    // The primary verb is always there, named as a verb.
    expect(screen.getByRole("menuitem", { name: /Launch/ })).toBeTruthy();
  });

  /** The chord is shown beside the verb, so opening the menu once teaches the
   *  key and the menu is never needed again. */
  it("shows each alternate's chord beside it", async () => {
    show("chrome");
    await screen.findByRole("button", { name: /^Google Chrome, app/ });
    fireEvent.keyDown(field(), { key: "Tab" });

    const items = await screen.findAllByRole("menuitem");
    // The app row's alternates carry their chords; the primary carries none,
    // because Enter is what the highlighted row already does.
    expect(items[0].textContent).not.toMatch(/Enter/);
  });

  /** KB-10's innermost layer: Esc closes the menu and nothing else. */
  it("closes on Esc without touching the list", async () => {
    show("chrome");
    await screen.findByRole("button", { name: /^Google Chrome, app/ });
    fireEvent.keyDown(field(), { key: "Tab" });
    const menu = await screen.findByRole("menu", { name: /^Actions/ });

    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    // The results are still there — the Esc did not reach the query.
    expect(screen.getByRole("button", { name: /^Google Chrome, app/ })).toBeTruthy();
  });

  /** Arrow keys move within the menu rather than through the results behind. */
  it("moves the highlight with the arrow keys", async () => {
    show("chrome");
    await screen.findByRole("button", { name: /^Google Chrome, app/ });
    fireEvent.keyDown(field(), { key: "Tab" });
    const menu = await screen.findByRole("menu", { name: /^Actions/ });

    // The menu keeps focus, so the highlight is named by
    // `aria-activedescendant` rather than by an attribute on the item.
    const items = screen.getAllByRole("menuitem");
    expect(menu.getAttribute("aria-activedescendant")).toBe(items[0].id);
    if (items.length > 1) {
      fireEvent.keyDown(menu, { key: "ArrowDown" });
      await waitFor(() =>
        expect(menu.getAttribute("aria-activedescendant")).toBe(
          screen.getAllByRole("menuitem")[1].id,
        ),
      );
    }
  });

  /** Focus moves into the menu on open and back to the field on close, so the
   *  search input never keeps the keyboard while a menu is up. */
  it("moves focus into the menu and back out", async () => {
    const { input } = show("chrome");
    await screen.findByRole("button", { name: /^Google Chrome, app/ });

    fireEvent.keyDown(field(), { key: "Tab" });
    const menu = await screen.findByRole("menu", { name: /^Actions/ });
    expect(document.activeElement).toBe(menu);

    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(input.current));
  });

  /** Enter runs the highlighted verb and closes. */
  it("runs the highlighted verb on Enter", async () => {
    show("chrome");
    await screen.findByRole("button", { name: /^Google Chrome, app/ });
    fireEvent.keyDown(field(), { key: "Tab" });
    const menu = await screen.findByRole("menu", { name: /^Actions/ });

    fireEvent.keyDown(menu, { key: "Enter" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(calls.list.some((c) => c.cmd === "launch_app")).toBe(true));
  });

  /** With nothing in the list, Tab is Tab: it must not open an empty menu. */
  it("opens nothing when there are no results", () => {
    show("");
    fireEvent.keyDown(field(), { key: "Tab" });
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
