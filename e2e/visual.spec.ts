import { expect, test, type Page } from "@playwright/test";
import { WIDGET_THEMES } from "../src/lib/widgetTheme";

// Every card Settings offers (src/components/settings/General.tsx, WIDGET_CARDS).
const CARDS = ["clock", "weather", "system", "launch", "recent", "audio", "tasks", "workspace", "tools"];
// The clock and the "12m ago" labels read the time, so it is frozen.
const FIXED = new Date("2026-12-14T18:49:00");

/** Stops the page's timers a moment from now. The page clock keeps running
 *  while the time is read, so a target it has already passed is tried again. */
async function pauseSoon(page: Page) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const now = await page.evaluate(() => Date.now());
    try {
      return await page.clock.pauseAt(now + 100);
    } catch (e) {
      if (!String(e).includes("to the past")) throw e;
    }
  }
  throw new Error("pauseSoon: the page clock outran pauseAt five times; the page is too slow to pause");
}

/** `paused` stops the page's timers as soon as the app has mounted, for a card
 *  whose content counts its own polls; `runFor` then moves them on exactly.
 *  (Paused before loading, the page never mounts.) */
async function open(page: Page, params: Record<string, string>, clock: "fixed" | "paused" = "fixed") {
  if (clock === "fixed") await page.clock.setFixedTime(FIXED);
  // Page time runs a few ms past FIXED before the pause: harmless, the system
  // card shows no time of day.
  else await page.clock.install({ time: FIXED });
  await page.goto(`/review/index.html?${new URLSearchParams(params)}`);
  // The first tests hit a cold dev server; without this they can capture the
  // page before the app has mounted.
  // A Workbench tab other than search has no search field once it is open.
  const mounted =
    params.view === "widget"
      ? "[data-widget-theme]"
      : params.tab
        ? `button[aria-label="${RAIL_TABS[params.tab]}"][aria-pressed="true"]`
        : 'input[role="combobox"]';
  await page.locator(mounted).first().waitFor({ timeout: 30_000 });
  if (clock === "paused") await pauseSoon(page);
  await page.evaluate(() => document.fonts.ready);
  // The entrance runs on the "instant" preset; this covers the first paint of
  // lazily loaded icons.
  await page.waitForTimeout(800);
}

// The Workbench tabs the review page's ?tab= opens, by their rail labels
// (RAIL in src/views/Overlay.tsx).
const RAIL_TABS: Record<string, string> = { apps: "All apps", workspaces: "Workspaces", files: "Files" };
// Only a file row can be previewed, and "c" tops the list with a window: this
// query's one result is the fake's notes.md, which previews as Markdown.
const PREVIEW_QUERY = "notes";

/** Waits for Quick Look's rendered Markdown, not its skeleton. */
async function previewShown(page: Page) {
  await page.locator("[data-flux-quicklook]").getByText("Ship the small things first.").waitFor();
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

    for (const tab of Object.keys(RAIL_TABS)) {
      test(`workbench tab ${tab}`, async ({ page }) => {
        await open(page, { theme, layout: "workbench", tab });
        await expect(page).toHaveScreenshot(`${theme}-workbench-${tab}.png`);
      });
    }

    test("workbench add mode", async ({ page }) => {
      await open(page, { theme, layout: "workbench", add: "1" });
      await page.getByRole("button", { name: "Cancel", pressed: true }).waitFor();
      await expect(page).toHaveScreenshot(`${theme}-workbench-add.png`);
    });

    test("workbench preview", async ({ page }) => {
      await open(page, { theme, layout: "workbench", query: PREVIEW_QUERY, preview: "1" });
      await previewShown(page);
      await expect(page).toHaveScreenshot(`${theme}-workbench-preview.png`);
    });

    test("workbench preview narrow", async ({ page }) => {
      await page.setViewportSize({ width: 1024, height: 900 });
      await open(page, { theme, layout: "workbench", query: PREVIEW_QUERY, preview: "1" });
      await previewShown(page);
      await expect(page).toHaveScreenshot(`${theme}-workbench-preview-narrow.png`);
    });

    test("workbench short", async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 680 });
      await open(page, { theme, layout: "workbench" });
      await expect(page).toHaveScreenshot(`${theme}-workbench-short.png`);
    });

    test("sheet with results", async ({ page }) => {
      await open(page, { theme, layout: "sheet", query: "c" });
      await page.locator('[role="option"]').first().waitFor();
      await expect(page).toHaveScreenshot(`${theme}-sheet-results.png`);
    });

    test("sheet preview", async ({ page }) => {
      await open(page, { theme, layout: "sheet", query: PREVIEW_QUERY, preview: "1" });
      await previewShown(page);
      await expect(page).toHaveScreenshot(`${theme}-sheet-preview.png`);
    });

    test("sheet short", async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 680 });
      await open(page, { theme, layout: "sheet" });
      await expect(page).toHaveScreenshot(`${theme}-sheet-short.png`);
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
        // The system card prints how many seconds of readings it holds, one
        // more every two seconds, so its timers are stepped by hand: the
        // reading taken on mount, then exactly one poll more.
        const system = card === "system";
        await open(page, { theme, view: "widget", card }, system ? "paused" : "fixed");
        const root = page.locator("[data-widget-theme]").first();
        await root.waitFor();
        // A click on the card body itself, not on a button inside it, is what
        // opens a card (WidgetWindow's onClick ignores buttons and inputs).
        await root.dispatchEvent("click");
        if (system) {
          await page.clock.runFor(2000);
          await root.getByText("CPU · last 4s").waitFor();
        }
        // Not every card shows the same part when opened (the launch card has
        // no `more`), so wait for the opening to settle rather than for a part.
        await page.waitForTimeout(600);
        await expect(root).toHaveScreenshot(`${theme}-card-${card}-expanded.png`);
      });
    }
  });
}
