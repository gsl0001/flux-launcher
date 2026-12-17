// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import type { UserTheme } from "./lib/commands";
import { renderLauncher, uninstallFake } from "./test/renderLauncher";

const neon = (over: Partial<UserTheme> = {}): UserTheme => ({
  id: "user:neon", name: "Neon", hint: "", base: "carbon",
  css: "[data-lpart~=\"pane\"] { --neon: 1; }", format: 2, refused: null, ...over,
});

const injected = () =>
  [...document.querySelectorAll("style")].some((s) => s.textContent?.includes("--neon"));

describe("the launcher wearing a theme file", () => {
  afterEach(uninstallFake);

  it("injects a usable file on its base", async () => {
    await renderLauncher("workbench", undefined, false, { theme: "user:neon", userThemes: [neon()] });
    await expect.poll(injected).toBe(true);
    expect(document.documentElement.dataset.widgetTheme).toBe("carbon");
  });

  it("paints a refused file's base and injects nothing", async () => {
    await renderLauncher("workbench", undefined, false, {
      theme: "user:neon", userThemes: [neon({ refused: "format-newer" })],
    });
    await expect.poll(() => document.documentElement.dataset.widgetTheme).toBe("carbon");
    expect(injected()).toBe(false);
  });

  it("paints Slate when the picked file is missing", async () => {
    await renderLauncher("workbench", undefined, false, { theme: "user:gone", userThemes: [neon()] });
    await expect.poll(() => document.documentElement.dataset.widgetTheme).toBe("slate");
    expect(injected()).toBe(false);
  });

  it("injects nothing under high contrast 'always'", async () => {
    await renderLauncher("workbench", undefined, false, {
      theme: "user:neon", userThemes: [neon()], highContrast: "always",
    });
    await expect.poll(() => document.documentElement.dataset.widgetTheme).toBe("carbon");
    expect(injected()).toBe(false);
  });

  it("injects nothing in safe mode and paints Slate", async () => {
    await renderLauncher("workbench", undefined, false, {
      theme: "user:neon", userThemes: [neon()], themeStatus: { safe_mode: true, disabled: null },
    });
    await expect.poll(() => document.documentElement.dataset.widgetTheme).toBe("slate");
    expect(injected()).toBe(false);
  });
});
