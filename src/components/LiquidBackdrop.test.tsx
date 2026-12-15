// @vitest-environment jsdom
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import LiquidBackdrop from "./LiquidBackdrop";

const native = vi.hoisted(() => ({
  invoke: vi.fn(),
  innerPosition: vi.fn(),
  innerSize: vi.fn(),
  onMoved: vi.fn(),
  onResized: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke, isTauri: () => true }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => native }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps the rendered wallpaper across launches and requests new pixels after a screen move", async () => {
  native.innerPosition.mockResolvedValue({ x: 0, y: 0 });
  native.innerSize.mockResolvedValue({ width: 1920, height: 1080 });
  native.onMoved.mockResolvedValue(() => {});
  native.onResized.mockResolvedValue(() => {});
  vi.stubGlobal("matchMedia", () => ({
    matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  vi.stubGlobal("ImageData", class {});
  const paint = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () => ({ putImageData: paint }) as unknown as CanvasRenderingContext2D,
  );

  const picture = new ArrayBuffer(16);
  const header = new DataView(picture);
  header.setUint32(0, 7, true);
  header.setUint32(4, 1, true);
  header.setUint32(8, 1, true);
  native.invoke.mockResolvedValueOnce(picture).mockResolvedValueOnce(new ArrayBuffer(0)).mockResolvedValueOnce(picture);

  const view = render(<LiquidBackdrop shown={false} />);
  await waitFor(() => expect(paint).toHaveBeenCalledTimes(1));
  expect(native.invoke).toHaveBeenLastCalledWith("wallpaper_backdrop", {
    x: 0, y: 0, width: 1920, height: 1080, knownRevision: null,
  });

  view.rerender(<LiquidBackdrop shown />);
  await waitFor(() => expect(native.invoke).toHaveBeenLastCalledWith("wallpaper_backdrop", {
    x: 0, y: 0, width: 1920, height: 1080, knownRevision: 7,
  }));
  expect(paint).toHaveBeenCalledTimes(1);

  native.innerPosition.mockResolvedValue({ x: -1920, y: 0 });
  const moved = native.onMoved.mock.calls[0][0];
  moved();
  await waitFor(() => expect(paint).toHaveBeenCalledTimes(2));
  expect(native.invoke).toHaveBeenLastCalledWith("wallpaper_backdrop", {
    x: -1920, y: 0, width: 1920, height: 1080, knownRevision: null,
  });
});
