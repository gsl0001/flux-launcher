// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import PinStrip from "./PinStrip";
import type { AppEntry } from "../lib/commands";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));
vi.mock("../lib/hide", () => ({ default: () => {} }));
vi.mock("../lib/notify", () => ({ useNotify: () => () => {} }));

afterEach(cleanup);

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

  it("renders nothing at all with no pins", () => {
    const { container } = render(<PinStrip apps={apps} indexing={false} pins={[]} />);
    expect(container.innerHTML).toBe("");
  });
});
