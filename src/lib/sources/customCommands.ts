import {
  allCommands,
  expand,
  matchCommands,
  takesArguments,
  FLUX_SETTINGS,
  type CustomCommand,
  type ParsedSlash,
} from "../customCommands";
import { commandKey } from "../kinds";
import type { ResultSource } from "./types";

/**
 * The user's `/commands` as a `ResultSource` (SI-4).
 *
 * Slash mode is exclusive (`buildCommandResults`), so this source is not in the
 * general pool's registry — it is the same interface applied to the one other
 * place rows are built, so there is one row-building shape in the codebase
 * rather than two. Its `load` is where the slash matcher runs, which keeps
 * `matchCommands`' own ordering intact: every match is equally good, so frecency
 * alone decides, and a bare `/` lists what you actually use.
 */
export function commandSource(
  commands: CustomCommand[],
  parsed: ParsedSlash,
  run: (command: CustomCommand, args: string) => Promise<void>,
): ResultSource<CustomCommand> {
  return {
    kind: "tool",
    synchronous: true,
    load: async () => matchCommands(parsed.name, allCommands(commands)),
    // The slash matcher in `load` has already decided what matched, so the
    // pool's own scoring runs over the command's name alone (SI-84).
    fields: (command) => ({ searchText: [command.name] }),
    toResult: (command) => {
      const wanted = takesArguments(command);
      const detail =
        wanted || !parsed.args
          ? (command.description ?? expand(command.target, parsed.args, { encode: false }))
          : // Typing arguments at a command with nowhere to put them would
            // otherwise look like it was working.
            "Takes no arguments";

      return {
        key: commandKey(command.id),
        kind: "tool",
        title: wanted && parsed.args ? `/${command.name} ${parsed.args}` : `/${command.name}`,
        subtitle: detail,
        searchText: [command.name],
        primary: () => run(command, parsed.args),
        meta: {
          glyph: "command",
          // Settings swaps the view; hiding would close the overlay it opens in.
          keepOpen: command.kind === "action" && command.target === FLUX_SETTINGS,
        },
      };
    },
  };
}
