// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PartKey, PartStyle } from "../parts";
import type { Painted } from "../shared";
import { PartInspector } from "./PartInspector";

afterEach(cleanup);

const PAINTED: Painted = {
  color: "rgb(16, 32, 48)", background: "rgba(0, 0, 0, 0)", border: "rgb(0, 0, 0)", backdrop: "rgb(250, 250, 250)", behind: "rgb(250, 250, 250)",
  font: "Inter Variable", size: 56, weight: 600, radius: 6, opacity: 0.5,
};

const setup = (style?: PartStyle, partKey: PartKey = "clock/time", painted: Painted = PAINTED) => {
  const onChange = vi.fn();
  render(<PartInspector partKey={partKey} style={style} painted={painted} onChange={onChange} />);
  return onChange;
};
const value = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value;

describe("PartInspector", () => {
  it("starts every control from the element as drawn, each marked From theme", () => {
    setup();
    expect(value("Colour")).toBe("#102030");
    expect(value("Size")).toBe("56");
    expect(screen.getByText("56 px")).toBeTruthy();
    expect(value("Corner radius")).toBe("6");
    expect(value("Opacity")).toBe("50");
    expect(value("Weight")).toBe("");
    expect(screen.getAllByText("From theme")).toHaveLength(8);
    expect(screen.getByRole("option", { name: "From theme (600)" })).toBeTruthy();
  });

  it("sets one property, and resets it on its own", () => {
    const onChange = setup();
    fireEvent.change(screen.getByLabelText("Size"), { target: { value: "120" } });
    expect(onChange).toHaveBeenLastCalledWith({ size: 120 });
    cleanup();
    const again = setup({ size: 120, color: "#ff0000" });
    fireEvent.click(screen.getByRole("button", { name: "Reset Size" }));
    expect(again).toHaveBeenLastCalledWith({ color: "#ff0000" });
  });

  it("sizes in pixels, from 6 to 200 in steps of 1, starting at the size drawn", () => {
    const onChange = setup();
    const range = screen.getByLabelText("Size") as HTMLInputElement;
    expect([range.min, range.max, range.step]).toEqual(["6", "200", "1"]);
    fireEvent.change(range, { target: { value: "57" } });
    expect(onChange).toHaveBeenLastCalledWith({ size: 57 });
    cleanup();
    setup(undefined, "clock/time", { ...PAINTED, size: 13.6 });
    expect(value("Size")).toBe("14");
  });

  it("sets colour, border colour, font and weight", () => {
    const onChange = setup();
    fireEvent.change(screen.getByLabelText("Colour"), { target: { value: "#ff0000" } });
    fireEvent.change(screen.getByLabelText("Border colour"), { target: { value: "#00ff00" } });
    fireEvent.change(screen.getByLabelText("Font"), { target: { value: "Geist Variable" } });
    fireEvent.change(screen.getByLabelText("Weight"), { target: { value: "700" } });
    expect(onChange.mock.calls.map((c) => c[0])).toEqual([
      { color: "#ff0000" },
      { border: "#00ff00" },
      { font: "Geist Variable" },
      { weight: 700 },
    ]);
  });

  it("keeps the background's alpha when its colour changes, and writes it from the slider", () => {
    const onChange = setup({ background: "#11223380" });
    fireEvent.change(screen.getByLabelText("Background"), { target: { value: "#ffffff" } });
    expect(onChange).toHaveBeenLastCalledWith({ background: "#ffffff80" });
    fireEvent.change(screen.getByLabelText("Background opacity"), { target: { value: "100" } });
    expect(onChange).toHaveBeenLastCalledWith({ background: "#112233" });
  });

  it("makes a new background opaque", () => {
    const onChange = setup();
    fireEvent.change(screen.getByLabelText("Background"), { target: { value: "#ffffff" } });
    expect(onChange).toHaveBeenLastCalledWith({ background: "#ffffff" });
  });

  it("never offers opacity on the search field, and floors it at 20 % elsewhere", () => {
    setup(undefined, "launcher/field-input");
    expect(screen.queryByLabelText("Opacity")).toBeNull();
    cleanup();
    setup(undefined, "clock/time", { ...PAINTED, opacity: 0.05 });
    const range = screen.getByLabelText("Opacity") as HTMLInputElement;
    expect(range.min).toBe("20");
    expect(range.value).toBe("20");
  });

  it("warns when a colour set here is hard to read on what is behind it", () => {
    setup({ color: "#eeeeee" });
    expect(screen.getByText(/below 4\.5:1/)).toBeTruthy();
    expect(screen.getByLabelText("Colour").getAttribute("aria-describedby")).toBe("fb-part-color-warn");
  });

  it("checks a see-through background as it shows over what is behind it", () => {
    setup({ color: "#ffffff", background: "#00000033" }, "clock/time", { ...PAINTED, backdrop: "rgb(255, 255, 255)", behind: "rgb(255, 255, 255)" });
    expect(screen.getByText(/against this background — below 4\.5:1/)).toBeTruthy();
    expect(screen.getByText(/against what is behind it — below 4\.5:1/)).toBeTruthy();
  });

  it("composites a see-through background of the part's own over what is behind the part, not over the fill it replaces", () => {
    // The theme fills the part black, on a white card: the override replaces the black.
    setup({ color: "#ffffff", background: "#00000033" }, "clock/time", { ...PAINTED, backdrop: "rgb(0, 0, 0)", behind: "rgb(255, 255, 255)" });
    expect(screen.getByText(/against this background — below 4\.5:1/)).toBeTruthy();
    expect(screen.getByText(/against what is behind it — below 4\.5:1/)).toBeTruthy();
  });

  it("checks against the part's own fill when it has no background of its own", () => {
    setup({ color: "#ffffff" }, "clock/time", { ...PAINTED, backdrop: "rgb(0, 0, 0)", behind: "rgb(255, 255, 255)" });
    expect(screen.queryByText(/below 4\.5:1/)).toBeNull();
  });

  it("resets the whole part", () => {
    const onChange = setup({ color: "#ff0000" });
    fireEvent.click(screen.getByRole("button", { name: "Reset part" }));
    expect(onChange).toHaveBeenLastCalledWith(undefined);
    cleanup();
    setup();
    expect((screen.getByRole("button", { name: "Reset part" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
