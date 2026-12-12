import { MotionConfig } from "framer-motion";

import App from "./App";
import { RefreshProvider } from "./lib/RefreshProvider";

/**
 * Everything the launcher window mounts and a widget window does not.
 *
 * A module of its own so `main.tsx` can import it on demand. Imported
 * statically, it put the whole launcher (search, Settings, onboarding, Quick
 * Look, framer-motion, and the screenshot cache that fills itself from disk at
 * module load) into every one of the six widget pages, each of which is its
 * own renderer process.
 *
 * The provider sits above App so App itself can read the show signal (it uses
 * it to reset the view), not just the panels below it.
 *
 * `reducedMotion="user"` follows the OS: with "Show animations in Windows"
 * turned off, every transform and layout animation in the app collapses to an
 * instant jump and only the opacity fades remain. That is the intended
 * outcome, not a shortfall — a cross-fade carries "this replaced that" without
 * any travel, and an overlay that blinked into existence with no fade at all
 * would read as a rendering glitch. The two animations framer cannot reach —
 * the SVG stroke on the system rings and the onboarding slide distance —
 * already read `useReducedMotion()` themselves.
 */
export default function LauncherRoot() {
  return (
    <MotionConfig reducedMotion="user">
      <RefreshProvider>
        <App />
      </RefreshProvider>
    </MotionConfig>
  );
}
