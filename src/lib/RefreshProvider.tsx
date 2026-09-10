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
import { getCurrentWindow } from "@tauri-apps/api/window";

import * as perf from "./perf";
import { warmSources } from "./buildResults";
import { HIDE_SETTLED_EVENT, VISIBILITY_EVENT } from "./hide";
import { defaultSources, type SourceDeps } from "./sources";

/**
 * What Rust puts on `flux:visibility`.
 *
 * It was a bare `true` and is now a struct carrying the microsecond the invoke
 * began (PA-28). Both shapes are accepted for as long as anything can still
 * send the old one — a widget window from a build mid-upgrade, or a hand-rolled
 * emit in a test.
 */
type VisibilityPayload = boolean | { visible: boolean; at_us?: number };

/**
 * Where the rest of the app learns whether the overlay is on screen.
 *
 * The window is never destroyed — Ctrl+Space only hides and shows it — so a
 * component that fetched on mount would keep showing whatever it read the first
 * time Flux was opened, and a component that polled would keep polling into a
 * window nobody can see. Two values cover both needs:
 *
 *   const refreshKey = useRefresh();   // bumped once per showing
 *   useEffect(() => { getRecentFiles().then(setFiles); }, [refreshKey]);
 *
 *   const visible = useVisibility();   // true exactly while it is up
 *
 * `refreshKey` starts at 0, so a `[refreshKey]` effect still runs once on
 * mount. It never resets, so `!==` on a previous value is a safe "this is a new
 * opening" test.
 *
 * Both are driven by the `flux:visibility` signal rather than by window focus.
 * Focus was the original source and could not carry this: measured on this
 * window, `onFocusChanged` fires for some showings and not others, `isFocused()`
 * reads false even while Flux is the foreground window (the WebView2 child
 * window holds the keyboard), and `document.visibilityState`,
 * `document.hasFocus()` and even `requestAnimationFrame` all carry on unchanged
 * after `hide()`. So Rust announces the transitions it performs (see `lib.rs`)
 * and `lib/hide.ts` announces the ones the frontend performs.
 */
/** The part that is state, and so re-renders consumers when it changes. */
interface Showing {
  refreshKey: number;
  visible: boolean;
}

interface Refresh extends Showing {
  isShowing: () => boolean;
  recheck: () => void;
}

const RefreshContext = createContext<Refresh>({
  refreshKey: 0,
  visible: false,
  isShowing: () => false,
  recheck: () => {},
});

/** A counter bumped every time the overlay is shown. */
export function useRefresh(): number {
  return useContext(RefreshContext).refreshKey;
}

/** True while the overlay is on screen. */
export function useVisibility(): boolean {
  return useContext(RefreshContext).visible;
}

/**
 * The same answer as `useVisibility`, read when you ask rather than as of the
 * last render.
 *
 * `visible` is state, so anything holding it is one render behind the signal —
 * fine for deciding what to *draw*, wrong for deciding what to *do*. An event
 * handler firing in the gap between the signal and the re-render (a hotkey
 * landing just after a dismissal) would act on the previous answer and get the
 * decision backwards, hiding a window already on its way down. This reads the
 * ref the signal writes, so it is never behind.
 *
 * A getter rather than a value, precisely so it cannot be captured stale: call
 * it at the moment the answer matters.
 */
export function useIsShowing(): () => boolean {
  return useContext(RefreshContext).isShowing;
}

/**
 * Ask the window what it actually is, and correct the app if it disagrees.
 *
 * The frontend is the only thing that can hide, so a `flux:visibility` emit that
 * never arrives leaves `showing` false while the window is genuinely up — and
 * then neither side can get out: Rust reads the window as visible and refuses to
 * show it, the frontend reads it as hidden and only stages a pending view, so
 * the hotkey does nothing at all. Re-running the mount-time probe on the two
 * request outcomes that mean "nothing visibly happened" heals that on the next
 * keypress, at the cost of one `isVisible()` call per press.
 */
export function useRecheckVisibility(): () => void {
  return useContext(RefreshContext).recheck;
}

/**
 * The deps `defaultSources` is built with for SI-87's warm, and nothing else.
 *
 * The registry is asked rather than a hand-picked array, so a source that grows
 * a `warm` is warmed by being registered and by nothing further. Warming is
 * about the round trips a source takes before the first keystroke, never about
 * the rows it would build, so the data the view holds is not needed here and
 * the empty lists below are the honest arguments: `warmSources` skips every
 * source that declares no `warm`, and the ones that do read the machine, not
 * these.
 */
const WARM_DEPS: SourceDeps = {
  apps: [],
  recents: [],
  tools: [],
  launchApp: () => {},
  openPath: () => {},
};

