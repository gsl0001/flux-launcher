/**
 * The launcher's Liquid glass: real refraction for every pane, done by the
 * compositor rather than by a canvas per panel.
 *
 * Each pane gets an SVG filter of its own, used as its `backdrop-filter`. The
 * filter takes what is behind the pane (the wallpaper `LiquidBackdrop` paints,
 * under the dim), blurs it across the middle, keeps it sharp at the rim, and
 * moves it with `feDisplacementMap` by a map drawn here: the same bezel physics
 * as the widgets' WebGL lens (`liquidGlass.ts`), a quarter-circle rim bent by
 * Snell's law at n ≈ 1.5, with red, green and blue displaced by slightly
 * different amounts for the colour fringe.
 *
 * One difference from the widgets: a backdrop is clipped to the pane's own box,
 * so there is nothing beyond the edge to show. The rim therefore draws from
 * further *in* — the picture compressed into the bezel, as the thick edge of a
 * lens does — instead of from beyond it.
 *
 * WebView2 is Chromium, which is the one engine that takes an SVG filter
 * reference in `backdrop-filter`.
 */

/** CSS px of rim over which the glass rounds off. */
export const PANEL_BEZEL = 36;
/** The middle's blur, CSS px of standard deviation. */
export const PANEL_BLUR = 14;

/** How far the bezel bends a ray at depth t (0 = edge, 1 = flat), per unit of thickness. */
export function bend(t: number, n: number): number {
  const u = 1 - t;
  const slope = u / Math.sqrt(Math.max(1 - u * u, 1e-4));
  const theta = Math.atan(slope);
  const phi = Math.asin(Math.sin(theta) / n);
  return Math.tan(theta - phi);
}

/** The cap the lens shader uses too: at the very edge the slope is vertical. */
const MAX_BEND = 1.1;

/** Signed distance to a rounded box with superellipse (power 4) corners;
 *  negative inside. `px`, `py` are relative to the box's centre. */
function box(px: number, py: number, hx: number, hy: number, r: number): number {
  const qx = Math.abs(px) - hx + r;
  const qy = Math.abs(py) - hy + r;
  const mx = Math.max(qx, 0) / Math.max(r, 1e-3);
  const my = Math.max(qy, 0) / Math.max(r, 1e-3);
  const m4 = mx * mx * mx * mx + my * my * my * my;
  return Math.min(Math.max(qx, qy), 0) + r * Math.sqrt(Math.sqrt(m4)) - r;
}

/**
 * The displacement map for a pane of `width` × `height` CSS px.
 *
 * RGBA per pixel: red and green are the x and y displacement (128 = none,
 * 0 and 255 = ±`reach` px), blue is how sharp the picture is there (255 at the
 * rim, 0 across the flat middle), alpha is opaque. `reach` is the largest
 * displacement any pixel asks for, which the filter's `scale` must match.
 */
export function displacementMap(
  width: number,
  height: number,
  radius: number,
  bezel = PANEL_BEZEL,
): { data: Uint8ClampedArray; reach: number } {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const hx = w / 2;
  const hy = h / 2;
  const r = Math.min(Math.max(radius, 0), hx, hy);
  const b = Math.max(1, Math.min(bezel, hx, hy));
  const thick = b * 1.5;
  const reach = MAX_BEND * thick;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const cx = x + 0.5 - hx;
      const cy = y + 0.5 - hy;
      const sdf = box(cx, cy, hx, hy, r);
      const inside = Math.max(-sdf, 0);
      data[i + 3] = 255;
      if (inside >= b) {
        data[i] = 128;
        data[i + 1] = 128;
        data[i + 2] = 0;
        continue;
      }
      // Outward normal from the field's slope.
      const e = 0.5;
      let gx = box(cx + e, cy, hx, hy, r) - box(cx - e, cy, hx, hy, r);
      let gy = box(cx, cy + e, hx, hy, r) - box(cx, cy - e, hx, hy, r);
      const len = Math.hypot(gx, gy);
      if (len > 1e-5) {
        gx /= len;
        gy /= len;
      } else {
        gx = 0;
        gy = 0;
      }
      const t = inside / b;
      const d = Math.min(bend(t, 1.5), MAX_BEND) * thick;
      // Inward: the backdrop stops at the pane's edge.
      data[i] = Math.round(128 + (-gx * d * 127) / reach);
      data[i + 1] = Math.round(128 + (-gy * d * 127) / reach);
      const s = t * t * (3 - 2 * t);
      data[i + 2] = Math.round((1 - s) * 255);
    }
  }
  return { data, reach };
}

/**
 * Red and blue relative to green: n = 1.49 and 1.53 against 1.50, taken where
 * the rim is steepest enough to see it (t = 0.25). Constant across the rim
 * because a filter primitive has one `scale`.
 */
export const CHANNEL_SPREAD = {
  r: bend(0.25, 1.49) / bend(0.25, 1.5),
  b: bend(0.25, 1.53) / bend(0.25, 1.5),
};

const SVG_NS = "http://www.w3.org/2000/svg";

