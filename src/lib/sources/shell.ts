import {
  openTerminalAt as openTerminalCommand,
  openWithDialog,
  revealInExplorer as revealCommand,
  runProgram,
} from "../commands";
import { dirname } from "../paths";

/**
 * The four Explorer verbs KB-8 binds to `Shift+Enter` and `Ctrl+Enter` on a
 * file, a folder and an app row.
 *
 * Three of these used to be a program name and an argument list handed to
 * `run_program`. That was wrong for two of them in a way no amount of quoting
 * here could fix: `cmd.exe /c start cmd /d /k "cd /d <path>"` and
 * `rundll32 shell32.dll,OpenAs_RunDLL <path>` both hand a path to a program
 * that splits the string again, so a folder called `Invoices&calc` ran `calc`
 * and a path with a space broke at the space. Those two are now Rust commands
 * that take the path as a value — see `shellverbs.rs`.
 *
 * The remaining two are Explorer with a folder to open, where the argument is
 * a path and nothing re-parses it, so they stay as they were.
 *
 * Injectable so a source can be tested without a bridge — every caller passes
 * the real one and every test passes a spy.
 */
export interface ShellVerbs {
  /** Explorer with a folder, for the verbs whose argument is just a path. */
  run: (path: string, args: string[]) => void | Promise<void>;
  /** KB-8's `Shift+Enter` on a folder. The directory is the child's working
   *  directory rather than a fragment of a command line. */
  terminalAt: (dir: string) => void | Promise<void>;
  /** KB-8's `Shift+Enter` on a file: the shell's own `openas` verb. */
  openWith: (path: string) => void | Promise<void>;
  /** SI-12's `Ctrl+Enter`: the folder, with the file already selected. */
  reveal: (path: string) => void | Promise<void>;
}

export const shellVerbs: ShellVerbs = {
  run: runProgram,
  terminalAt: openTerminalCommand,
  openWith: openWithDialog,
  reveal: revealCommand,
};

/** SI-12's `Ctrl+Enter`: Explorer, opened on the folder with the file already
 *  selected. */
export const revealInExplorer = (verbs: ShellVerbs, path: string) => verbs.reveal(path);

/** KB-8's `Shift+Enter` on a file: Windows' own "Open with" chooser. */
export const openWith = (verbs: ShellVerbs, path: string) => verbs.openWith(path);

/** KB-8's `Shift+Enter` on a folder. */
export const openTerminalAt = (verbs: ShellVerbs, path: string) => verbs.terminalAt(path);

/** KB-8's `Ctrl+Enter` on an app: the folder it was installed into, which is
 *  the folder of its target rather than of the `.lnk` that points at it. */
export const openInstallFolder = (verbs: ShellVerbs, target: string) =>
  verbs.run("explorer.exe", [dirname(target)]);

/**
 * KB-15's "Copied.", for the three `Ctrl+Enter` verbs whose job is a copy.
 *
 * `Ctrl+C` on a row announces what it did (`SearchBar`'s `copyText`); the copy
 * *alternates* — a folder's path, the web row's link, a setting's URI — wrote
 * to the clipboard and said nothing, so the same outcome was announced or not
 * depending on which key reached it. The sink is what `SearchBar` installs so
 * they share one path without a source importing a component.
 *
 * The default is the bare clipboard, so a source used outside the overlay — a
 * widget, a test — still copies.
 */
export type CopySink = (text: string) => Promise<void>;

/**
 * A module global rather than another injectable, which is the shape the rest
 * of this file is in.
 *
 * The verbs above take their `ShellVerbs` because every one of them is reached
 * through a call that already has it to hand. A copy alternate is not: the
 * sinks are built in `buildResults`, in `recents` and in `settings`, three
 * layers below the component that knows where a copy should be announced, and
 * threading a parameter through all three to reach a leaf would put the
 * clipboard in the signature of everything that builds a row.
 *
 * The cost is a process-wide value a test can leave behind, so there is a way
 * to put it back — `resetCopySink`, which every file that renders a search bar
 * calls before each test.
 */
const CLIPBOARD: CopySink = (text) => navigator.clipboard.writeText(text);

let copySink: CopySink = CLIPBOARD;

/** Returns the previous sink, so a caller can put it back on unmount. */
export function setCopySink(next: CopySink): CopySink {
  const held = copySink;
  copySink = next;
  return held;
}

/** The bare clipboard again, for a test whose predecessor unmounted badly. */
export function resetCopySink(): void {
  copySink = CLIPBOARD;
}

export const copyRowText = (text: string): Promise<void> => copySink(text);