export function RefreshProvider({ children }: { children: ReactNode }) {
  // The window is created hidden (`visible: false` in tauri.conf), so this is
  // the honest starting point even though the webview mounts at app start.
  const [state, setState] = useState<Showing>({ refreshKey: 0, visible: false });
  // Read by the subscriptions below, which are registered once and so must not
  // close over a stale `state`, and handed out by `useIsShowing` as the
  // synchronous answer to "is the overlay up".
  const showing = useRef(false);
  const isShowing = useCallback(() => showing.current, []);
  // Set by the effect below, which owns the `live` flag the probe needs. A no-op
  // before mount and after unmount rather than a probe nothing would apply.
  const probe = useRef<() => void>(() => {});
  const recheck = useCallback(() => probe.current(), []);

  // How many locally announced hides there have ever been, and how many of those
  // have yet to land. Both exist for the probe below; see `ask`.
  const hideSeq = useRef(0);
  const hidesInFlight = useRef(0);

  useEffect(() => {
    let live = true;

    const apply = (next: boolean) => {
      if (!live || showing.current === next) return;
      showing.current = next;
      // PA-27's timer is disarmed by the hide rather than left to the staleness
      // floor: a keystroke typed just before a dismissal never paints, and an
      // armed one would be closed by the next showing's first paint and land in
      // the ring as a keystroke that took as long as the user was away.
      if (!next) perf.hidden();
      // SI-87 and SI-19: the sources that need a round trip take it now,
      // while the overlay is drawing, rather than under the first keystroke.
      if (next) void warmSources(defaultSources(WARM_DEPS));
      // Every showing is a fresh invocation of Flux, so it bumps the key; a
      // hide changes visibility alone and refetches nothing.
      setState((prev) => ({
        refreshKey: next ? prev.refreshKey + 1 : prev.refreshKey,
        visible: next,
      }));
    };

    // Rust's half. Listened on *this window's* channel rather than globally:
    // Rust addresses the main window with `emit_to`, and a global listener
    // would hand the widget windows its showings too. Rust only ever sends
    // `true`; every hide is announced by `lib/hide.ts`.
    let unlisten: (() => void) | undefined;
    getCurrentWindow()
      .listen<VisibilityPayload>(VISIBILITY_EVENT, ({ payload }) => {
        const visible = typeof payload === "boolean" ? payload : payload.visible;
        if (visible && typeof payload !== "boolean") perf.invoked(payload.at_us);
        apply(visible);
      })
      .then((fn) => {
        if (live) unlisten = fn;
        else fn();
      })
      .catch((e) => console.error("flux: visibility listener failed", e));

    // The frontend's half: Esc, click-away, and hiding to launch something.
    const onLocal = (e: Event) => {
      const next = (e as CustomEvent<boolean>).detail;
      if (!next) {
        hideSeq.current += 1;
        hidesInFlight.current += 1;
      }
      apply(next);
    };
    window.addEventListener(VISIBILITY_EVENT, onLocal);

    const onSettled = () => {
      hidesInFlight.current = Math.max(0, hidesInFlight.current - 1);
    };
    window.addEventListener(HIDE_SETTLED_EVENT, onSettled);

    // A showing that beat the listener into place would otherwise leave the app
    // convinced it is hidden until the next one, so the window is asked once.
    // Only a `true` is applied: this corrects "the app thinks it is hidden while
    // the window is up", which is the direction a lost signal can strand.
    //
    // It must not race a hide, though, and it is called from exactly where one
    // is most likely. `hide()` announces false *before* its IPC, so a view
    // request landing in that gap reads the app as hidden, resolves to `pending`
    // and asks for this probe — and the window, not yet hidden, honestly answers
    // yes. Applying that would resurrect a window on its way down: `refreshKey`
    // bumps, so the entrance replays and everything refetches, and `showing` is
    // left true for a window nobody can see, which swallows the next keypress.
    //
    // So an announced hide opens a generation and its landing closes it. A
    // probe whose generation is still open was asked during a hide; one whose
    // number has moved on was overtaken by a hide while in flight. Either way
    // the `true` describes a window that is already gone, and is dropped. What
    // survives is a probe with no hide anywhere near it — a genuine divergence,
    // which is the only thing this was ever meant to heal.
    const ask = () => {
      const seq = hideSeq.current;
      getCurrentWindow()
        .isVisible()
        .then(
          (now) => {
            if (!now) return;
            if (hidesInFlight.current > 0 || hideSeq.current !== seq) return;
            apply(true);
          },
          (e) => console.error("flux: visibility probe failed", e),
        );
    };
    probe.current = ask;
    ask();

    // PA-28's one-time clock handshake. Fire and forget: a failure leaves the
    // cold-invoke number unmeasured, which is a gap in Diagnostics rather than
    // anything the user can feel.
    void perf.handshake();

    return () => {
      live = false;
      probe.current = () => {};
      window.removeEventListener(VISIBILITY_EVENT, onLocal);
      window.removeEventListener(HIDE_SETTLED_EVENT, onSettled);
      unlisten?.();
    };
  }, []);

  const value = useMemo(
    () => ({ refreshKey: state.refreshKey, visible: state.visible, isShowing, recheck }),
    [state.refreshKey, state.visible, isShowing, recheck],
  );

  return <RefreshContext.Provider value={value}>{children}</RefreshContext.Provider>;
}
