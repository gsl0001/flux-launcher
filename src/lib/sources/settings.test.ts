import { describe, expect, it, vi, beforeEach } from "vitest";

import {
  forgetCatalogue,
  KEYWORD_WEIGHT,
  settingKey,
  settingLaunchMessage,
  settingSubtitle,
  settingsSource,
} from "./settings";
import { isSettingLaunchError, type SettingEntry } from "../commands";
import { SETTING_GLYPHS } from "../kinds";

const invoked: Array<{ cmd: string; args: unknown }> = [];

/** Set by a test to make the next `open_setting` reject with it. */
let launchRejection: unknown = null;
/** Set by a test to make the next `get_settings_index` reject with it. */
let indexRejection: unknown = null;

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: unknown) => {
    invoked.push({ cmd, args });
    if (cmd === "get_settings_index") {
      if (indexRejection) {
        const rejection = indexRejection;
        indexRejection = null;
        return Promise.reject(rejection);
      }
      return Promise.resolve([powerAdvanced]);
    }
    if (cmd === "open_setting" && launchRejection) {
      return Promise.reject(launchRejection);
    }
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
  launchRejection = null;
  indexRejection = null;
  // The catalogue is cached for the life of the session; each test is its own
  // session, or the second one measures the first one's `invoke`.
  forgetCatalogue();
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

  it("carries a title, a subtitle and a drawn glyph for every row (SI-11)", () => {
    for (const entry of [powerAdvanced, powerSleep]) {
      const row = settingsSource.toResult(entry);
      expect(row.title).toBe(entry.title);
      expect(row.subtitle).toBeTruthy();
      // The glyph is a name `AppIcon` draws, so it belongs in `meta.glyph`.
      // Putting it in `icon` made `convertFileSrc` turn "controlpanel" into an
      // asset-protocol URL, which the scope blocks — every settings row then
      // rendered a letter avatar after a failed request.
      expect(row.meta?.glyph).toBe(entry.glyph);
      expect(row.icon).toBeUndefined();
      expect(SETTING_GLYPHS).toContain(entry.glyph);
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
      { cmd: "open_setting", args: { id: "cplfile.powercfg.advanced" } },
    ]);
  });

  it("rethrows a failed launch so the overlay's notify path reports it (SI-43)", async () => {
    launchRejection = {
      reason: "failed",
      id: powerAdvanced.id,
      detail: "control.exe exited with 1",
      retired: true,
    };

    await expect(settingsSource.toResult(powerAdvanced).primary()).rejects.toThrow(
      /will not be offered again this session/,
    );
  });

  it("names the failure precisely, and says when the row is gone for good", () => {
    expect(
      settingLaunchMessage(powerAdvanced, {
        reason: "failed",
        id: powerAdvanced.id,
        detail: "control.exe exited with 1",
        retired: true,
      }),
    ).toBe(
      "Power Options (advanced) could not be opened (control.exe exited with 1); " +
        "it will not be offered again this session.",
    );

    expect(
      settingLaunchMessage(powerSleep, { reason: "failed", id: powerSleep.id, retired: false }),
    ).toBe("Power & sleep could not be opened.");

    expect(
      settingLaunchMessage(powerSleep, { reason: "unknown-setting", id: powerSleep.id }),
    ).toBe("Power & sleep is no longer in the settings catalogue.");

    expect(
      settingLaunchMessage(powerSleep, {
        reason: "rejected",
        id: powerSleep.id,
        detail: "invoke contains the shell metacharacter '&'",
      }),
    ).toBe(
      "Power & sleep was refused before launching " +
        "(invoke contains the shell metacharacter '&').",
    );

    // A rejection that is not the typed shape at all — a bridge or serde
    // failure — still says something rather than printing `[object Object]`.
    expect(settingLaunchMessage(powerSleep, new Error("bridge is gone"))).toBe(
      "Power & sleep could not be opened.",
    );
  });

  it("falls back to the generic sentence for a reason this build does not know", () => {
    // A newer backend adding a fourth `LaunchError` arm used to satisfy the
    // type guard on `typeof reason === "string"` and then fall out of the
    // `switch` with no arm, so the user read `Error: undefined`.
    for (const reason of ["elevation-required", "", "failed "]) {
      expect(
        settingLaunchMessage(powerSleep, { reason, id: powerSleep.id, detail: "who knows" }),
        reason,
      ).toBe("Power & sleep could not be opened.");
    }

    expect(isSettingLaunchError({ reason: "elevation-required", id: "x" })).toBe(false);
    expect(isSettingLaunchError({ reason: "failed", id: "x" })).toBe(true);
    expect(isSettingLaunchError("a plain string")).toBe(false);
    expect(isSettingLaunchError(null)).toBe(false);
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

describe("the catalogue is fetched once (quality review)", () => {
  it("crosses the bridge once for many loads", async () => {
    await settingsSource.load();
    await settingsSource.load();
    await settingsSource.load();

    expect(invoked.filter((c) => c.cmd === "get_settings_index")).toHaveLength(1);
  });

  it("shares one fetch between loads that overlap", async () => {
    // Eight keystrokes in flight must not be eight `invoke`s.
    const all = await Promise.all([
      settingsSource.load(),
      settingsSource.load(),
      settingsSource.load(),
    ]);

    expect(invoked.filter((c) => c.cmd === "get_settings_index")).toHaveLength(1);
    for (const loaded of all) expect(loaded).toEqual([powerAdvanced]);
  });

  it("re-reads after the backend retires an entry", async () => {
    await settingsSource.load();
    expect(invoked.filter((c) => c.cmd === "get_settings_index")).toHaveLength(1);

    launchRejection = {
      reason: "failed",
      id: powerAdvanced.id,
      detail: "control.exe exited 1",
      retired: true,
    };
    const console_ = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(settingsSource.toResult(powerAdvanced).primary()).rejects.toThrow();
    console_.mockRestore();

    // The copy this source holds is stale by exactly that row, so it is dropped.
    await settingsSource.load();
    expect(invoked.filter((c) => c.cmd === "get_settings_index")).toHaveLength(2);
  });

  it("does not cache a failure, so a backend that was not ready is asked again", async () => {
    indexRejection = new Error("backend not ready");
    await expect(settingsSource.load()).rejects.toThrow("backend not ready");

    // The next keystroke asks again rather than writing the session off.
    await expect(settingsSource.load()).resolves.toEqual([powerAdvanced]);
    expect(invoked.filter((c) => c.cmd === "get_settings_index")).toHaveLength(2);
  });

  it("rejects for a superseded epoch rather than resolving late (PA-33)", async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(settingsSource.load(controller.signal)).rejects.toBeDefined();
  });

  it("still answers the epoch that is not cancelled", async () => {
    const controller = new AbortController();

    await expect(settingsSource.load(controller.signal)).resolves.toEqual([powerAdvanced]);
  });
});
