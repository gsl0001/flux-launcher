import { useEffect, type RefObject } from "react";

/**
 * AX-2: while the overlay is up, Tab cycles within it and never reaches the
 * desktop behind.
 *
 * Flux is a full-screen always-on-top window over somebody else's work, and the
 * one thing a keyboard user must be able to trust about it is that focus is
 * where the picture says it is. Tab escaping into the page behind — or into
 * browser chrome, in the dev build — puts focus somewhere with no visible
 * indicator at all.
 *
 * The cycle is taken over rather than nudged at its ends: the trap answers
 * *every* Tab inside the container and moves focus itself. Intervening only at
 * the first and last element leaves the order to the platform, which orders by
 * DOM position and cannot be asserted; owning it makes AX-2's cycle a thing a
 * test can walk.
 *
 * A handler that has already answered the key keeps it: `SearchBar`'s Tab opens
 * the highlighted row's actions menu (KB-6) and calls `preventDefault`, and a
 * trap that moved focus anyway would open the menu *and* leave.
 */
const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

/**
 * Whether the platform would have stopped at this control.
 *
 * A control the layout has taken away is not a tab stop, and the trap owns the
 * whole cycle, so one it keeps is a press that lands on nothing the user can
 * see. The overlay hides real controls this way — `short:hidden` drops the
 * hint strip and the pinned row on a short screen — and every one of them was
 * still in the cycle.
 *
 * There are two ways to ask, and which one applies is what this decides. A
 * rendered page answers with boxes: no offset parent and no client rects means
 * the element is not painted, whatever the reason. jsdom implements no layout
 * at all, so *everything* there reports no boxes — hence the guard: a document
 * whose own body has no box is one whose boxes cannot be read, and only the
 * declared rules apply.
 */
function laysOut(doc: Document): boolean {
  return doc.body.getClientRects().length > 0 || doc.body.offsetParent !== null;
}

export function isVisible(node: HTMLElement): boolean {
  if (node.closest('[aria-hidden="true"],[inert],[hidden]')) return false;
  const view = node.ownerDocument.defaultView;
  if (laysOut(node.ownerDocument)) {
    // Boxes first, and then one style. A page that lays out answers the whole
    // ancestor question with its boxes — `display: none` anywhere above takes
    // them away — so the only thing left to read is `visibility`, which keeps
    // the box and is inherited, so the node's own computed value is the
    // ancestors' answer too. The walk below is a style read per ancestor per
    // element per Tab, on a cycle the trap owns entirely.
    if (node.offsetParent === null && node.getClientRects().length === 0) return false;
    return view?.getComputedStyle(node).visibility !== "hidden";
  }
  // jsdom implements no layout, so nothing there has a box and only the
  // declared rules apply. They are read up the ancestor chain, because
  // `display: none` on a wrapper is not something a child's computed style
  // repeats.
  for (let at: HTMLElement | null = node; at; at = at.parentElement) {
    const style = view?.getComputedStyle(at);
    if (style && (style.display === "none" || style.visibility === "hidden")) return false;
  }
  return true;
}

/** In DOM order, which is the order the platform would have used. */
export function focusableWithin(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(isVisible);
}

export function useFocusTrap(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || e.defaultPrevented) return;
      const root = ref.current;
      if (!root) return;
      const items = focusableWithin(root);
      if (items.length === 0) return;
      const at = items.indexOf(document.activeElement as HTMLElement);
      e.preventDefault();
      // Focus that has ended up outside — a click on the body, a control that
      // was removed while it held focus — is pulled back to the near end rather
      // than left where it is.
      const next = at === -1 ? (e.shiftKey ? items.length - 1 : 0) : at + (e.shiftKey ? -1 : 1);
      items[(next + items.length) % items.length].focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [ref]);
}
