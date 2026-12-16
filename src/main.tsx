import React from "react";
import ReactDOM from "react-dom/client";
import ErrorBoundary from "./components/ErrorBoundary";
import "./index.css";

/**
 * Which root this window is.
 *
 * Every desktop widget is its own window over the same bundle — see
 * `widgets.rs` — and each wants none of what surrounds `App`: no refresh signal
 * (nothing shows or hides them), and no config-driven theming beyond the tokens
 * the stylesheet already carries. Reading the query string here keeps that
 * split at the door rather than threading a mode through the whole tree.
 *
 * Each root is imported on demand, so a window loads only its own half. The
 * launcher is built hidden at startup and has finished loading long before the
 * first hotkey press; a widget shows nothing until its card has measured
 * itself, so neither has a frame in which the wait could be seen.
 */
const windowView = new URLSearchParams(window.location.search).get("view");
const isWidget = windowView === "widget";

// Part of the theme contract (themeContract.ts, FLUX_WINDOWS): a theme scopes a
// rule to one window with `[data-flux-window="widget"]`. Set before the first
// render, so no frame is drawn without it.
document.documentElement.dataset.fluxWindow = isWidget ? "widget" : "launcher";

// Two functions, not one with a ternary inside it. Vite hangs a single preload
// list on each `() => …` it finds, so with both imports in one function a
// widget was told to preload the launcher's chunk as well as its own.
const loadWidget = () => import("./views/WidgetWindow");
const loadLauncher = () => import("./LauncherRoot");
const Root = React.lazy(isWidget ? loadWidget : loadLauncher);

// Failures outside a render (an event handler, a rejected command) do not reach
// the boundary; they are logged so they at least leave a trace in the console.
window.addEventListener("unhandledrejection", (e) =>
  console.error("flux: unhandled rejection", e.reason),
);

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary kind={isWidget ? "widget" : "launcher"}>
      <React.Suspense fallback={null}>
        <Root />
      </React.Suspense>
    </ErrorBoundary>
  </React.StrictMode>,
);
