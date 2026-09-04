import { describe, expect, it, vi, beforeEach } from "vitest";

import { KEYWORD_WEIGHT, settingKey, settingSubtitle, settingsSource } from "./settings";
import type { SettingEntry } from "../commands";

const invoked: Array<{ cmd: string; args: unknown }> = [];

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: unknown) => {
    invoked.push({ cmd, args });
    if (cmd === "get_settings_index") return Promise.resolve([powerAdvanced]);
    return Promise.resolve();
  },
}));

const powerAdvanced: SettingEntry = {
  id: "cplfile.powercfg.advanced",
  type: "cpl-file",
  title: "Power Options (advanced)",
  group: "Control Panel",
  glyph: "controlpanel",
  path: ["System", "Power & sleep", "Advanced settings"],
  aliases: ["usb selective suspend", "hard disk sleep"],
  keywords: ["battery", "sleep"],
  command: "control.exe powercfg.cpl,,3",
};

const powerSleep: SettingEntry = {
  id: "ms-settings.powersleep",
  type: "ms-settings",
  title: "Power & sleep",
  group: "System",
  glyph: "system",
  path: ["System", "Power & sleep"],
  aliases: ["when the pc goes to sleep"],
  keywords: ["power", "sleep"],
  command: "ms-settings:powersleep",
};

beforeEach(() => {
  invoked.length = 0;
});

describe("the settings source", () => {
  it("keys every row in the `set:` namespace (SI-2)", () => {
    for (const entry of [powerAdvanced, powerSleep]) {
      const row = settingsSource.toResult(entry);
      expect(row.key).toBe(`set:${entry.id}`);
      expect(row.key.startsWith("set:")).toBe(true);
    }
    expect(settingKey("a.b")).toBe("set:a.b");
  });

  it("declares the kind the pool ranks it under", () => {
    expect(settingsSource.kind).toBe("setting");
    expect(settingsSource.toResult(powerSleep).kind).toBe("setting");
  });

  it("matches the title and aliases at full weight and keywords at 0.7 (SI-38)", () => {
    const row = settingsSource.toResult(powerAdvanced);

    expect(row.searchText).toEqual([
      "Power Options (advanced)",
      "usb selective suspend",
      "hard disk sleep",
      "battery",
      "sleep",
    ]);
    expect(row.weights).toEqual([1, 1, 1, KEYWORD_WEIGHT, KEYWORD_WEIGHT]);
    expect(row.weights).toHaveLength(row.searchText.length);
  });

  it("carries a title, a subtitle and a glyph for every row (SI-11)", () => {
    for (const entry of [powerAdvanced, powerSleep]) {
      const row = settingsSource.toResult(entry);
      expect(row.title).toBe(entry.title);
      expect(row.subtitle).toBeTruthy();
      expect(row.icon).toBe(entry.glyph);
    }
  });

  it("names the owning surface in the subtitle", () => {
    expect(settingSubtitle(powerSleep)).toBe("Settings · System › Power & sleep");
    expect(settingSubtitle(powerAdvanced)).toBe(
      "Control Panel · System › Power & sleep › Advanced settings",
    );
  });

  it("launches by id, never by invocation string (SI-44)", async () => {
    await settingsSource.toResult(powerAdvanced).primary();

    expect(invoked).toEqual([
      { cmd: "launch_setting", args: { id: "cplfile.powercfg.advanced" } },
    ]);
  });

  it("offers one Ctrl+Enter alternate, which copies the command (SI-11, KB-8)", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    const cpl = settingsSource.toResult(powerAdvanced);
    expect(cpl.alternates?.shift).toBeUndefined();
    expect(cpl.alternates?.ctrl?.label).toBe("Copy command");
    await cpl.alternates?.ctrl?.run();
    expect(writeText).toHaveBeenCalledWith("control.exe powercfg.cpl,,3");

    const uri = settingsSource.toResult(powerSleep);
    expect(uri.alternates?.ctrl?.label).toBe("Copy URI");
    await uri.alternates?.ctrl?.run();
    expect(writeText).toHaveBeenCalledWith("ms-settings:powersleep");

    vi.unstubAllGlobals();
  });

  it("loads the catalogue the backend already gated, and filters nothing itself", async () => {
    const loaded = await settingsSource.load();

    expect(invoked).toEqual([{ cmd: "get_settings_index", args: undefined }]);
    expect(loaded).toEqual([powerAdvanced]);
  });
});
