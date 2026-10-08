// @vitest-environment jsdom
//
// KB-12's other half: the page a user reads actually shows every key in the
// fixture. The diff against the bindings is in `SearchBar.keys.test.tsx`; this
// is the half that catches a help page that renders four of six sections.

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { KeysHelp } from "./About";
import KEYS from "../../lib/keys.json";

vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "1.0.0" }));
vi.mock("@tauri-apps/api/path", () => ({
  appDataDir: async () => "C:\\Users\\me\\AppData\\Roaming\\flux\\",
  join: async (...parts: string[]) => parts.join(""),
}));

afterEach(cleanup);

describe("KB-12: the in-app help", () => {
  it("shows every key, its label and what it does", () => {
    render(<KeysHelp />);
    for (const section of KEYS.sections) {
      expect(screen.getByRole("heading", { name: section.title })).toBeTruthy();
      for (const key of section.keys) {
        // Both halves of the row: a chip with nothing beside it teaches nobody
        // anything, and a sentence with no key is not help.
        expect(screen.getAllByText(key.label).length).toBeGreaterThan(0);
        expect(screen.getAllByText(key.effect).length).toBeGreaterThan(0);
      }
    }
  });

  it("shows the Enter matrix as a table, one row per kind", () => {
    render(<KeysHelp />);
    const table = screen.getByRole("table");
    for (const row of KEYS.enter.rows) {
      const line = within(table).getByRole("row", { name: new RegExp(`^${row.kind} `) });
      expect(within(line).getByText(row.enter)).toBeTruthy();
    }
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
      "Row",
      "Enter",
      "Shift+Enter",
      "Ctrl+Enter",
    ]);
  });

  it("shows the nine Esc layers in order", () => {
    render(<KeysHelp />);
    const layers = screen.getAllByRole("listitem").map((item) => item.textContent);
    expect(layers).toEqual(KEYS.escape.layers);
  });
});
