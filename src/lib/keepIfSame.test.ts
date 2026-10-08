import { describe, expect, it } from "vitest";

import { keepIfSame } from "./keepIfSame";

describe("keepIfSame", () => {
  it("keeps the current list when a refetch says the same thing", () => {
    const prev = [{ name: "Code", path: "C:\\a", icon: "data:x" }];
    const next = [{ name: "Code", path: "C:\\a", icon: "data:x" }];
    expect(keepIfSame(next)(prev)).toBe(prev);
  });

  it("takes the new list when an item, its order or its length changed", () => {
    const prev = [{ name: "Code" }, { name: "Edge" }];
    expect(keepIfSame([{ name: "Code" }, { name: "Chrome" }])(prev)).not.toBe(prev);
    expect(keepIfSame([{ name: "Edge" }, { name: "Code" }])(prev)).not.toBe(prev);
    expect(keepIfSame([{ name: "Code" }])(prev)).not.toBe(prev);
  });

  it("compares a record of records, as usage history is", () => {
    const prev = { "app:a": { count: 2, last_used_ms: 5 } };
    expect(keepIfSame({ "app:a": { count: 2, last_used_ms: 5 } })(prev)).toBe(prev);
    expect(keepIfSame({ "app:a": { count: 3, last_used_ms: 9 } })(prev)).not.toBe(prev);
  });
});
