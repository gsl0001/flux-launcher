import { expect, test, type Page } from "@playwright/test";

// A user theme is injected as an unlayered <style> after the built-in sheets.
// Some built-in rules must be important to beat React inline styles; a user
// theme's own important declaration at the same specificity has to beat them in
// turn, or no theme based on that built-in could change those properties.

async function open(page: Page, params: Record<string, string>, ready: string) {
  await page.goto(`/review/index.html?${new URLSearchParams(params)}`);
  await page.locator(ready).first().waitFor({ state: "attached", timeout: 30_000 });
}

async function inject(page: Page, css: string) {
  await page.evaluate((text) => {
    const style = document.createElement("style");
    style.textContent = text;
    document.body.appendChild(style);
  }, css);
}

const computed = (page: Page, selector: string, prop: string) =>
  page.evaluate(
    ([sel, p]) => {
      const el = document.querySelector(sel);
      return el ? getComputedStyle(el).getPropertyValue(p) : null;
    },
    [selector, prop],
  );

test.describe("a user theme's !important", () => {
  test("overrides Aura's heading colour", async ({ page }) => {
    // The system card has no heading; the weather card does.
    await open(page, { theme: "aura", view: "widget", card: "weather" }, '[data-widget-theme="aura"] [data-part="heading"]');
    const heading = '[data-widget-theme="aura"] [data-part="heading"]';
    expect(await computed(page, heading, "color")).not.toBe("rgb(255, 0, 0)");
    // The same specificity as Aura's own rule: two attribute selectors.
    await inject(page, '[data-widget-theme] [data-part="heading"] { color: rgb(255, 0, 0) !important; }');
    expect(await computed(page, heading, "color")).toBe("rgb(255, 0, 0)");
  });

  test("overrides Holo's surface fill", async ({ page }) => {
    await open(page, { theme: "holo", view: "widget", card: "system" }, '[data-widget-theme="holo"] [data-part="surface"]');
    const surface = '[data-widget-theme="holo"] [data-part="surface"]';
    expect(await computed(page, surface, "background-color")).not.toBe("rgb(0, 0, 255)");
    await inject(page, '[data-widget-theme] [data-part="surface"] { background-color: rgb(0, 0, 255) !important; }');
    expect(await computed(page, surface, "background-color")).toBe("rgb(0, 0, 255)");
  });

  test("overrides Prism's pin strip columns in the launcher", async ({ page }) => {
    await open(page, { theme: "prism", layout: "sheet" }, 'input[role="combobox"]');
    // The built-in rule's own selector, so the specificity is equal by construction.
    const strip =
      ':root[data-launcher-theme="widgets"][data-widget-theme="prism"]:not([data-high-contrast="always"]) div:has(> div[data-flux-beat="3"][data-flux-surface]) > [data-flux-beat="1"] ul';
    await page.locator(strip).waitFor();
    expect(await computed(page, strip, "grid-template-columns")).not.toBe("10px 10px 10px 10px 10px 10px 10px 10px 10px");
    await inject(page, `${strip} { grid-template-columns: repeat(9, 10px) !important; }`);
    expect(await computed(page, strip, "grid-template-columns")).toBe("10px 10px 10px 10px 10px 10px 10px 10px 10px");
  });
});

// The built-in widget rules live in the flux-builtin layer without !important,
// so an unlayered user rule wins whatever its specificity.
test.describe("a user theme's plain declaration", () => {
  test("overrides Aura's heading colour", async ({ page }) => {
    await open(page, { theme: "aura", view: "widget", card: "weather" }, '[data-widget-theme="aura"] [data-part="heading"]');
    const heading = '[data-widget-theme="aura"] [data-part="heading"]';
    await inject(page, '[data-part~="heading"] { color: rgb(255, 0, 0); }');
    expect(await computed(page, heading, "color")).toBe("rgb(255, 0, 0)");
  });

  test("overrides Holo's surface fill", async ({ page }) => {
    await open(page, { theme: "holo", view: "widget", card: "system" }, '[data-widget-theme="holo"] [data-part="surface"]');
    const surface = '[data-widget-theme="holo"] [data-part="surface"]';
    await inject(page, '[data-part~="surface"] { background-color: rgb(0, 0, 255); }');
    expect(await computed(page, surface, "background-color")).toBe("rgb(0, 0, 255)");
  });
});
