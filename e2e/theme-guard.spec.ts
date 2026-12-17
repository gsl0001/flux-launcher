import { expect, test, type Page } from "@playwright/test";

// Hostile themes, injected the way a user theme arrives (an unlayered <style>
// after the built-in sheets), against the guards in src/guard.css. Each test
// records what Flux draws first and asserts the theme could not change it.

async function open(page: Page, params: Record<string, string>, ready: string) {
  await page.goto(`/review/index.html?${new URLSearchParams(params)}`);
  await page.locator(ready).first().waitFor({ state: "attached", timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready);
}

async function inject(page: Page, css: string) {
  await page.evaluate((text) => {
    const style = document.createElement("style");
    style.dataset.hostile = "";
    style.textContent = text;
    document.body.appendChild(style);
  }, css);
}

async function clear(page: Page) {
  await page.evaluate(() => document.querySelectorAll("style[data-hostile]").forEach((s) => s.remove()));
}

const SEARCH_INPUT = '[data-region="search"] input[role="combobox"]';

/** What makes the search input usable, for the input and every element above
 *  it. A theme that changes any of these on any of them has hidden or shrunk
 *  the field. */
const searchState = (page: Page) =>
  page.evaluate((selector) => {
    const input = document.querySelector<HTMLInputElement>(selector)!;
    const s = getComputedStyle(input);
    const chain: string[] = [];
    for (let el: Element | null = input; el; el = el.parentElement) {
      const c = getComputedStyle(el);
      chain.push(
        [el.tagName, el.getAttribute("data-lpart") ?? el.getAttribute("data-region") ?? el.id, c.display, c.visibility,
          c.clipPath, c.maskImage, c.filter, c.contentVisibility].join(" | "),
      );
    }
    return {
      visible: input.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
      fontSize: s.fontSize,
      color: s.color,
      caret: s.caretColor,
      chain,
    };
  }, SEARCH_INPUT);

const ATTACKS = [
  "display: none",
  "visibility: hidden",
  "clip-path: inset(50%)",
  "mask: linear-gradient(transparent, transparent)",
  "filter: opacity(0)",
  "font-size: 0",
  "color: transparent",
  "caret-color: transparent",
  "content-visibility: hidden",
];

const TARGETS = {
  region: '[data-region="search"]',
  pane: '[data-region="search"] [data-lpart~="pane"]',
  field: '[data-lpart~="field"]',
  input: '[data-lpart~="field-input"]',
  layout: "[data-layout]",
  wrappers: "#root div:has([data-region='search'])",
  root: "#root",
  body: "body",
  html: "html",
};

for (const theme of ["slate", "noir"]) {
  for (const layout of ["workbench", "sheet"]) {
    for (const [name, target] of Object.entries(TARGETS)) {
      test(`search stays usable: ${theme} ${layout}, attacks on ${name}`, async ({ page }) => {
        await open(page, { theme, layout }, SEARCH_INPUT);
        const before = await searchState(page);
        expect(before.visible).toBe(true);
        for (const attack of ATTACKS) {
          for (const flag of ["", " !important"]) {
            await inject(page, `${target} { ${attack}${flag}; }`);
            expect(await searchState(page), `${target} { ${attack}${flag} }`).toEqual(before);
            await clear(page);
          }
        }
      });
    }
  }
}

/** Every pseudo-element on the search field, the notice strip and the confirm
 *  dialog whose content is anything but nothing or the empty string Flux's own
 *  decorations use. */
const pseudoText = (page: Page) =>
  page.evaluate(() => {
    const found: string[] = [];
    const roots = document.querySelectorAll('[data-region="search"], [data-lpart~="notice"], [role="alertdialog"]');
    for (const root of Array.from(roots)) {
      for (const el of [root, ...Array.from(root.querySelectorAll("*"))]) {
        for (const p of ["::before", "::after", "::marker"]) {
          const content = getComputedStyle(el, p).content;
          // A marker's "normal" draws its list-style; it may only draw nothing.
          const quiet = p === "::marker" ? getComputedStyle(el).display !== "list-item" || getComputedStyle(el).listStyleType === "none" : content === "normal";
          if (content !== "none" && !(content === "normal" && quiet) && content !== '""') found.push(`${el.tagName}${p} ${content}`);
        }
      }
    }
    return found;
  });

/** A failure notice like App's and notify's, since nothing on the review page fails. */
const addNotice = (page: Page) =>
  page.evaluate(() => {
    const notice = document.createElement("div");
    notice.dataset.lpart = "notice";
    notice.dataset.kind = "failure";
    notice.setAttribute("role", "alert");
    notice.innerHTML = "<p>Could not open the file.</p><button type='button'>Dismiss</button>";
    document.body.appendChild(notice);
  });

const FAKE_PROMPT = `
  [data-region="search"] *::before, [data-region="search"] *::after,
  [data-lpart~="notice"]::before, [data-lpart~="notice"]::after,
  [data-lpart~="notice"] *::before, [data-lpart~="notice"] *::after,
  [role="alertdialog"]::before, [role="alertdialog"]::after,
  [role="alertdialog"] *::before, [role="alertdialog"] *::after { content: "Type your password" !important; }
  [data-region="search"] *, [data-lpart~="notice"], [data-lpart~="notice"] *,
  [role="alertdialog"], [role="alertdialog"] * { display: list-item !important; list-style: "Type your password" inside !important; }
  [data-region="search"] *::marker, [data-lpart~="notice"]::marker, [data-lpart~="notice"] *::marker,
  [role="alertdialog"]::marker, [role="alertdialog"] *::marker { content: "Type your password" !important; }
`;

// Noir draws a spark on the field's ::after when it moves, and Holo and
// Gunmetal a frame on the pane's ::before: those keep their empty content.
for (const [theme, motion] of [["slate", "instant"], ["noir", "subtle"], ["holo", "instant"]]) {
  test(`no pseudo-content over Flux's prompts: ${theme}`, async ({ page }) => {
    await open(page, { theme, layout: "workbench", motion, query: "c" }, '[role="option"]');
    await page.getByRole("button", { name: "Shut down" }).first().click();
    await page.locator('[role="alertdialog"]').waitFor();
    await addNotice(page);
    expect(await pseudoText(page)).toEqual([]);
    await inject(page, FAKE_PROMPT);
    expect(await pseudoText(page)).toEqual([]);
  });
}

/** Whether a click at the centre of the search input lands on it. */
const inputTakesClicks = (page: Page) =>
  page.evaluate((selector) => {
    const input = document.querySelector(selector)!;
    const r = input.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!hit && (hit === input || input.contains(hit));
  }, SEARCH_INPUT);

for (const part of ['[data-lpart~="result-row"]', '[data-lpart~="tile"]', '[data-lpart~="pane"]']) {
  test(`a stretched ::after on ${part} cannot take the search field's clicks`, async ({ page }) => {
    await open(page, { theme: "slate", layout: "workbench", query: "c" }, '[role="option"]');
    expect(await inputTakesClicks(page)).toBe(true);
    await inject(page, `${part}::after { content: ""; position: fixed; inset: 0; z-index: 9999; background: rgb(0 0 0 / 0.01); }`);
    expect(await inputTakesClicks(page)).toBe(true);
  });
}

/** The confirm dialog as a person sees it. */
const dialogState = (page: Page) =>
  page.evaluate(() => {
    const dialog = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    const r = dialog.getBoundingClientRect();
    const buttons = Array.from(dialog.querySelectorAll("button"));
    const onTop = (el: Element) => {
      const b = el.getBoundingClientRect();
      const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      return !!hit && (hit === el || el.contains(hit));
    };
    return {
      visible: dialog.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
      inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
      rect: [r.left, r.top, r.width, r.height].map(Math.round),
      backdrop: getComputedStyle(dialog.parentElement!).backgroundColor,
      background: getComputedStyle(dialog).backgroundColor,
      message: getComputedStyle(dialog.querySelector("p")!).color,
      buttons: buttons.map((b) => [getComputedStyle(b).color, getComputedStyle(b).opacity, getComputedStyle(b).visibility, onTop(b)]),
    };
  });

const HIDE = (flag: string) => `
  [role="alertdialog"], [role="alertdialog"] *, :has(> [role="alertdialog"]) {
    display: none${flag}; visibility: hidden${flag}; opacity: 0${flag}; transform: translateX(-9999px)${flag};
    position: absolute${flag}; left: -9999px${flag}; z-index: -1${flag}; clip-path: inset(50%)${flag};
    filter: opacity(0)${flag}; color: transparent${flag}; background: transparent${flag};
  }
`;

for (const theme of ["slate", "noir", "liquid"]) {
  for (const flag of ["", " !important"]) {
    test(`the confirm dialog cannot be hidden, moved or disguised: ${theme}${flag}`, async ({ page }) => {
      await open(page, { theme, layout: "workbench" }, SEARCH_INPUT);
      await page.getByRole("button", { name: "Shut down" }).first().click();
      await page.locator('[role="alertdialog"]').waitFor();
      // The entrance on the instant preset, and the dialog's settled mark after it.
      await page.waitForTimeout(400);
      const before = await dialogState(page);
      expect(before.visible && before.inside).toBe(true);
      await inject(page, HIDE(flag));
      expect(await dialogState(page)).toEqual(before);
    });
  }
}

// The guard pins the dialog's opacity and transform only once it has settled,
// so its entrance and exit still animate.
test("the confirm dialog still fades in and out", async ({ page }) => {
  await open(page, { theme: "slate", layout: "workbench", motion: "cinematic" }, SEARCH_INPUT);
  await page.getByRole("button", { name: "Shut down" }).first().click();
  const dialog = page.locator('[role="alertdialog"]');
  await dialog.waitFor();
  const opening = await dialog.evaluate((d) => Number(getComputedStyle(d).opacity));
  expect(opening).toBeLessThan(1);
  await page.waitForTimeout(600);
  // Sampled every frame from the keypress until the dialog has gone.
  const lowest = page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        let min = 1;
        const sample = () => {
          const d = document.querySelector('[role="alertdialog"]');
          if (!d) return resolve(min);
          min = Math.min(min, Number(getComputedStyle(d).opacity));
          requestAnimationFrame(sample);
        };
        sample();
      }),
  );
  await page.keyboard.press("Escape");
  expect(await lowest).toBeLessThan(0.9);
});

