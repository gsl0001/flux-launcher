/**
 * Whether a press was one that could move the window.
 *
 * A widget card saves where it was dragged to, and the only evidence it has is
 * `onMoved` — which cannot tell a drag from the placement Rust does when it
 * stacks the column. So the card watches the pointer as well, and this is the
 * question it asks about each press.
 *
 * It is a module of its own, three lines long, because getting it wrong is
 * expensive and invisible. The first version armed on *any* pointer press,
 * which the launch strip's row stepper and orientation button both satisfy —
 * and both change the card's width, which moves a window laid out from the
 * right edge of the screen. Pressing `+` on the strip therefore wrote a
 * position the user never chose, the card counted as hand-placed from then on,
 * dropped out of the column, and the next card down took its slot and drew over
 * it. Nothing in the UI undoes that; it needs the config file edited by hand.
 */

/**
 * The elements a press may start on and have it count as a drag.
 *
 * `:not(…="false")` is not decoration. `false` is Tauri's own spelling for
 * "explicitly not a drag region", and the resize corner uses it — so a bare
 * `[data-tauri-drag-region]` matches the corner too, and would arm the flag
 * for the whole of a resize. That is the same bug as the one above with a
 * different gesture in front of it, and it is the reason this has a test.
 */
export const DRAG_REGION = '[data-tauri-drag-region]:not([data-tauri-drag-region="false"])';

/**
 * Whether `target` sits inside something that can move the window.
 *
 * `closest` rather than a match on the target itself, because a press lands on
 * whatever is drawn at the pointer — the `<circle>` inside the grip's SVG, not
 * the span carrying the attribute.
 *
 * Takes the event target as `EventTarget | null`, which is what a `PointerEvent`
 * hands over: it can be a node with no `closest` (the document, the window), and
 * that is not a drag.
 */
export function startsADrag(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest(DRAG_REGION);
}
