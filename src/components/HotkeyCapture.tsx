import { useCallback, useEffect, useRef, useState } from "react";

import { chordFromEvent, formatHotkey } from "../lib/hotkey";
import { setHotkey, setNamedHotkey, type HotkeySlot } from "../lib/commands";

/**
 * The rebind control: a button showing the current combo that, once armed,
 * listens for the next chord and asks Rust to take it.
 *
 * Rust is the source of truth about whether a combo is available — a global
 * shortcut is a request to Windows that another app can already have won — so
 * the config is only written after `set_hotkey` succeeds. That ordering is what
 * keeps a failed rebind from leaving a hotkey in the file that nothing responds
 * to.
 *
 * While armed the whole keyboard belongs to this control, the way it does to
 * ConfirmDialog: a capture-phase listener on `window`, so Esc cancels arming
 * instead of walking out of Settings, and Alt+1-9 does not launch a pinned app
 * as a side effect of being pressed at a field that is asking for a chord.
 */

/** How long a success or failure message stays up. */
const MESSAGE_MS = 4000;

/**
 * How long an armed field waits before explaining its own silence.
 *
 * Windows hands a registered global shortcut to whoever owns it and never
 * delivers it to the focused window, so pressing a combo another app already
 * holds does not reach this listener at all — the field simply sits there
 * saying "Press a shortcut…". That is the single most likely thing to happen to
 * anyone trying to bind a popular combo, and without this line it reads as Flux
 * being broken rather than the combo being taken.
 */
const HINT_MS = 3000;

type Status = { tone: "ok" | "error"; text: string } | null;

interface HotkeyCaptureProps {
  /**
   * What this shortcut is called, for the button's accessible name and for the
   * verdict it reports — "launcher shortcut".
   */
  label: string;
  /** The line beside the button saying what this shortcut does. */
  hint: string;
  /** The combo in the config, in plugin format ("Ctrl+Space"). */
  hotkey: string;
  /**
   * Which of KB-1's rows this is. Omitted means the launcher, which keeps its
   * own `set_hotkey` path — the one registration whose loss costs the user the
   * way into the app, and the only one with a restore-on-failure guarantee.
   *
   * A slot routes through `set_named_hotkey`, which additionally refuses a
   * combination another Flux shortcut already holds and names it (ST-2).
   */
  slot?: HotkeySlot;
  /**
   * PA-37's pre-commit check: returns why this chord may not be used, or
   * `null` to let it through.
   *
   * Runs before anything is released, which is the point of it — a reserved
   * combination that reaches Rust is refused there too, but by then the field
   * has already asked for a rebind and the warning is about something that has
   * happened rather than something about to.
   */
  guard?: (hotkey: string) => string | null;
  /** Persists the accepted combo; `false` means the write did not land. */
  onCommit: (hotkey: string) => Promise<boolean>;
  /**
   * Called once Rust has finished deciding, whatever it decided.
   *
   * Named for the moment rather than the outcome, because an attempt can change
   * whether a registration is held *in either direction* and a caller showing
   * what is live has to re-read after any of them. Re-picking a combo startup
   * lost repairs it without changing the config. A rebind that fails and then
   * cannot put the old combo back leaves the shortcut holding nothing — dead,
   * reported as an error. Neither is visible through `onCommit`.
   */
  onSettled?: () => void;
}

