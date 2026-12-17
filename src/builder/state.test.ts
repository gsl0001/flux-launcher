import { describe, expect, it } from "vitest";

import { DEFAULT_STATE, parseState, readStateComment, stateComment, STATE_MAX_BYTES } from "./state";

const header = "/*\n * name: Ember\n * base: carbon\n * format: 2\n */\n";

describe("parseState", () => {
  it("fills every field from the defaults when given nothing", () => {
    expect(parseState({})).toEqual(DEFAULT_STATE);
    expect(parseState(null)).toEqual(DEFAULT_STATE);
    expect(parseState([1, 2])).toEqual(DEFAULT_STATE);
  });

  it("keeps good values and drops bad ones field by field", () => {
    const s = parseState({
      name: "Ember",
      base: "carbon",
      colors: { "--w-bg": "#101010", "--w-text": "red", "--w-line": "#12345678", "--nope": "#fff" },
      fonts: { text: "Inter Variable", num: "Comic Sans" },
      radius: 12,
      edge: "glow",
      backdrop: "lava",
      shapes: { clock: "circle", system: "hexagon", nope: "rect" },
      extra: true,
    });
    expect(s.name).toBe("Ember");
    expect(s.base).toBe("carbon");
    expect(s.colors).toEqual({ "--w-bg": "#101010", "--w-line": "#12345678" });
    expect(s.fonts).toEqual({ text: "Inter Variable" });
    expect(s.radius).toBe(12);
    expect(s.edge).toBe("glow");
    expect(s.backdrop).toBe(DEFAULT_STATE.backdrop);
    expect(s.shapes).toEqual({ clock: "circle" });
    expect("extra" in s).toBe(false);
  });

  it("refuses an unknown base, an out-of-range radius and a non-string name", () => {
    const s = parseState({ base: "hacker", radius: 400, name: 7 });
    expect(s.base).toBe(DEFAULT_STATE.base);
    expect(s.radius).toBeNull();
    expect(s.name).toBe(DEFAULT_STATE.name);
  });

  it("keeps a grid only when every name is a region of that grid or a dot", () => {
    const s = parseState({
      sheet: [["search", "search"], ["pins", "."]],
      workbench: [["nav", "evil name"]],
      cards: { clock: [["time"], ["date"]], system: [["time"]], nope: [["x"]] },
    });
    expect(s.sheet).toEqual([["search", "search"], ["pins", "."]]);
    expect(s.workbench).toBeNull();
    expect(s.cards).toEqual({ clock: [["time"], ["date"]] });
  });

  it("refuses ragged grids", () => {
    expect(parseState({ sheet: [["search", "pins"], ["recent"]] }).sheet).toBeNull();
  });

  it("never merges into an existing object", () => {
    const s = parseState(JSON.parse('{"__proto__":{"polluted":1},"colors":{"__proto__":{"x":1}}}'));
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(s.colors)).toBe(Object.prototype);
    expect(Object.keys(s.colors)).toEqual([]);
  });
});

describe("the state comment", () => {
  it("round-trips, escaping */", () => {
    const state = { ...DEFAULT_STATE, name: "a */ b", hint: "*/*/" };
    const comment = stateComment(state);
    expect(comment.startsWith("/* flux-builder: ")).toBe(true);
    expect(comment.slice(2, -2)).not.toContain("*/");
    expect(readStateComment(header + comment + "\n@layer flux-builder {}")).toEqual(state);
  });

  it("counts only directly after the header", () => {
    const comment = stateComment({ ...DEFAULT_STATE, name: "X" });
    expect(readStateComment(header + "\n\n" + comment)).not.toBeNull();
    expect(readStateComment(header + ".a{}\n" + comment)).toBeNull();
    expect(readStateComment(comment)).toBeNull();
  });

  it("is ignored when over the cap or not JSON", () => {
    const big = `/* flux-builder: {"name":"${"x".repeat(STATE_MAX_BYTES)}"} */`;
    expect(readStateComment(header + big)).toBeNull();
    expect(readStateComment(header + "/* flux-builder: {nope */")).toBeNull();
  });
});
