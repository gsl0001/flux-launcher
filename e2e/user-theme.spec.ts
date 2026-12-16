import { expect, test, type Page } from "@playwright/test";

// A user theme is injected as an unlayered <style> after the built-in sheets.
// Its important declarations still have to beat the built-in rules that once
// needed the flag, or no theme based on that built-in could change those
// properties.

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
});

// The built-in rules live in the flux-builtin layer without !important, so an
// unlayered user rule wins whatever its specificity.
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

  test("overrides Prism's pin strip columns in the launcher", async ({ page }) => {
    await open(page, { theme: "prism", layout: "sheet" }, '[data-lpart~="pin-strip"]');
    const strip = '[data-layout="sheet"] [data-lpart~="pin-strip"]';
    expect(await computed(page, strip, "grid-template-columns")).not.toBe("10px 10px 10px 10px 10px 10px 10px 10px 10px");
    await inject(page, '[data-lpart~="pin-strip"] { grid-template-columns: repeat(9, 10px); }');
    expect(await computed(page, strip, "grid-template-columns")).toBe("10px 10px 10px 10px 10px 10px 10px 10px 10px");
  });

  test("overrides Toybox's pane corners in the launcher", async ({ page }) => {
    await open(page, { theme: "toybox", layout: "workbench" }, '[data-lpart~="pane"]');
    const pane = '[data-layout="workbench"] [data-lpart~="pane"]';
    expect(await computed(page, pane, "border-top-left-radius")).toBe("10px");
    await inject(page, '[data-lpart~="pane"] { border-radius: 3px; }');
    expect(await computed(page, pane, "border-top-left-radius")).toBe("3px");
  });
});
