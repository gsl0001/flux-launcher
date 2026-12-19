import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type FrameLocator, type Locator, type Page } from "@playwright/test";

import { validateTheme } from "../src/lib/themeValidate";

// The web builder (builder/index.html): the shell and its two preview frames,
// served by the suite's own Vite. The previews are Flux's own UI over the fake
// backend; the shell is what is tested for accessibility here.

const open = async (page: Page) => {
  await page.goto("/builder/index.html");
  const launcher = page.frameLocator('iframe[title="Launcher preview"]');
  const cards = page.frameLocator('iframe[title="Widget cards preview"]');
  await expect(launcher.locator('input[role="combobox"]')).toBeVisible({ timeout: 20_000 });
  // The card board is loaded but hidden behind the launcher until Widgets is picked.
  await expect(cards.locator('[data-card="clock"]')).toBeAttached({ timeout: 20_000 });
  return { launcher, cards };
};

const CSS_PANEL = "#fb-custom";
const tab = (page: Page, name: "Theme" | "Layout" | "CSS") => page.getByRole("tab", { name }).click();
const colorOf = (el: Locator) => el.evaluate((node) => getComputedStyle(node).color);
const time = (cards: FrameLocator) => cards.locator('[data-card="clock"] [data-part~="time"]').first();
const date = (cards: FrameLocator) => cards.locator('[data-card="clock"] [data-part~="date"]').first();

/** Shows the cards and clicks the clock's time, near its top-left corner (not on the AM/PM mark). */
const pickTime = async (page: Page, cards: FrameLocator) => {
  await page.getByRole("radio", { name: "Widgets" }).check();
  await time(cards).click({ position: { x: 6, y: 6 } });
  await expect(page.getByRole("heading", { name: "Clock › time" })).toBeVisible();
};

const axeViolations = async (page: Page) => {
  await page.addScriptTag({ path: resolve("node_modules/axe-core/axe.min.js") });
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (c: Document, o: object) => Promise<{ violations: { id: string; nodes: { target: unknown }[] }[] }> } }).axe;
    const result = await axe.run(document, { runOnly: ["wcag2a", "wcag2aa"], exclude: [["iframe"]] });
    return result.violations.map((v) => ({ id: v.id, targets: v.nodes.map((n) => n.target) }));
  });
};

test("a colour change reaches the launcher and the card board", async ({ page }) => {
  const { launcher, cards } = await open(page);
  await page.getByLabel("Card fill", { exact: true }).fill("#aa0000");

  const read = (el: Locator) => el.first().evaluate((node) => getComputedStyle(node).getPropertyValue("--w-bg").trim());
  await expect.poll(() => read(cards.locator("[data-widget-theme]")), { timeout: 2_000 }).toBe("#aa0000");
  await expect.poll(() => read(launcher.locator("[data-widget-theme]")), { timeout: 2_000 }).toBe("#aa0000");
});

test("a card shape reaches the board's wrapper", async ({ page }) => {
  const { cards } = await open(page);
  await tab(page, "Layout");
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

  await tab(page, "Layout");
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
    .poll(() => launcher.locator('[data-layout="sheet"]').evaluate((el) => getComputedStyle(el).gridTemplateAreas), { timeout: 3_000 })
    .toMatch(/^"search search" "pins recent"/);
});

