import { describe, expect, it } from "vitest";

import { WIDGET_CARDS, WIDGET_PARTS } from "../lib/themeContract";
import { DEFAULT_STATE, fitsState, parseState, readStateComment, stateComment, STATE_MAX_BYTES } from "./state";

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

describe("parts", () => {
  const every = {
    color: "#102030", background: "#10203080", border: "#405060", font: "Geist Mono Variable",
    size: 150, weight: 700, radius: 40, opacity: 20,
  };

  it("keeps valid keys and values", () => {
    const parts = {
      "clock/time": { color: "#ff0000", background: "#00000080", border: "#112233", font: "Geist Variable", size: 120, weight: 600, radius: 8, opacity: 60 },
      "launcher/dim": { background: "#000000" },
    };
    expect(parseState({ parts }).parts).toEqual(parts);
  });

  it("drops each key outside the contract on its own", () => {
    const s = parseState({
      parts: {
        "clock/nope": { color: "#ff0000" },
        "nope/time": { color: "#ff0000" },
        "launcher/time": { color: "#ff0000" },
        "clock/time": { color: "#ff0000" },
      },
    });
    expect(s.parts).toEqual({ "clock/time": { color: "#ff0000" } });
  });

  it("drops each bad value and keeps the rest, and drops a part left empty", () => {
    const s = parseState({
      parts: {
        "clock/time": {
          color: "#ff000080", background: "red", border: "#abc", font: "Comic Sans",
          size: 5, weight: 450, radius: 41, opacity: 19, extra: 1,
        },
        "clock/date": { size: 50.5, radius: -1, opacity: 100, weight: 700 },
        "clock/face": { size: 201 },
      },
    });
    expect(s.parts).toEqual({ "clock/date": { opacity: 100, weight: 700 } });
  });

  it("keeps a size in pixels from 6 to 200", () => {
    const parts = { "clock/time": { size: 6 }, "clock/date": { size: 200 } };
    expect(parseState({ parts }).parts).toEqual(parts);
  });

  it("never keeps an opacity for the search field", () => {
    const s = parseState({ parts: { "launcher/field": { opacity: 50, color: "#ffffff" }, "launcher/field-input": { opacity: 50 } } });
    expect(s.parts).toEqual({ "launcher/field": { color: "#ffffff" } });
  });

  it("keeps at most 200 parts, the first ones in the file", () => {
    const keys = WIDGET_CARDS.flatMap((c) => WIDGET_PARTS.map((p) => `${c}/${p}`));
    const parts = Object.fromEntries(keys.map((k) => [k, { weight: 600 }]));
    const kept = Object.keys(parseState({ parts }).parts);
    expect(kept).toHaveLength(200);
    expect(kept).toEqual(keys.slice(0, 200));
  });

  it("is not polluted through __proto__", () => {
    const s = parseState(JSON.parse('{"parts":{"__proto__":{"color":"#ff0000"}}}'));
    expect(Object.keys(s.parts)).toEqual([]);
    expect(Object.getPrototypeOf(s.parts)).toBe(Object.prototype);
  });

  it("knows when the state comment would be too big to read back", () => {
    expect(fitsState(DEFAULT_STATE)).toBe(true);
    const keys = WIDGET_CARDS.flatMap((c) => WIDGET_PARTS.map((p) => `${c}/${p}`)).slice(0, 200);
    const big = parseState({ parts: Object.fromEntries(keys.map((k) => [k, every])) });
    expect(Object.keys(big.parts)).toHaveLength(200);
    expect(fitsState(big)).toBe(false);
    expect(readStateComment(`/*\n * format: 2\n */\n${stateComment(big)}`)).toBeNull();
  });
});
