// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { getConfig } from "../lib/commands";
import { SECTIONS, Settings } from "../views/Settings";
import { installFakeBackend } from "./fakeBackend";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

/** Lets the pages' mount-time reads settle. */
const settle = () => act(() => new Promise((r) => setTimeout(r, 20)));

it("opens every Settings page over the fake without an error", async () => {
  installFakeBackend({ theme: "noir" });
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const config = await getConfig();
  const view = render(<Settings config={config} onUpdate={async () => true} onBack={() => {}} />);
  const rail = within(view.container.querySelector("nav")!);
  for (const { label } of SECTIONS) {
    fireEvent.click(rail.getByRole("button", { name: label }));
    await settle();
  }
  expect(errors.mock.calls).toEqual([]);
});