test("a card's template can be edited from the keyboard alone", async ({ page }) => {
  const { cards } = await open(page);
  await tab(page, "Layout");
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
    // after it optimises a dependency, which would wipe the box and the tab.
    await expect(async () => {
      await tab(page, "CSS");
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
  await tab(page, "CSS");
  await page.locator(CSS_PANEL).fill('[data-card="clock"] { letter-spacing: 0.02em; }');

  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download" }).click()]);
  expect(download.suggestedFilename()).toBe("my-test-theme.css");

  const text = readFileSync((await download.path())!, "utf8");
  const verdict = validateTheme("my-test-theme", new TextEncoder().encode(text));
  expect(verdict.refused).toBeNull();
  expect(text).toContain("name: My Test Theme");
  expect(text).toContain("@layer flux-builder");
});

test("clicking the clock's time shows the shared settings that paint it", async ({ page }) => {
  const { cards } = await open(page);
  await pickTime(page, cards);
  await expect(page.getByLabel("Text colour", { exact: true })).toBeVisible();
  await expect(page.locator("code", { hasText: "--w-text" }).first()).toBeVisible();

  // Straight after the click in the frame, wherever focus was left.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "Clock › time" })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Theme" })).toBeVisible();
});

test("a shared colour changed after the pick is what Just this part starts from", async ({ page }) => {
  const { cards } = await open(page);
  await pickTime(page, cards);
  await page.getByLabel("Text colour", { exact: true }).fill("#ff0000");
  await expect.poll(() => colorOf(time(cards)), { timeout: 3_000 }).toBe("rgb(255, 0, 0)");
  await page.getByRole("radio", { name: "Just this part" }).check();
  await expect(page.getByLabel("Colour", { exact: true })).toHaveValue("#ff0000");
});

test("a launcher part picked before the layout changes still follows shared edits in the new frame", async ({ page }) => {
  const { launcher } = await open(page);
  const field = launcher.locator('[data-lpart~="field-input"]').first();
  await field.click();
  await expect(page.getByRole("heading", { name: "Launcher › field-input" })).toBeVisible();

  await page.getByRole("radio", { name: "Sheet" }).check();
  await expect(launcher.locator('[data-layout="sheet"]')).toBeVisible({ timeout: 20_000 });
  await expect(launcher.locator('[data-layout="sheet"] [data-lpart~="field-input"]')).toBeAttached();

  await page.getByLabel("Text colour", { exact: true }).fill("#ff0000");
  await expect.poll(() => colorOf(field), { timeout: 3_000 }).toBe("rgb(255, 0, 0)");
  await page.getByRole("radio", { name: "Just this part" }).check();
  await expect(page.getByLabel("Colour", { exact: true })).toHaveValue("#ff0000");
});

test("after Escape, resizing the window under a still pointer outlines nothing", async ({ page }) => {
  const { cards } = await open(page);
  await page.getByRole("radio", { name: "Widgets" }).check();
  await page.getByRole("treeitem", { name: "Clock", exact: true }).locator(".fb-tree-row").first().click();
  const row = page.getByRole("treeitem", { name: "time", exact: true });
  await row.click();
  await expect(page.getByRole("heading", { name: "Clock › time" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "Clock › time" })).toHaveCount(0);

  // Each width slides other rows under the pointer, which still rests where "time" was clicked.
  const boxes = cards.locator("flux-builder-overlay [data-fb-box]");
  for (const width of [1100, 1280, 1200, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.waitForTimeout(300);
    await expect(boxes).toHaveCount(0);
  }
});

test("the shared font rows read in sentence case", async ({ page }) => {
  const { cards } = await open(page);
  await pickTime(page, cards);
  const labels = page.locator('.fb-shared label[for^="fb-shared-font-"]');
  await expect(labels.first()).toBeVisible();
  // innerText, not textContent: it is what the page shows, after text-transform.
  for (const text of await labels.evaluateAll((els) => els.map((el) => (el as HTMLElement).innerText)))
    expect(text).toMatch(/^(Text|Number|Label) font$/);
});

test("Just this part changes the time and nothing else, and Ctrl+Z takes it back", async ({ page }) => {
  const { cards } = await open(page);
  await pickTime(page, cards);
  const dateBefore = await colorOf(date(cards));

  await page.getByRole("radio", { name: "Just this part" }).check();
  await page.getByLabel("Colour", { exact: true }).fill("#ff0000");
  await expect.poll(() => colorOf(time(cards)), { timeout: 3_000 }).toBe("rgb(255, 0, 0)");
  expect(await colorOf(date(cards))).toBe(dateBefore);
  await expect(page.getByRole("treeitem", { name: "time (own settings)", exact: true })).toBeVisible();

  await page.getByLabel("Colour", { exact: true }).focus();
  await page.keyboard.press("Control+z");
  await expect.poll(() => colorOf(time(cards)), { timeout: 3_000 }).not.toBe("rgb(255, 0, 0)");
  await expect(page.getByRole("treeitem", { name: "time", exact: true })).toBeVisible();
});

test("nudging the time's size up makes it bigger, not a share of its parent's", async ({ page }) => {
  const { cards } = await open(page);
  await pickTime(page, cards);
  const sizeOf = () => time(cards).evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
  const before = await sizeOf();

  await page.getByRole("radio", { name: "Just this part" }).check();
  const slider = page.getByLabel("Size", { exact: true });
  await expect(slider).toHaveValue(String(Math.round(before)));
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(sizeOf, { timeout: 3_000 }).toBe(Math.round(before) + 1);
});

test("Shared offers the corner radius only for a part the radius token rounds", async ({ page }) => {
  await open(page);
  await page.getByRole("radio", { name: "Widgets" }).check();
  await page.getByRole("treeitem", { name: "Audio", exact: true }).locator(".fb-tree-row").first().click();
  const pick = async (part: string) => {
    await page.getByRole("treeitem", { name: part, exact: true }).click();
    await expect(page.getByRole("heading", { name: `Audio › ${part}` })).toBeVisible();
  };
  await pick("card");
  await expect(page.locator("#fb-shared-radius")).toBeVisible();
  // `rounded-full`: its corners are not the token's.
  await pick("record");
  await expect(page.locator("#fb-shared-radius")).toHaveCount(0);
});

test("Shared offers the corner radius for a launcher tile, whose corner is a share of the token", async ({ page }) => {
  const { launcher } = await open(page);
  await launcher.locator('[data-lpart~="tile"]').first().click();
  await expect(page.getByRole("heading", { name: "Launcher › tile" })).toBeVisible();
  await expect(page.locator("#fb-shared-radius")).toBeVisible();
  // The probe that found it puts the theme root's inline style back as it was.
  const inline = await launcher
    .locator("html")
    .evaluate(() => [document.documentElement, ...Array.from(document.querySelectorAll<HTMLElement>("[data-widget-theme]"))].map((n) => n.style.getPropertyValue("--w-radius")));
  expect(inline.every((v) => v === "")).toBe(true);
});

test("Escape and Ctrl+Z reach the shell while focus is in a preview frame", async ({ page }) => {
  const { launcher } = await open(page);
  const frame = page.locator('iframe[title="Launcher preview"]');
  const heading = page.getByRole("heading", { name: "Launcher › field-input" });
  // The launcher focuses its search field when it loads, and a click in Select mode leaves focus where it was.
  await launcher.locator('[data-lpart~="field-input"]').first().click();
  await expect(heading).toBeVisible();
  await expect(frame).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(heading).toHaveCount(0);

  const fill = page.getByLabel("Card fill", { exact: true });
  const before = await fill.inputValue();
  await fill.fill("#aa0000");
  await launcher.locator('input[role="combobox"]').focus();
  await launcher.locator('[data-lpart~="field-input"]').first().click();
  await expect(frame).toBeFocused();
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Escape");
  await expect(heading).toHaveCount(0);
  await expect(fill).toHaveValue(before);
});

test("a part's own colour survives download and reopening", async ({ page }) => {
  const { cards } = await open(page);
  await pickTime(page, cards);
  await page.getByRole("radio", { name: "Just this part" }).check();
  await page.getByLabel("Colour", { exact: true }).fill("#00ff00");

  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download" }).click()]);
  const path = (await download.path())!;
  const text = readFileSync(path, "utf8");
  expect(text).toContain('[data-card="clock"] [data-part~="time"] {');
  expect(validateTheme("my-theme", new TextEncoder().encode(text)).refused).toBeNull();

  await page.reload();
  const again = await open(page);
  await page.getByLabel("Open a theme file…").setInputFiles(path);
  await page.getByRole("radio", { name: "Widgets" }).check();
  await expect.poll(() => colorOf(time(again.cards)), { timeout: 3_000 }).toBe("rgb(0, 255, 0)");
});

test("hovering a part in the list outlines it in the preview", async ({ page }) => {
  const { cards } = await open(page);
  await page.getByRole("radio", { name: "Widgets" }).check();
  await page.getByRole("treeitem", { name: "Clock", exact: true }).locator(".fb-tree-row").first().click();
  await page.getByRole("treeitem", { name: "date", exact: true }).hover();
  await expect(cards.locator('flux-builder-overlay [data-fb-box="highlight"]').first()).toBeVisible();
});

test("the shell has no WCAG A or AA violations, with the theme or a part in the inspector", async ({ page }) => {
  const { cards } = await open(page);
  expect(await axeViolations(page)).toEqual([]);
  await pickTime(page, cards);
  await page.getByRole("radio", { name: "Just this part" }).check();
  expect(await axeViolations(page)).toEqual([]);
});
