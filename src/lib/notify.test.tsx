// @vitest-environment jsdom
//
// FR-4's frontend half: the one subscription behind every notice Rust raises.
//
// Two channels reach one strip. They are separate on the Rust side because
// separate subsystems raise them — `audio_devices.rs` and the paste queue on
// `flux://notice`, the clipboard store on `clipboard://notice` — and one here,
// because a user reads one strip.

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NotifyProvider, NotifyStrip } from "./notify";
import { MotionProvider } from "./MotionProvider";
import { NOTICE_EVENTS } from "./commands";

const events = vi.hoisted(() => ({
  handlers: new Map<string, Array<(event: { payload: unknown }) => void>>(),
  unlistened: 0,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, handler: (event: { payload: unknown }) => void) => {
    const existing = events.handlers.get(name) ?? [];
    existing.push(handler);
    events.handlers.set(name, existing);
    return () => {
      events.unlistened += 1;
      events.handlers.set(name, (events.handlers.get(name) ?? []).filter((h) => h !== handler));
    };
  },
}));

/**
 * The real hook's shape rather than a constant: a showing is what clears the
 * strip, and what this file pins is what happens when a showing and a notice
 * arrive together. `flux:visibility`, dispatched by the test, stands in for the
 * event Rust emits immediately before it flushes the notice queue.
 */
vi.mock("./RefreshProvider", async () => {
  const { useEffect, useState } = await import("react");
  return {
    useRefresh: () => {
      const [key, setKey] = useState(0);
      useEffect(() => {
        const bump = () => setKey((n) => n + 1);
        window.addEventListener("flux:visibility", bump);
        return () => window.removeEventListener("flux:visibility", bump);
      }, []);
      return key;
    },
  };
});

/** The snippet store's one-message queue, as the bridge would answer it. */
const queued = vi.hoisted(() => ({
  message: null as string | null,
  taken: 0,
  fail: false,
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string) => {
    if (cmd !== "snippets_take_notice") return null;
    queued.taken += 1;
    if (queued.fail) throw new Error("the bridge is gone");
    // Destructive, exactly as Rust's is: a second showing gets nothing.
    const message = queued.message;
    queued.message = null;
    return message;
  },
}));

const show = () =>
  render(
    <MotionProvider name="instant">
      <NotifyProvider>
        <NotifyStrip />
      </NotifyProvider>
    </MotionProvider>,
  );

const emit = async (channel: string, payload: unknown) => {
  await act(async () => {
    for (const handler of events.handlers.get(channel) ?? []) handler({ payload });
  });
};

/** Every pending frame, timer and exit animation, so what is on screen after
 *  this is what the user would be looking at. */
const settled = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });

beforeEach(() => {
  events.handlers.clear();
  events.unlistened = 0;
  queued.message = null;
  queued.taken = 0;
  queued.fail = false;
});

afterEach(cleanup);

describe("the notice channel (FR-4)", () => {
  it("subscribes to both channels exactly once", async () => {
    show();
    await waitFor(() => expect(events.handlers.size).toBe(NOTICE_EVENTS.length));
    for (const channel of NOTICE_EVENTS) {
      expect(events.handlers.get(channel)).toHaveLength(1);
    }
  });

  it("renders a queued failure from Rust in the same strip as every other one", async () => {
    show();
    await waitFor(() => expect(events.handlers.size).toBe(NOTICE_EVENTS.length));

    // The shape FR-4 queues: the message, aged, so it reads as a past problem
    // rather than a current one.
    await emit("flux://notice", "2 minutes ago — could not paste into Notepad");
    expect(screen.getByRole("alert").textContent).toContain(
      "2 minutes ago — could not paste into Notepad",
    );

    await emit("clipboard://notice", "Flux could not decrypt its clipboard history");
    expect(screen.getByRole("alert").textContent).toContain("could not decrypt");
  });

  /** `String(payload)` on an object puts `[object Object]` in front of the
   *  user, which is worse than the silence it would replace. */
  it("drops a payload that is not a message", async () => {
    show();
    await waitFor(() => expect(events.handlers.size).toBe(NOTICE_EVENTS.length));

    await emit("flux://notice", { unexpected: true });
    await emit("flux://notice", "");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("drops its listeners when the tree goes away", async () => {
    const view = show();
    await waitFor(() => expect(events.handlers.size).toBe(NOTICE_EVENTS.length));
    view.unmount();
    expect(events.unlistened).toBe(NOTICE_EVENTS.length);
  });

  /**
   * `show_overlay` emits the visibility event and flushes the notice queue back
   * to back, so both land in one React batch — and the clear keyed on the
   * showing used to wipe the message that showing existed to deliver.
   */
  it("keeps a notice that arrives with the showing that carries it", async () => {
    show();
    await waitFor(() => expect(events.handlers.size).toBe(NOTICE_EVENTS.length));

    await act(async () => {
      window.dispatchEvent(new CustomEvent("flux:visibility", { detail: true }));
      for (const handler of events.handlers.get("flux://notice") ?? []) {
        handler({ payload: "2 minutes ago — could not paste into Notepad" });
      }
    });
    // Past any exit animation the strip would be playing if it had been
    // cleared: still on screen is the assertion, so it has to be still on
    // screen once everything has settled.
    await settled();

    expect(screen.getByRole("alert").textContent).toContain("could not paste into Notepad");
  });

  /** The other half, unchanged: a failure belongs to the showing it happened
   *  in, and the *next* showing is not still complaining about it. */
  it("clears a notice from the showing before", async () => {
    show();
    await waitFor(() => expect(events.handlers.size).toBe(NOTICE_EVENTS.length));

    await emit("flux://notice", "could not paste into Notepad");
    expect(screen.getByRole("alert")).toBeTruthy();

    await act(async () => {
      window.dispatchEvent(new CustomEvent("flux:visibility", { detail: true }));
    });
    await settled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  /** Half of a contract with `notices.rs`, whose own test pins the same
   *  literal; a rename on one side alone loses every notice silently. */
  it("names the channels Rust emits on", () => {
    expect([...NOTICE_EVENTS]).toEqual(["flux://notice", "clipboard://notice"]);
  });
});

/**
 * The snippet store's queue (§3.4, SN-3, SN-7, SN-12).
 *
 * `snippets_take_notice` is destructive, so there is exactly one consumer. It
 * existed on both sides of the bridge and was called by nothing, which meant a
 * corrupt store, a placeholder that would not resolve and a collapsed trigger
 * were all recorded and never shown.
 */
describe("the snippet notice queue", () => {
  it("drains on every showing, into the same strip", async () => {
    queued.message = "Flux could not read your snippets file; it has been reset.";
    show();

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("could not read your snippets file"),
    );
    expect(queued.taken).toBe(1);
  });

  it("says nothing when the queue is empty", async () => {
    queued.message = null;
    show();
    await act(async () => {});
    expect(screen.queryByRole("alert")).toBeNull();
    // Still asked: an empty queue is a cheap call, and skipping it would need
    // state saying whether there might be one, which is the queue again.
    expect(queued.taken).toBe(1);
  });

  /** A queue that will not drain is not worth a strip of its own — that would
   *  be a message about the message channel. */
  it("survives a bridge that rejects", async () => {
    queued.fail = true;
    show();
    await act(async () => {});
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
