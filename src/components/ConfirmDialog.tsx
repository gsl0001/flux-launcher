import { useEffect, useId, useRef } from "react";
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
  useEffect(() => cancelRef.current?.focus(), []);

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
        onCancel();
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (document.activeElement === cancelRef.current) onCancel();
        else onConfirm();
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
    <div
      data-flux-surface=""
      // A click on the dim is a cancel, the way a native modal behaves.
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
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
        className="w-[360px] rounded-2xl border border-white/10 bg-[var(--popover)] p-5 shadow-2xl"
      >
        <p id={messageId} className="text-sm text-[var(--text-primary)]">
          {message}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            ref={cancelRef}
            onClick={onCancel}
            className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-[var(--text-secondary)] transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0a0a0e]"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            ref={confirmRef}
            onClick={onConfirm}
            // `danger-action`, not a red utility, because the tint this used to
            // draw was indistinguishable from the rose accent: in a rose
            // install "Shut down", the highlighted search result and the
            // selected settings row were all the same warm pink. The class
            // carries a red that no accent can reach, and changes to a solid
            // fill under rose so the button is separated by form as well.
            className="danger-action rounded-lg border px-3 py-1.5 text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0a0a0e]"
          >
            {confirmLabel}
          </button>
        </div>
      </motion.div>
    </div>,
    document.body,
  );
}

export default ConfirmDialog;
