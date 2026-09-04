import { describe, expect, it } from "vitest";

import {
  KEY_PREFIX,
  KIND_PRIOR,
  KIND_TIEBREAK,
  KNOWN_PREFIXES,
  WEB_KEY,
  commandKey,
  keyFor,
  type ResultKind,
} from "./kinds";
import { appKey } from "./frecency";
import { toolKey } from "./sources/tools";
import { settingKey } from "./sources/settings";

const KINDS = Object.keys(KEY_PREFIX) as ResultKind[];

/** The namespaces belonging to no single kind, from their own builders. */
const EXTRA_PREFIXES = [commandKey(""), WEB_KEY];

/**
 * Whether `key` sits in a namespace both sides of the bridge know about — the
 * frontend's mirror of `usage.rs::migrate`'s test, and a test helper rather
 * than production code because nothing that ships needs to ask.
 */
const hasKnownPrefix = (key: string) =>
  KNOWN_PREFIXES.some((prefix) => (prefix === WEB_KEY ? key === WEB_KEY : key.startsWith(prefix)));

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

  it("cannot let two key builders collide on the same id", () => {
    // Every builder that ships, not just `keyFor`: a `/command` and a built-in
    // tool of the same name are different things with different histories, and
    // the web fallback is the one key with no namespace at all (SI-2).
    const keys = [...KINDS.map((kind) => keyFor(kind, "same")), commandKey("same"), WEB_KEY];

    expect(new Set(keys).size, keys.join(" ")).toBe(keys.length);
  });

  it("agrees with `keyFor` wherever a source builds its own keys", () => {
    // The per-source builders are conveniences, not second opinions: a drift
    // between them and the namespace table is what SI-2 exists to prevent.
    expect(appKey("C:\\a.lnk")).toBe(keyFor("app", "C:\\a.lnk"));
    expect(toolKey("Calculator")).toBe(keyFor("tool", "Calculator"));
    expect(settingKey("ms-settings.powersleep")).toBe(
      keyFor("setting", "ms-settings.powersleep"),
    );
    expect(commandKey("gh")).toBe("cmd:gh");
    expect(WEB_KEY).toBe("web");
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
