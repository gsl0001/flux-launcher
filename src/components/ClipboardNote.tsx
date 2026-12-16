import { useState } from "react";

import {
  CLIPBOARD_NOTE,
  clipboardNoteOwed,
  markClipboardNoteShown,
} from "../lib/clipboardNote";

/**
 * OB-8's one-time inline note.
 *
 * "When capture is turned on, the first thing the user sees on the next overlay
 * showing … is a one-time inline note. Shown once, dismissible, never again."
 *
 * Inline in the overlay rather than in the notify strip, because the strip is
 * for outcomes and failures and clears itself: this is a standing explanation
 * the user is meant to read at their own pace, and a toast that vanished after
 * four seconds would satisfy "shown once" only on a technicality.
 *
 * The owed flag is latched on the first render rather than read live, so
 * dismissing it takes it off the screen in the same commit — the same shape
 * `App` uses for OB-11's sheet, and for the same reason.
 */
export function ClipboardNote({ region }: { region?: string } = {}) {
  const [owed, setOwed] = useState(clipboardNoteOwed);
  if (!owed) return null;

  const dismiss = () => {
    markClipboardNoteShown();
    setOwed(false);
  };

  return (
    <div
      data-flux-surface=""
      data-lpart="notice"
      data-region={region}
      role="status"
      className="flux-panel flex shrink-0 items-start gap-3 rounded-xl border px-3 py-2"
    >
      <p className="flex-1 text-xs text-[var(--text-secondary)]">{CLIPBOARD_NOTE}</p>
      <button
        type="button"
        onClick={dismiss}
        className="shrink-0 rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-xs text-[var(--text-secondary)] transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
      >
        Got it
      </button>
    </div>
  );
}

export default ClipboardNote;
