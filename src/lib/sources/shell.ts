import {
  defaultBrowser,
  launchElevated,
  openTerminalAt as openTerminalCommand,
  openWithDialog,
  revealInExplorer as revealCommand,
  runProgram,
  type BrowserChoice,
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
  /** KB-8's `Shift+Enter` on an app row that is not running: the shell's
   *  `runas` verb, whose UAC prompt is the consent. */
  elevate: (path: string, args: string[]) => void | Promise<void>;
}

export const shellVerbs: ShellVerbs = {
  run: runProgram,
  terminalAt: openTerminalCommand,
  openWith: openWithDialog,
  reveal: revealCommand,
  elevate: launchElevated,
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
 * KB-8's `Shift+Enter` on an app row that is not running: the same program,
 * elevated.
 *
 * The target rather than the `.lnk`, for the reason `elevated_plan` gives on
 * the Rust side: `runas` on a shortcut is resolved into an ordinary launch
 * often enough that the key would silently do the unprivileged thing.
 *
 * Nothing is announced either way. A prompt the user declines comes back as a
 * plain resolve — it is an answer, not a failure — and there is no strip for
 * it, which is what "announce nothing on cancel" means.
 */
export const launchAsAdministrator = (verbs: ShellVerbs, target: string) =>
  verbs.elevate(target, []);

/**
 * KB-8's `Shift+Enter` on the web row: the same search, in a private window.
 *
 * Two calls rather than one, because the switch is argv and the URL is a value:
 * Rust names the browser and the switch, and the row spawns that program with
 * the two as separate arguments. Nothing builds a command line, so a query
 * containing `&` reaches the browser whole.
 *
 * A browser with no switch in the map is **not** an error. The ordinary open
 * still happens and the row says which window it got, because a private window
 * silently not being private is the one outcome that matters here.
 */
export interface PrivateSearchDeps {
  browser: () => Promise<BrowserChoice>;
  run: (path: string, args: string[]) => void | Promise<void>;
}

const REAL_PRIVATE: PrivateSearchDeps = { browser: defaultBrowser, run: runProgram };

/** What the row actually managed, so a test can assert the fallback rather than
 *  the sentence that describes it. */
export type PrivateSearchOutcome = "private" | "ordinary";

export async function searchPrivately(
  url: string,
  open: (url: string) => void | Promise<void>,
  deps: PrivateSearchDeps = REAL_PRIVATE,
): Promise<PrivateSearchOutcome> {
  let choice: BrowserChoice | null = null;
  try {
    choice = await deps.browser();
  } catch (e) {
    // A machine with no `UserChoice` recorded, or a ProgId with no open
    // command. The search is still worth performing.
    console.error("flux: could not read the default browser", e);
  }
  if (choice?.flag) {
    await deps.run(choice.program, [choice.flag, url]);
    return "private";
  }
  await open(url);
  announceRow(
    choice
      ? `Flux does not know ${choice.progid}'s private-window switch, so this opened an ordinary window.`
      : "Flux could not tell which browser is yours, so this opened an ordinary window.",
  );
  return "ordinary";
}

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

/**
 * The other half of the same idea, for a verb that succeeded but not in the way
 * the row's label promised.
 *
 * `copySink` exists because a source three layers below the component cannot
 * reach the clipboard; this exists because it cannot reach the notification
 * strip either, and "your search opened, but not in a private window" is
 * exactly the sentence a user has to see. A module global for `copySink`'s
 * reason, reset the same way.
 *
 * The default logs rather than throwing, so a row used outside the overlay — a
 * widget, a test — still performs its verb.
 */
export type NoticeSink = (text: string) => void;

const LOG: NoticeSink = (text) => console.info("flux:", text);

let noticeSink: NoticeSink = LOG;

/** Returns the previous sink, so a caller can put it back on unmount. */
export function setNoticeSink(next: NoticeSink): NoticeSink {
  const held = noticeSink;
  noticeSink = next;
  return held;
}

export function resetNoticeSink(): void {
  noticeSink = LOG;
}

export const announceRow = (text: string): void => noticeSink(text);
