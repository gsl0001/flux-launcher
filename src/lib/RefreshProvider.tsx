import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

/**
 * Refetch-on-show contract.
 *
 * The overlay window is never destroyed — Ctrl+Space only hides and shows it —
 * so a component that fetched on mount would keep showing whatever it read the
 * first time the user opened Flux. `useRefresh()` returns a counter that is
 * bumped every time the window regains focus (which is what showing it does:
 * Rust calls `show()` then `set_focus()`).
 *
 * Consumers (Tasks 10-12) put it in a dependency array:
 *
 *   const refreshKey = useRefresh();
 *   useEffect(() => { getStats().then(setStats); }, [refreshKey]);
 *
 * It starts at 0, so that effect still runs once on mount without a show
 * event. It is a plain number and never resets, so `!==` on the previous value
 * is a safe "this is a new opening" test.
 */
const RefreshContext = createContext(0);

export function useRefresh(): number {
  return useContext(RefreshContext);
}

export function RefreshProvider({ children }: { children: ReactNode }) {
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    // `onFocusChanged` resolves to an unlisten fn; the window may already be
    // gone by then during teardown, hence the flag rather than a bare await.
    let live = true;
    let unlisten: (() => void) | undefined;

    getCurrentWindow()
      .onFocusChanged(({ payload: focused }) => {
        if (focused) setRefreshKey((k) => k + 1);
      })
      .then((fn) => {
        if (live) unlisten = fn;
        else fn();
      })
      .catch((e) => console.error("flux: focus listener failed", e));

    return () => {
      live = false;
      unlisten?.();
    };
  }, []);

  return (
    <RefreshContext.Provider value={refreshKey}>
      {children}
    </RefreshContext.Provider>
  );
}
