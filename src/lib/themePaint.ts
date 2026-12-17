import { resolveHighContrast } from "./appearance";
import type { UserTheme } from "./commands";
import { NO_THEME_STATUS, themeHash, type ThemeStatus } from "./themeStatus";
import { isUserTheme, resolveThemeBase, resolveWidgetTheme, type WidgetTheme } from "./widgetTheme";

/** What `useUserTheme` knows about the picked theme file. */
export type ThemeFile =
  | { status: "none" }
  | { status: "loading" }
  | { status: "missing" }
  | { status: "ready"; theme: UserTheme };

export interface ThemePaint {
  /** The built-in theme painted underneath (or alone). */
  base: WidgetTheme;
  /** The stylesheet to inject, or null for none. */
  css: string | null;
  /** The file in use, or null when none is: a built-in pick, a refused or
   *  missing file. */
  user: UserTheme | null;
}

/**
 * The one answer to "what does this window wear", shared by the launcher, the
 * widget windows and Settings so they cannot disagree. A refused file paints
 * its base and injects nothing; a missing one paints Slate; high contrast
 * "always" keeps the base and drops the file's rules. Safe mode paints Flux's
 * own look (Slate for a file, since the file's base is part of the theme), and a
 * file the runtime turned off paints its base until it is edited.
 */
export function themePaint(
  picked: string | undefined,
  file: ThemeFile,
  highContrast: string | undefined,
  status: ThemeStatus = NO_THEME_STATUS,
): ThemePaint {
  if (!isUserTheme(picked)) return { base: resolveWidgetTheme(picked), css: null, user: null };
  if (status.safe_mode || file.status !== "ready") return { base: "slate", css: null, user: null };
  const { theme } = file;
  if (theme.refused !== null) return { base: resolveThemeBase(theme.base), css: null, user: null };
  if (status.disabled?.id === theme.id && status.disabled.hash === themeHash(theme.css)) {
    return { base: resolveThemeBase(theme.base), css: null, user: null };
  }
  const css = resolveHighContrast(highContrast) === "always" ? null : theme.css;
  return { base: resolveThemeBase(theme.base), css, user: theme };
}
