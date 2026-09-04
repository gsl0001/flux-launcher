// @vitest-environment jsdom
//
// AX-2's cycle, at the level of what is in it. The trap answers every Tab
// inside the overlay and moves focus itself, so a control the list keeps that
// the layout has taken away is a press that lands nowhere visible — and the
// overlay drops real controls that way: `short:hidden` removes the hint strip
// and the pinned row on a screen under 700px tall (`src/index.css`).

import { afterEach, describe, expect, it } from "vitest";

import { focusableWithin, isVisible } from "./focus";

const named = (nodes: HTMLElement[]) => nodes.map((node) => node.textContent);

afterEach(() => {
  document.head.innerHTML = "";
  document.body.innerHTML = "";
});

/** What `short:hidden` compiles to once its media query has matched. */
function fixture(): HTMLElement {
  document.head.innerHTML = "<style>.short-hidden { display: none }</style>";
  document.body.innerHTML = `
    <div id="root">
      <input aria-label="query" />
      <div class="short-hidden"><button>hint</button></div>
      <div aria-hidden="true"><button>decoration</button></div>
      <div inert><button>behind a dialog</button></div>
      <button hidden>never drawn</button>
      <button style="visibility: hidden">invisible</button>
      <button>actions</button>
    </div>`;
  return document.getElementById("root") as HTMLElement;
}

describe("AX-2: the cycle holds only what a user can land on", () => {
  it("leaves out a control the layout has taken away", () => {
    const root = fixture();
    expect(named(focusableWithin(root))).toEqual(["", "actions"]);
  });

  it("says why, one rule at a time", () => {
    fixture();
    const button = (text: string) =>
      Array.from(document.querySelectorAll("button")).find((b) => b.textContent === text)!;
    expect(isVisible(button("hint"))).toBe(false);
    expect(isVisible(button("decoration"))).toBe(false);
    expect(isVisible(button("behind a dialog"))).toBe(false);
    expect(isVisible(button("never drawn"))).toBe(false);
    expect(isVisible(button("invisible"))).toBe(false);
    expect(isVisible(button("actions"))).toBe(true);
  });

  it("reads boxes instead, wherever there are boxes to read", () => {
    const root = fixture();
    // jsdom implements no layout, so nothing has a box and the rules above are
    // the whole answer. A rendered page answers with boxes, and this is that
    // document: the body has one, so a control without one is gone whatever
    // its declared style says.
    const boxed = () => [{ x: 0, y: 0, width: 10, height: 10 }] as unknown as DOMRectList;
    document.body.getClientRects = boxed;
    const live = Array.from(root.querySelectorAll("button")).find(
      (b) => b.textContent === "actions",
    )!;
    expect(isVisible(live)).toBe(false);
    live.getClientRects = boxed;
    expect(isVisible(live)).toBe(true);
  });
});
