import { getCurrentWindow } from "@tauri-apps/api/window";

/**
 * The name Rust emits on every show and hide it performs (see `lib.rs`), reused
 * here as a DOM event so both directions arrive through one subscription.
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
 * caller is a UI event handler with nowhere to report a failure to — and a
 * failed hide announces nothing, because the overlay is still on screen.
 */
export const hide = () => {
  getCurrentWindow()
    .hide()
    .then(
      () => announce(false),
      (e) => console.error("flux: hide failed", e),
    );
};

export default hide;
