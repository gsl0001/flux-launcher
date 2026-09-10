// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import QuickActions, { orderToggles } from "./QuickActions";
import type { ToggleInfo } from "../lib/commands";

/**
 * QT-1, QT-2 and QT-4, over a fake `list_toggles`.
 *
 * Visibility is stubbed rather than provided, because the real
 * `RefreshProvider` probes the Tauri window to decide whether the overlay is
 * up and the whole point of `useVisiblePoll` is that it does not tick while it
 * is down. These tests are about the polling behaviour, so the overlay is
 * pinned up.
 */
vi.mock("../lib/RefreshProvider", () => ({
  useVisibility: () => true,
  useRefresh: () => 0,
  useIsShowing: () => () => true,
  useRecheckVisibility: () => () => {},
}));

let toggles: ToggleInfo[] = [];
const calls: Array<{ cmd: string; args: unknown }> = [];
let setOutcome: unknown = { status: "ok" };

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: unknown) => {
    calls.push({ cmd, args });
    if (cmd === "list_toggles") return toggles;
    if (cmd === "set_toggle") return setOutcome;
    if (cmd === "get_audio_state") return { volume: 0.5, muted: false, mic_muted: false };
    return null;
  },
}));

const toggle = (over: Partial<ToggleInfo>): ToggleInfo => ({
  id: "wifi",
  label: "Wi-Fi",
  group: "radio",
  on: true,
  available: true,
  unavailable_reason: null,
  ...over,
});

beforeEach(() => {
  calls.length = 0;
  setOutcome = { status: "ok" };
  toggles = [
    toggle({ id: "wifi", label: "Wi-Fi", on: true }),
    toggle({ id: "bluetooth", label: "Bluetooth", on: false }),
    toggle({ id: "dark_mode", label: "Dark mode", group: "appearance", on: true }),
  ];
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("QT-1, draw order", () => {
  /** The config's list is the draw order. */
  it("draws the named toggles in the order the config names them", () => {
    const ordered = orderToggles(toggles, ["dark_mode", "wifi", "bluetooth"]);
    expect(ordered.map((t) => t.id)).toEqual(["dark_mode", "wifi", "bluetooth"]);
  });

  /** A toggle the list does not name still draws, after the ones it does — a
   *  config from an older build must not make a new toggle invisible. */
  it("draws an unnamed toggle after the named ones", () => {
    const ordered = orderToggles(toggles, ["bluetooth"]);
    expect(ordered.map((t) => t.id)).toEqual(["bluetooth", "wifi", "dark_mode"]);
  });

  /** An id in the list that no toggle answers to finds no tile, rather than
   *  being an error or leaving a gap. */
  it("ignores an id that no toggle answers to", () => {
    const ordered = orderToggles(toggles, ["night_light", "wifi"]);
    expect(ordered.map((t) => t.id)).toEqual(["wifi", "bluetooth", "dark_mode"]);
  });

  it("renders the tiles in that order", async () => {
    render(<QuickActions quickToggles={["dark_mode", "bluetooth", "wifi"]} />);
    await screen.findByRole("button", { name: /^Wi-Fi,/ });

    const names = screen
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label") ?? "")
      .filter((n) => /^(Wi-Fi|Bluetooth|Dark mode),/.test(n));
    expect(names.map((n) => n.split(",")[0])).toEqual(["Dark mode", "Bluetooth", "Wi-Fi"]);
  });
});

describe("QT-1, state", () => {
  /** The tile reflects the state rather than being a fire-and-forget button. */
  it("reports each toggle's state in its accessible name and aria-pressed", async () => {
    render(<QuickActions quickToggles={["wifi", "bluetooth"]} />);

    const wifi = await screen.findByRole("button", { name: "Wi-Fi, on" });
    expect(wifi.getAttribute("aria-pressed")).toBe("true");
    const bt = screen.getByRole("button", { name: "Bluetooth, off" });
    expect(bt.getAttribute("aria-pressed")).toBe("false");
  });

  /** `on: null` is never drawn as "off" — that is a claim the user might act on. */
  it("says the state is unknown rather than calling it off", async () => {
    toggles = [toggle({ id: "wifi", label: "Wi-Fi", on: null })];
    render(<QuickActions quickToggles={["wifi"]} />);

    const wifi = await screen.findByRole("button", { name: "Wi-Fi, state unknown" });
    expect(wifi.hasAttribute("aria-pressed")).toBe(false);
  });

  /** QT-1: an external change is reflected on the next 2 s poll. */
  it("picks up an external change on the next poll", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<QuickActions quickToggles={["wifi"]} />);
    await screen.findByRole("button", { name: "Wi-Fi, on" });

    toggles = [toggle({ id: "wifi", label: "Wi-Fi", on: false })];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });

    expect(screen.getByRole("button", { name: "Wi-Fi, off" })).toBeTruthy();
  });

  /** And not one tick more often than that. */
  it("does not poll faster than the 2 s interval", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<QuickActions quickToggles={["wifi"]} />);
    await screen.findByRole("button", { name: "Wi-Fi, on" });

    const before = calls.filter((c) => c.cmd === "list_toggles").length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(calls.filter((c) => c.cmd === "list_toggles").length).toBe(before);
  });
});

