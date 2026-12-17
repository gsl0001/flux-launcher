// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import { DEFAULT_STATE } from "../state";
import { composeFile } from "../themeFile";
import { downloadTheme, readThemeFile } from "./fileActions";

describe("downloadTheme", () => {
  it("saves a file Flux accepts, named after the theme", async () => {
    const save = vi.fn();
    const text = composeFile(DEFAULT_STATE, "");
    const r = downloadTheme("Warm Ember", text, save);
    expect(r).toEqual({ ok: true, fileName: "warm-ember.css" });
    expect(save).toHaveBeenCalledWith("warm-ember.css", expect.any(Blob));
    const blob = save.mock.calls[0][1] as Blob;
    expect(await blob.text()).toBe(text);
  });

  it("names an unnamed theme 'theme'", () => {
    const save = vi.fn();
    expect(downloadTheme("", composeFile(DEFAULT_STATE, ""), save)).toEqual({ ok: true, fileName: "theme.css" });
  });

  const base = composeFile(DEFAULT_STATE, "");
  it.each([
    base + ".a{background:url(https://x.test/a.png)}",
    base + "@import 'https://x.test/a.css';",
    base + ".a{background:u\\72l(https://x.test/a.png)}",
    "/*\n * format: 3\n */\n",
  ])("refuses %j and saves nothing", (text) => {
    const save = vi.fn();
    const r = downloadTheme("x", text, save);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason.length).toBeGreaterThan(0);
    expect(save).not.toHaveBeenCalled();
  });
});

describe("readThemeFile", () => {
  it("reads a file's text", async () => {
    expect(await readThemeFile(new File(["a{}"], "a.css"))).toBe("a{}");
  });

  it("reads one byte past the limit and no more, so size still refuses it", async () => {
    const big = new File(["x".repeat(300 * 1024)], "big.css");
    expect((await readThemeFile(big)).length).toBe(256 * 1024 + 1);
  });
});
