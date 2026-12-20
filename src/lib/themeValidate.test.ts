import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { validateTheme } from "./themeValidate";

const dir = new URL("./__fixtures__/theme-import/", import.meta.url);
const cases: Record<string, { refused: string | null; format: number }> = JSON.parse(
  readFileSync(new URL("cases.json", dir), "utf8"),
);

describe("validateTheme", () => {
  it("covers every fixture file", () => {
    const files = readdirSync(dir).filter((f) => f.endsWith(".css")).sort();
    expect(files).toEqual(Object.keys(cases).sort());
  });

  it.each(Object.entries(cases))("%s", (file, want) => {
    const got = validateTheme(file.replace(/\.css$/, ""), new Uint8Array(readFileSync(new URL(file, dir))));
    expect({ refused: got.refused, format: got.format }).toEqual(want);
  });

  it("reads a base whose name has a hyphen, as Rust does", () => {
    expect(validateTheme("x", new TextEncoder().encode("/* base: Pebble-Dark */")).base).toBe("pebble-dark");
  });

  it("allows exactly 256 KB", () => {
    expect(validateTheme("x", new Uint8Array(262144).fill(32)).refused).toBeNull();
    expect(validateTheme("x", new Uint8Array(262145).fill(32)).refused).toBe("too-large");
  });
});

describe("a refused file", () => {
  const encode = (text: string) => new TextEncoder().encode(text);

  it("keeps the name and base its header gives when it is too large", () => {
    const head = encode("/*\n * name: Big Paper\n * base: paper\n */\n");
    const bytes = new Uint8Array(262145).fill(32);
    bytes.set(head);
    expect(validateTheme("big", bytes)).toMatchObject({ name: "Big Paper", base: "paper", css: "", refused: "too-large" });
  });

  it("keeps them when it is not UTF-8", () => {
    const bytes = Uint8Array.from([...encode("/* name: Latin\n * base: carbon */\n.a{content:\""), 0xe9, ...encode("\"}")]);
    expect(validateTheme("latin", bytes)).toMatchObject({ name: "Latin", base: "carbon", css: "", refused: "not-utf8" });
  });
});