/** The filter primitives, as markup, for a pane `w` × `h` with map `href`. */
export function filterMarkup(w: number, h: number, href: string, reach: number, blur = PANEL_BLUR): string {
  const scale = (c: number) => (2 * reach * c).toFixed(2);
  const pick = (row: number) => {
    const rows = ["0 0 0 0 0", "0 0 0 0 0", "0 0 0 0 0"];
    rows[row] = ["1 0 0 0 0", "0 1 0 0 0", "0 0 1 0 0"][row];
    return `${rows.join(" ")} 0 0 0 1 0`;
  };
  const channel = (name: string, row: number, c: number) =>
    `<feDisplacementMap in="mixed" in2="map" scale="${scale(c)}" xChannelSelector="R" yChannelSelector="G" result="d${name}"/>` +
    `<feColorMatrix in="d${name}" type="matrix" values="${pick(row)}" result="${name}"/>`;
  return (
    `<feImage href="${href}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none" result="map"/>` +
    `<feGaussianBlur in="SourceGraphic" stdDeviation="${blur}" edgeMode="duplicate" result="soft"/>` +
    // How sharp each pixel is, from the map's blue, as alpha.
    `<feColorMatrix in="map" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.7 0 0" result="edge"/>` +
    `<feComposite in="SourceGraphic" in2="edge" operator="in" result="sharp"/>` +
    `<feComposite in="soft" in2="edge" operator="out" result="blurred"/>` +
    `<feComposite in="sharp" in2="blurred" operator="arithmetic" k2="1" k3="1" result="mixed"/>` +
    channel("r", 0, CHANNEL_SPREAD.r) +
    channel("g", 1, 1) +
    channel("b", 2, CHANNEL_SPREAD.b) +
    `<feComposite in="r" in2="g" operator="arithmetic" k2="1" k3="1" result="rg"/>` +
    `<feComposite in="rg" in2="b" operator="arithmetic" k2="1" k3="1"/>`
  );
}

/** Which panes get glass: the workbench's island and every free-standing card
 *  (the island flattens the ones inside it). Not the results dropdown: it sits
 *  inside the search card, whose own filter makes it the dropdown's backdrop
 *  root, so the panes it floats over are not in what it could bend. */
export const PANE_SELECTOR = ".flux-sheet, .flux-card:not(.flux-sheet *)";

function radiusOf(el: HTMLElement, w: number, h: number): number {
  const raw = parseFloat(getComputedStyle(el).borderTopLeftRadius);
  return Math.min(Number.isFinite(raw) ? raw : 0, w / 2, h / 2);
}

function mapUrl(w: number, h: number, r: number): { href: string; reach: number } | null {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const { data, reach } = displacementMap(w, h, r);
  ctx.putImageData(new ImageData(data, w, h), 0, 0);
  return { href: canvas.toDataURL("image/png"), reach };
}

/**
 * Puts a lens on every pane in the document, and keeps it fitted as panes
 * appear, resize and leave. Returns the teardown.
 *
 * Each pane gets `--liquid-lens: url(#…)`, which the stylesheet reads into its
 * `backdrop-filter`; the stylesheet owns everything else about the look.
 */
export function attachLiquidPanels(doc: Document = document): () => void {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("width", "0");
  svg.setAttribute("height", "0");
  svg.style.position = "absolute";
  svg.style.pointerEvents = "none";
  const defs = doc.createElementNS(SVG_NS, "defs");
  svg.appendChild(defs);
  doc.body.appendChild(svg);

  const maps = new Map<string, { href: string; reach: number }>();
  const panes = new Map<HTMLElement, { filter: SVGFilterElement; key: string }>();
  let next = 0;

  const fit = (el: HTMLElement) => {
    // Layout size, not the transformed box: the filter runs in the pane's own space.
    const w = Math.round(el.offsetWidth);
    const h = Math.round(el.offsetHeight);
    if (w < 4 || h < 4) return;
    const r = Math.round(radiusOf(el, w, h));
    const key = `${w}x${h}r${r}`;
    let pane = panes.get(el);
    if (pane?.key === key) return;
    let map = maps.get(key);
    if (!map) {
      const made = mapUrl(w, h, r);
      if (!made) return;
      map = made;
      maps.set(key, map);
    }
    if (!pane) {
      const filter = doc.createElementNS(SVG_NS, "filter") as SVGFilterElement;
      filter.id = `flux-liquid-${next++}`;
      filter.setAttribute("filterUnits", "userSpaceOnUse");
      filter.setAttribute("primitiveUnits", "userSpaceOnUse");
      filter.setAttribute("color-interpolation-filters", "sRGB");
      defs.appendChild(filter);
      pane = { filter, key };
      panes.set(el, pane);
    }
    pane.key = key;
    pane.filter.setAttribute("x", "0");
    pane.filter.setAttribute("y", "0");
    pane.filter.setAttribute("width", String(w));
    pane.filter.setAttribute("height", String(h));
    pane.filter.innerHTML = filterMarkup(w, h, map.href, map.reach);
    // A changed filter is not repainted until the reference changes.
    el.style.setProperty("--liquid-lens", "blur(0px)");
    void el.offsetWidth;
    el.style.setProperty("--liquid-lens", `url(#${pane.filter.id})`);
  };

  const resize = new ResizeObserver((entries) => {
    for (const entry of entries) fit(entry.target as HTMLElement);
  });

  const scan = () => {
    for (const [el, pane] of panes) {
      if (el.isConnected && el.matches(PANE_SELECTOR)) continue;
      resize.unobserve(el);
      pane.filter.remove();
      el.style.removeProperty("--liquid-lens");
      panes.delete(el);
    }
    for (const el of doc.querySelectorAll<HTMLElement>(PANE_SELECTOR)) {
      if (panes.has(el)) continue;
      fit(el);
      resize.observe(el);
    }
    // Keep the cache to the sizes in use, plus room for a few in flight.
    if (maps.size > 64) maps.clear();
  };

  let queued = false;
  const mutations = new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      scan();
    });
  });
  mutations.observe(doc.body, { childList: true, subtree: true });
  scan();

  return () => {
    mutations.disconnect();
    resize.disconnect();
    for (const el of panes.keys()) el.style.removeProperty("--liquid-lens");
    panes.clear();
    svg.remove();
  };
}
