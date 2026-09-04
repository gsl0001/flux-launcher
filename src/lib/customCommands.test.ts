import { describe, expect, it } from "vitest";

import {
  BUILTIN_COMMANDS,
  commandProblem,
  expand,
  matchCommands,
  parseClipboard,
  parseSlash,
  splitArgs,
  CLIPBOARD_PREFIX,
  type CustomCommand,
} from "./customCommands";

const cmd = (over: Partial<CustomCommand> = {}): CustomCommand => ({
  id: "1",
  name: "gh",
  kind: "url",
  target: "https://github.com/search?q={query}",
  ...over,
});

describe("parseSlash", () => {
  it("splits the name from the arguments", () => {
    expect(parseSlash("/gh tauri window")).toEqual({ name: "gh", args: "tauri window" });
  });

  it("reads a bare name as no arguments", () => {
    expect(parseSlash("/lock")).toEqual({ name: "lock", args: "" });
  });

  it("reads a lone slash as an empty name, which lists everything", () => {
    expect(parseSlash("/")).toEqual({ name: "", args: "" });
  });

  /**
   * CL-15. `//foo` used to parse as a command named `/foo` — which matched
   * nothing, so entering clipboard mode showed an empty command list. A command
   * name can never begin with a slash, so the second one is free.
   */
  it("leaves the clipboard prefix alone", () => {
    expect(parseSlash("//")).toBeNull();
    expect(parseSlash("//foo")).toBeNull();
    expect(parseSlash("  //foo")).toBeNull();
  });

  /** Only a *leading* `//`: a command whose name is empty is still a command. */
  it("still parses a slash followed by a spaced slash as a command", () => {
    expect(parseSlash("/ /foo")).toEqual({ name: "", args: "/foo" });
  });
});

describe("parseClipboard (CL-15)", () => {
  it("returns the query behind the prefix", () => {
    expect(parseClipboard("//foo")).toBe("foo");
    expect(parseClipboard("//  invoice 4471")).toBe("invoice 4471");
  });

  /**
   * `""` and `null` are different answers and both callers depend on it: an
   * empty clipboard query lists the history by recency (SI-15), where `null` is
   * an ordinary search.
   */
  it("tells an empty clipboard query from no clipboard query at all", () => {
    expect(parseClipboard("//")).toBe("");
    expect(parseClipboard("/foo")).toBeNull();
    expect(parseClipboard("foo")).toBeNull();
    expect(parseClipboard("")).toBeNull();
  });

  it("only counts a leading prefix, so a path is not a mode", () => {
    expect(parseClipboard("C://Users")).toBeNull();
    expect(parseClipboard("/ /foo")).toBeNull();
    // Leading whitespace is skipped, exactly as `parseSlash` skips it.
    expect(parseClipboard("  //x")).toBe("x");
    expect(CLIPBOARD_PREFIX).toBe("//");
  });

  /** Only the first space separates; everything after it is one argument
   *  string, because a URL query or a search phrase is not a word list. */
  it("keeps the arguments whole", () => {
    expect(parseSlash("/g  two  spaces ")).toEqual({ name: "g", args: "two  spaces" });
  });

  it("is not a slash query without the slash", () => {
    expect(parseSlash("gh tauri")).toBeNull();
    expect(parseSlash("")).toBeNull();
  });

  /** A leading space still counts: the field is trimmed before it gets here in
   *  the app, and a query that starts with whitespace is a typo, not a search
   *  for a slash. */
  it("tolerates leading whitespace", () => {
    expect(parseSlash("  /lock")).toEqual({ name: "lock", args: "" });
  });

  /** A Windows path is not a command. Backslash-led input reaches this too. */
  it("is not a slash query for a path", () => {
    expect(parseSlash("C:/Users")).toBeNull();
  });
});

describe("expand", () => {
  it("puts the arguments where the placeholder is", () => {
    expect(expand("https://github.com/search?q={query}", "tauri window")).toBe(
      "https://github.com/search?q=tauri%20window",
    );
  });

  it("encodes what it substitutes", () => {
    expect(expand("https://x.test/?q={query}", "a&b=c")).toBe("https://x.test/?q=a%26b%3Dc");
  });

  it("replaces every occurrence", () => {
    expect(expand("{query}/{query}", "x")).toBe("x/x");
  });

  /** A template with no placeholder takes no arguments, and says so by simply
   *  being itself. Appending would produce a broken URL and passing them
   *  silently nowhere would lose what the user typed without telling them —
   *  the card that offers the command shows "takes no arguments" instead. */
  it("leaves a template without a placeholder alone", () => {
    expect(expand("https://mail.google.com", "ignored")).toBe("https://mail.google.com");
  });

  /** A path or an executable is not a URL, so it must not be percent-encoded. */
  it("does not encode when told not to", () => {
    expect(expand("C:\\tools\\{query}.txt", "my notes", { encode: false })).toBe(
      "C:\\tools\\my notes.txt",
    );
  });
});

