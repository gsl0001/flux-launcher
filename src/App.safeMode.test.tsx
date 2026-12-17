// @vitest-environment jsdom
import { act } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { renderLauncher, uninstallFake } from "./test/renderLauncher";

const calls = () =>
  (window as unknown as { __fluxCalls: Array<{ cmd: string; args?: { on?: boolean } }> }).__fluxCalls;
const safeModeCalls = () => calls().filter((c) => c.cmd === "set_safe_mode");
const setVisible = (visible: boolean) =>
  act(async () => {
    window.dispatchEvent(new CustomEvent("flux:visibility", { detail: visible }));
  });

describe("leaving safe mode", () => {
  afterEach(uninstallFake);

  it("turns safe mode off when the launcher is hidden", async () => {
    await renderLauncher("workbench", undefined, true, {
      themeStatus: { safe_mode: true, disabled: null },
    });
    await setVisible(true);
    expect(safeModeCalls()).toEqual([]);
    await setVisible(false);
    await expect.poll(safeModeCalls).toEqual([{ cmd: "set_safe_mode", args: { on: false } }]);
  });

  it("leaves safe mode alone when it was never on", async () => {
    await renderLauncher("workbench", undefined, true);
    await setVisible(true);
    await setVisible(false);
    expect(safeModeCalls()).toEqual([]);
  });
});

describe("a theme that was turned off", () => {
  afterEach(uninstallFake);

  const neon = { id: "user:neon", name: "Neon", hint: "", base: "carbon", css: ".a{}", format: 2, refused: null };
  const clearCalls = () => calls().filter((c) => c.cmd === "clear_disabled_theme");

  /** Makes the fake's config name another theme, then announces it. */
  const pick = (theme: string) =>
    act(async () => {
      const w = window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
        __fluxEmit: (event: string, payload: unknown) => void;
      };
      const real = w.__TAURI_INTERNALS__.invoke;
      w.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
        const answer = await real(cmd, args);
        return cmd === "get_config" ? { ...(answer as object), widget_theme: theme } : answer;
      };
      w.__fluxEmit("flux:widgets-changed", null);
    });

  it("is forgotten when another theme is picked, so picking it again checks it afresh", async () => {
    await renderLauncher("workbench", undefined, true, {
      theme: "user:neon",
      userThemes: [neon],
      themeStatus: { safe_mode: false, disabled: { id: "user:neon", hash: "0", reason: "search-hidden" } },
    });
    expect(clearCalls()).toEqual([]);
    await pick("aura");
    await expect.poll(() => clearCalls().length).toBe(1);
  });
});
