// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import axe from "axe-core";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import RowActions, { type RowAction } from "./RowActions";
import { MotionProvider } from "../lib/MotionProvider";

afterEach(cleanup);

const actions: RowAction[] = [
  { label: "Launch", chord: null, run: vi.fn() },
  { label: "Open the folder", chord: "Shift+Enter", run: vi.fn() },
  { label: "Run as administrator", chord: "Ctrl+Enter", run: vi.fn() },
];

/** Focus lives on the menu container, so the harness owns `active` as SearchBar does. */
function Harness() {
  const [active, setActive] = useState(0);
  return (
    <MotionProvider name="instant">
      <RowActions
        actions={actions}
        active={active}
        onActive={setActive}
        onRun={() => {}}
        onClose={() => {}}
        subject="Chrome"
      />
    </MotionProvider>
  );
}

describe("KB-6, what the menu announces", () => {
  /**
   * The highlight is a background colour and a container that keeps focus, so
   * without `aria-activedescendant` a screen reader is told nothing at all
   * about which verb `Enter` would run.
   */
  it("names the active entry through aria-activedescendant", () => {
    render(<Harness />);
    const menu = screen.getByRole("menu", { name: "Actions for Chrome" });
    const items = screen.getAllByRole("menuitem");

    expect(menu.getAttribute("aria-activedescendant")).toBe(items[0].id);
    expect(items[0].id).toBeTruthy();

    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(menu.getAttribute("aria-activedescendant")).toBe(items[1].id);

    fireEvent.keyDown(menu, { key: "ArrowUp" });
    expect(menu.getAttribute("aria-activedescendant")).toBe(items[0].id);
  });

  /** The pointer moves the announcement too, not only the highlight. */
  it("follows the pointer as well as the arrow keys", () => {
    render(<Harness />);
    const menu = screen.getByRole("menu", { name: "Actions for Chrome" });
    const items = screen.getAllByRole("menuitem");
    fireEvent.mouseEnter(items[2]);
    expect(menu.getAttribute("aria-activedescendant")).toBe(items[2].id);
  });

  /**
   * AX-3, mechanised. The page-scale rules are off for the reason QuickLook's
   * pass turns them off: this is a fragment in a bare body, and `color-contrast`
   * needs layout jsdom does not have.
   */
  it("passes axe with no violations", async () => {
    const { container } = render(<Harness />);
    const results = await axe.run(container, {
      rules: Object.fromEntries(
        ["region", "page-has-heading-one", "landmark-one-main", "bypass", "color-contrast"].map(
          (rule) => [rule, { enabled: false }],
        ),
      ),
    });
    expect(
      results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(" | ")}`),
    ).toEqual([]);
  });
});
