import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Flux's CSP is what keeps a theme's CSS from reaching the network. connect-src
// is not checked: it legitimately names Open-Meteo for the weather card, and
// CSS cannot open a connection.

const config = JSON.parse(readFileSync(resolve(__dirname, "../../src-tauri/tauri.conf.json"), "utf8"));
const { csp, devCsp } = config.app.security as { csp: string; devCsp: string };

const LOCAL = ["'self'", "'unsafe-inline'", "'none'", "asset:", "http://asset.localhost", "data:", "blob:"];
const CSS_DIRECTIVES = ["default-src", "style-src", "img-src", "font-src", "media-src"];

function directives(policy: string) {
  const out = new Map<string, string[]>();
  for (const part of policy.split(";")) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name) out.set(name, sources);
  }
  return out;
}

describe.each([
  ["csp", csp, []],
  ["devCsp", devCsp, ["http://localhost:1420"]],
])("%s", (_name, policy, extra) => {
  const parsed = directives(policy);

  it.each(CSS_DIRECTIVES)("%s names only local sources", (directive) => {
    const sources = parsed.get(directive);
    if (!sources) return;
    for (const source of sources) expect([...LOCAL, ...extra]).toContain(source);
  });

  it("has no object or base URL", () => {
    expect(parsed.get("object-src")).toEqual(["'none'"]);
    expect(parsed.get("base-uri")).toEqual(["'none'"]);
  });
});
