import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AnimatePresence, motion } from "framer-motion";
import { listen } from "@tauri-apps/api/event";

import { useMotion } from "./MotionProvider";
import { useRefresh } from "./RefreshProvider";
import { NOTICE_EVENTS, snippetsTakeNotice } from "./commands";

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
 * nothing; and the wizard's autostart request, which lands as a refusal the
 * wizard already holds itself open to explain.
 *
 * **Post-`hide()` failures are no longer among them (FR-4).** They used to be
 * logged and nothing else, on the grounds that there was no surface left to
 * report on — which is not acceptable for a paste the user explicitly asked
 * for. Rust now raises a tray tooltip at the moment of the failure and *queues*
 * the same sentence, aged, for the next showing; it arrives here through
 * `flux://notice` and lands in this strip like any other failure. See
 * `useNotices` below, and `inject.rs` on the other side.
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
 * The one subscription behind every notice Rust raises (FR-4, AU-6).
 *
 * Two channels, one strip. `flux://notice` carries the audio layer's transient
 * failures and the paste queue's aged ones; `clipboard://notice` carries the
 * clipboard store's. They are separate on the Rust side because they are raised
 * by separate subsystems that must not have to know about each other, and one
 * here because a user reads one strip.
 *
 * Registered inside the provider rather than in `App` so that a payload landing
 * before `App`'s tree is assembled still finds somewhere to go.
 *
 * Guarded to one subscription per *process*, not per provider: `listen`
 * registers with Rust, so two providers — a second one mounted by a test, a
 * widget window sharing the bundle — would each get every notice and the strip
 * would flash twice for one event. A module flag rather than a ref for exactly
 * that reason, and a `Symbol` rather than a boolean so the cleanup can tell
 * "I own this" from "somebody else took it after I left".
 *
 * `listen` resolves with its unlisten function *after* the round trip, so the
 * cleanup has to handle the promise settling after the effect has already been
 * torn down — hence the `live` flag rather than an early return on the awaited
 * value.
 *
 * A non-string payload is dropped rather than rendered: `String(payload)` on an
 * object puts `[object Object]` in front of the user, which is worse than the
 * silence it replaces.
 */
let noticeListenerOwner: symbol | null = null;

function useNotices(notify: (message: string) => void) {
  const latest = useRef(notify);
  latest.current = notify;

  useEffect(() => {
    if (noticeListenerOwner !== null) return;
    const owner = Symbol("flux notice listener");
    noticeListenerOwner = owner;

    let live = true;
    const stops: (() => void)[] = [];

    for (const channel of NOTICE_EVENTS) {
      listen<unknown>(channel, ({ payload }) => {
        if (typeof payload !== "string" || !payload) return;
        latest.current(payload);
      }).then(
        (unlisten) => (live ? stops.push(unlisten) : unlisten()),
        // Not routed to the strip: the strip is what this subscription feeds,
        // so a failure to subscribe has no way to report itself through it.
        (e) => console.error(`flux: could not subscribe to ${channel}`, e),
      );
    }

    return () => {
      live = false;
      if (noticeListenerOwner === owner) noticeListenerOwner = null;
      for (const stop of stops) stop();
    };
  }, []);
}

export function NotifyProvider({ children }: { children: ReactNode }) {
  const [note, setNote] = useState<Note | null>(null);
  const refreshKey = useRefresh();

  /**
   * The last note this tree actually painted, which is how the clear below
   * tells a note that predates this showing from one that arrived *with* it.
   *
   * `show_overlay` emits the visibility event and flushes the notice queue
   * back to back (FR-4), so a queued failure and the showing it belongs to land
   * in one React batch: one render carrying both the new `refreshKey` and the
   * new note. A clear that only looked at `refreshKey` wiped the very message
   * the showing was flushed to deliver, every time. A note this ref has never
   * seen is by definition new in this commit, so it survives.
   */
  const painted = useRef<number | null>(null);

  // A failure belongs to the showing it happened in. Coming back to the overlay
  // to find it still complaining about a launch from two hotkey presses ago
  // would read as a current problem rather than a past one.
  useEffect(() => {
    // Read now, not inside the updater: React runs an updater during the next
    // render, by which time the effect below has already recorded this commit.
    const before = painted.current;
    setNote((current) => (current && current.id === before ? null : current));
  }, [refreshKey]);

  // Declared after the clear and with no dependency list, so it records what
  // the commit the clear just examined was showing — never what the clear left
  // behind, which is a later commit of its own.
  useEffect(() => {
    painted.current = note?.id ?? null;
  });

  // Stable identities, so `useNotify()` is safe in an effect's dependency list:
  // the context object is rebuilt whenever a message arrives, and a `notify`
  // that changed with it would re-run every effect that had taken a dependency
  // on it.
  const notify = useCallback((message: string) => setNote({ id: nextId++, message }), []);
  const dismiss = useCallback(() => setNote(null), []);
  useNotices(notify);

  /**
   * The snippet store's own queue, drained on every showing (§3.4, SN-3, SN-7,
   * SN-12).
   *
   * A queue rather than an event because these are raised while nobody is
   * looking — a corrupt store read at startup, a placeholder that would not
   * resolve during an expansion the overlay had already hidden for, a trigger
   * collapsed by a rename. `snippets_take_notice` is destructive, so this is
   * the one consumer: two would race, and one of them would swallow the message
   * the other was about to show.
   *
   * The strip is the same strip. FR-4 established that a failure the user
   * cannot see is a failure that did not happen, and there is no argument for a
   * second place to look for one.
   */
  useEffect(() => {
    let live = true;
    snippetsTakeNotice().then(
      (message) => {
        if (live && message) setNote({ id: nextId++, message });
      },
      // A queue that will not drain is not worth a strip of its own — that
      // would be a message about the message channel.
      (e) => console.error("flux: could not read the snippet notice queue", e),
    );
    return () => {
      live = false;
    };
    // Deliberately not `notify`: the effect above clears the strip on every
    // showing, and both run on the same key, so a message set here has to
    // survive that clear by being written after it. React runs effects in
    // declaration order, and this one is declared later.
  }, [refreshKey]);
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
          data-lpart="notice"
          data-kind="failure"
          role="alert"
          initial={dropdown.initial}
          animate={dropdown.animate}
          exit={dropdown.exit}
          transition={dropdown.transition}
          className="flux-notice-failure pointer-events-auto flex items-start gap-3 px-4 py-2"
        >
          <p className="min-w-0 flex-1 text-xs text-[var(--text-primary)]">{note.message}</p>
          <button
            type="button"
            aria-label="Dismiss this message"
            onClick={dismiss}
            className="flux-btn shrink-0 rounded-md px-2 py-0.5 text-xs text-[var(--danger-text)] transition hover:bg-white/10 hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
          >
            Dismiss
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export default NotifyProvider;
