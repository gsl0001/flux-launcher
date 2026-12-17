import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";

import { THEMES_CHANGED_EVENT, listWidgetThemes } from "./commands";
import type { ThemeFile } from "./themePaint";
import { isUserTheme } from "./widgetTheme";

/**
 * What the themes folder says about the theme file `widget_theme` names: none
 * (a built-in), loading, missing, or the file. `themePaint` decides what is
 * painted from it.
 *
 * Re-read when the pick changes or a file in the themes folder does —
 * `themes::watch` announces that — so an edit shows up as it is written. Not on
 * every config change: a drag-end anywhere is one, and each would re-read every
 * theme file. A file that has been deleted reads as missing, so the base
 * paints rather than the last copy.
 */
export function useUserTheme(themeId: string | undefined, enabled = true): ThemeFile {
  const wanted = enabled && isUserTheme(themeId);
  const [file, setFile] = useState<ThemeFile>(wanted ? { status: "loading" } : { status: "none" });
  const [revision, setRevision] = useState(0);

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

  // A new pick starts from "loading"; a re-read of the same pick keeps what is
  // on screen until the answer lands, so a save does not flash the base.
  useEffect(() => {
    setFile(wanted ? { status: "loading" } : { status: "none" });
  }, [wanted, themeId]);

  useEffect(() => {
    if (!wanted) return;
    let live = true;
    listWidgetThemes().then(
      (themes) => {
        if (!live) return;
        const theme = themes.find((t) => t.id === themeId);
        setFile(theme ? { status: "ready", theme } : { status: "missing" });
      },
      (e) => console.error("flux: widget theme read failed", e),
    );
    return () => {
      live = false;
    };
  }, [wanted, themeId, revision]);

  return file;
}
