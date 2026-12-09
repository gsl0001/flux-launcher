import { describe, expect, it, vi } from "vitest";

import { hideIfLeft } from "./hideOnBlur";

describe("hideIfLeft", () => {
  it("leaves the overlay up after a blur that left it in front", async () => {
    // The blur a showing reports while the webview takes the keyboard.
    const hide = vi.fn();
    await hideIfLeft(async () => true, hide);
    expect(hide).not.toHaveBeenCalled();
  });

  it("hides when something else is in front", async () => {
    const hide = vi.fn();
    await hideIfLeft(async () => false, hide);
    expect(hide).toHaveBeenCalledTimes(1);
  });

  it("hides when the question cannot be answered", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const hide = vi.fn();
    await hideIfLeft(async () => {
      throw new Error("the bridge is gone");
    }, hide);
    expect(hide).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });
});
