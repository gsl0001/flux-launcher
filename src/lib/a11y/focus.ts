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

/** In DOM order, which is the order the platform would have used. */
export function focusableWithin(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (node) => !node.hasAttribute("hidden") && node.getAttribute("aria-hidden") !== "true",
  );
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
