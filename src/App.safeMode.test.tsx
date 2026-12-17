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
