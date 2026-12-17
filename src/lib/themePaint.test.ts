import { describe, expect, it } from "vitest";

import type { UserTheme } from "./commands";
import { themePaint } from "./themePaint";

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
});
