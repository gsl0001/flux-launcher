/**
 * Commands: the things `/` offers.
 *
 * Two sources, one list. **Built-ins** are the things Flux could already do but
 * had no name for — the media transport built for the Sound widget, the Windows
 * chords in `actions.rs`, the mic toggle. **User commands** live in the config
 * and are written in Settings: a URL with your words dropped into it, a program
 * with arguments, a folder, or one of the built-in actions under your own name.
 *
 * Everything here is pure. What a command actually *does* is a closure the
 * caller supplies, because running one means reaching for Tauri and this file
 * is the part a test can hold.
 *
 * Deliberately not here: running a script and showing its output. That needs a
 * result row that is text rather than a button, a timeout, an error channel and
 * a story about executing arbitrary code — a separate piece of work, and the
 * reason this file's kinds are a closed set rather than an open one.
 */

/** What a user command points at.
 *
 *  - `url` — opened in the browser, with `{query}` percent-encoded into it
 *  - `app` — launched, with `{query}` expanded into its arguments
 *  - `path` — a file or folder, handed to the shell
 *  - `action` — one of the ids `actions.rs::resolve` already knows */
export type CommandKind = "url" | "app" | "path" | "action";

export interface CustomCommand {
  /** Stable across renames, because the usage history is keyed on it. */
  id: string;
  /** What you type after the slash. Lowercase by convention, matched loosely. */
  name: string;
  kind: CommandKind;
  /** The URL template, executable path, file path, or action id. */
  target: string;
  /** Extra arguments, for `app` only. `{query}` expands here too. */
  args?: string;
  /** The dim second line in the result list. */
  description?: string;
}

/**
 * The prefix that switches the result list to the clipboard view (CL-15).
 *
 * Two keystrokes, and the only prefix in the product that enters a *mode*:
 * `@`, `~` and `:` filter the one pool, while this one replaces it, because
 * clipboard entries are not in the pool at all (CL-16).
 */
export const CLIPBOARD_PREFIX = "//";

/**
 * The clipboard query behind `//`, or `null` when this is not clipboard mode.
 *
 * `""` and `null` say different things and both callers depend on it: `""` is
 * clipboard mode with no query, which lists the history by recency (SI-15),
 * while `null` is an ordinary search.
 *
 * Only a leading `//` counts, exactly as `parseSlash` only counts a leading
 * slash: `/ /foo` is a command whose name is empty, and `C://` is somebody
 * typing a path.
 */
export function parseClipboard(query: string): string | null {
  const text = query.trimStart();
  if (!text.startsWith(CLIPBOARD_PREFIX)) return null;
  return text.slice(CLIPBOARD_PREFIX.length).trimStart();
}

/** The name and the rest, split out of a slash query. */
export interface ParsedSlash {
  name: string;
  args: string;
}

/**
 * `/gh tauri window` → `{ name: "gh", args: "tauri window" }`, or `null` when
 * this is not a slash query at all.
 *
 * Only the leading slash counts. `C:/Users` is a path somebody is typing, not a
 * command, so the slash has to open the query rather than merely appear in it.
 */
export function parseSlash(query: string): ParsedSlash | null {
  const text = query.trimStart();
  if (!text.startsWith("/")) return null;
  // CL-15: `//` is the clipboard mode's prefix, never a command. A command name
  // can never begin with a slash — `matchCommands` would have nothing to match
  // it against — so the second slash was free, and it is adjacent to a grammar
  // the user already knows. Before this guard `//foo` parsed as a command named
  // `/foo`, which meant clipboard mode opened onto an empty command list.
  if (text.startsWith(CLIPBOARD_PREFIX)) return null;

  const rest = text.slice(1);
  const gap = rest.indexOf(" ");
  if (gap === -1) return { name: rest.trim(), args: "" };
  // Only the first space separates. Everything after it is one string, because
  // a search phrase is not a word list and re-joining it would lose the spacing.
  return { name: rest.slice(0, gap).trim(), args: rest.slice(gap + 1).trim() };
}

