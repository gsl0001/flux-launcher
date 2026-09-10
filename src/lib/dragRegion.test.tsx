// @vitest-environment jsdom
//
// The only test here that needs a DOM, so the environment is set on the file
// rather than in the config: the other suites are pure functions and run in
// node, and making all of them build a document would cost every one of them
// the startup for the sake of this one.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { DRAG_REGION, startsADrag } from "./dragRegion";

/** Builds a detached tree and hands back a lookup by id. */
function tree(html: string) {
  const host = document.createElement("div");
  host.innerHTML = html;
  return (id: string) => {
    const found = host.querySelector(`#${id}`);
    if (!found) throw new Error(`no #${id} in the fixture`);
    return found;
  };
}

describe("startsADrag", () => {
  // The two regions as the card actually draws them: a grip carrying "deep",
  // and a resize corner carrying "false", each wrapping an SVG.
  const at = tree(`
    <div id="card">
      <button id="stepper"><svg><path id="plus"/></svg></button>
      <span id="grip" data-tauri-drag-region="deep"><svg id="gripSvg"><circle id="dot"/></svg></span>
      <div id="corner" data-tauri-drag-region="false"><svg><path id="tick"/></svg></div>
    </div>
  `);

  it("counts a press on the grip", () => {
    expect(startsADrag(at("grip"))).toBe(true);
  });

  /** A press lands on whatever is drawn under the pointer, which is never the
   *  element carrying the attribute — it is the shape inside its SVG. */
  it("counts a press on what the grip actually draws", () => {
    expect(startsADrag(at("dot")), "the circle inside the grip's svg").toBe(true);
    expect(startsADrag(at("gripSvg")), "the svg itself").toBe(true);
  });

  /**
   * The regression this module exists for.
   *
   * `data-tauri-drag-region="false"` is Tauri's spelling for "explicitly not a
   * drag region", and the resize corner carries it. A bare
   * `[data-tauri-drag-region]` matches it, which would hold the flag up for the
   * whole of a resize — and a resize changes the card's width, which moves a
   * window laid out from the right edge of the screen. That is the same silent
   * pinning the grip check was written to stop.
   */
  it("does not count a press on the resize corner, which opts out by value", () => {
    expect(startsADrag(at("corner"))).toBe(false);
    expect(startsADrag(at("tick")), "the path inside the corner's svg").toBe(false);

    // Stated directly, so the reason the `:not` is there cannot be refactored
    // away by someone who reads only the assertions above.
    expect(
      at("corner").matches("[data-tauri-drag-region]"),
      "the corner does carry the attribute — the value is what excludes it",
    ).toBe(true);
  });

  it("does not count a press on a control", () => {
    expect(startsADrag(at("stepper")), "the strip's row stepper").toBe(false);
    expect(startsADrag(at("plus")), "the glyph inside it").toBe(false);
    expect(startsADrag(at("card")), "the card body").toBe(false);
  });

  /** `PointerEvent.target` is an `EventTarget`, and not every one of those is
   *  an element with a `closest` to call. */
  it("survives a target that is not an element", () => {
    expect(startsADrag(null)).toBe(false);
    expect(startsADrag(document)).toBe(false);
    expect(startsADrag(window)).toBe(false);
    expect(startsADrag(document.createTextNode("x"))).toBe(false);
  });
});

/** Every card a window can be opened for — `widgets.rs` opens one window per
 *  name here, and `WidgetWindow` branches on it. */
const CARDS = [
  "clock",
  "weather",
  "system",
  "launch",
  "recent",
  "audio",
  "tools",
  "tasks",
  "workspace",
] as const;

/**
 * Renders one card the way its window would, and hands back the markup.
 *
 * `WidgetWindow` reads which card it is from the query string at module scope,
 * so the URL has to be set before the import rather than after — hence the
 * reset and the dynamic import instead of one at the top of the file.
 *
 * Static, so no effect runs and nothing reaches for Tauri: what comes back is
 * the frame and the card's first paint, which is all this needs.
 */
async function render(card: string) {
  vi.resetModules();
  window.history.replaceState({}, "", `/?view=widget&card=${card}`);
  const { WidgetWindow } = await import("../views/WidgetWindow");
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<WidgetWindow />);
  return host;
}

/** Where a press actually lands: the shape drawn inside a control, not the
 *  control itself. */
const deepest = (el: Element) => {
  const leaves = el.querySelectorAll("*");
  return leaves.length ? leaves[leaves.length - 1] : el;
};

/**
 * The fixture above pins what the selector means; this pins that the cards
 * still agree with it.
 *
 * Without this, someone could drop the attribute off the grip and every
 * assertion above would still pass while the app quietly stopped saving where
 * a card was dragged to.
 */
describe("the cards the widget windows draw", () => {
  it.each(CARDS)("%s marks exactly one thing as able to move the window", async (card) => {
    const regions = (await render(card)).querySelectorAll(DRAG_REGION);
    expect(regions).toHaveLength(1);
    expect(regions[0].getAttribute("title")).toBe("Drag to move");
  });

  it.each(CARDS)("%s still draws a resize corner that opts out", async (card) => {
    const corner = (await render(card)).querySelector('[data-tauri-drag-region="false"]');
    expect(corner, "the resize corner is gone, or no longer opts out").not.toBeNull();
    expect(corner!.getAttribute("title")).toBe("Drag to resize");
    expect(startsADrag(corner)).toBe(false);
  });

  /**
   * Every control on every card, against the rule — the sweep that was run
   * against the running app during the review, kept so it runs on its own.
   *
   * The count is asserted as well as the rule, and that is the point of it:
   * without an effect to resolve, most cards are still waiting on data and draw
   * no controls at all, so a loop over "every control" would be a loop over
   * nothing and would pass whatever the rule said. It is checked here rather
   * than per card because only the sound card draws any this early.
   */
  it("has no control that would arm the flag", async () => {
    let swept = 0;
    for (const card of CARDS) {
      for (const control of (await render(card)).querySelectorAll("button, input")) {
        // The grip itself is a control now — AX-8 needs something the keyboard
        // can focus to move and size the card — and it is the one thing that
        // *must* arm the flag. The rule this sweeps for is about every other
        // control on the card, which is where the bug it exists for came from.
        if (control.closest(DRAG_REGION)) continue;
        swept += 1;
        expect(
          startsADrag(deepest(control)),
          `${card}: a ${control.tagName} would arm the drag flag`,
        ).toBe(false);
      }
    }
    expect(swept, "no controls rendered at all — this swept nothing").toBeGreaterThan(0);
  });
});
