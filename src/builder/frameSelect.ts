import { partSelector } from "./partCss";
import { frameOf, isPartKey, partLabel, type PartKey } from "./parts";
import {
  KEY_MESSAGE, PARTS_MESSAGE, SELECT_MESSAGE, readHighlight, readMode, shellKey,
  type KeyMessage, type Mode, type PartsMessage, type SelectMessage,
} from "./selectMessages";
import { matchShared, radiusFollowsToken, readPainted, resolveTokens } from "./shared";

/**
 * The builder frames' select tool. The launcher frame loads it only with
 * `?builder=1` and the card board is a builder page, so Flux never ships it.
 *
 * In Select mode the part under the pointer is outlined and labelled, and a
 * click picks it instead of reaching the preview. The outline lives in the
 * shadow root of an element that carries no contract attribute, with its host
 * styles inline and `!important`, so no theme rule can paint or hide it.
 */

export type FrameKind = "widget" | "launcher";
export const OVERLAY_TAG = "flux-builder-overlay";

const ACCENT = "#2f6bff";
/** Cancelled in Select mode, so nothing in the preview takes focus or starts a drag. */
const SWALLOWED = ["pointerdown", "pointerup", "mousedown", "mouseup", "dblclick", "auxclick", "contextmenu"];
const HOST_STYLE: Record<string, string> = {
  position: "fixed",
  inset: "0",
  display: "block",
  margin: "0",
  padding: "0",
  border: "0",
  background: "none",
  "pointer-events": "none",
  "z-index": "2147483647",
  opacity: "1",
  visibility: "visible",
  transform: "none",
  filter: "none",
};
const BOX_CSS = `
.box { position: absolute; box-sizing: border-box; border: 2px solid ${ACCENT}; border-radius: 3px; background: rgb(47 107 255 / 0.08); }
.box[data-fb-box="hover"] { border-style: dashed; background: none; }
.label { position: absolute; padding: 1px 6px; border-radius: 3px; background: ${ACCENT}; color: #fff; font: 600 11px/1.5 system-ui, sans-serif; white-space: nowrap; }
`;

const attrOf = (kind: FrameKind) => (kind === "widget" ? "data-part" : "data-lpart");

/** The part an element belongs to: the nearest element carrying the frame's
 *  part attribute, its first name, and (for widgets) the nearest card. */
export function keyFor(el: EventTarget | null, kind: FrameKind): { key: PartKey; host: Element } | null {
  if (!(el instanceof Element)) return null;
  const attr = attrOf(kind);
  const host = el.closest(`[${attr}]`);
  if (!host) return null;
  const first = (host.getAttribute(attr) ?? "").trim().split(/\s+/)[0];
  let key: string;
  if (kind === "launcher") key = `launcher/${first}`;
  else {
    const card = host.closest("[data-card]")?.getAttribute("data-card");
    if (!card) return null;
    key = `${card}/${first}`;
  }
  return isPartKey(key) ? { key, host } : null;
}

/** Every part the document renders, once each, in document order. */
export function renderedKeys(doc: Document, kind: FrameKind): PartKey[] {
  const keys = new Set<PartKey>();
  for (const el of Array.from(doc.querySelectorAll(`[${attrOf(kind)}]`))) {
    const hit = keyFor(el, kind);
    if (hit) keys.add(hit.key);
  }
  return Array.from(keys);
}

type Layer = "hover" | "highlight";

interface Overlay {
  host: HTMLElement;
  draw(layer: Layer, els: Element[], label: string): void;
  clear(layer: Layer): void;
}

function makeOverlay(doc: Document): Overlay {
  const host = doc.createElement(OVERLAY_TAG);
  for (const [prop, value] of Object.entries(HOST_STYLE)) host.style.setProperty(prop, value, "important");
  const shadow = host.attachShadow({ mode: "open" });
  const style = doc.createElement("style");
  style.textContent = BOX_CSS;
  const layers: Record<Layer, HTMLElement> = { highlight: doc.createElement("div"), hover: doc.createElement("div") };
  shadow.append(style, layers.highlight, layers.hover);
  (doc.body ?? doc.documentElement).appendChild(host);
  return {
    host,
    draw(layer, els, label) {
      const into = layers[layer];
      into.replaceChildren();
      els.forEach((el, i) => {
        const r = el.getBoundingClientRect();
        const box = doc.createElement("div");
        box.className = "box";
        box.setAttribute("data-fb-box", layer);
        box.style.left = `${r.left}px`;
        box.style.top = `${r.top}px`;
        box.style.width = `${r.width}px`;
        box.style.height = `${r.height}px`;
        into.append(box);
        if (i > 0) return;
        const tag = doc.createElement("div");
        tag.className = "label";
        tag.textContent = label;
        tag.style.left = `${r.left}px`;
        tag.style.top = `${Math.max(0, r.top - 20)}px`;
        into.append(tag);
      });
    },
    clear(layer) {
      layers[layer].replaceChildren();
    },
  };
}

