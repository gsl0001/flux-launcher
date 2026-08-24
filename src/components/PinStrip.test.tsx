// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import PinStrip from "./PinStrip";
import type { AppEntry } from "../lib/commands";

const calls = vi.hoisted(() => ({ list: [] as Array<{ cmd: string; args: Record<string, unknown> }> }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    calls.list.push({ cmd, args });
    return null;
  },
}));
vi.mock("../lib/hide", () => ({ default: () => {} }));
vi.mock("../lib/notify", () => ({ useNotify: () => () => {} }));

afterEach(cleanup);
beforeEach(() => {
  calls.list.length = 0;
});

const apps: AppEntry[] = [
  { name: "Claude", path: "C:\\claude.exe", target: "C:\\claude.exe", icon: null, kind: "win32" },
];

describe("the sheet's pin strip", () => {
  it("labels each pin with its Alt digit", () => {
    render(<PinStrip apps={apps} indexing={false} pins={["C:\\claude.exe"]} />);

    const tile = screen.getByLabelText("Launch Claude (Alt+1)");
    expect(tile.textContent).toContain("1");
  });

  it("disables a pin the index no longer knows, but not mid-scan", () => {
    render(<PinStrip apps={[]} indexing={false} pins={["C:\\gone.exe"]} />);
    expect(screen.getByLabelText("Launch gone (Alt+1)")).toHaveProperty("disabled", true);

    cleanup();
    render(<PinStrip apps={[]} indexing pins={["C:\\gone.exe"]} />);
    expect(screen.getByLabelText("Launch gone (Alt+1)")).toHaveProperty("disabled", false);
  });

  it("launches the pin at the digit's position on Alt+digit", async () => {
    render(<PinStrip apps={apps} indexing={false} pins={["C:\\claude.exe"]} />);

    fireEvent.keyDown(window, { altKey: true, code: "Digit1", key: "1" });

    await waitFor(() => {
      expect(calls.list.some((c) => c.cmd === "launch_app")).toBe(true);
    });
  });

  it("renders nothing at all with no pins", () => {
    const { container } = render(<PinStrip apps={apps} indexing={false} pins={[]} />);
    expect(container.innerHTML).toBe("");
  });
});
