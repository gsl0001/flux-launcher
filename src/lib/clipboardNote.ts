/**
 * OB-8's one-time note.
 *
 * "When capture is turned on, the first thing the user sees on the next overlay
 * showing is a one-time inline note: 'Flux is keeping your clipboard.
 * Ctrl+Alt+V opens it; Settings → Privacy deletes it.' Shown once, dismissible,
 * never again, in either overlay layout."
 *
 * Two flags rather than one, because the requirement has two halves that come
 * apart in time: capture is switched on *here*, and the note is owed *later*,
 * on the next showing — which may be days away. `armed` records the debt;
 * `shown` retires it.
 *
 * The debt is not conditional on a clipboard row being on screen. CL-16 keeps
 * clips out of the general pool, so a clipboard row only appears once the user
 * has already found `Ctrl+Alt+V` — gating the note on one would tell everybody
 * except the user who needs telling.
 *
 * `localStorage`, like OB-11's What's New flag, and for the same reason: it is
 * a fact about this installation's UI rather than a setting, it must survive a
 * restart, and putting it in the config would mean a config write on a showing.
 * Every access is guarded — a private window or a browser with site data
 * blocked throws on the property itself, and the honest failure there is to
 * skip the note rather than to take the overlay down with it.
 */

const ARMED_KEY = "flux.clipboard_note_armed";
const SHOWN_KEY = "flux.clipboard_note_shown";

function read(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function write(key: string): void {
  try {
    window.localStorage.setItem(key, "1");
  } catch {
    // A note that cannot be remembered is better skipped than repeated on
    // every showing, which is what an unwritten "shown" flag would produce —
    // so the read side treats a missing flag as "not owed".
  }
}

/** Capture was just turned on: the note is now owed. */
export const armClipboardNote = (): void => {
  if (read(SHOWN_KEY)) return;
  write(ARMED_KEY);
};

/** Whether the note should be drawn on this showing, in either layout. */
export const clipboardNoteOwed = (): boolean => read(ARMED_KEY) && !read(SHOWN_KEY);

/** Dismissed, or shown once. Never again, and the flag survives a restart. */
export const markClipboardNoteShown = (): void => {
  write(SHOWN_KEY);
};

/** OB-8's wording, exported so the test asserts the shipped copy. */
export const CLIPBOARD_NOTE =
  "Flux is keeping your clipboard. Ctrl+Alt+V opens it; Settings → Privacy deletes it.";