/** Starts the select tool in this frame, in Select mode. Returns a function that removes it. */
export function installFrameSelect(kind: FrameKind, doc: Document = document): () => void {
  const win = doc.defaultView ?? window;
  const owner = kind === "launcher" ? "launcher" : "cards";
  let mode: Mode = "interact";
  let overlay: Overlay | null = null;
  let highlighted: PartKey | null = null;
  let lastKeys: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const post = (message: SelectMessage | PartsMessage | KeyMessage) => {
    if (win.parent !== win) win.parent.postMessage(message, location.origin);
  };
  const matching = (key: PartKey) => Array.from(doc.querySelectorAll(partSelector(key)));
  const drawHighlight = () => {
    if (!overlay) return;
    if (highlighted) overlay.draw("highlight", matching(highlighted), partLabel(highlighted));
    else overlay.clear("highlight");
  };
  // The part this frame last picked, while the shell still has it selected.
  let selected: { key: PartKey; host: Element; read: string } | null = null;
  let frame: number | undefined;
  const read = (key: PartKey, host: Element): SelectMessage => {
    const root = host.closest("[data-widget-theme]") ?? doc.documentElement;
    const painted = readPainted(host);
    const tokens = resolveTokens(root);
    const shared = matchShared(painted, tokens, radiusFollowsToken(host, root, tokens.radius));
    return { type: SELECT_MESSAGE, key, shared, painted };
  };
  const pick = (key: PartKey, host: Element, refresh = false) => {
    const message = read(key, host);
    selected = { key, host, read: JSON.stringify(message) };
    post(refresh ? { ...message, refresh: true } : message);
  };
  const refresh = () => {
    frame = undefined;
    if (!selected) return;
    const host = selected.host.isConnected ? selected.host : matching(selected.key)[0];
    if (!host) return;
    const message = read(selected.key, host);
    const json = JSON.stringify(message);
    if (json === selected.read) return;
    selected = { key: selected.key, host, read: json };
    post({ ...message, refresh: true });
  };
  // A theme the shell posts lands as new text in a <style>; the picked part's
  // values (and which shared settings paint it) are read again once it has.
  const touchesStyle = (m: MutationRecord) =>
    [m.target, m.target.parentNode, ...Array.from(m.addedNodes), ...Array.from(m.removedNodes)].some((n) => n?.nodeName === "STYLE");
  const restyled = new MutationObserver((mutations) => {
    if (selected && frame === undefined && mutations.some(touchesStyle)) frame = win.requestAnimationFrame(refresh);
  });
  restyled.observe(doc.documentElement, { subtree: true, childList: true, characterData: true });

  const swallow = (e: Event) => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const onClick = (e: Event) => {
    swallow(e);
    const hit = keyFor(e.target, kind);
    if (hit) pick(hit.key, hit.host);
  };
  const onMove = (e: Event) => {
    if (!overlay) return;
    const hit = keyFor(e.target, kind);
    if (hit) overlay.draw("hover", [hit.host], partLabel(hit.key));
    else overlay.clear("hover");
  };
  const onOut = (e: Event) => {
    if (!(e as MouseEvent).relatedTarget) overlay?.clear("hover");
  };
  // A click here can leave focus in this frame, where the shell's own key
  // listeners never hear Escape or Ctrl+Z.
  const onKey = (e: Event) => {
    const key = shellKey(e as KeyboardEvent);
    if (!key) return;
    swallow(e);
    post({ type: KEY_MESSAGE, key });
  };
  const handlers: [string, (e: Event) => void][] = [
    ["click", onClick],
    ["pointermove", onMove],
    ["mouseout", onOut],
    ["keydown", onKey],
    ...SWALLOWED.map((type): [string, (e: Event) => void] => [type, swallow]),
  ];

  const setMode = (next: Mode) => {
    if (next === mode) return;
    mode = next;
    if (mode === "select") {
      overlay = makeOverlay(doc);
      for (const [type, handler] of handlers) win.addEventListener(type, handler, true);
      drawHighlight();
    } else {
      for (const [type, handler] of handlers) win.removeEventListener(type, handler, true);
      overlay?.host.remove();
      overlay = null;
    }
  };

  const checkParts = () => {
    const keys = renderedKeys(doc, kind);
    const joined = keys.join(" ");
    if (joined !== lastKeys) {
      lastKeys = joined;
      post({ type: PARTS_MESSAGE, keys });
    }
    drawHighlight();
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(checkParts, 50);
  };
  const watch = new MutationObserver(schedule);
  watch.observe(doc.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: [attrOf(kind), "data-card"] });

  const onMessage = (e: MessageEvent) => {
    if (e.origin !== location.origin || e.source !== win.parent) return;
    const nextMode = readMode(e.data);
    if (nextMode) return setMode(nextMode);
    const h = readHighlight(e.data);
    if (!h || (h.key && frameOf(h.key) !== owner)) return;
    // The shell clears this frame's outline only when its selection is elsewhere or gone.
    if (!h.key) selected = null;
    highlighted = h.key;
    drawHighlight();
    if (!h.select || !h.key) return;
    const first = matching(h.key)[0];
    if (!first) return;
    if (!h.refresh) first.scrollIntoView?.({ block: "nearest" });
    pick(h.key, first, h.refresh);
  };
  win.addEventListener("message", onMessage);
  win.addEventListener("scroll", drawHighlight, true);
  win.addEventListener("resize", drawHighlight);

  setMode("select");
  checkParts();

  return () => {
    clearTimeout(timer);
    if (frame !== undefined) win.cancelAnimationFrame(frame);
    watch.disconnect();
    restyled.disconnect();
    win.removeEventListener("message", onMessage);
    win.removeEventListener("scroll", drawHighlight, true);
    win.removeEventListener("resize", drawHighlight);
    setMode("interact");
  };
}
