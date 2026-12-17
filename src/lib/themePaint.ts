import { resolveHighContrast } from "./appearance";
import type { UserTheme } from "./commands";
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
 * "always" keeps the base and drops the file's rules.
 */
export function themePaint(picked: string | undefined, file: ThemeFile, highContrast: string | undefined): ThemePaint {
  if (!isUserTheme(picked)) return { base: resolveWidgetTheme(picked), css: null, user: null };
  if (file.status !== "ready") return { base: "slate", css: null, user: null };
  const { theme } = file;
  if (theme.refused !== null) return { base: resolveThemeBase(theme.base), css: null, user: null };
  const css = resolveHighContrast(highContrast) === "always" ? null : theme.css;
  return { base: resolveThemeBase(theme.base), css, user: theme };
}
