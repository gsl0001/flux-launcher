import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { AnimatePresence, motion } from "framer-motion";
import { listen } from "@tauri-apps/api/event";

import { NOTICE_EVENTS } from "./commands";
import { useMotion } from "./MotionProvider";
import { useRefresh } from "./RefreshProvider";

/**
 * The app's one channel for "that did not work".
 *
 * Flux's entire vocabulary for "it worked" is the overlay disappearing, so an
 * action that fails and correctly stays open says nothing at all — which is
 * indistinguishable from a click that never registered. Every `console.error`
 * behind a user-initiated action needs a counterpart the user can actually see,
 * and this is it.
 *
 * Deliberately the same strip as `SaveError` in App rather than a second visual
 * language: the app already had a way of saying "this failed and the window is
 * staying put", and two of those would be one too many. The two stack in the
 * same column at the top of the overlay, so a save failure and a failed action
 * are read the same way and in the order they happened.
 *
 * One message at a time, latest wins. A queue would mean a user dismissing a
 * backlog of things that all failed for the same reason (the backend is gone),
 * and every message here is about the action the user just took — the newest is
 * the one they are asking about.
 *
 * Every user-initiated failure in the app reports here: the pin grid, the
 * recent list, search, the tools grid, quick actions, the workspace bar, the
 * active-apps strip and the autostart switch in Settings.
 *
 * Deliberately *not* routed here, and each still a bare `console.error` with a
 * comment saying why: background polls (stats, audio, app index, active apps),
 * which already have a UI counterpart and would otherwise complain once every
 * two seconds; the frecency write in `SearchBar`, whose failure costs the user
 * nothing; the two post-`hide()` clipboard calls, which have no surface left to
 * report on by the time they fail; and the wizard's autostart request, which
 * lands as a refusal the wizard already holds itself open to explain.
 */

interface Note {
  /** Bumped per call so an identical repeat still re-announces and re-animates. */
  id: number;
  message: string;
}

interface NotifyValue {
  note: Note | null;
  notify: (message: string) => void;
  dismiss: () => void;
}

/**
 * A working no-op default, in the spirit of MotionProvider's: a component
 * rendered outside the provider — a test, a view mounted before App's tree is
 * assembled — must not crash for want of somewhere to report a failure.
 */
const NotifyContext = createContext<NotifyValue>({
  note: null,
  notify: () => {},
  dismiss: () => {},
});

let nextId = 0;

/**
 * Set by whichever provider instance owns the Tauri subscription.
 *
 * A module flag rather than a ref, because the thing being guarded is a
 * *process-wide* resource: `listen` registers with Rust, so two providers —
 * a second one mounted by a test, a widget window sharing the bundle — would
 * each get every notice and the strip would flash twice for one event.
 *
 * It is also how this listener stays out of T6's way. T6 owns the aged queued
 * strip and its own single subscription to the same two events; when that
 * lands, this flag is what lets the two coexist during the merge rather than
 * both subscribing, and the loser is whichever mounts second.
 */
let noticeListenerOwner: symbol | null = null;

export function NotifyProvider({ children }: { children: ReactNode }) {
  const [note, setNote] = useState<Note | null>(null);
  const refreshKey = useRefresh();

  // A failure belongs to the showing it happened in. Coming back to the overlay
  // to find it still complaining about a launch from two hotkey presses ago
  // would read as a current problem rather than a past one.
  useEffect(() => setNote(null), [refreshKey]);

  // Stable identities, so `useNotify()` is safe in an effect's dependency list:
  // the context object is rebuilt whenever a message arrives, and a `notify`
  // that changed with it would re-run every effect that had taken a dependency
  // on it.
  const notify = useCallback((message: string) => setNote({ id: nextId++, message }), []);
  const dismiss = useCallback(() => setNote(null), []);

  /**
   * AU-5 and FR-4: what Rust says it did, said out loud.
   *
   * The audio-cycle hotkey deliberately does not summon the overlay, so without
   * this the tray tooltip was the only visible half of a device switch — and a
   * tooltip nobody hovers is not a notification. The same channel carries the
   * clipboard's post-hide notices.
   *
   * Subscribed once per process (see `noticeListenerOwner`) and unsubscribed on
   * unmount. `listen` resolves with the unlisten function *after* the round
   * trip, so the cleanup has to handle "the promise settled after we left" —
   * hence the flag rather than an early return on the awaited value.
   */
  useEffect(() => {
    if (noticeListenerOwner !== null) return;
    const owner = Symbol("flux notice listener");
    noticeListenerOwner = owner;

    let live = true;
    const unlisten: Array<() => void> = [];
    for (const name of NOTICE_EVENTS) {
      listen<string>(name, (event) => {
        if (typeof event.payload === "string" && event.payload) notify(event.payload);
      }).then(
        (off) => (live ? unlisten.push(off) : off()),
        // Not routed to the strip: the strip is what this subscription feeds,
        // so a failure to subscribe has no way to report itself through it.
        (e) => console.error(`flux: could not subscribe to ${name}`, e),
      );
    }

    return () => {
      live = false;
      if (noticeListenerOwner === owner) noticeListenerOwner = null;
      for (const off of unlisten) off();
    };
  }, [notify]);

  const value = useMemo<NotifyValue>(() => ({ note, notify, dismiss }), [note, notify, dismiss]);

  return <NotifyContext.Provider value={value}>{children}</NotifyContext.Provider>;
}

/** `notify(message)` — the whole API a failing call site needs. */
export function useNotify(): (message: string) => void {
  return useContext(NotifyContext).notify;
}

/**
 * The strip itself, separate from the provider so App can place it in the same
 * top-of-screen column as `SaveError` instead of the two landing on each other.
 */
export function NotifyStrip() {
  const { note, dismiss } = useContext(NotifyContext);
  const { dropdown } = useMotion();

  return (
    <AnimatePresence>
      {note && (
        <motion.div
          key={note.id}
          data-flux-surface=""
          role="alert"
          initial={dropdown.initial}
          animate={dropdown.animate}
          exit={dropdown.exit}
          transition={dropdown.transition}
          className="pointer-events-auto flex items-start gap-3 border-b border-red-400/30 bg-red-950/80 px-4 py-2 backdrop-blur-xl"
        >
          <p className="min-w-0 flex-1 text-xs text-red-200">{note.message}</p>
          <button
            type="button"
            aria-label="Dismiss this message"
            onClick={dismiss}
            className="shrink-0 rounded-md px-2 py-0.5 text-xs text-red-200 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
          >
            Dismiss
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export default NotifyProvider;
