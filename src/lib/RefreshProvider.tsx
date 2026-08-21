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
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { VISIBILITY_EVENT } from "./hide";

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
}

const RefreshContext = createContext<Refresh>({
  refreshKey: 0,
  visible: false,
  isShowing: () => false,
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

export function RefreshProvider({ children }: { children: ReactNode }) {
  // The window is created hidden (`visible: false` in tauri.conf), so this is
  // the honest starting point even though the webview mounts at app start.
  const [state, setState] = useState<Showing>({ refreshKey: 0, visible: false });
  // Read by the subscriptions below, which are registered once and so must not
  // close over a stale `state`, and handed out by `useIsShowing` as the
  // synchronous answer to "is the overlay up".
  const showing = useRef(false);
  const isShowing = useCallback(() => showing.current, []);

  useEffect(() => {
    let live = true;

    const apply = (next: boolean) => {
      if (!live || showing.current === next) return;
      showing.current = next;
      // Every showing is a fresh invocation of Flux, so it bumps the key; a
      // hide changes visibility alone and refetches nothing.
      setState((prev) => ({
        refreshKey: next ? prev.refreshKey + 1 : prev.refreshKey,
        visible: next,
      }));
    };

    // Rust's half. Only ever `true`: the hotkeys and both tray items all reach
    // the window through `request_view`, which shows and never hides.
    let unlisten: (() => void) | undefined;
    listen<boolean>(VISIBILITY_EVENT, ({ payload }) => apply(payload))
      .then((fn) => {
        if (live) unlisten = fn;
        else fn();
      })
      .catch((e) => console.error("flux: visibility listener failed", e));

    // The frontend's half: Esc, click-away, and hiding to launch something.
    const onLocal = (e: Event) => apply((e as CustomEvent<boolean>).detail);
    window.addEventListener(VISIBILITY_EVENT, onLocal);

    // A showing that beat the listener into place would otherwise leave the app
    // convinced it is hidden until the next one, so the window is asked once.
    getCurrentWindow()
      .isVisible()
      .then(
        (now) => now && apply(true),
        (e) => console.error("flux: visibility probe failed", e),
      );

    return () => {
      live = false;
      window.removeEventListener(VISIBILITY_EVENT, onLocal);
      unlisten?.();
    };
  }, []);

  const value = useMemo(
    () => ({ refreshKey: state.refreshKey, visible: state.visible, isShowing }),
    [state.refreshKey, state.visible, isShowing],
  );

  return <RefreshContext.Provider value={value}>{children}</RefreshContext.Provider>;
}
