// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_STATE } from "../state";
import { Controls } from "./Controls";

afterEach(cleanup);

const setup = (reported: Record<string, string> | null = null, state = DEFAULT_STATE) => {
  const onChange = vi.fn();
  render(<Controls state={state} onChange={onChange} reported={reported as never} />);
  return onChange;
};

describe("Controls (the Theme tab)", () => {
  it("has a labelled group for each kind of control", () => {
    setup();
    for (const name of ["Theme", "Palette", "Type", "Shape"]) expect(screen.getByRole("group", { name })).toBeTruthy();
  });

  it("names and describes the theme, and picks a base", () => {
    const onChange = setup();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Warm Ember" } });
    fireEvent.change(screen.getByLabelText("Hint"), { target: { value: "Dark and warm" } });
    fireEvent.change(screen.getByLabelText("Base theme"), { target: { value: "carbon" } });
    const calls = onChange.mock.calls.map((c) => c[0]);
    expect(calls[0].name).toBe("Warm Ember");
    expect(calls[1].hint).toBe("Dark and warm");
    expect(calls[2]).toEqual(expect.objectContaining({ base: "carbon" }));
  });

  it("starts a colour from what the base paints, and sets it on change", () => {
    const onChange = setup({ "--w-bg": "rgb(16, 32, 48)" });
    const picker = screen.getByLabelText("Card fill") as HTMLInputElement;
    expect(picker.value).toBe("#102030");
    fireEvent.change(picker, { target: { value: "#ffffff" } });
    expect(onChange.mock.calls[0][0].colors).toEqual({ "--w-bg": "#ffffff" });
  });

  it("falls back to black for a colour nothing reports", () => {
    setup();
    expect((screen.getByLabelText("Accent") as HTMLInputElement).value).toBe("#000000");
  });

  it("warns when text falls below 4.5:1 against the card fill", () => {
    setup(null, { ...DEFAULT_STATE, colors: { "--w-bg": "#777777", "--w-text": "#888888" } });
    expect(screen.getByText(/below 4\.5:1/)).toBeTruthy();
    expect(screen.getByLabelText("Text").getAttribute("aria-describedby")).toBeTruthy();
  });

  it("says nothing when the contrast is enough", () => {
    setup(null, { ...DEFAULT_STATE, colors: { "--w-bg": "#000000", "--w-text": "#ffffff" } });
    expect(screen.queryByText(/below/)).toBeNull();
  });

  it("goes back to the base for one colour", () => {
    const onChange = setup(null, { ...DEFAULT_STATE, colors: { "--accent": "#ff0000" } });
    expect(screen.queryByRole("button", { name: "Use base for Card fill" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Use base for Accent" }));
    expect(onChange.mock.calls[0][0].colors).toEqual({});
  });

  it("sets fonts, edge and backdrop", () => {
    const onChange = setup();
    fireEvent.change(screen.getByLabelText("Text face"), { target: { value: "Geist Variable" } });
    fireEvent.change(screen.getByLabelText("Edge"), { target: { value: "glow" } });
    fireEvent.change(screen.getByLabelText("Backdrop"), { target: { value: "deep" } });
    const calls = onChange.mock.calls.map((c) => c[0]);
    expect(calls[0].fonts).toEqual({ text: "Geist Variable" });
    expect(calls[1].edge).toBe("glow");
    expect(calls[2].backdrop).toBe("deep");
  });

  it("clears a font when set back to the base", () => {
    const onChange = setup(null, { ...DEFAULT_STATE, fonts: { text: "Geist Variable" } });
    fireEvent.change(screen.getByLabelText("Text face"), { target: { value: "" } });
    expect(onChange.mock.calls[0][0].fonts).toEqual({});
  });

  it("sets the corner radius, or leaves it to the base", () => {
    const onChange = setup();
    const range = screen.getByLabelText("Corner radius") as HTMLInputElement;
    expect(range.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("Corner radius from base"));
    expect(onChange.mock.calls[0][0].radius).toBe(12);
    cleanup();
    const again = setup(null, { ...DEFAULT_STATE, radius: 8 });
    fireEvent.change(screen.getByLabelText("Corner radius"), { target: { value: "20" } });
    expect(again.mock.calls[0][0].radius).toBe(20);
    fireEvent.click(screen.getByLabelText("Corner radius from base"));
    expect(again.mock.calls[1][0].radius).toBeNull();
  });

  it("leaves card shapes and grids to the Layout tab", () => {
    setup();
    expect(screen.queryByLabelText("clock shape")).toBeNull();
    expect(screen.queryByRole("group", { name: "Sheet layout" })).toBeNull();
  });
});
