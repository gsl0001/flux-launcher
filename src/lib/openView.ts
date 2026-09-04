import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";

/** Must match `OPEN_VIEW_EVENT` in `src-tauri/src/lib.rs`. */
export const OPEN_VIEW_EVENT = "flux:open-view";

/**
 * Every view Rust can ask for. Must match the `VIEW_*` constants in
 * `src-tauri/src/lib.rs`, which `view_names_match_the_frontend_union` pins from
 * the other side.
 *
 * A runtime array rather than a bare type, because the payload crosses an IPC
 * boundary: a type alone is an assertion this file has no way to check, and a
 * view renamed on one side only would arrive as a string matching no branch,
 * fall through to the launcher, and look like "the hotkey opens the wrong thing"
 * rather than like the mismatch it is.
 */
export const VIEWS = ["overlay", "settings", "clipboard"] as const;

/**
 * The view `Ctrl+Alt+V` asks for (CL-15, KB-1).
 *
 * A third view rather than a flag on `overlay`, and it costs nothing extra: the
 * toggle half of every hotkey is `resolveViewRequest` comparing the request
 * against what is drawn, so making clipboard mode a view of its own is what
 * makes a second press of `Ctrl+Alt+V` put the overlay away — where a flag
 * would have compared equal to the launcher and re-opened it. The *component*
 * still draws the launcher; only its query is seeded with `//`.
 */
export const VIEW_CLIPBOARD = "clipboard";

export type FluxView = (typeof VIEWS)[number];

/** What is drawn right now — the views, plus the two states that are neither. */
export type FluxBranch = FluxView | "onboarding" | "loading";

const isView = (value: unknown): value is FluxView =>
  VIEWS.includes(value as FluxView);

/**
 * What a view request means, given what is on screen.
 *
 * - `pending` — the overlay is down; remember this for the showing Rust is about
 *   to perform.
 * - `switch` — it is up on something else; draw the requested view instead.
 * - `hide` — it is up on the requested view already, so the request means "put
 *   it away". This is the half that makes each hotkey a toggle.
 * - `ignore` — nothing to do.
 */
export type ViewAction =
  | { kind: "pending"; view: FluxView }
  | { kind: "switch"; view: FluxView }
  | { kind: "hide" }
  | { kind: "ignore" };

/**
 * Resolves a view request against what is actually drawn.
 *
 * Split out as a pure function because all three of its rules are easy to get
 * subtly wrong and none of them need a DOM to check: the toggle semantics, the
 * handoff to the next showing, and the onboarding guard.
 *
 * `branch` is what is *drawn*, not the view state behind it. During onboarding
 * the two disagree — the wizard ignores `view` entirely — and acting on the
 * state would quietly stage a view behind the wizard, then drop the user into it
 * the moment setup finished. So no request may change the view while the wizard
 * is up. Every hotkey is honestly just a toggle there, because no other view is
 * reachable until setup ends.
 *
 * The first-load blank is not the same case and must not share that guard.
 * Nothing is drawn yet, so there is no view to surface behind, and staging is
 * safe: the bump applies the staged view, and if the config then turns out to
 * say `onboarded: false` the wizard still wins the branch and `finishOnboarding`
 * resets the view anyway. Refusing to stage here would mean a hotkey pressed
 * while the config is still loading silently opens the launcher instead of what
 * was asked for.
 */
export function resolveViewRequest(
  requested: FluxView,
  branch: FluxBranch,
  showing: boolean,
): ViewAction {
  if (branch === "onboarding") return showing ? { kind: "hide" } : { kind: "ignore" };
  if (!showing) return { kind: "pending", view: requested };
  if (branch === "loading") return { kind: "hide" };
  if (requested === branch) return { kind: "hide" };
  return { kind: "switch", view: requested };
}

/**
 * Calls `onRequest` every time Rust asks for a view.
 *
 * A subscription rather than a piece of state, on purpose: asking for the view
 * that is already on screen is a meaningful event — it means "put it away" — and
 * a state value would collapse two identical requests into one silent no-op, so
 * the second press of a hotkey would do nothing at all.
 *
 * `onRequest` is read through a ref so a caller can pass a fresh closure every
 * render without tearing the listener down and rebuilding it — which would leave
 * a window in which a request emitted by Rust lands on nothing.
 *
 * Ordering is load-bearing: Rust emits this event immediately before the
 * visibility event, so this listener must be registered no later than
 * `RefreshProvider`'s. Effects run children first and `RefreshProvider` wraps
 * `App`, so that holds as long as this hook stays inside `App` and the provider
 * stays outside it. Reordering the two would quietly lose the requested view on
 * the first showing after launch.
 */
export function useOpenView(onRequest: (view: FluxView) => void) {
  const handler = useRef(onRequest);
  useEffect(() => {
    handler.current = onRequest;
  });

  useEffect(() => {
    let live = true;
    let stop: (() => void) | undefined;

    listen<unknown>(OPEN_VIEW_EVENT, ({ payload }) => {
      if (!isView(payload)) {
        // Not a view this build knows. Ignored rather than guessed at: falling
        // back to the launcher would hide a Rust/TypeScript mismatch behind
        // behaviour that looks almost right.
        console.error("flux: ignoring an unknown requested view", payload);
        return;
      }
      handler.current(payload);
    })
      .then((unlisten) => {
        // Registration can finish after the effect was already torn down; drop
        // the listener immediately in that case rather than leaking it.
        if (live) stop = unlisten;
        else unlisten();
      })
      .catch((e) => console.error("flux: open-view listener failed", e));

    return () => {
      live = false;
      stop?.();
    };
  }, []);
}

export default useOpenView;
