import { getCurrentWindow } from "@tauri-apps/api/window";

/**
 * Dismiss the overlay.
 *
 * The window is hidden, never closed: the hotkey shows the same window again
 * (see RefreshProvider). Rejections are logged rather than thrown because
 * every caller is a UI event handler with nowhere to report a failure to.
 */
export const hide = () => {
  getCurrentWindow()
    .hide()
    .catch((e) => console.error("flux: hide failed", e));
};

export default hide;