/** Where a command's arguments go in its target. */
export const PLACEHOLDER = "{query}";

/** The action target that opens Flux's own Settings. Not an `actions.rs` id —
 *  the settings view is a frontend swap, so `runCommand` needs `openSettings`
 *  and the result row must keep the overlay open while the view changes. */
export const FLUX_SETTINGS = "flux_settings";

/**
 * Puts `args` into `template` wherever the placeholder is.
 *
 * A template with no placeholder is returned untouched: appending would build a
 * broken URL, and there is nowhere sensible to put arguments a command was not
 * written to take. The list says "takes no arguments" for those rather than
 * dropping what was typed in silence.
 */
export function expand(template: string, args: string, { encode = true } = {}): string {
  if (!template.includes(PLACEHOLDER)) return template;
  const value = encode ? encodeURIComponent(args) : args;
  return template.split(PLACEHOLDER).join(value);
}

/**
 * An argument string as an argv array, respecting double quotes.
 *
 * This exists so that launching a program never builds a shell command line.
 * The pieces below are handed to `CreateProcess` as separate arguments, so
 * `&&`, `|` and `>` are characters in a string rather than operators — there is
 * no shell present to interpret them. That is the whole safety story for the
 * `app` kind, and it is why this splits here rather than passing one string to
 * Rust and splitting it there.
 *
 * An unclosed quote runs to the end of the string. It is a typo either way, and
 * "the rest is one argument" is the reading that does something useful with it.
 */
export function splitArgs(text: string): string[] {
  const out: string[] = [];
  let current = "";
  let quoted = false;
  let started = false;

  for (const char of text) {
    if (char === '"') {
      quoted = !quoted;
      // A quote begins an argument even when what it encloses is empty, so
      // `""` survives as an argument rather than vanishing.
      started = true;
      continue;
    }
    if (!quoted && /\s/.test(char)) {
      if (started) out.push(current);
      current = "";
      started = false;
      continue;
    }
    current += char;
    started = true;
  }
  if (started) out.push(current);
  return out;
}

/** Whether a command does anything with what you type after its name. */
export const takesArguments = (command: CustomCommand): boolean =>
  command.target.includes(PLACEHOLDER) || (command.args?.includes(PLACEHOLDER) ?? false);

/**
 * The commands whose name matches `name`, best first.
 *
 * A prefix match beats a substring one, which is the whole of what a command
 * name needs: they are short, you chose them, and you are typing the one you
 * meant rather than searching for one you forgot. An empty name lists them all,
 * which is what a bare `/` shows.
 */
export function matchCommands(name: string, commands: CustomCommand[]): CustomCommand[] {
  const needle = name.trim().toLowerCase();
  if (!needle) return commands;

  return commands
    .map((command) => ({ command, at: command.name.toLowerCase().indexOf(needle) }))
    .filter((scored) => scored.at !== -1)
    .sort((a, b) => a.at - b.at || a.command.name.length - b.command.name.length)
    .map((scored) => scored.command);
}

/**
 * The catalogue Flux ships with.
 *
 * Every one of these is something the app could already do and had no name for.
 * They are `action` commands with no arguments, except the media three, which
 * `resolve` does not own — those carry an `action` id the caller maps onto
 * `media_control`. See `runCommand` in `commandRun.ts`.
 *
 * Nothing destructive. `actions.rs` knows how to shut the machine down, restart
 * it and sleep it; none of the three is here, because a two-character typo away
 * from shutting down is not a place to put shutting down. A user who wants one
 * can still write it themselves, deliberately, in Settings.
 */
