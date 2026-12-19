// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_STATE } from "../state";
import { LayoutTab } from "./LayoutTab";

afterEach(cleanup);

const setup = (state = DEFAULT_STATE) => {
  const onChange = vi.fn();
  render(<LayoutTab state={state} onChange={onChange} />);
  return onChange;
};

describe("LayoutTab", () => {
  it("has the grids, then the card shapes", () => {
    setup();
    const layouts = screen.getByRole("group", { name: "Layouts" });
    const cards = screen.getByRole("group", { name: "Cards" });
    expect(layouts.compareDocumentPosition(cards) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("sets and clears a card's shape", () => {
    const onChange = setup();
    fireEvent.change(screen.getByLabelText("clock shape"), { target: { value: "circle" } });
    expect(onChange.mock.calls[0][0].shapes).toEqual({ clock: "circle" });
    cleanup();
    const again = setup({ ...DEFAULT_STATE, shapes: { clock: "circle" } });
    fireEvent.change(screen.getByLabelText("clock shape"), { target: { value: "" } });
    expect(again.mock.calls[0][0].shapes).toEqual({});
  });

  it("writes a grid into the state, and removes it again on reset", () => {
    const onChange = setup({ ...DEFAULT_STATE, cards: { clock: [["time"]] } });
    const sheet = screen.getByRole("group", { name: "Sheet layout" });
    fireEvent.change(within(sheet).getByLabelText("Row 1, column 1"), { target: { value: "search" } });
    expect(onChange.mock.calls[0][0].sheet[0]).toEqual(["search"]);
    const clock = screen.getByRole("group", { name: "clock card layout" });
    fireEvent.click(within(clock).getByRole("button", { name: "Reset to Flux's" }));
    expect(onChange.mock.calls[1][0].cards).toEqual({});
    fireEvent.click(within(screen.getByRole("group", { name: "Workbench layout" })).getByRole("button", { name: "Reset to Flux's" }));
    expect(onChange.mock.calls[2][0].workbench).toBeNull();
  });
});
