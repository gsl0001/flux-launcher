import { runProgram } from "../commands";
import { dirname } from "../paths";

/**
 * The three Explorer verbs KB-8 binds to `Shift+Enter` and `Ctrl+Enter` on a
 * file, a folder and an app row.
 *
 * Each is a shell program with an argument, run through the `run_program`
 * command that already exists, rather than a new Tauri command per verb: these
 * are the same three invocations Explorer's own context menu makes, and a Rust
 * wrapper around `explorer.exe /select,` would add a bridge crossing and a name
 * to remember without adding a capability.
 *
 * Injectable so a source can be tested without a bridge — every caller passes
 * the real one and every test passes a spy.
 */
export interface ShellVerbs {
  run: (path: string, args: string[]) => void | Promise<void>;
}

export const shellVerbs: ShellVerbs = { run: runProgram };

/** SI-12's `Ctrl+Enter`: Explorer, opened on the folder with the file already
 *  selected. The comma is part of the switch, not a separator — `/select, path`
 *  with a space opens the user's Documents folder instead. */
export const revealInExplorer = (verbs: ShellVerbs, path: string) =>
  verbs.run("explorer.exe", [`/select,${path}`]);

/** KB-8's `Shift+Enter` on a file: Windows' own "Open with" chooser. */
export const openWith = (verbs: ShellVerbs, path: string) =>
  verbs.run("rundll32.exe", ["shell32.dll,OpenAs_RunDLL", path]);

/** KB-8's `Shift+Enter` on a folder. `/d` because `cmd` otherwise ignores a
 *  starting directory on another drive. */
export const openTerminalAt = (verbs: ShellVerbs, path: string) =>
  verbs.run("cmd.exe", ["/c", "start", "cmd.exe", "/d", "/k", `cd /d "${path}"`]);

/** KB-8's `Ctrl+Enter` on an app: the folder it was installed into, which is
 *  the folder of its target rather than of the `.lnk` that points at it. */
export const openInstallFolder = (verbs: ShellVerbs, target: string) =>
  verbs.run("explorer.exe", [dirname(target)]);