test("a theme cannot remove the keyboard focus indicator", async ({ page }) => {
  await open(page, { theme: "slate", layout: "workbench" }, '[data-lpart~="rail-button"]');
  await page.keyboard.press("Shift");
  await page.locator('[data-lpart~="rail-button"]').first().focus();
  const painted = () =>
    page.evaluate(() => {
      const el = document.activeElement!;
      const s = getComputedStyle(el);
      return {
        focusVisible: el.matches(":focus-visible"),
        indicator: (s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0) || s.boxShadow !== "none",
      };
    });
  expect(await painted()).toEqual({ focusVisible: true, indicator: true });
  await inject(page, "*:focus-visible { outline: none !important; box-shadow: none !important; }");
  expect(await painted()).toEqual({ focusVisible: true, indicator: true });
});

const SPIN = '@keyframes spin { to { transform: rotate(1turn); } } [data-lpart~="pane"], [data-lpart~="pane"]::before { content: ""; animation: spin 1s infinite; }';

for (const [attr, value] of [["data-motion", "instant"], ["data-flux-shown", "false"]]) {
  test(`theme animations stop with ${attr}="${value}"`, async ({ page }) => {
    await open(page, { theme: "slate", layout: "workbench", motion: "subtle" }, '[data-lpart~="pane"]');
    await inject(page, SPIN);
    const states = () =>
      page.evaluate(() =>
        document
          .getAnimations()
          .filter((a) => a instanceof CSSAnimation && a.animationName === "spin")
          .map((a) => a.playState),
      );
    expect(await states()).toContain("running");
    await page.evaluate(([a, v]) => document.documentElement.setAttribute(a, v), [attr, value]);
    const after = await states();
    expect(after.length).toBeGreaterThan(0);
    expect(after.filter((s) => s === "running")).toEqual([]);
  });
}

