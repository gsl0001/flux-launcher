// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";

import {
  CLIPBOARD_NOTE,
  armClipboardNote,
  clipboardNoteOwed,
  markClipboardNoteShown,
} from "./clipboardNote";

/**
 * OB-8, as the two-flag state machine it is.
 *
 * The requirement's acceptance is "the flag survives a restart; the note does
 * not reappear" — which in a browser means the flags live in `localStorage` and
 * are read fresh each time, so these tests clear the store between cases rather
 * than resetting a module-level variable there is deliberately none of.
 */

/**
 * A minimal `localStorage`, installed for the reason `Onboarding.steps.test`
 * installs one: this jsdom build's own does not carry `clear`, and these tests
 * need a known starting point per case.
 */
beforeEach(() => {
  const store = new Map<string, string>();
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
    },
  });
});

describe("OB-8's one-time clipboard note", () => {
  it("is not owed until capture is turned on", () => {
    expect(clipboardNoteOwed()).toBe(false);
  });

  it("is owed once capture is turned on", () => {
    armClipboardNote();
    expect(clipboardNoteOwed()).toBe(true);
  });

  /** "Shown once, dismissible, never again." */
  it("is never owed again once it has been shown", () => {
    armClipboardNote();
    markClipboardNoteShown();
    expect(clipboardNoteOwed()).toBe(false);

    // Turning capture off and on again does not re-owe it: the note explains
    // the feature, and the user has read it.
    armClipboardNote();
    expect(clipboardNoteOwed()).toBe(false);
  });

  /** The flags are in `localStorage`, so a fresh process still sees them. */
  it("survives a restart", () => {
    armClipboardNote();
    markClipboardNoteShown();
    // A new module instance would read the same store; simulating the restart
    // is simulating exactly that, since nothing is cached in memory.
    expect(clipboardNoteOwed()).toBe(false);
    expect(window.localStorage.getItem("flux.clipboard_note_shown")).toBe("1");
  });

  /** The wording is the requirement's, not a paraphrase of it. */
  it("says what OB-8 says", () => {
    expect(CLIPBOARD_NOTE).toBe(
      "Flux is keeping your clipboard. Ctrl+Alt+V opens it; Settings → Privacy deletes it.",
    );
  });
});
