// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PartKey } from "../parts";
import { PartsTree } from "./PartsTree";

afterEach(cleanup);

const LAUNCHER: PartKey[] = ["launcher/field", "launcher/field-input"];
const CARDS: PartKey[] = ["clock/card", "clock/time", "clock/date", "system/card"];

const setup = ({ own = new Set<PartKey>(), selected = null }: { own?: Set<PartKey>; selected?: PartKey | null } = {}) => {
  const onPick = vi.fn();
  const onHover = vi.fn();
  render(<PartsTree launcher={LAUNCHER} cards={CARDS} own={own} selected={selected} onPick={onPick} onHover={onHover} />);
  return { onPick, onHover };
};
const groupName = (el: HTMLElement) => document.getElementById(el.getAttribute("aria-labelledby") ?? "")?.textContent;

describe("PartsTree", () => {
  it("lists the launcher, then the nine cards in contract order", () => {
    setup();
    expect(screen.getAllByRole("treeitem").map(groupName)).toEqual([
      "Launcher", "Clock", "System", "Launch", "Recent", "Weather", "Audio", "Tools", "Tasks", "Workspaces",
    ]);
    expect(screen.getAllByRole("treeitem").filter((el) => el.tabIndex === 0)).toHaveLength(1);
  });

  it("shows only the parts each preview renders", () => {
    setup();
    fireEvent.click(screen.getByText("Clock"));
    const clock = screen.getByRole("treeitem", { name: "Clock" });
    expect(clock.getAttribute("aria-expanded")).toBe("true");
    expect(within(clock).getAllByRole("treeitem").map((el) => el.textContent)).toEqual(["card", "time", "date"]);
  });

  it("moves with the arrow keys, opens with Right and picks with Enter", () => {
    const { onPick } = setup();
    const launcher = screen.getByRole("treeitem", { name: "Launcher" });
    launcher.focus();
    fireEvent.keyDown(launcher, { key: "ArrowDown" });
    const clock = screen.getByRole("treeitem", { name: "Clock" });
    expect(document.activeElement).toBe(clock);
    fireEvent.keyDown(clock, { key: "ArrowRight" });
    expect(clock.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(clock, { key: "ArrowRight" });
    const card = screen.getByRole("treeitem", { name: "card" });
    expect(document.activeElement).toBe(card);
    fireEvent.keyDown(card, { key: "ArrowDown" });
    const time = screen.getByRole("treeitem", { name: "time" });
    expect(document.activeElement).toBe(time);
    fireEvent.keyDown(time, { key: "Enter" });
    expect(onPick).toHaveBeenCalledWith("clock/time");
    fireEvent.keyDown(time, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(clock);
    fireEvent.keyDown(clock, { key: "ArrowLeft" });
    expect(clock.getAttribute("aria-expanded")).toBe("false");
  });

  it("outlines a part while the pointer is over its row", () => {
    const { onHover, onPick } = setup();
    fireEvent.click(screen.getByText("Clock"));
    const row = screen.getByText("time").parentElement!;
    fireEvent.mouseMove(row);
    fireEvent.mouseMove(row);
    expect(onHover.mock.calls).toEqual([["clock/time"]]);
    fireEvent.mouseLeave(row);
    expect(onHover).toHaveBeenLastCalledWith(null);
    fireEvent.click(row);
    expect(onPick).toHaveBeenCalledWith("clock/time");
  });

  it("outlines nothing when a row moves under a pointer that stays still", () => {
    // A resize slides rows under the pointer: the browser sends enter and leave, never a move.
    const { onHover } = setup();
    fireEvent.click(screen.getByText("Clock"));
    const row = screen.getByText("time").parentElement!;
    fireEvent.mouseEnter(row);
    fireEvent.mouseLeave(row);
    expect(onHover).not.toHaveBeenCalled();
  });

  it("outlines the row again on the next move after the selection changes", () => {
    // Escape clears the outline with the pointer still on the row; moving it shows the outline again.
    const onHover = vi.fn();
    const tree = (selected: PartKey | null) => (
      <PartsTree launcher={LAUNCHER} cards={CARDS} own={new Set()} selected={selected} onPick={vi.fn()} onHover={onHover} />
    );
    const { rerender } = render(tree("clock/time"));
    const row = screen.getByText("time").parentElement!;
    fireEvent.mouseMove(row);
    rerender(tree(null));
    fireEvent.mouseMove(row);
    expect(onHover.mock.calls).toEqual([["clock/time"], ["clock/time"]]);
  });

  it("marks the parts that have their own settings", () => {
    setup({ own: new Set<PartKey>(["clock/time"]) });
    fireEvent.click(screen.getByText("Clock"));
    expect(screen.getByRole("treeitem", { name: "time (own settings)" })).toBeTruthy();
    expect(screen.getByRole("treeitem", { name: "date" })).toBeTruthy();
  });

  it("opens the picked part's group and marks it selected", () => {
    setup({ selected: "clock/date" });
    expect(screen.getByRole("treeitem", { name: "date" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("treeitem", { name: "time" }).getAttribute("aria-selected")).toBe("false");
  });
});
