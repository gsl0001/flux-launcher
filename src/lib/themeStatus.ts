import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** Must match `THEME_STATUS_EVENT` in `theme_guard.rs`. */
export const THEME_STATUS_EVENT = "flux:theme-status";

export interface DisabledTheme { id: string; hash: string; reason: "search-hidden" | "slow" }
export interface ThemeStatus { safe_mode: boolean; disabled: DisabledTheme | null }

export const NO_THEME_STATUS: ThemeStatus = { safe_mode: false, disabled: null };

export const getThemeStatus = () => invoke<ThemeStatus>("theme_status");
export const disableTheme = (theme: DisabledTheme) => invoke<void>("disable_theme", { theme });
export const clearDisabledTheme = () => invoke<void>("clear_disabled_theme");
export const setSafeMode = (on: boolean) => invoke<void>("set_safe_mode", { on });

/** FNV-1a over the stylesheet, hex: enough to tell an edited file from the one that failed. */
export function themeHash(css: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < css.length; i++) {
    h ^= css.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

export function useThemeStatus(): ThemeStatus {
  const [status, setStatus] = useState<ThemeStatus>(NO_THEME_STATUS);
  useEffect(() => {
    let live = true;
    let stop: (() => void) | undefined;
    // Listen first, then read: a change made while the snapshot is in flight is
    // not missed, and an event that lands first is not overwritten by it.
    let heard = false;
    const snapshot = () =>
      getThemeStatus().then((s) => live && !heard && s && setStatus(s), () => {});
    listen<ThemeStatus>(THEME_STATUS_EVENT, (e) => {
      heard = true;
      setStatus(e.payload);
    })
      .then((off) => (live ? (stop = off) : off()))
      .then(snapshot, snapshot);
    return () => {
      live = false;
      stop?.();
    };
  }, []);
  return status;
}
