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
