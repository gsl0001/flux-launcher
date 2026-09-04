// @vitest-environment jsdom
//
// SI-87's acceptance, end to end: a showing is announced, the warm it starts is
// awaited, and only then is the first character typed. What it proves is the
// order: the round trips a source needs happen while the overlay is drawing,
// so the keystroke lands on a pool that can already answer and never on the
// "Indexing apps…" hint.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createRef, useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import SearchBar from "../components/SearchBar";
import { MotionProvider } from "./MotionProvider";
import { RefreshProvider, useRefresh } from "./RefreshProvider";
import { VISIBILITY_EVENT } from "./hide";
import { resetActionCache } from "./sources/actions";
import type { AppEntry } from "./commands";

const calls = vi.hoisted(() => ({ list: [] as string[] }));

const APPS = [
  { name: "Google Chrome", path: "C:\\chrome.exe", target: "C:\\chrome.exe", icon: null, kind: "win32" },
] satisfies AppEntry[];

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string) => {
    calls.list.push(cmd);
    switch (cmd) {
      case "index_apps":
        return APPS;
      case "list_windows":
        return [];
      case "list_audio_devices":
        return { switching_available: true, endpoints: [] };
      case "list_toggles":
        return [];
      default:
        return null;
    }
  },
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: async () => () => {},
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    listen: async () => () => {},
    isVisible: async () => false,
  }),
}));

vi.mock("./notify", () => ({ useNotify: () => () => {} }));

/**
 * Every `warmSources` the provider starts, so the test can await them.
 *
 * The provider fires it and forgets it, which is right for the product (a
 * showing may not wait on a sound card) and leaves a test with nothing to
 * hold. The real function still does the work; this only keeps the promise.
 */
const warms = vi.hoisted(() => ({ started: [] as Array<Promise<void>> }));

vi.mock("./buildResults", async (importOriginal) => {
  const real = await importOriginal<typeof import("./buildResults")>();
  return {
    ...real,
    warmSources: (sources: Parameters<typeof real.warmSources>[0]) => {
      const done = real.warmSources(sources);
      warms.started.push(done);
      return done;
    },
  };
});

/** The overlay's arrangement, down to the part this is about: `indexing` is
 *  true until the app list comes back, which is what puts the hint row on
 *  screen when the pool is not ready. */
function Harness() {
  const refreshKey = useRefresh();
  const [apps, setApps] = useState<AppEntry[]>([]);
  const [indexing, setIndexing] = useState(true);
  const [query, setQuery] = useState("");

  useEffect(() => {
    let live = true;
    void (async () => {
      const { indexApps } = await import("./commands");
      const list = await indexApps();
      if (!live) return;
      setApps(list);
      setIndexing(false);
    })();
    return () => {
      live = false;
    };
  }, [refreshKey]);

  return (
    <SearchBar
      apps={apps}
      commands={[]}
      recents={[]}
      usage={{}}
      indexing={indexing}
      query={query}
      onQueryChange={setQuery}
      addMode={false}
      onPin={() => {}}
      onOpenSettings={() => {}}
      inputRef={createRef<HTMLInputElement>()}
    />
  );
}

const rowNames = () =>
  screen.queryAllByRole("option").map((row) => within(row).getByRole("button").textContent ?? "");

beforeEach(() => {
  calls.list.length = 0;
  warms.started.length = 0;
  resetActionCache();
});

afterEach(cleanup);

describe("SI-87: warm before the first query", () => {
  it("takes the round trips on the showing, and answers the first keystroke without a hint", async () => {
    render(
      <MotionProvider name="instant">
        <RefreshProvider>
          <Harness />
        </RefreshProvider>
      </MotionProvider>,
    );

    // The showing is announced, exactly as `hide.ts` and Rust announce one.
    await act(async () => {
      window.dispatchEvent(new CustomEvent(VISIBILITY_EVENT, { detail: true }));
    });

    await waitFor(() => expect(warms.started.length).toBeGreaterThan(0));
    await act(async () => {
      await Promise.all(warms.started);
    });

    // The action source's two COM round-trips (SI-19) are behind us before a
    // key is pressed, which is the whole of SI-87.
    expect(calls.list).toContain("list_audio_devices");
    expect(calls.list).toContain("list_toggles");
    const beforeTyping = calls.list.length;

    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "c" } });

    await waitFor(() => expect(rowNames().some((n) => n.includes("Google Chrome"))).toBe(true));
    expect((input as HTMLInputElement).value).toBe("c");
    expect(rowNames().some((n) => n.includes("Indexing apps"))).toBe(false);
    expect(calls.list.slice(beforeTyping)).not.toContain("list_audio_devices");
  });
});
