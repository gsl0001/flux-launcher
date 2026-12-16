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

type Box = Awaited<ReturnType<typeof boxes>>[number];

const overlaps = (a: Box, c: Box) => a.x < c.x + c.w && c.x < a.x + a.w && a.y < c.y + c.h && c.y < a.y + a.h;

function expectNoOverlap(b: Box[]) {
  for (const a of b) for (const c of b) {
    if (a === c) continue;
    expect(overlaps(a, c), `${a.region} overlaps ${c.region}`).toBe(false);
  }
}

async function launcher(page: Page, params: Record<string, string>) {
  await page.goto(`/review/index.html?${new URLSearchParams({ theme: "noir", ...params })}`);
  await page.locator('[data-layout] input[role="combobox"]').first().waitFor({ timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(800);
}

/** A user theme's CSS, put beside the launcher's layout grid so the observer
 *  that runs markRegions sees it arrive. */
async function launcherTheme(page: Page, css: string) {
  await page.evaluate((text) => {
    const style = document.createElement("style");
    style.textContent = text;
    document.querySelector("[data-layout]")!.parentElement!.appendChild(style);
  }, css);
  await page.waitForTimeout(200);
}

const region = (b: Box[], name: string) => {
  const r = b.find((x) => x.region === name);
  expect(r, `${name} region present`).toBeTruthy();
  return r!;
};

/** The layout grid's content box, inside its padding. */
const gridContent = (page: Page) =>
  page.locator("[data-layout]").evaluate((el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    const left = r.x + parseFloat(s.borderLeftWidth) + parseFloat(s.paddingLeft);
    const width = el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
    return { x: left, w: width, columns: s.gridTemplateColumns.split(" ").length };
  });

// Flux's Workbench template (launcher-parts.css) with the sidebar and the rail
// swapped: the sidebar's column first, the rail's last.
const SIDEBAR_LEFT = `[data-layout="workbench"] {
  grid-template-columns: clamp(250px, 22vw, 300px) 8px minmax(0, 1fr) 12px clamp(220px, 22vw, 280px) 12px 48px;
  grid-template-areas:
    "tools . search  search  search     . nav"
    "tools . .       .       .          . nav"
    "tools . pinned  .       workspaces . nav"
    "tools . .       .       .          . nav"
    "tools . recent  recent  recent     . nav"
    "tools . .       .       .          . nav"
    "tools . windows windows windows    . nav";
}`;

test.describe("the launcher", () => {
  test("a Sheet template's left-out regions each get a full-width row below it", async ({ page }) => {
    await launcher(page, { layout: "sheet" });
    await launcherTheme(page, '[data-layout="sheet"] { grid-template-areas: "search" "pins"; }');
    const b = (await boxes(page)).filter((x) => x.h > 0);
    expect(b.filter((x) => x.unplaced).map((x) => x.region)).toEqual(["recent", "status"]);
    const pins = region(b, "pins");
    const grid = await gridContent(page);
    for (const name of ["recent", "status"]) {
      const u = region(b, name);
      expect(u.y, `${name} is below pins`).toBeGreaterThanOrEqual(pins.y + pins.h);
      expect(Math.round(u.x), `${name} starts at the left edge`).toBe(Math.round(grid.x));
      expect(Math.round(u.w), `${name} is full width`).toBe(Math.round(grid.w));
    }
    expectNoOverlap(b);
    expect(grid.columns).toBe(1);
  });

  test("a Workbench template can move the sidebar left", async ({ page }) => {
    await launcher(page, { layout: "workbench" });
    await launcherTheme(page, SIDEBAR_LEFT);
    const b = (await boxes(page)).filter((x) => x.h > 0);
    expect(b.filter((x) => x.unplaced).map((x) => x.region)).toEqual([]);
    const tools = region(b, "tools");
    const search = region(b, "search");
    expect(tools.x + tools.w, "tools ends left of search").toBeLessThanOrEqual(search.x);
    expectNoOverlap(b);
  });

  test("a Workbench template that leaves out windows puts it on a full-width row after the grid", async ({ page }) => {
    await launcher(page, { layout: "workbench" });
    await launcherTheme(
      page,
      `[data-layout="workbench"] {
        grid-template-areas:
          "nav . search  search  search     . tools"
          "nav . .       .       .          . tools"
          "nav . pinned  .       workspaces . tools"
          "nav . .       .       .          . tools"
          "nav . recent  recent  recent     . tools"
          "nav . .       .       .          . tools"
          "nav . .       .       .          . tools";
      }`,
    );
    const b = (await boxes(page)).filter((x) => x.h > 0);
    expect(b.filter((x) => x.unplaced).map((x) => x.region)).toEqual(["windows"]);
    const windows = region(b, "windows");
    for (const other of b.filter((x) => x !== windows)) {
      expect(windows.y, `windows is below ${other.region}`).toBeGreaterThanOrEqual(other.y + other.h);
    }
    const grid = await gridContent(page);
    expect(Math.round(windows.x), "windows starts at the first column").toBe(Math.round(grid.x));
    expect(Math.round(windows.w), "windows spans every column").toBe(Math.round(grid.w));
    expectNoOverlap(b);
  });

  test("a short screen stacks the Workbench whatever the theme's template", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 680 });
    await launcher(page, { layout: "workbench" });
    await launcherTheme(page, SIDEBAR_LEFT);
    const b = (await boxes(page)).filter((x) => x.h > 0);
    const tools = region(b, "tools");
    const search = region(b, "search");
    expect(tools.y, "tools is under search").toBeGreaterThanOrEqual(search.y + search.h);
    const grid = await gridContent(page);
    expect(Math.round(tools.x), "tools starts at the left edge").toBe(Math.round(grid.x));
    expect(Math.round(tools.w), "tools is full width").toBe(Math.round(grid.w));
    expect(Math.round(search.w), "search is full width").toBe(Math.round(grid.w));
  });

  test("below 1100px Quick Look covers the layout whatever the theme's template", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 900 });
    await launcher(page, { layout: "workbench", query: "notes", preview: "1" });
    await page.locator("[data-flux-quicklook]").getByText("Ship the small things first.").waitFor();
    await launcherTheme(
      page,
      `[data-layout="workbench"] {
        grid-template-columns: 48px 12px minmax(0, 1fr) 12px 200px 12px 300px 8px 250px;
        grid-template-areas:
          "nav . search  search  search     . preview . tools"
          "nav . .       .       .          . preview . tools"
          "nav . pinned  .       workspaces . preview . tools"
          "nav . .       .       .          . preview . tools"
          "nav . recent  recent  recent     . preview . tools"
          "nav . .       .       .          . preview . tools"
          "nav . windows windows windows    . preview . tools";
      }`,
    );
    const preview = page.locator('[data-layout="workbench"] > [data-region="preview"]');
    expect(await preview.evaluate((el) => getComputedStyle(el).position)).toBe("absolute");
    const b = await boxes(page);
    const p = region(b, "preview");
    const search = region(b, "search");
    expect(p.x, "preview covers search's left edge").toBeLessThanOrEqual(search.x);
    expect(p.y, "preview covers search's top edge").toBeLessThanOrEqual(search.y);
    expect(p.x + p.w, "preview covers search's right edge").toBeGreaterThanOrEqual(search.x + search.w);
    expect(p.y + p.h, "preview covers search's bottom edge").toBeGreaterThanOrEqual(search.y + search.h);
  });
});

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
