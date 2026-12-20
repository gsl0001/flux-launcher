// Compares the computed style of every element on the review page between two
// running dev servers, across every theme, layout, card and high-contrast
// setting, and prints what differs. A refactor that means to change nothing
// visible should print nothing.
//
//   npm run style:diff -- <refURL> <testURL> [filter]
//   e.g. node e2e/style-diff.mjs http://localhost:1498 http://localhost:1499 toybox
//
// Exits 1 if any element differs, 2 if a page failed to load.
import { chromium } from "@playwright/test";

const THEMES = ["noir", "slate", "glass", "carbon", "paper", "everforest", "kanagawa", "dawn", "matrix", "halftone",
  "aura", "holo", "gunmetal", "poster", "tokyo", "caelestia", "thermal", "liquid", "toybox", "playroom", "prism",
  "pebble", "pebble-dark"];
const CARDS = ["clock", "weather", "system", "launch", "recent", "audio", "tasks", "workspace", "tools"];
const PROPS = ["display", "visibility", "opacity", "color", "background-color", "background-image",
  "border-top-color", "border-right-color", "border-bottom-color", "border-left-color",
  "border-top-width", "border-top-style", "border-top-left-radius", "border-bottom-right-radius",
  "box-shadow", "outline-color", "outline-style", "backdrop-filter", "filter", "clip-path",
  "font-family", "font-size", "font-weight", "letter-spacing", "text-transform", "animation-name"];
const CONCURRENCY = 4;
// The review page's Quick Look states, as e2e/visual.spec.ts drives them: this
// query's one result is the fake's notes.md, which previews as Markdown once
// the renderer has loaded, and as plain text until then.
const PREVIEW_QUERY = "notes";
const PREVIEW_SHOWN = '[data-flux-quicklook] .flux-markdown :text("Ship the small things first.")';
// The rail buttons' labels (RAIL in src/views/Overlay.tsx).
const RAIL_TABS = { apps: "All apps", workspaces: "Workspaces", files: "Files" };
const SHORT = { width: 1440, height: 680 };
const NARROW = { width: 1024, height: 900 };

const [refURL, testURL, filter] = process.argv.slice(2);
if (!refURL || !testURL) {
  console.error("usage: node e2e/style-diff.mjs <refURL> <testURL> [filter]");
  process.exit(2);
}

function scenarios() {
  const out = [];
  for (const hc of [false, true]) {
    const tag = hc ? " HC" : "";
    for (const theme of [...THEMES, "surface"]) {
      out.push({ name: `${theme} workbench${tag}`, q: { theme, layout: "workbench" }, hc });
      out.push({ name: `${theme} workbench results${tag}`, q: { theme, layout: "workbench", query: "c" }, hc, waitFor: '[role="option"]' });
      out.push({ name: `${theme} sheet${tag}`, q: { theme, layout: "sheet" }, hc });
      out.push({ name: `${theme} sheet hover-tile${tag}`, q: { theme, layout: "sheet" }, hc, hover: ".flux-tile" });
      for (const tab of ["apps", "workspaces", "files"])
        // A Workbench tab other than search has no search field once it is open.
        out.push({ name: `${theme} workbench tab ${tab}${tag}`, q: { theme, layout: "workbench", tab }, hc, tab: RAIL_TABS[tab] });
      out.push({ name: `${theme} workbench add${tag}`, q: { theme, layout: "workbench", add: "1" }, hc, waitFor: 'button[aria-pressed="true"]:has-text("Cancel")' });
      for (const layout of ["workbench", "sheet"]) {
        out.push({ name: `${theme} ${layout} preview${tag}`, q: { theme, layout, query: PREVIEW_QUERY, preview: "1" }, hc, waitFor: PREVIEW_SHOWN });
        out.push({ name: `${theme} ${layout} short${tag}`, q: { theme, layout }, hc, viewport: SHORT });
      }
      out.push({ name: `${theme} workbench preview narrow${tag}`, q: { theme, layout: "workbench", query: PREVIEW_QUERY, preview: "1" }, hc, waitFor: PREVIEW_SHOWN, viewport: NARROW });
      out.push({ name: `${theme} sheet results${tag}`, q: { theme, layout: "sheet", query: "c" }, hc, waitFor: '[role="option"]' });
    }
    for (const theme of THEMES)
      for (const card of CARDS)
        out.push({ name: `${theme} card ${card}${tag}`, q: { theme, view: "widget", card }, hc, widget: true });
  }
  return out.filter((s) => !filter || s.name.includes(filter));
}

/** Every element's computed style, and its ::before and ::after, keyed by its
 *  position in the tree. */
