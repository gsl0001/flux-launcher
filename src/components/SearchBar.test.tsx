// @vitest-environment jsdom
//
// Slash mode, through the real search bar rather than through `buildResults`
// alone: the pure builder is tested next door, and what this adds is that the
// component actually asks it, renders what it returns, and runs the right thing
// when a row is picked.

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import SearchBar from "./SearchBar";
import { MotionProvider } from "../lib/MotionProvider";
import type { AppEntry, CustomCommand, RecentFile } from "../lib/commands";

const calls = vi.hoisted(() => ({ list: [] as Array<{ cmd: string; args: Record<string, unknown> }> }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    calls.list.push({ cmd, args });
    return null;
  },
}));

// The overlay's own plumbing, none of which this is about.
vi.mock("../lib/hide", () => ({ default: () => {} }));
vi.mock("../lib/notify", () => ({ useNotify: () => () => {} }));
vi.mock("../lib/RefreshProvider", () => ({ useRefresh: () => 0 }));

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

  it("still searches normally without the slash", () => {
    show("chrome");
    expect(rowNames().some((n) => n.includes("Google Chrome"))).toBe(true);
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
