// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import RecentFiles from "./RecentFiles";
import type { AppEntry, RecentFile } from "../lib/commands";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));
vi.mock("../lib/hide", () => ({ default: () => {} }));
vi.mock("../lib/notify", () => ({ useNotify: () => () => {} }));

afterEach(cleanup);

const apps: AppEntry[] = [
  { name: "Claude", path: "C:\\claude.exe", target: "C:\\claude.exe", icon: null, kind: "win32" },
];
const files: RecentFile[] = [
  { name: "notes.txt", path: "C:\\notes.txt", icon: null, last_used_ms: 300, kind: "file" },
  { name: "Downloads", path: "C:\\Downloads", icon: null, last_used_ms: 100, kind: "folder" },
];
const usage = { "app:C:\\claude.exe": { count: 4, last_used_ms: 200 } };

describe("the recents card", () => {
  it("shows apps, folders and files, newest first", () => {
    render(<RecentFiles files={files} apps={apps} usage={usage} loaded />);

    const rows = screen.getAllByRole("listitem");
    expect(rows.map((r) => within(r).getByRole("button").textContent)).toEqual([
      expect.stringContaining("notes.txt"),
      expect.stringContaining("Claude"),
      expect.stringContaining("Downloads"),
    ]);
  });

  it("says which rows are folders", () => {
    render(<RecentFiles files={files} apps={apps} usage={usage} loaded />);

    expect(screen.getByLabelText("Open folder Downloads")).toBeTruthy();
    expect(screen.getByLabelText("Open file notes.txt")).toBeTruthy();
    expect(screen.getByLabelText("Launch Claude")).toBeTruthy();
  });
});
