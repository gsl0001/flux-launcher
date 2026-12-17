// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GridEditor } from "./GridEditor";

afterEach(cleanup);

describe("GridEditor", () => {
  it("is a group named after its grid", () => {
    render(<GridEditor gridKey="clock" grid={null} onChange={() => {}} />);
    expect(screen.getByRole("group", { name: "clock card layout" })).toBeTruthy();
    cleanup();
    render(<GridEditor gridKey="workbench" grid={null} onChange={() => {}} />);
    expect(screen.getByRole("group", { name: "Workbench layout" })).toBeTruthy();
  });

  it("edits a cell from the keyboard-operable select", () => {
    const onChange = vi.fn();
    render(<GridEditor gridKey="sheet" grid={null} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("Row 1, column 1"), { target: { value: "search" } });
    expect(onChange).toHaveBeenCalledWith([["search"], ["search"], ["preview"], ["pins"], ["recent"], ["status"]]);
  });

  it("adds a column and a row, within the limits", () => {
    const onChange = vi.fn();
    render(<GridEditor gridKey="clock" grid={[["time"]]} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Add column" }));
    expect(onChange).toHaveBeenLastCalledWith([["time", "."]]);
    fireEvent.click(screen.getByRole("button", { name: "Add row" }));
    expect(onChange).toHaveBeenLastCalledWith([["time"], ["."]]);
    expect((screen.getByRole("button", { name: "Remove last row" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Remove last column" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("removes the last row and column, and stops adding at the limits", () => {
    const onChange = vi.fn();
    const wide = [["time", ".", ".", "."]];
    const tall = Array.from({ length: 8 }, () => ["time"]);
    render(<GridEditor gridKey="clock" grid={wide} onChange={onChange} />);
    expect((screen.getByRole("button", { name: "Add column" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Remove last column" }));
    expect(onChange).toHaveBeenLastCalledWith([["time", ".", "."]]);
    cleanup();
    render(<GridEditor gridKey="clock" grid={tall} onChange={onChange} />);
    expect((screen.getByRole("button", { name: "Add row" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Remove last row" }));
    expect((onChange.mock.calls[onChange.mock.calls.length - 1][0] as string[][]).length).toBe(7);
  });

  it("has no track buttons for the Workbench", () => {
    render(<GridEditor gridKey="workbench" grid={null} onChange={() => {}} />);
    expect(screen.queryByRole("button", { name: "Add column" })).toBeNull();
    expect(screen.getAllByRole("combobox")).toHaveLength(49);
  });

  it("says when an area is not a rectangle", () => {
    render(<GridEditor gridKey="sheet" grid={[["search", "pins"], ["pins", "search"]]} onChange={() => {}} />);
    expect(screen.getByRole("alert").textContent).toMatch(/is not a rectangle/);
  });

  it("lists regions that are not placed", () => {
    render(<GridEditor gridKey="clock" grid={[["time"]]} onChange={() => {}} />);
    expect(screen.getByText(/Not placed: date, detail/)).toBeTruthy();
  });

  it("resets to Flux's", () => {
    const onChange = vi.fn();
    render(<GridEditor gridKey="sheet" grid={[["search"]]} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Reset to Flux's" }));
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it("sets a cell by dragging a region chip onto it", () => {
    const onChange = vi.fn();
    const { container } = render(<GridEditor gridKey="sheet" grid={null} onChange={onChange} />);
    const chip = container.querySelector('[data-region-chip="pins"]')!;
    expect(chip.getAttribute("aria-hidden")).toBe("true");
    const cell = container.querySelector('[data-cell="0,0"]')!;
    document.elementFromPoint = () => cell;
    fireEvent.pointerDown(chip, { clientX: 1, clientY: 1 });
    fireEvent.pointerUp(document, { clientX: 5, clientY: 5 });
    expect(onChange).toHaveBeenCalledWith([["pins"], ["search"], ["preview"], ["pins"], ["recent"], ["status"]]);
  });

  it("ignores a drag that is released away from every cell", () => {
    const onChange = vi.fn();
    const { container } = render(<GridEditor gridKey="sheet" grid={null} onChange={onChange} />);
    const chip = container.querySelector('[data-region-chip="pins"]')!;
    document.elementFromPoint = () => document.body;
    fireEvent.pointerDown(chip);
    fireEvent.pointerUp(document);
    expect(onChange).not.toHaveBeenCalled();
  });
});
