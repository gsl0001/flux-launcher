// @vitest-environment jsdom
import { act } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderLauncher, uninstallFake } from "./test/renderLauncher";

// jsdom cannot lay out, so the check's two halves are stood in for: the wait is
// released by the test, and every search field fails.
const waits = vi.hoisted(() => [] as Array<() => void>);
vi.mock("./lib/themeCheck", () => ({
  settled: () => new Promise<void>((resolve) => waits.push(resolve)),
  searchUsable: () => false,
}));

const SEARCH = '[data-region="search"] input[role="combobox"]';
const disables = () =>
  (window as unknown as { __fluxCalls: Array<{ cmd: string }> }).__fluxCalls.filter((c) => c.cmd === "disable_theme");
const releaseWaits = () => act(async () => waits.splice(0).forEach((r) => r()));
const setVisible = (visible: boolean) =>
  act(async () => {
    window.dispatchEvent(new CustomEvent("flux:visibility", { detail: visible }));
  });
const hider = { id: "user:hider", name: "Hider", hint: "", base: "slate", css: "a{}", format: 2, refused: null };

describe("the search-field check", () => {
  afterEach(() => {
    uninstallFake();
    waits.length = 0;
  });

  it("does not count a look with no search field on screen as a check", async () => {
    await renderLauncher("workbench", undefined, true, { theme: "user:hider", userThemes: [hider] });
    await setVisible(true);
    await vi.waitFor(() => expect(waits.length).toBeGreaterThan(0));
    // A view with no search field (Settings) when the check looks.
    const field = document.querySelector(SEARCH)!;
    const parent = field.parentNode!;
    const next = field.nextSibling;
    field.remove();
    await releaseWaits();
    expect(disables()).toEqual([]);

    parent.insertBefore(field, next);
    await setVisible(false);
    await setVisible(true);
    await vi.waitFor(() => expect(waits.length).toBeGreaterThan(0));
    await releaseWaits();
    await vi.waitFor(() => expect(disables()).toHaveLength(1));
  });

  it("turns off a theme whose search field fails", async () => {
    await renderLauncher("workbench", undefined, true, { theme: "user:hider", userThemes: [hider] });
    await setVisible(true);
    await vi.waitFor(() => expect(waits.length).toBeGreaterThan(0));
    await releaseWaits();
    await vi.waitFor(() => expect(disables()).toHaveLength(1));
  });
});
