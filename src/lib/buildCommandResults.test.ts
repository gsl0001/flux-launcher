import { describe, expect, it, vi } from "vitest";

import { buildCommandResults } from "./buildResults";
import type { CustomCommand } from "./customCommands";

const gh: CustomCommand = {
  id: "a",
  name: "gh",
  kind: "url",
  target: "https://github.com/search?q={query}",
  description: "Search GitHub",
};

const mail: CustomCommand = {
  id: "b",
  name: "mail",
  kind: "url",
  target: "https://mail.google.com",
};

const build = (query: string, commands = [gh, mail], run = vi.fn(async () => {})) =>
  buildCommandResults({ query, commands, usage: {}, now: 0, run });

describe("buildCommandResults", () => {
  it("is null for a query that is not a slash query", () => {
    expect(build("chrome")).toBeNull();
  });

  /** Null and empty mean different things: null is "this is not a command
   *  query, go and search normally", empty is "it is, and nothing matched". */
  it("is an empty list, not null, when a slash query matches nothing", () => {
    const rows = build("/zzz");
    expect(rows).not.toBeNull();
    expect(rows).toHaveLength(0);
  });

  /** Your own first, then the built-ins — `allCommands` orders it that way so a
   *  bare slash opens on what you wrote rather than on what Flux ships. The
   *  list is capped like any other, so this checks the head, not the whole. */
  it("lists your own commands first for a bare slash", () => {
    const rows = build("/")!;
    expect(rows.slice(0, 2).map((r) => r.name)).toEqual(["/gh", "/mail"]);
    expect(rows.length).toBeGreaterThan(2);
  });

  it("narrows as you type", () => {
    expect(build("/gh")!.map((r) => r.name)).toEqual(["/gh"]);
  });

  it("shows the arguments alongside a command that takes them", () => {
    const rows = build("/gh tauri window")!;
    expect(rows[0].name).toBe("/gh tauri window");
  });

  it("describes a command by its description when it has one", () => {
    expect(build("/gh")![0].detail).toBe("Search GitHub");
  });

  /** Without a description the row still has to say what it will do, and the
   *  expanded target is the most honest answer available. */
  it("falls back to the target it will open", () => {
    expect(build("/mail")![0].detail).toBe("https://mail.google.com");
  });

  /** Typing arguments at a command that has nowhere to put them would otherwise
   *  look like it was working. */
  it("says so when a command takes no arguments", () => {
    expect(build("/mail anything")![0].detail).toBe("Takes no arguments");
  });

  it("runs the command with the arguments when picked", async () => {
    const run = vi.fn(async () => {});
    const rows = build("/gh tauri window", [gh, mail], run)!;
    await rows[0].run();
    expect(run).toHaveBeenCalledWith(gh, "tauri window");
  });

  /** Keyed on the id rather than the name, so renaming a command in Settings
   *  does not throw away how often it has been used. */
  it("keys a row on the command's id", () => {
    expect(build("/gh")![0].key).toBe("cmd:a");
  });

  it("includes the built-in catalogue", () => {
    const names = build("/play")!.map((r) => r.name);
    expect(names).toContain("/play");
  });

  /** A user command of the same name replaces the built-in rather than sitting
   *  beside it, so the list never offers two rows spelled the same. */
  it("lets a user command shadow a built-in of the same name", () => {
    const mine: CustomCommand = { id: "z", name: "lock", kind: "url", target: "https://x.test" };
    const rows = build("/lock", [mine])!;
    expect(rows).toHaveLength(1);
    expect(rows[0].key).toBe("cmd:z");
  });
});
