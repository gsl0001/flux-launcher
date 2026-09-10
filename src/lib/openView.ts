import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";

import { setCurrentView } from "./commands";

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
 * What a showing is *for*, when Rust knows.
 *
 * SN-10 step 2: a trigger whose body needs a `{name}` opens the overlay instead
 * of expanding, and the overlay has to be told which snippet asked. Without it
 * the user types `;sig`, an empty launcher appears, and finding the snippet
 * again means typing its name — which is exactly what the trigger was for.
 */
export interface ViewStage {
  snippet?: string;
}

/**
 * The `flux:open-view` payload, parsed.
 *
 * Two shapes are accepted, deliberately. Rust sends `{ view, stage? }`, and the
 * bare view string is what it sent before staging existed; taking either means
 * the two sides of the bridge can be updated in whichever order, and a
 * mismatched pair still opens the right view rather than falling through to
 * "unknown view" and opening nothing.
 */
export const parseViewRequest = (
  payload: unknown,
): { view: FluxView; stage?: ViewStage } | null => {
  if (isView(payload)) return { view: payload };
  if (typeof payload !== "object" || payload === null) return null;
  const { view, stage } = payload as { view?: unknown; stage?: unknown };
  if (!isView(view)) return null;
  // A stage that is not an object, or whose `snippet` is not a non-empty
  // string, is dropped rather than passed on: the showing itself is still
  // valid, and an overlay handed a malformed stage would go looking for a
  // snippet that cannot exist.
  const snippet =
    typeof stage === "object" && stage !== null
      ? (stage as { snippet?: unknown }).snippet
      : undefined;
  return typeof snippet === "string" && snippet ? { view, stage: { snippet } } : { view };
};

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
/**
 * The snippet the *next* showing is for, held between the request and the
 * overlay that consumes it.
 *
 * A module cell rather than a prop threaded App → Overlay → CommandSheet →
 * SearchBar, and the reason is timing rather than tidiness: Rust emits the
 * request immediately *before* it shows the window, so at the moment the stage
 * arrives the search bar is not mounted and has no state to receive it. App is
 * mounted and already holds the matching `pendingView` ref for exactly this
 * reason; this is that ref's other half, kept next to the parser that produces
 * it so the two cannot drift.
 *
 * Taken rather than read, like `snippets_take_notice`: a stage is consumed by
 * one showing, and a stale one would re-open a question the user has already
 * answered.
 */
let staged: string | null = null;

export const stageSnippet = (id: string | null) => {
  staged = id;
};

export const takeStagedSnippet = (): string | null => {
  const id = staged;
  staged = null;
  return id;
};

/**
 * SI-17 / ST-9: the snippet Settings should open *on*.
 *
 * A second cell rather than a second use of `staged`, and they must not be one:
 * `staged` means "expand this into the prior window", and a value left in it by
 * a row that meant "edit this" would be taken by the next showing's search bar
 * and typed into whatever the user was looking at. Two names, two consumers,
 * no overlap.
 *
 * Settings is a view of the launcher's own window rather than something Rust
 * shows, so this is the frontend half of `request_view_staged` and not a call
 * to it: the row stages the id, the opener swaps the view, and the page reads
 * the cell as it mounts.
 */
let settingsSnippet: string | null = null;

/**
 * How the snippet row reaches the view switch.
 *
 * A registered opener for `setCopySink`'s reason: `snippetSource` is built in
 * `defaultSources`, two layers below the component that owns `setView`, and
 * threading a callback through the registry to reach one row's alternate would
 * put the view state in the signature of every source. Installed by the search
 * bar and taken down on unmount, so a stale closure cannot outlive the overlay.
 */
let settingsOpener: (() => void) | null = null;

/** Returns the previous opener, so a caller can put it back on unmount. */
export function setSettingsOpener(next: (() => void) | null): (() => void) | null {
  const held = settingsOpener;
  settingsOpener = next;
  return held;
}

/**
 * SI-17's `Shift+Enter`: open Settings on this snippet.
 *
 * The id is staged *before* the view is asked for, because Settings decides
 * which page to open on while it mounts — a stage written afterwards would
 * arrive one render too late and land the user on General.
 */
export function editSnippetInSettings(id: string): void {
  if (!settingsOpener) {
    throw new Error("Settings cannot be opened from here.");
  }
  settingsSnippet = id;
  settingsOpener();
}

/** Read without consuming: Settings asks this to choose its opening page, and
 *  the page itself is what takes the value. */
export const peekSettingsSnippet = (): string | null => settingsSnippet;

/** Taken rather than read, like `takeStagedSnippet`: one visit to Settings
 *  answers the question, and a stale id would re-select a row the user has
 *  since navigated away from. */
export const takeSettingsSnippet = (): string | null => {
  const id = settingsSnippet;
  settingsSnippet = null;
  return id;
};

/**
 * PA-49: tell Rust which view is on screen, on every in-app navigation.
 *
 * Rust keeps a record of the last view *it* asked for, so it can put the window
 * back on the right page after a webview crash. That record is only as good as
 * the hotkey and tray requests it saw — a user who pressed Ctrl+Space and then
 * clicked through to Settings would come back to the launcher, on the page they
 * were not looking at. This closes the gap, which is why App routes every
 * `setView` through one wrapper rather than calling the state setter directly.
 *
 * Failures are logged and swallowed. The navigation has already happened by the
 * time this is called, and a crash-recovery hint that could not be delivered is
 * not worth a strip in front of a user who is simply changing pages.
 */
export const rememberView = (view: FluxView): void => {
  void setCurrentView(view).catch((e) =>
    console.error("flux: could not record the current view", e),
  );
};

/**
 * Whether the showing this request produces will consume a stage.
 *
 * Only `pending` and `switch` put an overlay in front of the user. `hide` puts
 * it away and `ignore` does nothing at all, so a stage written on one of those
 * is never taken — it sits in the module cell until the next showing, which is
 * some unrelated Ctrl+Space, and that showing opens on a fill prompt for a
 * snippet the user asked about minutes ago.
 */
export const stageIsConsumed = (action: ViewAction): boolean =>
  action.kind === "pending" || action.kind === "switch";

export function useOpenView(onRequest: (view: FluxView, stage?: ViewStage) => void) {
  const handler = useRef(onRequest);
  useEffect(() => {
    handler.current = onRequest;
  });

  useEffect(() => {
    let live = true;
    let stop: (() => void) | undefined;

    listen<unknown>(OPEN_VIEW_EVENT, ({ payload }) => {
      const request = parseViewRequest(payload);
      if (!request) {
        // Not a view this build knows. Ignored rather than guessed at: falling
        // back to the launcher would hide a Rust/TypeScript mismatch behind
        // behaviour that looks almost right.
        console.error("flux: ignoring an unknown requested view", payload);
        return;
      }
      handler.current(request.view, request.stage);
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
