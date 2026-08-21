import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { motion, useReducedMotion } from "framer-motion";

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
 */

const SCALE_IN_S = 0.16;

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
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const reduceMotion = useReducedMotion();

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
   * Enter confirms from anywhere in the dialog, including while Cancel holds
   * focus. That is the contract Flux advertises for this dialog; `preventDefault`
   * keeps the browser from also synthesising a click on the focused button,
   * which would answer twice.
   */
  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      } else if (e.key === "Enter") {
        e.preventDefault();
        onConfirm();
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
        aria-label={message}
        initial={{ opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: reduceMotion ? 0 : SCALE_IN_S, ease: "easeOut" }}
        className="w-[360px] rounded-2xl border border-white/10 bg-[#0d0d10]/95 p-5 shadow-2xl backdrop-blur-xl"
      >
        <p className="text-sm text-white/85">{message}</p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            ref={cancelRef}
            onClick={onCancel}
            className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-white/70 transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            ref={confirmRef}
            onClick={onConfirm}
            className="rounded-lg border border-red-400/30 bg-red-500/20 px-3 py-1.5 text-xs text-red-100 transition hover:bg-red-500/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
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
