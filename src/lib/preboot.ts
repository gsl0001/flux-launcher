/**
 * The keystroke buffer that catches typing before React exists (PA-32).
 *
 * The failure this fixes: the hotkey fires, Windows focuses the window, and the
 * user starts typing — but the React tree has not mounted, so there is no
 * controlled input to receive it and the first character (sometimes the first
 * three) is dropped into nothing. PA-32 makes that a hard requirement: "a single
 * drop is a failure", asserted over twenty runs.
 *
 * So a plain `<input>` sits in `index.html`, present in the first byte of HTML
 * and focused by an inline script that runs before any module loads. It holds
 * whatever is typed in the gap. When the real search field mounts, it calls
 * `drain()`, gets the text, and takes the focus.
 *
 * The buffer element and its inline script live in `index.html` rather than
 * here, because the whole point is that they exist before this module has been
 * fetched, let alone evaluated.
 */

/** The id the inline script and this module agree on. */
export const PREBOOT_ID = "flux-preboot";

/** What the inline script publishes. Optional throughout: a build that lost the
 *  script must degrade to "no buffering", not to a crash. */
interface PrebootWindow {
  __fluxPreboot?: { value: string; drained?: boolean };
}

/**
 * Takes whatever was typed before the app mounted, and retires the buffer.
 *
 * Idempotent and safe to call from an effect that runs twice, which React's
 * StrictMode guarantees in development: the second call returns `""` because the
 * first marked the buffer drained. Without that, a remount would replay the same
 * characters into a field that already has them.
 *
 * Returns `""` when there is nothing to replay, which is the overwhelmingly
 * common case — the user pressed the hotkey and paused, like a person.
 */
export function drain(): string {
  const w = window as PrebootWindow;
  const buffer = w.__fluxPreboot;
  retire();
  if (!buffer || buffer.drained) return "";
  buffer.drained = true;
  return buffer.value;
}

/**
 * Removes the buffer element and stops it taking focus.
 *
 * Separate from reading the value because the element must go even when it
 * caught nothing: left in the DOM it would keep the keyboard, and every
 * subsequent keystroke would land in an invisible input instead of the search
 * field.
 */
function retire(): void {
  const el = document.getElementById(PREBOOT_ID);
  if (!el) return;
  el.remove();
}

/** True while the buffer is still in the DOM. Exported for the tests and for a
 *  caller that wants to know whether this build has the inline script at all. */
export function isArmed(): boolean {
  return document.getElementById(PREBOOT_ID) !== null;
}
