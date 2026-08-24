/**
 * Performing a command.
 *
 * Split from `customCommands.ts` because that file is pure and this one is the
 * boundary: every effect arrives as an injected function, so a test can watch
 * what a command *would* do without a Tauri bridge underneath it.
 *
 * There is no `script` kind, deliberately. Running something and reading back
 * what it said needs a result row that is text rather than a button, a timeout,
 * an error channel and a decision about executing arbitrary code — none of
 * which belong in a function whose whole job is to fire and forget.
 */

import { expand, splitArgs, FLUX_SETTINGS, type CustomCommand } from "./customCommands";

/** The action ids this file maps onto something other than `run_action`. */
const MEDIA: Record<string, "playpause" | "next" | "previous"> = {
  media_playpause: "playpause",
  media_next: "next",
  media_previous: "previous",
};

const MIC = "mic_mute";

/** Everything a command might need to reach for, as functions a test can fake. */
export interface CommandEffects {
  openPath: (path: string) => Promise<unknown>;
  launchApp: (path: string) => Promise<unknown>;
  runProgram: (path: string, args: string[]) => Promise<unknown>;
  runAction: (id: string) => Promise<unknown>;
  mediaControl: (action: "playpause" | "next" | "previous") => Promise<unknown>;
  toggleMicMute: () => Promise<unknown>;
  /** Swaps to the Settings view. A view change, not a Tauri call. */
  openSettings: () => Promise<unknown>;
}

/**
 * Does what `command` says, with `args` as the words typed after its name.
 *
 * Rejects rather than swallowing: the caller is the search bar, which already
 * has a failure channel that puts a message on screen, and a command that
 * quietly did nothing is indistinguishable from one that is not wired up.
 */
export async function runCommand(
  command: CustomCommand,
  args: string,
  effects: CommandEffects,
): Promise<void> {
  switch (command.kind) {
    case "url":
      // Encoded, because what is being built is a URL and the arguments are
      // very often a search phrase with spaces in it.
      await effects.openPath(expand(command.target, args));
      return;

    case "path":
      // Not encoded: a Windows path is not a URL, and percent-encoding one
      // produces a path that does not exist.
      await effects.openPath(expand(command.target, args, { encode: false }));
      return;

    case "app": {
      const path = expand(command.target, args, { encode: false });
      const extra = splitArgs(expand(command.args ?? "", args, { encode: false }));
      // No arguments means the ordinary launch, which knows how to open a
      // packaged app by its AUMID; `run_program` would try to execute the AUMID
      // as a file name and fail.
      await (extra.length === 0 ? effects.launchApp(path) : effects.runProgram(path, extra));
      return;
    }

    case "action": {
      if (command.target === FLUX_SETTINGS) {
        await effects.openSettings();
        return;
      }
      const transport = MEDIA[command.target];
      if (transport) {
        await effects.mediaControl(transport);
        return;
      }
      if (command.target === MIC) {
        await effects.toggleMicMute();
        return;
      }
      await effects.runAction(command.target);
      return;
    }

    default:
      // A kind from a newer build. The config keeps it — see `CustomCommand` in
      // `config.rs` — so it survives a round trip through an older Flux rather
      // than being dropped, but this one cannot perform it.
      throw new Error(`this build does not know how to run a "${command.kind}" command`);
  }
}
