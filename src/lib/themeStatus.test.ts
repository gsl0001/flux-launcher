// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  order: [] as string[],
  handler: undefined as undefined | ((e: { payload: unknown }) => void),
  resolveSnapshot: undefined as undefined | ((s: unknown) => void),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (_event: string, cb: (e: { payload: unknown }) => void) => {
    h.order.push("listen");
    h.handler = cb;
    return () => {};
  }),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => {
    h.order.push("snapshot");
    return new Promise((resolve) => (h.resolveSnapshot = resolve));
  }),
}));

import { useThemeStatus } from "./themeStatus";

const off = { safe_mode: false, disabled: null };
const safe = { safe_mode: true, disabled: null };

describe("useThemeStatus", () => {
  beforeEach(() => {
    h.order = [];
    h.handler = undefined;
    h.resolveSnapshot = undefined;
  });

  it("listens before it reads the snapshot", async () => {
    renderHook(() => useThemeStatus());
    await vi.waitFor(() => expect(h.resolveSnapshot).toBeDefined());
    expect(h.order).toEqual(["listen", "snapshot"]);
  });

  it("keeps an event that lands while the snapshot is in flight", async () => {
    const { result } = renderHook(() => useThemeStatus());
    await vi.waitFor(() => expect(h.resolveSnapshot).toBeDefined());
    act(() => h.handler!({ payload: safe }));
    await act(async () => h.resolveSnapshot!(off));
    expect(result.current).toEqual(safe);
  });

  it("takes the snapshot when no event came first", async () => {
    const { result } = renderHook(() => useThemeStatus());
    await vi.waitFor(() => expect(h.resolveSnapshot).toBeDefined());
    await act(async () => h.resolveSnapshot!(safe));
    expect(result.current).toEqual(safe);
  });
});