describe("QT-4, unavailable and failure", () => {
  /** The reason goes in `title` *and* in an `aria-describedby` target. */
  it("puts the unavailable reason where both a pointer and a screen reader find it", async () => {
    toggles = [
      toggle({
        id: "wifi",
        label: "Wi-Fi",
        on: null,
        available: false,
        unavailable_reason: "Group policy blocks the radio on this machine.",
      }),
    ];
    render(<QuickActions quickToggles={["wifi"]} />);

    const tile = await screen.findByRole("button", { name: "Wi-Fi — unavailable" });
    expect(tile.hasAttribute("disabled")).toBe(true);
    expect(tile.getAttribute("title")).toBe("Group policy blocks the radio on this machine.");

    const describedBy = tile.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent).toBe(
      "Group policy blocks the radio on this machine.",
    );
  });

  /** QT-4: never confirms — the press goes straight through. */
  it("sets the toggle with no confirm dialog", async () => {
    render(<QuickActions quickToggles={["bluetooth"]} />);
    fireEvent.click(await screen.findByRole("button", { name: "Bluetooth, off" }));

    await waitFor(() => expect(calls.filter((c) => c.cmd === "set_toggle").length).toBe(1));
    expect(calls.find((c) => c.cmd === "set_toggle")?.args).toEqual({ id: "bluetooth", on: true });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  /** QT-4: always reports. A refusal names the toggle and the reason. */
  it("reports a refusal rather than leaving the tile looking changed", async () => {
    setOutcome = {
      status: "unsupported",
      id: "focus_assist",
      message: "Windows lets Flux read Focus assist but not change it.",
    };
    toggles = [toggle({ id: "focus_assist", label: "Focus assist", group: "experimental", on: true })];
    render(<QuickActions quickToggles={["focus_assist"]} />);

    fireEvent.click(await screen.findByRole("button", { name: "Focus assist, on" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "set_toggle").length).toBe(1));
    // The optimistic state is dropped, so the next poll's answer stands.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Focus assist, on" })).toBeTruthy(),
    );
  });
});

describe("QT-2, the experimental pair", () => {
  /**
   * The gate is Rust's — `toggles::init` is seeded with the flag and
   * `list_toggles` omits the pair when it is off — so the card draws exactly
   * what it is given, and this pins that it adds nothing of its own.
   */
  it("draws no experimental tile when the backend sends none", async () => {
    render(<QuickActions quickToggles={["wifi", "night_light", "focus_assist"]} />);
    await screen.findByRole("button", { name: "Wi-Fi, on" });

    expect(screen.queryByRole("button", { name: /Night light/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Focus assist/ })).toBeNull();
  });

  it("draws them when the backend sends them", async () => {
    toggles = [
      ...toggles,
      toggle({ id: "night_light", label: "Night light", group: "experimental", on: false }),
    ];
    render(<QuickActions quickToggles={["night_light"]} />);
    expect(await screen.findByRole("button", { name: "Night light, off" })).toBeTruthy();
  });
});

describe("nothing to draw", () => {
  it("draws no toggle row at all when there are no toggles", async () => {
    toggles = [];
    render(<QuickActions quickToggles={["wifi"]} />);
    await waitFor(() => expect(calls.some((c) => c.cmd === "list_toggles")).toBe(true));
    expect(screen.queryByRole("button", { name: /^Wi-Fi/ })).toBeNull();
  });
});
