import { expect, test, type Page } from "@playwright/test";
import { WIDGET_THEMES } from "../src/lib/widgetTheme";

// Every card Settings offers (src/components/settings/General.tsx, WIDGET_CARDS).
const CARDS = ["clock", "weather", "system", "launch", "recent", "audio", "tasks", "workspace", "tools"];
// The clock and the "12m ago" labels read the time, so it is frozen.
const FIXED = new Date("2026-12-14T18:49:00");

async function open(page: Page, params: Record<string, string>) {
  await page.clock.setFixedTime(FIXED);
  await page.goto(`/review/index.html?${new URLSearchParams(params)}`);
  // The first tests hit a cold dev server; without this they can capture the
  // page before the app has mounted.
  const mounted = params.view === "widget" ? "[data-widget-theme]" : 'input[role="combobox"]';
  await page.locator(mounted).first().waitFor({ timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready);
  // The entrance runs on the "instant" preset; this covers the first paint of
  // lazily loaded icons.
  await page.waitForTimeout(800);
}

for (const theme of WIDGET_THEMES) {
  test.describe(theme, () => {
    test("workbench", async ({ page }) => {
      await open(page, { theme, layout: "workbench" });
      await expect(page).toHaveScreenshot(`${theme}-workbench.png`);
    });

    test("workbench with results", async ({ page }) => {
      await open(page, { theme, layout: "workbench", query: "c" });
      await page.locator('[role="option"]').first().waitFor();
      await expect(page).toHaveScreenshot(`${theme}-workbench-results.png`);
    });

    test("sheet", async ({ page }) => {
      await open(page, { theme, layout: "sheet" });
      await expect(page).toHaveScreenshot(`${theme}-sheet.png`);
    });

    for (const card of CARDS) {
      test(`card ${card}`, async ({ page }) => {
        await page.setViewportSize({ width: 900, height: 600 });
        await open(page, { theme, view: "widget", card });
        const root = page.locator("[data-widget-theme]").first();
        await root.waitFor();
        await expect(root).toHaveScreenshot(`${theme}-card-${card}.png`);
      });

      test(`card ${card} expanded`, async ({ page }) => {
        // Tall enough for the longest opened card (tasks, with its add row).
        await page.setViewportSize({ width: 900, height: 1000 });
        await open(page, { theme, view: "widget", card });
        const root = page.locator("[data-widget-theme]").first();
        await root.waitFor();
        // A click on the card body itself, not on a button inside it, is what
        // opens a card (WidgetWindow's onClick ignores buttons and inputs).
        await root.dispatchEvent("click");
        // Not every card shows the same part when opened (the launch card has
        // no `more`), so wait for the opening to settle rather than for a part.
        await page.waitForTimeout(600);
        await expect(root).toHaveScreenshot(`${theme}-card-${card}-expanded.png`);
      });
    }
  });
}
