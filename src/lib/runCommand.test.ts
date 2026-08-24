import { describe, expect, it, vi } from "vitest";

import { runCommand, type CommandEffects } from "./runCommand";
import type { CustomCommand } from "./customCommands";

const spies = (): CommandEffects & Record<string, ReturnType<typeof vi.fn>> =>
  ({
    openPath: vi.fn(async () => {}),
    launchApp: vi.fn(async () => {}),
    runProgram: vi.fn(async () => {}),
    runAction: vi.fn(async () => {}),
    mediaControl: vi.fn(async () => {}),
    toggleMicMute: vi.fn(async () => {}),
    openSettings: vi.fn(async () => {}),
  }) as never;

const cmd = (over: Partial<CustomCommand>): CustomCommand => ({
  id: "1",
  name: "x",
  kind: "url",
  target: "",
  ...over,
});

describe("url commands", () => {
  it("opens the template with the arguments encoded into it", async () => {
    const fx = spies();
    await runCommand(
      cmd({ kind: "url", target: "https://github.com/search?q={query}" }),
      "tauri window",
      fx,
    );
    expect(fx.openPath).toHaveBeenCalledWith("https://github.com/search?q=tauri%20window");
  });

  it("opens a template with no placeholder as it stands", async () => {
    const fx = spies();
    await runCommand(cmd({ kind: "url", target: "https://mail.google.com" }), "ignored", fx);
    expect(fx.openPath).toHaveBeenCalledWith("https://mail.google.com");
  });
});

describe("path commands", () => {
  /** The bug this pins: encoding a Windows path produces one that cannot be
   *  opened, because the separators and the colon come back percent-escaped. */
  it("does not percent-encode the path", async () => {
    const fx = spies();
    await runCommand(cmd({ kind: "path", target: "D:\\projects\\{query}" }), "client work", fx);
    expect(fx.openPath).toHaveBeenCalledWith("D:\\projects\\client work");
  });
});

describe("app commands", () => {
  /** A packaged app is launched by AUMID, which `run_program` would try to
   *  execute as a file name. No arguments means the ordinary launch. */
  it("launches normally when there are no arguments", async () => {
    const fx = spies();
    await runCommand(cmd({ kind: "app", target: "C:\\vpn.exe" }), "", fx);
    expect(fx.launchApp).toHaveBeenCalledWith("C:\\vpn.exe");
    expect(fx.runProgram).not.toHaveBeenCalled();
  });

  it("passes arguments as an argv array", async () => {
    const fx = spies();
    await runCommand(
      cmd({ kind: "app", target: "C:\\code.exe", args: "--folder {query}" }),
      "D:\\work",
      fx,
    );
    expect(fx.runProgram).toHaveBeenCalledWith("C:\\code.exe", ["--folder", "D:\\work"]);
  });

  /** There is no shell, so these reach the program as ordinary arguments
   *  instead of chaining a second command onto the first. */
  it("does not let arguments become shell operators", async () => {
    const fx = spies();
    await runCommand(
      cmd({ kind: "app", target: "C:\\t.exe", args: "{query}" }),
      "a && calc.exe",
      fx,
    );
    expect(fx.runProgram).toHaveBeenCalledWith("C:\\t.exe", ["a", "&&", "calc.exe"]);
  });
});

describe("action commands", () => {
  it("routes the settings target to the view swap, not run_action", async () => {
    const fx = spies();
    await runCommand(cmd({ kind: "action", target: "flux_settings" }), "", fx);
    expect(fx.openSettings).toHaveBeenCalled();
    expect(fx.runAction).not.toHaveBeenCalled();
  });

  it("routes the media transport to the media session", async () => {
    const fx = spies();
    await runCommand(cmd({ kind: "action", target: "media_playpause" }), "", fx);
    expect(fx.mediaControl).toHaveBeenCalledWith("playpause");
    expect(fx.runAction).not.toHaveBeenCalled();
  });

  it("routes the microphone to its own toggle", async () => {
    const fx = spies();
    await runCommand(cmd({ kind: "action", target: "mic_mute" }), "", fx);
    expect(fx.toggleMicMute).toHaveBeenCalled();
  });

  it("sends everything else to run_action", async () => {
    const fx = spies();
    await runCommand(cmd({ kind: "action", target: "lock" }), "", fx);
    expect(fx.runAction).toHaveBeenCalledWith("lock");
  });
});

describe("a kind this build does not know", () => {
  /** The config keeps an unfamiliar kind rather than dropping it, so a command
   *  written by a newer Flux survives a round trip through an older one. This
   *  is the other half of that: it says so instead of doing nothing. */
  it("rejects rather than silently doing nothing", async () => {
    const fx = spies();
    await expect(
      runCommand(cmd({ kind: "script" as never, target: "x.ps1" }), "", fx),
    ).rejects.toThrow(/does not know how to run/);
    expect(fx.openPath).not.toHaveBeenCalled();
  });
});
