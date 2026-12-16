import { expect, test, type Page } from "@playwright/test";

async function card(page: Page, name: string, theme = "noir") {
  await page.goto(`/review/index.html?${new URLSearchParams({ theme, view: "widget", card: name })}`);
  await page.locator('[data-part~="card"]').first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(500);
}

/** A theme's CSS, put where a real theme file's <style> goes: inside the card's
 *  window root, so the window's own observer sees it arrive. */
async function theme(page: Page, css: string) {
  await page.evaluate((text) => {
    const style = document.createElement("style");
    style.textContent = text;
    document.querySelector("[data-widget-theme]")!.appendChild(style);
  }, css);
  await page.waitForTimeout(200);
}

const boxes = (page: Page) =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>("[data-region]")).map((el) => {
      const r = el.getBoundingClientRect();
      return { region: el.dataset.region!, unplaced: el.hasAttribute("data-unplaced"), x: r.x, y: r.y, w: r.width, h: r.height };
    }),
  );

// On the review page the collapsed recent card renders only the heading and
// folders regions (the fake's usage is empty, so there is no apps region).
test("a template's regions go where it says", async ({ page }) => {
  await card(page, "recent");
  await theme(page, '[data-card="recent"][data-part~="card"] { grid-template-areas: "folders" "heading"; }');
  const b = await boxes(page);
  const folders = b.find((x) => x.region === "folders")!;
  const heading = b.find((x) => x.region === "heading")!;
  expect(folders, "folders region present").toBeTruthy();
  expect(heading, "heading region present").toBeTruthy();
  expect(heading.y).toBeGreaterThan(folders.y);
});

test("regions a template leaves out each get a full-width row, overlapping nothing", async ({ page }) => {
  await card(page, "recent");
  await theme(page, '[data-card="recent"][data-part~="card"] { grid-template-columns: 1fr 1fr; grid-template-areas: "heading ."; }');
  const b = (await boxes(page)).filter((x) => x.h > 0);
  const left = b.filter((x) => x.unplaced);
  expect(left.map((x) => x.region)).toEqual(["folders"]);
  const grid = await page.locator('[data-part~="card"]').first().boundingBox();
  const heading = b.find((x) => x.region === "heading")!;
  for (const u of left) {
    // Its own row: below the template's row and starting at the left edge.
    expect(u.y, `${u.region} is on a row of its own`).toBeGreaterThanOrEqual(heading.y + heading.h);
    expect(Math.round(u.x), `${u.region} starts at the left edge`).toBe(Math.round(heading.x));
    // Full width of the content box: within the card's padding on both sides.
    expect(u.w, `${u.region} is full width`).toBeGreaterThan(grid!.width - 64);
  }
  for (const a of b) for (const c of b) {
    if (a === c) continue;
    const overlap = a.x < c.x + c.w && c.x < a.x + a.w && a.y < c.y + c.h && c.y < a.y + a.h;
    expect(overlap, `${a.region} overlaps ${c.region}`).toBe(false);
  }
  // No column was added for them.
  const columns = await page.locator('[data-part~="card"]').first().evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length);
  expect(columns).toBe(2);
});

test("a theme can change a card's width", async ({ page }) => {
  await card(page, "clock");
  await theme(page, '[data-card="clock"][data-part~="card"] { --w-card-width: 240px; }');
  const box = await page.locator('[data-card="clock"][data-part~="card"]').boundingBox();
  expect(Math.round(box!.width)).toBe(240);
});