export function HotkeyCapture({
  label,
  hint,
  hotkey,
  slot,
  guard,
  onCommit,
  onSettled,
}: HotkeyCaptureProps) {
  const [arming, setArming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>(null);
  const [taken, setTaken] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setTaken(false);
    if (!arming) return;
    const timer = setTimeout(() => setTaken(true), HINT_MS);
    return () => clearTimeout(timer);
  }, [arming]);

  // A message about a rebind that has been superseded is noise; every new
  // attempt clears the last verdict and starts its own timer.
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(null), MESSAGE_MS);
    return () => clearTimeout(timer);
  }, [status]);

  const apply = useCallback(
    async (next: string) => {
      setArming(false);

      // PA-37, and before the old combo is released: a reserved chord is
      // refused here, so the working shortcut the user already has stays in
      // force and the field says which chord it will not take.
      const refused = guard?.(next);
      if (refused) {
        setStatus({ tone: "error", text: `${formatHotkey(next)} — ${refused}` });
        return;
      }

      // Picking the combo already in the config still goes to Rust. Rust treats
      // "already registered" as a no-op that costs microseconds, but it checks
      // the plugin rather than the config — so when startup lost the combo to
      // another app, re-picking it retries the registration. Short-circuiting
      // here would make that retry unreachable and answer a broken hotkey with
      // a green "already the shortcut".
      const unchanged = next === hotkey;

      setBusy(true);
      try {
        await (slot ? setNamedHotkey(slot, next) : setHotkey(next));
      } catch (e) {
        // The old shortcut is still registered (Rust puts it back), so the
        // display is already correct — there is nothing to revert but the
        // arming state, and the reason is worth showing verbatim.
        setStatus({
          tone: "error",
          text: `${formatHotkey(next)} is not available — ${
            typeof e === "string" ? e : String(e)
          }`,
        });
        return;
      } finally {
        setBusy(false);
        // In the `finally` and not after the `try`, so the refusals reach it
        // too: `set_hotkey` can change what is held on its way to reporting
        // failure, and a shortcut that just went dead is the one thing a
        // readout must not miss. On a malformed combo it is a wasted read.
        onSettled?.();
      }

      // The registration held and the config already says so; there is nothing
      // to write.
      if (unchanged) {
        setStatus({ tone: "ok", text: `${formatHotkey(next)} is the ${label}.` });
        return;
      }

      // Rust has the new combo; if the file write fails the two disagree until
      // the next launch, which is the lesser of the two evils — the alternative
      // is rebinding back and possibly losing the combo to another app in the
      // gap.
      const saved = await onCommit(next);
      setStatus(
        saved
          ? { tone: "ok", text: `The ${label} is now ${formatHotkey(next)}.` }
          : {
              tone: "error",
              text: `${formatHotkey(next)} is active as the ${label} but could not be saved; it will revert on restart.`,
            },
      );
    },
    [label, hotkey, slot, guard, onCommit, onSettled],
  );

  useEffect(() => {
    if (!arming) return;

    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      e.stopPropagation();
      e.preventDefault();
      if (e.repeat) return;

      if (e.key === "Escape") {
        setArming(false);
        buttonRef.current?.focus();
        return;
      }

      const chord = chordFromEvent(e);
      if (chord.kind === "pending") return;
      if (chord.kind === "rejected") {
        setStatus({ tone: "error", text: chord.reason });
        return;
      }
      void apply(chord.hotkey);
      buttonRef.current?.focus();
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [arming, apply]);

  // An armed field owns the keyboard, so leaving it armed while the user is
  // clicking something else in Settings means their next keystroke is read as a
  // chord. A click anywhere outside the control stands down. Capture phase, so
  // it lands before whatever was clicked reacts.
  useEffect(() => {
    if (!arming) return;

    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current?.contains(e.target as Node)) return;
      setArming(false);
    };

    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [arming]);

  return (
    <div ref={rootRef}>
      <div className="flex items-center gap-3">
        <button
          type="button"
          ref={buttonRef}
          disabled={busy}
          aria-label={
            arming
              ? `Press the new ${label}, or Escape to cancel`
              : `Change the ${label}, currently ${formatHotkey(hotkey)}`
          }
          onClick={() => {
            setStatus(null);
            setArming((on) => !on);
          }}
          className={`flex h-10 min-w-[13rem] items-center justify-center rounded-xl border px-4 font-mono text-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
            arming
              ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
              : "border-white/10 bg-black/25 text-[var(--text-primary)] hover:border-white/25 hover:bg-black/40"
          } ${busy ? "cursor-wait opacity-60" : ""}`}
        >
          {arming ? "Press a shortcut…" : formatHotkey(hotkey)}
        </button>

        <span className="text-xs text-[var(--text-secondary)]">
          {arming ? "Esc to cancel" : hint}
        </span>
      </div>

      {arming && taken && (
        <p className="mt-2 text-xs text-[var(--text-tertiary)]">
          Nothing registering? Another app already owns that combination —
          Windows keeps it for them. Try one with a different key.
        </p>
      )}

      {status && (
        // `alert` rather than `status`: this is the only report a failed rebind
        // gets, and it has to interrupt whatever a screen reader was saying.
        <p
          role="alert"
          className={`mt-2 rounded-lg border px-3 py-1.5 text-xs ${
            status.tone === "ok"
              ? "border-emerald-400/30 bg-emerald-500/10 text-emerald-200"
              : "border-red-400/30 bg-red-500/10 text-red-200"
          }`}
        >
          {status.text}
        </p>
      )}
    </div>
  );
}

export default HotkeyCapture;
