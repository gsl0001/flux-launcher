import { describe, expect, it } from "vitest";

import {
  EXTRA_PREFIXES,
  KEY_PREFIX,
  KIND_PRIOR,
  KIND_TIEBREAK,
  KNOWN_PREFIXES,
  hasKnownPrefix,
  keyFor,
  type ResultKind,
} from "./kinds";

const KINDS = Object.keys(KEY_PREFIX) as ResultKind[];

describe("key namespaces (SI-2, SI-3)", () => {
  it("gives every kind a namespace that Rust also knows about", () => {
    // The other half of this is `known_prefixes_covers_every_frontend_kind` in
    // `usage.rs`, which reads the same JSON: a kind added here without a
    // namespace in `keyPrefixes.json` fails the Rust build, and a namespace
    // added there without a kind fails nothing but is harmless.
    for (const kind of KINDS) {
      expect(KNOWN_PREFIXES, `${kind} has no namespace`).toContain(KEY_PREFIX[kind]);
    }
    for (const extra of EXTRA_PREFIXES) expect(KNOWN_PREFIXES).toContain(extra);
  });

  it("gives every kind a namespace no other kind uses", () => {
    const prefixes = KINDS.map((kind) => KEY_PREFIX[kind]);
    expect(new Set(prefixes).size).toBe(prefixes.length);
  });

  it("cannot let two kinds collide on the same id", () => {
    const keys = KINDS.map((kind) => keyFor(kind, "same"));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("recognises a key from every namespace, and nothing else", () => {
    for (const kind of KINDS) expect(hasKnownPrefix(keyFor(kind, "x"))).toBe(true);
    expect(hasKnownPrefix("web")).toBe(true);
    expect(hasKnownPrefix("cmd:mine")).toBe(true);
    expect(hasKnownPrefix("Claude_pzs8!Claude")).toBe(false);
  });
});

describe("the kind prior (SI-66)", () => {
  it("has exactly two non-zero arms", () => {
    const nonZero = Object.entries(KIND_PRIOR).filter(([, prior]) => prior !== 0);
    expect(nonZero).toEqual([
      ["window", 2],
      ["semantic", -Infinity],
    ]);
  });
});

describe("the tiebreak (SI-67)", () => {
  it("orders window, app, setting, action, tool, snippet, file", () => {
    const order = (Object.keys(KIND_TIEBREAK) as ResultKind[])
      .filter((kind) => kind !== "clip" && kind !== "semantic")
      .sort((a, b) => KIND_TIEBREAK[a] - KIND_TIEBREAK[b]);

    expect(order).toEqual(["window", "app", "setting", "action", "tool", "snippet", "file"]);
  });
});
