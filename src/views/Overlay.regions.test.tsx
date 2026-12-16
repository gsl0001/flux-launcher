// @vitest-environment jsdom
// src/views/Overlay.regions.test.tsx
import { act, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { launcherGrid } from "../lib/regions";
import { renderLauncher, uninstallFake } from "../test/renderLauncher";

afterEach(() => {
  vi.restoreAllMocks();
  uninstallFake();
});

// Renders the launcher in each layout, then gives its grid a template that
// leaves a region out, and expects that region to be marked.
it.each(["workbench", "sheet"] as const)("%s marks a region a template leaves out", async (layout) => {
  const view = await renderLauncher(layout);
  const grid = launcherGrid(view.container)!;
  vi.spyOn(window, "getComputedStyle").mockImplementation(
    (el) => ({ gridTemplateAreas: el === grid ? '"search"' : "none" }) as CSSStyleDeclaration,
  );
  // Any DOM change re-runs the marking.
  act(() => {
    grid.appendChild(document.createElement("i"));
  });
  await waitFor(() => expect(grid.querySelector('[data-region="recent"]')?.hasAttribute("data-unplaced")).toBe(true));
  expect(grid.querySelector('[data-region="search"]')?.hasAttribute("data-unplaced")).toBe(false);
});

// A template set inside a media query changes on resize with no DOM change.
it("re-marks when the window resizes", async () => {
  const view = await renderLauncher("workbench");
  const grid = launcherGrid(view.container)!;
  let areas = "none";
  vi.spyOn(window, "getComputedStyle").mockImplementation(
    (el) => ({ gridTemplateAreas: el === grid ? areas : "none" }) as CSSStyleDeclaration,
  );
  areas = '"search"';
  act(() => {
    window.dispatchEvent(new Event("resize"));
  });
  expect(grid.querySelector('[data-region="recent"]')?.hasAttribute("data-unplaced")).toBe(true);
  areas = "none";
  act(() => {
    window.dispatchEvent(new Event("resize"));
  });
  expect(grid.querySelector('[data-region="recent"]')?.hasAttribute("data-unplaced")).toBe(false);
});