function collect(props) {
  const key = (el) => {
    const parts = [];
    for (let e = el; e && e !== document.documentElement; e = e.parentElement)
      parts.unshift(`${e.tagName.toLowerCase()}${[...e.parentElement.children].indexOf(e)}`);
    return parts.join(">");
  };
  const read = (cs) => Object.fromEntries(props.map((p) => [p, cs.getPropertyValue(p)]));
  const out = {};
  for (const el of document.querySelectorAll("body, body *")) {
    if (el.closest("svg") && el.tagName !== "svg") continue;
    const label = (el.getAttribute("class") || el.tagName.toLowerCase()).slice(0, 60);
    out[key(el)] = { label, style: read(getComputedStyle(el)) };
    for (const pseudo of ["::before", "::after"]) {
      const cs = getComputedStyle(el, pseudo);
      if (cs.content !== "none") out[key(el) + pseudo] = { label: label + pseudo, style: read(cs) };
    }
  }
  return out;
}

async function snapshot(browser, base, s) {
  const context = await browser.newContext({ viewport: s.viewport ?? (s.widget ? { width: 900, height: 600 } : { width: 1280, height: 800 }) });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    await page.clock.setFixedTime(new Date("2026-12-14T18:49:00"));
    // The sample config says "auto", so App takes the attribute off again
    // once it has read it: hold it on for as long as the page lives.
    await page.addInitScript((hc) => {
      if (!hc) return localStorage.removeItem("flux.high-contrast");
      localStorage.setItem("flux.high-contrast", "always");
      // Watched from the document, because <html> does not exist yet.
      const hold = () => {
        const root = document.documentElement;
        if (root && root.getAttribute("data-high-contrast") !== "always") root.setAttribute("data-high-contrast", "always");
      };
      new MutationObserver(hold).observe(document, { childList: true, subtree: true, attributeFilter: ["data-high-contrast"] });
    }, s.hc);
    await page.goto(`${base}/review/index.html?${new URLSearchParams(s.q)}`);
    await page.locator(s.widget ? "[data-widget-theme]" : "[data-layout]").first().waitFor({ timeout: 30_000 });
    if (s.tab) {
      // The review page clicks the tab once the search field is up, and under
      // load that can be before the rail has mounted: click it again if so.
      const pressed = page.locator(`button[aria-label="${s.tab}"][aria-pressed="true"]`);
      await pressed.waitFor({ timeout: 5_000 }).catch(() => page.locator(`button[aria-label="${s.tab}"]`).click());
      await pressed.waitFor({ timeout: 10_000 });
    } else if (!s.widget) await page.locator('input[role="combobox"]').first().waitFor({ timeout: 30_000 });
    if (s.waitFor) await page.locator(s.waitFor).first().waitFor({ timeout: 10_000 });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(700);
    if (s.hover) await page.locator(s.hover).first().hover();
    await page.waitForTimeout(150);
    // A transition still running would be read mid-way, and a looping
    // animation at whatever frame it reached: finish the one, rewind the other.
    await page.evaluate(() => {
      for (const a of document.getAnimations()) {
        if (a instanceof CSSTransition) a.finish();
        else { a.pause(); a.currentTime = 0; }
      }
    });
    const hc = await page.evaluate(() => document.documentElement.getAttribute("data-high-contrast"));
    if ((hc === "always") !== s.hc) throw new Error(`high contrast is ${hc}, wanted ${s.hc}`);
    return await page.evaluate(collect, PROPS);
  } finally {
    await context.close();
  }
}

function compare(a, b) {
  const diffs = new Set();
  for (const [key, { label, style }] of Object.entries(a)) {
    if (!b[key]) { diffs.add(`${label}: missing from test`); continue; }
    for (const p of PROPS)
      if (style[p] !== b[key].style[p]) diffs.add(`${label} :: ${p}: ${style[p]}  ->  ${b[key].style[p]}`);
  }
  for (const key of Object.keys(b)) if (!a[key]) diffs.add(`${b[key].label}: missing from ref`);
  return [...diffs];
}

const browser = await chromium.launch({ channel: "msedge" });
const queue = scenarios();
const total = queue.length;
let differing = 0;
let failed = 0;
await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
  for (let s = queue.shift(); s; s = queue.shift()) {
    process.stderr.write(`\r${total - queue.length}/${total}`);
    try {
      const [a, b] = await Promise.all([snapshot(browser, refURL, s), snapshot(browser, testURL, s)]);
      const diffs = compare(a, b);
      if (diffs.length === 0) continue;
      differing++;
      console.log(`== ${s.name}: ${diffs.length} differences\n${diffs.map((d) => `   ${d}`).join("\n")}`);
    } catch (e) {
      failed++;
      console.log(`!! ${s.name}: ${String(e).split("\n")[0]}`);
    }
  }
}));
await browser.close();
process.stderr.write("\n");
console.log(`${total} scenarios, ${differing} with differences, ${failed} failed`);
process.exit(failed ? 2 : differing ? 1 : 0);