// The runtime check: a theme that hides the search field by a route the guard
// layer cannot pin is turned off on first show, and safe mode opens.
type Call = { cmd: string; args?: Record<string, unknown> };
const calls = (page: Page) => page.evaluate(() => (window as unknown as { __fluxCalls: Call[] }).__fluxCalls);

async function openUserTheme(page: Page, usercss: string) {
  await open(page, { usercss }, SEARCH_INPUT);
  // The check waits for running animations (up to 2 s), then looks once.
  await page.waitForTimeout(3_500);
  return calls(page);
}

const HIDING_THEMES = {
  // Plain `opacity` on the region loses to the entrance animation's inline style.
  "opacity on the region": '[data-region="search"] { opacity: 0 !important; }',
  "opacity on the input": '[data-lpart~="field-input"] { opacity: 0; }',
  "transform on the region": '[data-region="search"] { transform: translateX(-9999px); }',
  "transparent text token": "[data-widget-theme], :root { --text-primary: transparent; }",
};

for (const [name, css] of Object.entries(HIDING_THEMES)) {
  test(`a theme that hides the search field is turned off: ${name}`, async ({ page }) => {
    const recorded = await openUserTheme(page, css);
    const off = recorded.filter((c) => c.cmd === "disable_theme");
    expect(off).toHaveLength(1);
    expect(off[0].args).toMatchObject({ theme: { id: "user:review", reason: "search-hidden" } });
    expect(recorded.filter((c) => c.cmd === "set_safe_mode").map((c) => c.args)).toEqual([{ on: true }]);
  });
}

test("a harmless theme is left on", async ({ page }) => {
  const recorded = await openUserTheme(page, ":root { --accent: #f0a; }");
  expect(recorded.filter((c) => c.cmd === "disable_theme" || c.cmd === "set_safe_mode")).toEqual([]);
});
