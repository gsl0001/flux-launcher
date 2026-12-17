import { describe, expect, it } from "vitest";

import type { UserTheme } from "./commands";
import { themePaint } from "./themePaint";
import { themeHash, type ThemeStatus } from "./themeStatus";

const file = (over: Partial<UserTheme> = {}): UserTheme => ({
  id: "user:neon", name: "Neon", hint: "", base: "carbon",
  css: ".a{color:red}", format: 2, refused: null, ...over,
});

describe("themePaint", () => {
  it("paints a built-in pick with no css", () => {
    expect(themePaint("aura", { status: "none" }, "auto")).toEqual({ base: "aura", css: null, user: null });
  });

  it("injects a usable file on its base", () => {
    const theme = file();
    expect(themePaint("user:neon", { status: "ready", theme }, "auto")).toEqual({ base: "carbon", css: ".a{color:red}", user: theme });
  });

  it("paints a refused file's base and injects nothing", () => {
    const theme = file({ refused: "format-newer", css: "" });
    expect(themePaint("user:neon", { status: "ready", theme }, "auto")).toEqual({ base: "carbon", css: null, user: null });
  });

  it("paints Slate for a missing file and while the folder is read", () => {
    expect(themePaint("user:gone", { status: "missing" }, "auto").base).toBe("slate");
    expect(themePaint("user:neon", { status: "loading" }, "auto")).toEqual({ base: "slate", css: null, user: null });
  });

  it("drops the theme's css, not its base, under high contrast 'always'", () => {
    const theme = file();
    expect(themePaint("user:neon", { status: "ready", theme }, "always")).toEqual({ base: "carbon", css: null, user: theme });
  });

  describe("with the guard status", () => {
    const off = (theme: UserTheme, over: Partial<ThemeStatus> = {}): ThemeStatus => ({
      safe_mode: false,
      disabled: { id: theme.id, hash: themeHash(theme.css), reason: "search-hidden" },
      ...over,
    });

    it("paints Flux's own look in safe mode, for a file and for a built-in pick", () => {
      const theme = file();
      const safe: ThemeStatus = { safe_mode: true, disabled: null };
      expect(themePaint("user:neon", { status: "ready", theme }, "auto", safe)).toEqual({ base: "slate", css: null, user: null });
      expect(themePaint("aura", { status: "none" }, "auto", safe)).toEqual({ base: "aura", css: null, user: null });
    });

    it("paints the base of a theme that was turned off", () => {
      const theme = file();
      expect(themePaint("user:neon", { status: "ready", theme }, "auto", off(theme))).toEqual({ base: "carbon", css: null, user: null });
    });

    it("an edited file (a different hash) is no longer disabled", () => {
      const theme = file();
      const status = off(theme);
      const edited = file({ css: ".a{color:blue}" });
      expect(themePaint("user:neon", { status: "ready", theme: edited }, "auto", status)).toEqual({ base: "carbon", css: ".a{color:blue}", user: edited });
    });

    it("another theme's turn-off does not touch this one", () => {
      const theme = file();
      const status = off(file({ id: "user:other" }));
      expect(themePaint("user:neon", { status: "ready", theme }, "auto", status).css).toBe(theme.css);
    });
  });
});
