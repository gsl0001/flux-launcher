import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { motion } from "framer-motion";

import { useMotion } from "../lib/MotionProvider";

/**
 * The modal Flux asks a destructive question with — shutdown and restart today,
 * whatever Task 13 needs tomorrow.
 *
 * Rendered through a portal into `document.body` rather than in place, because
 * every panel is a `backdrop-blur` Card and an element with a filter is the
 * containing block for its fixed-position descendants: a `fixed inset-0`
 * backdrop nested inside a Card would cover the card, not the screen.
 *
 * React events still propagate along the component tree, so App's click-away
 * handler sees clicks on this dialog — hence `data-flux-surface`, which marks
 * both the backdrop and the panel as chrome and leaves dismissal to the
 * handlers below.
 *
 * One at a time. Every instance installs the same capture-phase key listener,
 * so with two on screen both would answer a single Esc and the one mounted
 * first would answer it first — the question underneath, not the one the user
 * is looking at. Callers open a dialog only from a state that has none.
 *
 * Callers wrap it in `AnimatePresence` so it leaves the way it arrived. It used
 * to grow in over 160ms and then vanish between two frames, which for a modal
 * about shutting the machine down read as a crash rather than as an answer
 * being accepted. The backdrop fades with the panel for the same reason: it
 * used to snap to `bg-black/50` in a single frame, the hardest cut in the app.
 */

interface ConfirmDialogProps {
  /** The question, phrased so "Confirm" is an answer to it. */
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  message,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const { scaleIn } = useMotion();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const messageId = useId();

  // Cancel, not Confirm: the dialog only ever guards something you cannot undo,
  // so the button that lands under a stray Space is the harmless one.
  //
  // AX-6: focus goes back where it came from when the dialog leaves, so a
  // keyboard user who cancels is standing on the control they opened it with
  // rather than at the top of the document. Captured here rather than passed
  // in, so every caller gets it without keeping a ref of its own.
  useEffect(() => {
    const opener = document.activeElement;
    cancelRef.current?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  /**
   * The question is answered exactly once.
   *
   * Before the exit animation the dialog left the tree on the same commit as
   * the answer, so a second Enter had nothing to hit. Now it stays mounted for
   * the length of its fade — with its capture-phase listener still installed —
   * so a second press landing inside that window would answer again, and the
   * second answer could be "confirm" on a dialog the user had just cancelled.
   * The `e.repeat` guard below covers a held key; this covers two real presses.
   */
  const answered = useRef(false);
  /**
   * At rest between its entrance and its answer. guard.css pins the dialog's
   * opacity and transform only then, so a theme cannot hide or move it and the
   * fade in and out still runs.
   */
  const [settled, setSettled] = useState(false);
  const answer = (respond: () => void) => {
    if (answered.current) return;
    answered.current = true;
    setSettled(false);
    respond();
  };
  const settle = () => {
    if (!answered.current) setSettled(true);
  };

  /**
   * The whole keyboard belongs to the dialog while it is up.
   *
   * Capture phase on `window`, so nothing else in the app gets a look in: Esc
   * would otherwise reach App's listener and hide the overlay out from under an
   * unanswered question, and Alt+1-9 would still launch a pinned app past a
   * modal. That also means React's delegated handlers never fire here, so Tab —
   * the focus trap, which with two buttons is just "go to the other one" — is
   * handled in this listener rather than on the element.
   *
   * Enter activates whichever button holds focus, which for a dialog that opens
   * focused on Cancel means a reflexive Enter is a cancel — the safe answer to a
   * question about shutting the machine down. Enter from anywhere else in the
   * dialog confirms, so the advertised "Enter confirms" still holds for a user
   * who has tabbed away from the buttons. `preventDefault` keeps the browser
   * from also synthesising a click on the focused button, which would answer
   * twice, and auto-repeat is dropped so a held key cannot fire the action
   * again behind the closing dialog.
   */
  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      e.stopPropagation();
      if (e.repeat) return;
      if (e.key === "Escape") {
        e.preventDefault();
        answer(onCancel);
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (document.activeElement === cancelRef.current) answer(onCancel);
        else answer(onConfirm);
      } else if (e.key === "Tab") {
        e.preventDefault();
        const other = document.activeElement === cancelRef.current ? confirmRef : cancelRef;
        other.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onConfirm, onCancel]);

  return createPortal(
    <motion.div
      data-flux-surface=""
      // A click on the dim is a cancel, the way a native modal behaves.
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) answer(onCancel);
      }}
      // Opacity only, so `reducedMotion="user"` leaves the fade alone: a
      // backdrop that blinks on is what made this the app's hardest cut.
      // `pointerEvents` dies with it so a click chasing the fade cannot land on
      // a dialog that has already been answered.
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, pointerEvents: "none" }}
      transition={scaleIn.transition}
      data-flux-settled={settled ? "" : undefined}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
    >
      <motion.div
        data-flux-surface=""
        role="alertdialog"
        aria-modal="true"
        // The canonical alertdialog pairing: a short name for the thing, and the
        // question itself as the description, so the message is announced from
        // the element that renders it rather than duplicated into a label.
        aria-label="Confirm"
        aria-describedby={messageId}
        // MotionConfig's reducedMotion reaches through the portal and snaps the
        // scale on its own; zeroing the duration here would kill the fade too.
        {...scaleIn}
        onAnimationComplete={settle}
        data-flux-settled={settled ? "" : undefined}
        className="w-[360px] rounded-2xl border border-white/10 bg-[var(--popover)] p-5 shadow-2xl"
      >
        <p id={messageId} className="text-sm text-[var(--text-primary)]">
          {message}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            ref={cancelRef}
            onClick={() => answer(onCancel)}
            className="flux-btn rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-[var(--text-secondary)] transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0a0a0e]"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            ref={confirmRef}
            onClick={() => answer(onConfirm)}
            // `danger-action`, not a red utility, because the tint this used to
            // draw was indistinguishable from the rose accent: in a rose
            // install "Shut down", the highlighted search result and the
            // selected settings row were all the same warm pink. The class
            // carries a red that no accent can reach, and changes to a solid
            // fill under rose so the button is separated by form as well.
            className="flux-btn danger-action rounded-lg border px-3 py-1.5 text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0a0a0e]"
          >
            {confirmLabel}
          </button>
        </div>
      </motion.div>
    </motion.div>,
    document.body,
  );
}

export default ConfirmDialog;
