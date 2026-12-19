// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Selection } from "../selectMessages";
import type { Painted } from "../shared";
import { DEFAULT_STATE, type BuilderState } from "../state";
import { Inspector } from "./Inspector";

afterEach(cleanup);

const PAINTED: Painted = {
  color: "rgb(16, 32, 48)", background: "rgba(0, 0, 0, 0)", border: "rgb(0, 0, 0)", backdrop: "rgb(250, 250, 250)", behind: "rgb(250, 250, 250)",
  font: "Inter Variable", size: 16, weight: 600, radius: 6, opacity: 1,
};

const setup = ({ selection = null, state = DEFAULT_STATE }: { selection?: Selection | null; state?: BuilderState } = {}) => {
  const onChange = vi.fn();
  const onBack = vi.fn();
  render(
    <Inspector
      state={state}
      onChange={onChange}
      reported={null}
      custom=""
      file=""
      onCustom={() => {}}
      selection={selection}
      onBack={onBack}
    />,
  );
  return { onChange, onBack };
};

describe("Inspector", () => {
  it("has Theme, Layout and CSS tabs, moved between with the arrow keys", () => {
    setup();
    expect(screen.getByRole("tab", { name: "Theme" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByLabelText("Base theme")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Layout" }));
    expect(screen.getByRole("group", { name: "Sheet layout" })).toBeTruthy();
    expect(screen.getByLabelText("clock shape")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "CSS" }));
    expect(screen.getByLabelText("Your CSS")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("tab", { name: "CSS" }), { key: "ArrowLeft" });
    expect(screen.getByRole("tab", { name: "Layout" }).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Layout" }));
  });

  it("shows a picked part's shared settings, which edit the theme", () => {
    const { onChange, onBack } = setup({
      selection: {
        key: "clock/time",
        shared: [{ kind: "color", token: "--w-text" }, { kind: "font", slot: "num" }, { kind: "radius" }],
        painted: PAINTED,
      },
    });
    expect(screen.getByRole("heading", { name: "Clock › time" })).toBeTruthy();
    expect((screen.getByRole("radio", { name: "Shared" }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText("--w-text")).toBeTruthy();
    expect(screen.getByLabelText("Number font")).toBeTruthy();
    expect(screen.getByLabelText("Corner radius")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Text colour"), { target: { value: "#ffffff" } });
    expect(onChange.mock.calls[0][0].colors).toEqual({ "--w-text": "#ffffff" });
    fireEvent.click(screen.getByRole("button", { name: "Back to theme" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("says when no shared setting paints the part, and offers Just this part", () => {
    setup({ selection: { key: "clock/date", shared: [], painted: PAINTED } });
    expect(screen.getByText(/no shared setting/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Just this part" }));
    expect(screen.getByLabelText("Colour")).toBeTruthy();
  });

  it("starts on Just this part for a part with its own settings, and writes parts[key]", () => {
    const { onChange } = setup({
      selection: { key: "clock/time", shared: [], painted: PAINTED },
      state: { ...DEFAULT_STATE, parts: { "clock/time": { size: 120 } } },
    });
    expect((screen.getByRole("radio", { name: "Just this part" }) as HTMLInputElement).checked).toBe(true);
    fireEvent.change(screen.getByLabelText("Colour"), { target: { value: "#ff0000" } });
    expect(onChange.mock.calls[0][0].parts).toEqual({ "clock/time": { size: 120, color: "#ff0000" } });
  });

  it("stays on Just this part when the picked part's values are read again, and shows the new ones", () => {
    const props = { state: DEFAULT_STATE, onChange: () => {}, reported: null, custom: "", file: "", onCustom: () => {}, onBack: () => {} };
    const view = render(<Inspector {...props} selection={{ key: "clock/time", shared: [{ kind: "color", token: "--w-text" }], painted: PAINTED }} />);
    fireEvent.click(screen.getByRole("radio", { name: "Just this part" }));
    view.rerender(
      <Inspector {...props} selection={{ key: "clock/time", shared: [{ kind: "color", token: "--w-text" }], painted: { ...PAINTED, color: "rgb(255, 0, 0)" } }} />,
    );
    expect((screen.getByRole("radio", { name: "Just this part" }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText("Colour") as HTMLInputElement).value).toBe("#ff0000");
  });

  it("offers a card's shape and grid on its root only", () => {
    setup({ selection: { key: "clock/face", shared: [], painted: PAINTED } });
    expect(screen.getByLabelText("clock shape")).toBeTruthy();
    expect(screen.getByRole("group", { name: "clock card layout" })).toBeTruthy();
    cleanup();
    setup({ selection: { key: "clock/time", shared: [], painted: PAINTED } });
    expect(screen.queryByLabelText("clock shape")).toBeNull();
  });
});