export const BUILTIN_COMMANDS: CustomCommand[] = [
  // What is playing. The transport already exists — it was built for the Sound
  // widget and works for Spotify, a browser tab or a video player alike.
  { id: "builtin:play", name: "play", kind: "action", target: "media_playpause", description: "Play or pause" },
  { id: "builtin:next", name: "next", kind: "action", target: "media_next", description: "Next track" },
  { id: "builtin:prev", name: "prev", kind: "action", target: "media_previous", description: "Previous track" },
  { id: "builtin:mic", name: "mic", kind: "action", target: "mic_mute", description: "Mute or unmute the microphone" },

  // The Windows chords nobody remembers.
  { id: "builtin:lock", name: "lock", kind: "action", target: "lock", description: "Lock the screen" },
  { id: "builtin:emoji", name: "emoji", kind: "action", target: "emoji", description: "Emoji panel" },
  { id: "builtin:taskview", name: "taskview", kind: "action", target: "task_view", description: "Task view" },
  { id: "builtin:desktop", name: "desktop", kind: "action", target: "show_desktop", description: "Show the desktop" },
  { id: "builtin:project", name: "project", kind: "action", target: "project", description: "Projection settings" },
  { id: "builtin:clipboard", name: "clipboard", kind: "action", target: "windows_clipboard", description: "Windows clipboard history (Win+V)" },

  // Flux's own settings. Not an `actions.rs` id: the settings view is a
  // frontend swap, so `runCommand` routes this target to `openSettings`.
  { id: "builtin:config", name: "config", kind: "action", target: FLUX_SETTINGS, description: "Open Flux Settings" },

  // Places and panels several clicks away otherwise.
  { id: "builtin:files", name: "files", kind: "action", target: "explorer", description: "This PC" },
  { id: "builtin:downloads", name: "downloads", kind: "action", target: "downloads", description: "Downloads folder" },
  { id: "builtin:bin", name: "bin", kind: "action", target: "recycle_bin", description: "Recycle Bin" },
  { id: "builtin:taskmgr", name: "taskmgr", kind: "action", target: "task_manager", description: "Task Manager" },
  { id: "builtin:sound", name: "sound", kind: "action", target: "sound_settings", description: "Sound settings" },
  { id: "builtin:bluetooth", name: "bluetooth", kind: "action", target: "bluetooth", description: "Bluetooth settings" },
  { id: "builtin:terminal", name: "terminal", kind: "action", target: "terminal", description: "Terminal" },
  { id: "builtin:snip", name: "snip", kind: "action", target: "snipping", description: "Snip a region" },
];

/**
 * Why `draft` cannot be saved, or `null` when it can.
 *
 * Here rather than in the editor because these are rules about what a command
 * *is*, not about how a form behaves, and every one of them exists to stop a
 * command that would look saved and never fire.
 */
export function commandProblem(
  draft: Pick<CustomCommand, "name" | "kind" | "target">,
  existing: CustomCommand[],
  exceptId?: string,
): string | null {
  const name = draft.name.trim();
  if (!name) return "Give the command a name.";

  // The name is everything up to the first space — see `parseSlash` — so a name
  // with a space in it could never be typed in full.
  if (/\s/.test(name)) return "A command name cannot contain a space.";

  // Typing the slash into the name field is the obvious mistake, and it would
  // produce a command you invoke with `//gh`.
  if (name.startsWith("/")) return "Leave the slash out — it is added for you.";

  const taken = existing.some(
    (c) => c.id !== exceptId && c.name.trim().toLowerCase() === name.toLowerCase(),
  );
  if (taken) return "There is already a command with that name.";

  const target = draft.target.trim();
  if (!target) {
    return draft.kind === "action"
      ? "Choose what the command should do."
      : "Give the command something to open.";
  }

  // A URL with no scheme is handed to the shell as a file path, which fails
  // silently in a process nobody is watching.
  if (draft.kind === "url" && !/^[a-z][a-z0-9+.-]*:/i.test(target)) {
    return "A web command needs a full address, starting with https://";
  }

  return null;
}

/**
 * Built-ins and the user's own, as one list.
 *
 * A user command wins a name collision, so `/lock` can be made to mean whatever
 * you want it to mean without having to avoid the names Flux happens to ship.
 */
export function allCommands(user: CustomCommand[]): CustomCommand[] {
  const taken = new Set(user.map((c) => c.name.trim().toLowerCase()));
  return [...user, ...BUILTIN_COMMANDS.filter((b) => !taken.has(b.name))];
}
