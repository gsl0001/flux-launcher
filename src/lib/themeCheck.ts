/**
 * The alpha of a computed colour string (`rgb()`, `rgba()`, `color()`, `oklab()`
 * and the like), 1 when it has none. `transparent` computes to `rgba(0, 0, 0, 0)`.
 */
export function colorAlpha(color: string): number {
  const value = color.trim().toLowerCase();
  if (value === "transparent") return 0;
  const slash = /\/\s*([\d.]+)(%?)\s*\)$/.exec(value);
  if (slash) return parseFloat(slash[1]) / (slash[2] ? 100 : 1);
  const comma = /^rgba?\(\s*[^,]+,[^,]+,[^,]+,\s*([\d.]+)(%?)\s*\)$/.exec(value);
  if (comma) return parseFloat(comma[1]) / (comma[2] ? 100 : 1);
  return 1;
}

/**
 * Whether a person can see, read and click the search field: visible by
 * `checkVisibility` (opacity and visibility included), typed in ink that is not
 * transparent, inside the viewport, and the topmost element at its centre. CSS
 * guards cannot pin `opacity`, `transform` or the colour tokens the ink reads
 * (`--text-primary`), so this is what catches a theme that uses them to hide
 * the field or its text.
 */
export function searchUsable(input: HTMLElement, doc: Document = document): boolean {
  // A browser without it (jsdom in tests) cannot lay out either, so it has
  // nothing to judge; WebView2 has it.
  if (typeof input.checkVisibility !== "function") return true;
  if (!input.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
  if (colorAlpha(getComputedStyle(input).color) === 0) return false;
  const r = input.getBoundingClientRect();
  const vw = doc.documentElement.clientWidth;
  const vh = doc.documentElement.clientHeight;
  if (r.width < 1 || r.height < 1 || r.right <= 0 || r.bottom <= 0 || r.left >= vw || r.top >= vh) return false;
  const hit = doc.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return !!hit && (hit === input || input.contains(hit));
}

/** Resolves once every running animation in the document has finished, or after `ms`. */
export function settled(ms = 2000, doc: Document = document): Promise<void> {
  const done = Promise.allSettled((doc.getAnimations?.() ?? []).map((a) => a.finished)).then(() => {});
  return Promise.race([done, new Promise<void>((r) => setTimeout(r, ms))]);
}
