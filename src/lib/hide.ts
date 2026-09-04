import { getCurrentWindow } from "@tauri-apps/api/window";

import { clearPriorWindow } from "./commands";
import { clearPreviewGrants } from "./preview";

/**
 * The name Rust emits on every show it performs (see `lib.rs`), reused here as a
 * DOM event so both directions arrive through one subscription. Rust only ever
 * shows, so every `false` on this channel is dispatched from right here.
 *
 * A `CustomEvent` on `window` rather than a Tauri event: this signal never
 * leaves the webview, so a round trip out to Rust and back — to announce
 * something the frontend itself just did — would only add latency to it.
 */
export const VISIBILITY_EVENT = "flux:visibility";

/**
 * Fired once a locally initiated hide has actually landed, whether it worked or
 * not. Nothing draws from it; it exists so `RefreshProvider`'s visibility probe
 * can tell a hide it is still waiting on — during which the window honestly
 * reports itself visible — from the lost signal the probe is there to heal.
 *
 * `detail` is the id of the `hide()` that settled, so a waiter can tell its own
 * hide from somebody else's (see `hideAndSettle`).
 */
export const HIDE_SETTLED_EVENT = "flux:hide-settled";

/** Distinguishes one hide from the next. Never reset; `!==` is the whole use. */
let lastHideId = 0;

/** Announce a locally initiated visibility change; payload matches Rust's. */
const announce = (visible: boolean) => {
  window.dispatchEvent(new CustomEvent(VISIBILITY_EVENT, { detail: visible }));
};

/**
 * Dismiss the overlay.
 *
 * The window is hidden, never closed: the hotkey shows the same window again
 * (see RefreshProvider). Rejections are logged rather than thrown because every
 * caller is a UI event handler with nowhere to report a failure to.
 *
 * Announced *before* the IPC rather than after it, and that ordering is the
 * point. `hide()` is asynchronous, so between asking and the window actually
 * going down there is a gap in which anything reading "is the overlay up" still
 * says yes. A view request arriving in that gap would read the overlay as on
 * screen, treat the press as the toggle's other half, and hide a window already
 * on its way down — swallowing the keypress. Announcing the intent immediately
 * makes the gap read as hidden, which is what it is about to be, so the request
 * is stored as the next showing's view — applied whenever that showing arrives.
 * The reverse half of the race is still a lost keypress: a request landing
 * before Rust has processed the in-flight hide finds Rust reading the window as
 * visible and refusing to show it, so nothing opens and the press must be
 * repeated. That is no worse than the swallowed press this ordering replaced,
 * and both sides end up agreeing.
 *
 * A rejected hide takes it back. Be aware that the re-announcement bumps
 * `refreshKey`, so it runs the show-time work again: the overlay refetches, a
 * view staged during the gap is applied to a window that never left, and
 * `onboarded` is re-latched mid-session. A failing `hide()` means the window is
 * gone or the IPC bridge is broken, so paying that to stay consistent is the
 * cheap trade rather than a path worth tuning.
 */
export const hide = () => {
  const id = ++lastHideId;
  announce(false);
  // PA-55: the asset protocol was opened for each previewed file, and a hidden
  // overlay is the moment none of those can still be on screen — so the
  // backend's dedup ledger is emptied here. It is a ledger clear, not a
  // revocation: the grants are not withdrawable, and the next preview of the
  // same file must still serve it.
  void clearPreviewGrants();
  // FR-1: the recorded paste target belongs to one showing, and this is where
  // every showing ends. Leaving it behind would let a later path that reads it
  // without a showing of its own type into whatever window the user was in the
  // *last* time the overlay came up.
  //
  // This is why every injection path **reads the target before it hides**, in
  // the same tick that initiates the hide, and passes the handle down rather
  // than having Rust look it up afterwards: FR-2 step 1 is hide-first, so by
  // the time focus is returned the record is already gone. See
  // `clips.ts`'s paste effect and `snippets.ts`'s expand effect, which are the
  // same four steps in the same order.
  //
  // Not awaited and never thrown from: a hide is a UI event handler, and a
  // stale word in an atomic is not a reason to leave the overlay up.
  void clearPriorWindow().catch((e) => console.error("flux: could not clear the paste target", e));
  const settled = () =>
    window.dispatchEvent(new CustomEvent(HIDE_SETTLED_EVENT, { detail: id }));
  getCurrentWindow()
    .hide()
    .then(settled, (e) => {
      console.error("flux: hide failed", e);
      announce(true);
      settled();
    });
  return id;
};

/** Far past a `hide()` round trip, and short enough that a paste the user asked
 *  for does not appear to hang. */
const SETTLE_TIMEOUT_MS = 600;

/**
 * `hide()`, awaited until the window has actually gone (FR-2 step 1).
 *
 * The paste path is the one caller that needs this. `hide()` announces the
 * intent and returns immediately, which is right for every launch — nothing
 * afterwards depends on the window being down — but a synthetic `Ctrl+V` sent
 * while the overlay still holds the foreground lands in the overlay. So this
 * waits for `HIDE_SETTLED_EVENT`, which fires whether the hide worked or not:
 * a hide that failed is reported by the focus chain refusing to verify, which
 * is a better error than a paste that silently went nowhere.
 *
 * Resolves at most once, and removes its listener on the way out — the mode is
 * entered and left many times per showing.
 *
 * It waits for *its own* hide, by id: any hide anywhere in the app settles on
 * this channel, and a paste that resolved on somebody else's would be back to
 * typing into a window that is still on screen.
 */
export const hideAndSettle = (): Promise<void> =>
  new Promise((resolve) => {
    let mine = 0;
    const finish = () => {
      window.removeEventListener(HIDE_SETTLED_EVENT, onSettled);
      clearTimeout(timer);
      resolve();
    };
    const onSettled = (e: Event) => {
      if ((e as CustomEvent<number>).detail === mine) finish();
    };
    window.addEventListener(HIDE_SETTLED_EVENT, onSettled);
    // A settle that never arrives — a `hide()` whose promise neither resolves
    // nor rejects, which is what a torn-down webview bridge looks like — would
    // otherwise leave the paste path waiting forever, with the overlay already
    // announced hidden. Resolving anyway is safe because it only *permits* the
    // paste: `return_to_prior` verifies the foreground window itself and
    // refuses in FR-2 step 4's words if the overlay is somehow still there.
    const timer = setTimeout(finish, SETTLE_TIMEOUT_MS);
    mine = hide();
  });

export default hide;
