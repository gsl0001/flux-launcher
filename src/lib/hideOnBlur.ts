/**
 * Hides the overlay after a focus loss, but only one that left something else
 * in front.
 *
 * A blur alone is not that. Showing the window can report a blur and a focus
 * a few milliseconds apart while the WebView2 child takes the keyboard, and
 * hiding on it made the launcher open and put itself away again. So Rust is
 * asked whether the overlay is still the foreground window.
 *
 * A question that cannot be answered hides: a launcher that stays up after the
 * user has left it covers their screen, and one that hides wrongly is a second
 * key press.
 */
export async function hideIfLeft(
  stillInFront: () => Promise<boolean>,
  hide: () => void,
): Promise<void> {
  let inFront = false;
  try {
    inFront = await stillInFront();
  } catch (e) {
    console.error("flux: could not ask whether the overlay is in front", e);
  }
  if (!inFront) hide();
}