describe("matchCommands", () => {
  const mine = [cmd({ id: "a", name: "gh" }), cmd({ id: "b", name: "grep", kind: "path", target: "C:\\x" })];

  it("lists everything for an empty name", () => {
    expect(matchCommands("", mine).map((c) => c.name)).toEqual(["gh", "grep"]);
  });

  it("filters by prefix, best first", () => {
    expect(matchCommands("g", mine).map((c) => c.name)).toEqual(["gh", "grep"]);
    expect(matchCommands("gr", mine).map((c) => c.name)).toEqual(["grep"]);
  });

  it("finds nothing for a name no command has", () => {
    expect(matchCommands("zzz", mine)).toEqual([]);
  });

  it("ignores case", () => {
    expect(matchCommands("GH", mine).map((c) => c.name)).toEqual(["gh"]);
  });
});

describe("the built-in catalogue", () => {
  it("offers the things Flux can already do", () => {
    const names = BUILTIN_COMMANDS.map((c) => c.name);
    for (const want of ["play", "next", "lock", "emoji", "mic"]) {
      expect(names, `/${want} should be built in`).toContain(want);
    }
  });

  it("gives every command a unique name", () => {
    const names = BUILTIN_COMMANDS.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
  });

  /** Nothing that cannot be undone. `actions.rs` knows how to shut the machine
   *  down; a two-character typo away from it in a list you scroll is not where
   *  that belongs. */
  it("offers nothing destructive", () => {
    const names = BUILTIN_COMMANDS.map((c) => c.name);
    for (const never of ["shutdown", "restart", "sleep"]) {
      expect(names, `/${never} must not be a built-in`).not.toContain(never);
    }
  });
});

describe("splitArgs", () => {
  it("splits on whitespace", () => {
    expect(splitArgs("--flag value")).toEqual(["--flag", "value"]);
  });

  it("keeps a quoted run together", () => {
    expect(splitArgs('--path "C:\\Program Files\\thing" --x')).toEqual([
      "--path",
      "C:\\Program Files\\thing",
      "--x",
    ]);
  });

  it("collapses runs of whitespace", () => {
    expect(splitArgs("  a   b  ")).toEqual(["a", "b"]);
  });

  it("is empty for an empty string", () => {
    expect(splitArgs("")).toEqual([]);
    expect(splitArgs("   ")).toEqual([]);
  });

  /** An unterminated quote is a typo, and the useful reading of it is "the rest
   *  is one argument" rather than an error the user has to decode. */
  it("treats an unclosed quote as running to the end", () => {
    expect(splitArgs('a "b c')).toEqual(["a", "b c"]);
  });

  /** The argv array is the whole safety story: there is no shell, so these are
   *  characters in a string rather than operators. */
  it("does not treat shell metacharacters as anything", () => {
    expect(splitArgs("a && b | c")).toEqual(["a", "&&", "b", "|", "c"]);
  });
});

describe("commandProblem", () => {
  const mine = [cmd({ id: "a", name: "gh" })];
  const ok = { name: "yt", kind: "url" as const, target: "https://youtube.com/results?q={query}" };

  it("accepts a well-formed command", () => {
    expect(commandProblem(ok, mine)).toBeNull();
  });

  it("needs a name", () => {
    expect(commandProblem({ ...ok, name: "  " }, mine)).toMatch(/name/i);
  });

  /** The name is everything up to the first space, so one containing a space
   *  could never be typed in full. */
  it("refuses a name with a space in it", () => {
    expect(commandProblem({ ...ok, name: "my cmd" }, mine)).toMatch(/space/i);
  });

  it("refuses a name that already includes the slash", () => {
    expect(commandProblem({ ...ok, name: "/yt" }, mine)).toMatch(/slash/i);
  });

  it("refuses a name another command already has", () => {
    expect(commandProblem({ ...ok, name: "GH" }, mine)).toMatch(/already/i);
  });

  it("lets a command keep its own name while being edited", () => {
    expect(commandProblem({ ...ok, name: "gh" }, mine, "a")).toBeNull();
  });

  it("needs a target", () => {
    expect(commandProblem({ ...ok, target: "" }, mine)).toMatch(/open/i);
  });

  it("says something different when an action has no target", () => {
    expect(commandProblem({ name: "x", kind: "action", target: "" }, mine)).toMatch(/do/i);
  });

  /** A schemeless URL is handed to the shell as a file path and fails silently
   *  in a process nobody is watching. */
  it("refuses a web address with no scheme", () => {
    expect(commandProblem({ ...ok, target: "youtube.com" }, mine)).toMatch(/https/i);
  });

  it("accepts a non-http scheme", () => {
    expect(commandProblem({ ...ok, target: "ms-settings:display" }, mine)).toBeNull();
  });

  it("does not demand a scheme of a path", () => {
    expect(
      commandProblem({ name: "work", kind: "path", target: "D:\projects" }, mine),
    ).toBeNull();
  });
});
