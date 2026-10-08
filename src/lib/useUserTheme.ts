import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";

import { THEMES_CHANGED_EVENT, listWidgetThemes, type UserTheme } from "./commands";
import { isUserTheme } from "./widgetTheme";

/**
 * The theme file `widget_theme` names, when it names one; null for a built-in.
 *
 * Re-read when the pick changes or a file in the themes folder does —
 * `themes::watch` announces that — so an edit shows up as it is written. Not on
 * every config change: a drag-end anywhere is one, and each would re-read every
 * theme file. A file that has been deleted reads as null, so the default paints
 * rather than the last copy.
 */
export function useUserTheme(themeId: string | undefined, enabled = true): UserTheme | null {
  const [userTheme, setUserTheme] = useState<UserTheme | null>(null);
  const [revision, setRevision] = useState(0);
  const wanted = enabled && isUserTheme(themeId);

  useEffect(() => {
    if (!wanted) return;
    let live = true;
    let stop: (() => void) | undefined;
    listen(THEMES_CHANGED_EVENT, () => setRevision((n) => n + 1))
      .then((off) => (live ? (stop = off) : off()))
      .catch(() => {});
    return () => {
      live = false;
      stop?.();
    };
  }, [wanted]);

  useEffect(() => {
    if (!wanted) {
      setUserTheme(null);
      return;
    }
    let live = true;
    listWidgetThemes().then(
      (themes) => live && setUserTheme(themes.find((t) => t.id === themeId) ?? null),
      (e) => console.error("flux: widget theme read failed", e),
    );
    return () => {
      live = false;
    };
  }, [wanted, themeId, revision]);

  return userTheme;
}
