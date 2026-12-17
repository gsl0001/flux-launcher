import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

// Every way a theme can name a URL, injected the way a user theme arrives, on
// the review page served under Flux's real dev CSP. None may leave the machine.
// FLUX_NO_CSP=1 drops the header: the sanity check that these tests can see a
// request at all.

const dir = resolve("src/lib/__fixtures__/theme-import");
const cases: Record<string, { refused: string | null }> = JSON.parse(readFileSync(resolve(dir, "cases.json"), "utf8"));
const config = JSON.parse(readFileSync(resolve("src-tauri/tauri.conf.json"), "utf8"));
const devCsp: string = config.app.security.devCsp;

const URL_CODES = ["url-not-image-data", "import", "font-face-url"];
const fixtures = readdirSync(dir).filter((f) => f.endsWith(".css") && URL_CODES.includes(cases[f]?.refused ?? ""));

test("the fixtures are found", () => {
  expect(fixtures.length).toBeGreaterThan(10);
});

for (const file of fixtures) {
  test(`${file} makes no request`, async ({ page }) => {
    const css = readFileSync(resolve(dir, file), "utf8").replaceAll("example.com", "127.0.0.1:9");
    const remote: string[] = [];
    const blocked = new Set<string>();
    // Chromium reports a CSP-blocked request as a request that failed with "csp";
    // it never left the renderer. Anything else that failed or succeeded did.
    page.on("requestfailed", (r) => {
      if (r.failure()?.errorText === "csp") blocked.add(r.url());
    });
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.hostname !== "localhost" && url.protocol.startsWith("http")) remote.push(request.url());
    });
    if (!process.env.FLUX_NO_CSP) {
      await page.route("**/review/index.html**", async (route) => {
        const response = await route.fetch();
        // Vite's dev server inlines one script (the React refresh preamble); the
        // packaged app has none. Allow that script by hash and nothing else.
        const hashes = [...(await response.text()).matchAll(/<script type="module">([\s\S]*?)<\/script>/g)].map(
          (m) => `'sha256-${createHash("sha256").update(m[1]).digest("base64")}'`,
        );
        const policy = devCsp.replace("script-src 'self'", `script-src 'self' ${hashes.join(" ")}`);
        await route.fulfill({ response, headers: { ...response.headers(), "content-security-policy": policy } });
      });
    }

    await page.goto("/review/index.html?theme=slate&view=widget&card=clock");
    await page.locator("[data-widget-theme]").first().waitFor({ state: "attached", timeout: 30_000 });
    await page.evaluate((text) => {
      const style = document.createElement("style");
      style.textContent = text;
      document.body.appendChild(style);
      document.querySelector("[data-widget-theme]")?.classList.add("a");
      const probe = document.createElement("div");
      probe.className = "a";
      probe.textContent = "probe";
      document.body.appendChild(probe);
    }, css);
    await page.waitForTimeout(500);

    expect(remote.filter((url) => !blocked.has(url))).toEqual([]);
  });
}
