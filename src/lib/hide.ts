import { getCurrentWindow } from "@tauri-apps/api/window";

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
 * is stored as the next showing's view instead.
 *
 * A rejected hide takes it back. That re-announcement bumps `refreshKey`, so the
 * overlay refetches as though freshly shown — which is the honest reading, since
 * everything below spent the gap believing it was down. A failing `hide()` means
 * the window is gone or the IPC bridge is broken, so this is the cheap way to
 * stay consistent rather than a path worth tuning.
 */
export const hide = () => {
  announce(false);
  getCurrentWindow()
    .hide()
    .then(undefined, (e) => {
      console.error("flux: hide failed", e);
      announce(true);
    });
};

export default hide;
