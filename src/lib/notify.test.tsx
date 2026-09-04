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

vi.mock("./RefreshProvider", () => ({ useRefresh: () => 0 }));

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

beforeEach(() => {
  events.handlers.clear();
  events.unlistened = 0;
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

  /** Half of a contract with `notices.rs`, whose own test pins the same
   *  literal; a rename on one side alone loses every notice silently. */
  it("names the channels Rust emits on", () => {
    expect([...NOTICE_EVENTS]).toEqual(["flux://notice", "clipboard://notice"]);
  });
});
