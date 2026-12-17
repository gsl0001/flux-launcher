import { expect, test, type Page } from "@playwright/test";

// A card's shape on the widget page: the page reads --w-shape and the card's
// corner radius, sends set_widget_shape, marks its wrapper, and keeps both grips
// inside the shape. The review page runs the real WidgetWindow over the fake
// backend, which records every call in window.__fluxCalls.

type Call = { cmd: string; args?: { shape?: string; radius?: number; rect?: number[] } };

const CARD = '[data-card="clock"][data-part~="card"]';
const WRAPPER = "[data-shape]";
const GRIPS = ['button[title="Drag to move"]', 'div[title="Drag to resize"]'];

async function open(page: Page, params: Record<string, string>) {
  await page.goto(`/review/index.html?${new URLSearchParams({ view: "widget", card: "clock", ...params })}`);
  await page.locator(CARD).waitFor({ state: "attached", timeout: 30_000 });
}

const shapeCalls = async (page: Page) =>
  (await page.evaluate(() => (window as unknown as { __fluxCalls: Call[] }).__fluxCalls)).filter(
    (c) => c.cmd === "set_widget_shape",
  );

const lastShape = async (page: Page) => (await shapeCalls(page)).at(-1)?.args;

/** The four corners of each grip, tested against the card's shape in the page. */
const gripsInside = (page: Page, kind: "circle" | "rounded") =>
  page.evaluate(
    ([card, grips, shape]) => {
      const cardEl = document.querySelector(card)!;
      const box = cardEl.getBoundingClientRect();
      const style = getComputedStyle(cardEl);
      const radius = Math.min(parseFloat(style.borderTopLeftRadius) || 0, box.width / 2, box.height / 2);
      const cx = box.left + box.width / 2;
      const cy = box.top + box.height / 2;
      const eps = 0.75;
      const inside = (x: number, y: number) => {
        if (x < box.left - eps || x > box.right + eps || y < box.top - eps || y > box.bottom + eps) return false;
        if (shape === "circle") {
          const a = box.width / 2;
          const b = box.height / 2;
          return ((x - cx) / a) ** 2 + ((y - cy) / b) ** 2 <= 1 + eps / Math.min(a, b);
        }
        // A corner square holds only the points within the radius of its centre.
        const kx = x < box.left + radius ? box.left + radius : x > box.right - radius ? box.right - radius : x;
        const ky = y < box.top + radius ? box.top + radius : y > box.bottom - radius ? box.bottom - radius : y;
        return Math.hypot(x - kx, y - ky) <= radius + eps;
      };
      return grips.map((selector) => {
        const r = document.querySelector(selector)!.getBoundingClientRect();
        const corners: Array<[number, number]> = [
          [r.left, r.top],
          [r.right, r.top],
          [r.left, r.bottom],
          [r.right, r.bottom],
        ];
        return { selector, width: r.width, inside: corners.map(([x, y]) => inside(x, y)) };
      });
    },
    [CARD, GRIPS, kind] as const,
  );

const expectGripsInside = async (page: Page, kind: "circle" | "rounded") => {
  const grips = await gripsInside(page, kind);
  expect(grips).toHaveLength(2);
  for (const g of grips) {
    expect(g.width, g.selector).toBeGreaterThan(0);
    expect(g.inside, g.selector).toEqual([true, true, true, true]);
  }
};

test("a circle theme makes a round card, a circle window and grips inside it", async ({ page }) => {
  await open(page, { usercss: '[data-card="clock"] { --w-shape: circle; --w-card-width: 200px; }' });
  await expect(page.locator(WRAPPER).first()).toHaveAttribute("data-shape", "circle");
  expect(await page.locator(CARD).evaluate((el) => getComputedStyle(el).borderRadius)).toBe("50%");
  await expect.poll(async () => (await lastShape(page))?.shape).toBe("circle");
  await expectGripsInside(page, "circle");
});

test("a rounded theme sends its radius and keeps the grips inside the corners", async ({ page }) => {
  await open(page, {
    usercss: '[data-card="clock"] { --w-shape: rounded; --w-radius: 60px; --w-card-width: 200px; }',
  });
  await expect(page.locator(WRAPPER).first()).toHaveAttribute("data-shape", "rounded");
  await expect.poll(async () => (await lastShape(page))?.shape).toBe("rounded");
  expect((await lastShape(page))!.radius).toBeGreaterThan(0);
  await expectGripsInside(page, "rounded");
});

/** Rewrites the user theme's CSS and announces it, as saving the file does. */
const swapCss = (page: Page, css: string) =>
  page.evaluate((next) => {
    const w = window as unknown as {
      __fluxUserThemes: Array<{ css: string }>;
      __fluxEmit: (e: string, p: unknown) => void;
    };
    w.__fluxUserThemes[0].css = next;
    w.__fluxEmit("flux:themes-changed", null);
  }, css);

test("leaving a circle for rounded sends the theme's radius, not the circle's", async ({ page }) => {
  await open(page, { usercss: '[data-card="clock"] { --w-shape: circle; --w-card-width: 200px; }' });
  await expect.poll(async () => (await lastShape(page))?.shape).toBe("circle");

  await swapCss(page, '[data-card="clock"] { --w-shape: rounded; --w-radius: 24px; --w-card-width: 200px; }');
  await expect(page.locator(WRAPPER).first()).toHaveAttribute("data-shape", "rounded");
  await expect.poll(async () => (await lastShape(page))?.radius).toBe(24);
  await expectGripsInside(page, "rounded");
});

test.describe("at 2x", () => {
  test.use({ deviceScaleFactor: 2 });

  test("sends the card's rect and radius in physical pixels", async ({ page }) => {
    await open(page, {
      usercss: '[data-card="clock"] { --w-shape: rounded; --w-radius: 20px; --w-card-width: 200px; }',
    });
    await expect.poll(async () => (await lastShape(page))?.radius).toBe(40);
    const box = await page.locator(CARD).evaluate((el) => {
      const r = el.getBoundingClientRect();
      return [r.left, r.top, r.width, r.height];
    });
    const rect = (await lastShape(page))!.rect!;
    rect.forEach((v, i) => expect(v).toBeCloseTo(box[i] * 2, 3));
  });
});

test("a card with no theme sends rect", async ({ page }) => {
  await open(page, { theme: "slate" });
  await expect(page.locator(WRAPPER).first()).toHaveAttribute("data-shape", "rect");
  await expect.poll(async () => (await lastShape(page))?.shape).toBe("rect");
});

test("safe mode turns a circle theme back into rect", async ({ page }) => {
  await open(page, { usercss: '[data-card="clock"] { --w-shape: circle; --w-card-width: 200px; }' });
  await expect.poll(async () => (await lastShape(page))?.shape).toBe("circle");

  // The same event Rust sends when safe mode opens.
  await page.evaluate(() =>
    (window as unknown as { __fluxEmit: (e: string, p: unknown) => void }).__fluxEmit("flux:theme-status", {
      safe_mode: true,
      disabled: null,
    }),
  );
  await expect(page.locator(WRAPPER).first()).toHaveAttribute("data-shape", "rect");
  await expect.poll(async () => (await lastShape(page))?.shape).toBe("rect");
  expect(await page.locator(CARD).evaluate((el) => getComputedStyle(el).borderRadius)).not.toBe("50%");
});
