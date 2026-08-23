import { invoke } from "@tauri-apps/api/core";

import type { Usage } from "./frecency";

// Field names mirror the Rust structs exactly: they are plain serde
// serialisations with no rename, so snake_case crosses the bridge as-is.

export interface Workspace {
  name: string;
  icon: string;
  apps: string[];
}

export interface FluxConfig {
  onboarded: boolean;
  hotkey: string;
  mission_hotkey: string;
  accent: string;
  /** "glass" | "solid" | "minimal"; resolved through `resolveSurface`. */
  surface: string;
  /** "workbench" | "sheet"; resolved through `resolveLayout`. How much of
   *  itself the overlay shows around the search field. */
  layout: string;
  /** "instant" | "subtle" | "smooth" | "cinematic"; resolved through
   *  `resolveMotion`. Kept as strings on both sides of the bridge so a
   *  hand-edited value cannot fail to deserialise. */
  motion: string;
  autostart: boolean;
  /** Whether the desktop widget layer is up. */
  widgets: boolean;
  /** Where the panel was left, in logical pixels; null until it is first moved. */
  widget_x: number | null;
  widget_y: number | null;
  /** Which widget cards are drawn. Order on screen is the panel's, not this. */
  widget_cards: string[];
  /** Where the weather card looks. Empty means unset. */
  weather_place: string;
  opacity: number;
  pins: string[];
  workspaces: Workspace[];
}

export type AppKind = "win32" | "packaged";

/** A packaged app's `path` is its AppUserModelID and `icon` is always null —
 *  see the launcher, which routes on that shape. `target` repeats the AUMID for
 *  the same reason, so it is not worth showing as a detail line. */
export interface AppEntry {
  name: string;
  path: string;
  target: string;
  /** Data URL or cached PNG path; `null` when icon extraction failed. */
  icon: string | null;
  kind: AppKind;
}

export interface RecentFile {
  name: string;
  path: string;
  /** Cached PNG of the file type's icon, or null for the letter avatar. */
  icon: string | null;
  last_used_ms: number;
}

export interface Stats {
  cpu_pct: number;
  ram_pct: number;
  disk_pct: number;
  /** `null` means no associated Wi-Fi network, which is not the same as offline. */
  wifi_ssid: string | null;
}

export interface AudioState {
  volume: number;
  muted: boolean;
  mic_muted: boolean;
}

export interface ActiveApp {
  hwnd: number;
  title: string;
  exe: string;
  icon: string | null;
  /** Minimized windows are listed but never captured — there is nothing on
   * screen to copy — so the grid labels them instead of showing a thumbnail. */
  minimized: boolean;
}

export type ActionId =
  | "lock"
  | "sleep"
  | "shutdown"
  | "restart"
  | "screenshot"
  | "screen_record"
  | "snipping"
  | "clipboard"
  | "terminal"
  | "calculator"
  | "settings_app";

// Config -------------------------------------------------------------------

/** Rejects when the config file exists but cannot be read (locked, no permission). */
export const getConfig = () => invoke<FluxConfig>("get_config");

export const setConfig = (cfg: FluxConfig) => invoke<void>("set_config", { cfg });

/** Which of Flux's two global shortcuts a rebind is talking about. */
export type HotkeySlot = "launcher" | "mission";

/**
 * Rebinds one of the global shortcuts, live. Rejects when the combo is
 * malformed, already owned by another app, or already held by Flux's other slot
 * — the old one is still in force in every one of those cases, so callers must
 * leave the matching config field alone.
 */
export const setHotkey = (slot: HotkeySlot, hotkey: string) =>
  invoke<void>("set_hotkey", { slot, hotkey });

/** Whether each slot currently holds an OS registration. */
export interface HotkeyStatus {
  launcher: boolean;
  mission: boolean;
}

/**
 * Which shortcuts are actually live, as opposed to which ones the config asks
 * for. The two differ whenever a registration was lost — another app held the
 * combo at startup, or both slots named the same chord — and only this says so;
 * `get_config` reports the request, not the outcome.
 */
export const getHotkeyStatus = () => invoke<HotkeyStatus>("get_hotkey_status");

// Apps and files -----------------------------------------------------------

export const indexApps = () => invoke<AppEntry[]>("index_apps");

export const launchApp = (path: string) => invoke<void>("launch_app", { path });

export const openPath = (path: string) => invoke<void>("open_path", { path });

export const getRecentFiles = () => invoke<RecentFile[]>("get_recent_files");

// Usage --------------------------------------------------------------------

export type { Usage, UsageEntry } from "./frecency";

/** How often and how recently each result key was launched. Rejects only when
 *  the app data dir cannot be resolved; a missing or corrupt file reads empty. */
export const getUsage = () => invoke<Usage>("get_usage");

// Desktop widgets ----------------------------------------------------------

/** Opens or closes the desktop widget window. The config write is separate and
 *  the caller's: the window moving is what tells the user the switch took. */
export const setWidgets = (on: boolean) => invoke<void>("set_widgets", { on });

/** Remembers where the panel was dragged to. Touches only those two fields, so
 *  it cannot revert a setting changed while the panel was on screen. */
export const setWidgetPosition = (x: number, y: number) =>
  invoke<void>("set_widget_position", { x, y });

/** Fire-and-forget: ranking history is never worth failing a launch for. */
export const recordLaunch = (key: string) => invoke<void>("record_launch", { key });

// System -------------------------------------------------------------------

export const getStats = () => invoke<Stats>("get_stats");

export const runAction = (id: ActionId) => invoke<void>("run_action", { id });

// Audio --------------------------------------------------------------------

export const getAudioState = () => invoke<AudioState>("get_audio_state");

/** `level` is a 0..=1 scalar; out-of-range values reject. */
export const setVolume = (level: number) => invoke<void>("set_volume", { level });

/** Returns the mic's muted state *after* the toggle. */
export const toggleMicMute = () => invoke<boolean>("toggle_mic_mute");

// Windows ------------------------------------------------------------------

export const getActiveApps = () => invoke<ActiveApp[]>("get_active_apps");

/** Rejects when the handle no longer belongs to a live window. */
export const focusWindow = (hwnd: number) => invoke<void>("focus_window", { hwnd });

/**
 * A window as a `data:image/jpeg;base64,…` URL, or null when there is no usable
 * image — protected content, or a window minimized since it was listed. Null is
 * an ordinary answer, not an error; the caller draws the app icon instead.
 *
 * The payload key is `maxWidth` while the Rust parameter is `max_width`: Tauri
 * converts snake_case command parameters to camelCase for JS. Every other
 * command here takes single-word parameters, so this is the first place that
 * conversion is visible.
 */
export const captureWindow = (hwnd: number, maxWidth: number) =>
  invoke<string | null>("capture_window", { hwnd, maxWidth });
