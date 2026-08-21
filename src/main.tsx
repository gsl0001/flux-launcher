import React from "react";
import ReactDOM from "react-dom/client";
import { MotionConfig } from "framer-motion";
import App from "./App";
import { RefreshProvider } from "./lib/RefreshProvider";
import "./index.css";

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
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <MotionConfig reducedMotion="user">
      <RefreshProvider>
        <App />
      </RefreshProvider>
    </MotionConfig>
  </React.StrictMode>,
);
