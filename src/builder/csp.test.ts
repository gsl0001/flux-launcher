import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { builderCsp, FLUX_CSP } from "./csp";

const conf = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));

describe("builder CSP", () => {
  it("is Flux's own CSP in the preview frames", () => {
    expect(FLUX_CSP).toBe(conf.app.security.csp);
    expect(builderCsp("frame")).toBe(conf.app.security.csp);
  });

  it("lets the shell frame its own pages and changes nothing else", () => {
    const shell = builderCsp("shell");
    expect(shell).toContain("frame-src 'self'");
    expect(shell).not.toContain("asset.localhost;");
    const rest = (s: string) => s.split(";").map((d) => d.trim()).filter((d) => !d.startsWith("frame-src"));
    expect(rest(shell)).toEqual(rest(FLUX_CSP));
  });
});
