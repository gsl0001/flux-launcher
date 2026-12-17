import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";

import { validateTheme } from "../src/lib/themeValidate";

// The web builder (builder/index.html): the shell and its two preview frames,
// served by the suite's own Vite. The previews are Flux's own UI over the fake
// backend; the shell is what is tested for accessibility here.

const open = async (page: Page) => {
  await page.goto("/builder/index.html");
  const launcher = page.frameLocator('iframe[title="Launcher preview"]');
  const cards = page.frameLocator('iframe[title="Widget cards preview"]');
  await expect(launcher.locator('input[role="combobox"]')).toBeVisible({ timeout: 20_000 });
  await expect(cards.locator('[data-card="clock"]')).toBeVisible({ timeout: 20_000 });
  return { launcher, cards };
};

const CSS_PANEL = "#fb-custom";

test("a colour change reaches the launcher and the card board", async ({ page }) => {
  const { launcher, cards } = await open(page);
  await page.getByLabel("Card fill", { exact: true }).fill("#aa0000");

  const read = (el: import("@playwright/test").Locator) =>
    el.first().evaluate((node) => getComputedStyle(node).getPropertyValue("--w-bg").trim());
  await expect.poll(() => read(cards.locator("[data-widget-theme]")), { timeout: 2_000 }).toBe("#aa0000");
  await expect.poll(() => read(launcher.locator("[data-widget-theme]")), { timeout: 2_000 }).toBe("#aa0000");
});

test("a card shape reaches the board's wrapper", async ({ page }) => {
  const { cards } = await open(page);
  await page.getByLabel("clock shape").selectOption("circle");
  await expect(cards.locator('[data-card="clock"]').first().locator("xpath=ancestor-or-self::*[@data-shape][1]")).toHaveAttribute(
    "data-shape",
    "circle",
  );
});

test("the Sheet layout follows the template edited here", async ({ page }) => {
  const { launcher } = await open(page);
  await page.getByRole("radio", { name: "Sheet" }).check();
  await expect(launcher.locator('[data-layout="sheet"]')).toBeVisible({ timeout: 20_000 });

  await page.locator("summary", { hasText: /^Sheet/ }).click();
  const sheet = page.getByRole("group", { name: "Sheet layout" });
  // Flux's six one-column rows, cut to two rows, then a second column.
  for (let i = 0; i < 4; i++) await sheet.getByRole("button", { name: "Remove last row" }).click();
  await sheet.getByRole("button", { name: "Add column" }).click();
  await sheet.getByLabel("Row 1, column 1").selectOption("search");
  await sheet.getByLabel("Row 1, column 2").selectOption("search");
  await sheet.getByLabel("Row 2, column 1").selectOption("pins");
  await sheet.getByLabel("Row 2, column 2").selectOption("recent");

  await expect
    .poll(
      () =>
        launcher
          .locator('[data-layout="sheet"]')
          .evaluate((el) => getComputedStyle(el).gridTemplateAreas),
      { timeout: 3_000 },
    )
    .toMatch(/^"search search" "pins recent"/);
});

test("a card's template can be edited from the keyboard alone", async ({ page }) => {
  const { cards } = await open(page);
  const summary = page.locator("summary", { hasText: /^clock card/ });
  await summary.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");

  const group = page.getByRole("group", { name: "clock card layout" });
  await expect(group.getByLabel("Row 1, column 1")).toBeFocused();
  const before = await group.getByLabel("Row 1, column 1").inputValue();
  await page.keyboard.press("ArrowDown");
  const after = await group.getByLabel("Row 1, column 1").inputValue();
  expect(after).not.toBe(before);

  await expect
    .poll(
      () => cards.locator('[data-card="clock"] [data-part~="face"]').evaluate((el) => getComputedStyle(el).gridTemplateAreas),
      { timeout: 3_000 },
    )
    .toContain(`"${after}"`);
});

for (const [label, css] of [
  ["url()", "url(https://example.invalid/a.png)"],
  ["an escaped url()", "u\\72l(https://example.invalid/b.png)"],
  ["image-set()", 'image-set("https://example.invalid/c.png" 1x)'],
  ["@import", '@import "https://example.invalid/d.css";'],
] as const) {
  test(`${label} in Your CSS makes no request and cannot be downloaded`, async ({ page }) => {
    const requests: string[] = [];
    let downloaded = false;
    page.on("request", (r) => requests.push(r.url()));
    page.on("download", () => (downloaded = true));
    await open(page);

    const text = css.startsWith("@import") ? css : `[data-card="clock"] { background: ${css}; }`;
    // Retried as a unit: under a cold dev server Vite can reload the page once
    // after it optimises a dependency, which would wipe the box.
    await expect(async () => {
      await page.locator(CSS_PANEL).fill(text);
      await expect(page.locator("#fb-verdict")).toContainText("Flux would refuse this file", { timeout: 1_500 });
    }).toPass({ timeout: 15_000 });
    await page.waitForTimeout(1_000);

    expect(requests.filter((u) => u.includes("example.invalid"))).toEqual([]);

    await page.getByRole("button", { name: "Download" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Not saved" })).toBeVisible();
    await page.waitForTimeout(500);
    expect(downloaded).toBe(false);
  });
}

test("Download saves a file Flux accepts, named for the theme", async ({ page }) => {
  await open(page);
  await page.locator("#fb-name").fill("My Test Theme");
  await page.locator(CSS_PANEL).fill('[data-card="clock"] { letter-spacing: 0.02em; }');

  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download" }).click()]);
  expect(download.suggestedFilename()).toBe("my-test-theme.css");

  const text = readFileSync((await download.path())!, "utf8");
  const verdict = validateTheme("my-test-theme", new TextEncoder().encode(text));
  expect(verdict.refused).toBeNull();
  expect(text).toContain("name: My Test Theme");
  expect(text).toContain("@layer flux-builder");
});

test("the shell has no WCAG A or AA violations", async ({ page }) => {
  await open(page);
  await page.addScriptTag({ path: resolve("node_modules/axe-core/axe.min.js") });
  const violations = await page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (c: Document, o: object) => Promise<{ violations: { id: string; nodes: { target: unknown }[] }[] }> } }).axe;
    const result = await axe.run(document, { runOnly: ["wcag2a", "wcag2aa"], exclude: [["iframe"]] });
    return result.violations.map((v) => ({ id: v.id, targets: v.nodes.map((n) => n.target) }));
  });
  expect(violations).toEqual([]);
});
