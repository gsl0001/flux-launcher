import React from "react";
import ReactDOM from "react-dom/client";
import { MotionConfig } from "framer-motion";
import App from "./App";
import ErrorBoundary from "./components/ErrorBoundary";
import WidgetWindow from "./views/WidgetWindow";
import { RefreshProvider } from "./lib/RefreshProvider";
import "./index.css";

/**
 * Which root this window is.
 *
 * Every desktop widget is its own window over the same bundle — see
 * `widgets.rs` — and each wants none of what surrounds `App`: no refresh signal
 * (nothing shows or hides them), and no config-driven theming beyond the tokens
 * the stylesheet already carries. Reading the query string here keeps that
 * split at the door rather than threading a mode through the whole tree.
 */
const windowView = new URLSearchParams(window.location.search).get("view");
const isWidget = windowView === "widget";

// The provider sits above App so App itself can read the show signal (it uses
// it to reset the view), not just the panels below it.
//
// `reducedMotion="user"` follows the OS: with "Show animations in Windows"
// turned off, every transform and layout animation in the app collapses to an
// instant jump and only the opacity fades remain. That is the intended
// outcome, not a shortfall — a cross-fade carries "this replaced that" without
// any travel, and an overlay that blinked into existence with no fade at all
// would read as a rendering glitch. The two animations framer cannot reach —
// the SVG stroke on the system rings and the onboarding slide distance —
// already read `useReducedMotion()` themselves.
// Failures outside a render (an event handler, a rejected command) do not reach
// the boundary; they are logged so they at least leave a trace in the console.
window.addEventListener("unhandledrejection", (e) =>
  console.error("flux: unhandled rejection", e.reason),
);

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <MotionConfig reducedMotion="user">
      <ErrorBoundary kind={isWidget ? "widget" : "launcher"}>
        {isWidget ? (
          <WidgetWindow />
        ) : (
          <RefreshProvider>
            <App />
          </RefreshProvider>
        )}
      </ErrorBoundary>
    </MotionConfig>
  </React.StrictMode>,
);
