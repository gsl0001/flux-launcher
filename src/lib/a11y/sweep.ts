/**
 * AX-9's sweep: every element with a click handler is reachable from the
 * keyboard, or says which key does its job instead.
 *
 * The handlers are read off the rendered DOM through React's own fiber props,
 * not guessed from tag names. That is the only way to catch the shape this
 * requirement exists for — a `<div onClick={…}>` that looks like a control,
 * behaves like one, and has no way in from a keyboard. A selector-based sweep
 * would report exactly the elements that were already fine.
 *
 * Two things count as reachable:
 *
 *   - the element takes focus (a real control, or anything with a non-negative
 *     `tabindex`), so Tab arrives at it and Enter or Space fires the handler;
 *   - or it carries `data-flux-key-equivalent`, naming the key that does the
 *     same job. The result rows are the case this exists for: focus never
 *     leaves the search field (QL-14), so the rows are deliberately out of the
 *     tab order and Enter on the highlighted one is the equivalent.
 */

const FOCUSABLE_TAGS = new Set(["A", "BUTTON", "INPUT", "SELECT", "TEXTAREA"]);

/** React 19 hangs its props off the DOM node under a versioned key. */
function reactProps(node: Element): Record<string, unknown> | null {
  const key = Object.keys(node).find((name) => name.startsWith("__reactProps$"));
  return key ? ((node as unknown as Record<string, unknown>)[key] as Record<string, unknown>) : null;
}

export function hasClickHandler(node: Element): boolean {
  // A disabled control is inert to the pointer as well, so it is not a
  // pointer-only path to anything — it is nothing to anybody, by design.
  // `:disabled` rather than the attribute, because a control inside a disabled
  // `fieldset` carries no `disabled` of its own and is inert all the same.
  if (node.matches(":disabled") || node.getAttribute("aria-disabled") === "true") return false;
  const props = reactProps(node);
  return typeof props?.onClick === "function";
}

export function isKeyboardReachable(node: Element): boolean {
  if (node.hasAttribute("data-flux-key-equivalent")) return true;
  const tabIndex = node.getAttribute("tabindex");
  if (tabIndex !== null) return Number(tabIndex) >= 0;
  if (!FOCUSABLE_TAGS.has(node.tagName)) return false;
  if (node.tagName === "A") return node.hasAttribute("href");
  return !node.hasAttribute("disabled");
}

/** Every clickable element that has no way in from a keyboard, described well
 *  enough that a failure names the element rather than a count. */
export function unreachableClickables(root: ParentNode): string[] {
  return Array.from(root.querySelectorAll("*"))
    .filter((node) => hasClickHandler(node) && !isKeyboardReachable(node))
    .map((node) => {
      const label =
        node.getAttribute("aria-label") ??
        node.textContent?.trim().slice(0, 40) ??
        "";
      return `<${node.tagName.toLowerCase()}> ${label}`;
    });
}
