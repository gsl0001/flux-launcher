import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";

import type { Snippet } from "../lib/commands";

/**
 * One outstanding question from `runWithFills` (SN-9).
 *
 * The promise is held here rather than in the component because the source's
 * loop is `await`ing it: `promptFill` hands back a promise, the field resolves
 * it, and the loop calls the backend again with one more value. Cancelling
 * resolves with `null`, which SN-9 treats as the user changing their mind
 * rather than as a failure.
 */
export interface PendingFill {
  name: string;
  snippet: Snippet;
  resolve: (value: string | null) => void;
}

/**
 * SN-9's named-fill prompt, as a state machine with no DOM in it.
 *
 * Split from the field so the interesting half is testable without a render:
 * that a second question replaces the first rather than stacking, and that
 * every question is answered exactly once. A prompt left unresolved would hang
 * `runWithFills` forever behind a field that is no longer on screen, which is
 * an overlay the user can only escape by restarting Flux.
 */
export function useFillPrompt() {
  const [pending, setPending] = useState<PendingFill | null>(null);
  // The live value, for the unmount cleanup: a snippet run that is still
  // waiting when the overlay goes away has to be released, not leaked.
  const live = useRef<PendingFill | null>(null);
  live.current = pending;

  const settle = useCallback((value: string | null) => {
    setPending((current) => {
      current?.resolve(value);
      return null;
    });
  }, []);

  const promptFill = useCallback(
    (name: string, snippet: Snippet) =>
      new Promise<string | null>((resolve) => {
        setPending((current) => {
          // A question arriving while another is open means the first was
          // abandoned — a second snippet run, or a re-render that restarted
          // the loop. Cancelling it keeps the "answered exactly once" promise.
          current?.resolve(null);
          return { name, snippet, resolve };
        });
      }),
    [],
  );

  useEffect(
    () => () => {
      live.current?.resolve(null);
    },
    [],
  );

  return {
    pending,
    promptFill,
    submit: (value: string) => settle(value),
    cancel: () => settle(null),
  };
}

export interface FillPromptProps {
  pending: PendingFill | null;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}

/**
 * The field itself: one line above the results, labelled with the placeholder's
 * name.
 *
 * Deliberately plain. T11 owns the overlay's visual language and will restyle
 * this; what it must not do before then is *not exist*, because without it a
 * snippet holding `{name}` is a snippet the shipped overlay refuses to run and
 * tells the user to open Settings for — Settings that T11 has not built either.
 *
 * Enter submits and Escape cancels, and both stop propagating: the search
 * input above is still mounted and listening, and an Escape that reached it
 * would dismiss the whole overlay out from under a question the user was
 * halfway through answering.
 */
export function FillPrompt({ pending, onSubmit, onCancel }: FillPromptProps) {
  const [value, setValue] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  // A new question is a new empty field with the caret in it, even when the
  // last one was answered a moment ago.
  useEffect(() => {
    setValue("");
    inputRef.current?.focus();
  }, [pending]);

  if (!pending) return null;

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      onSubmit(value);
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    }
  };

  const title = pending.snippet.name.trim() || pending.snippet.trigger;

  return (
    <div
      className="flex items-center gap-3 border-b border-white/10 px-4 py-2"
      data-testid="fill-prompt"
    >
      <label
        className="shrink-0 font-mono text-[var(--text-secondary)]"
        style={{ fontSize: "var(--text-badge)" }}
        htmlFor="flux-fill"
      >
        {pending.name}
      </label>
      <input
        id="flux-fill"
        ref={inputRef}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={onKeyDown}
        autoComplete="off"
        spellCheck={false}
        aria-label={`${pending.name} for ${title}`}
        placeholder={`Value for {${pending.name}}`}
        className="min-w-0 flex-1 bg-transparent text-[var(--text-primary)] outline-none placeholder:text-[var(--text-tertiary)]"
      />
      <span
        className="shrink-0 text-[var(--text-tertiary)]"
        style={{ fontSize: "var(--text-badge)" }}
      >
        Enter to continue · Esc to cancel
      </span>
    </div>
  );
}

export default FillPrompt;
