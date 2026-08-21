import { invoke } from "@tauri-apps/api/core";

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
  accent: string;
  autostart: boolean;
  opacity: number;
  pins: string[];
  workspaces: Workspace[];
}

export interface AppEntry {
  name: string;
  path: string;
  target: string;
  /** Data URL or cached PNG path; `null` when icon extraction failed. */
  icon: string | null;
}

export interface RecentFile {
  name: string;
  path: string;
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

/**
 * Rebinds the global toggle shortcut, live. Rejects when the combo is malformed
 * or already owned by another app — the old one is still in force in that case,
 * so callers must leave `config.hotkey` alone.
 */
export const setHotkey = (hotkey: string) => invoke<void>("set_hotkey", { hotkey });

// Apps and files -----------------------------------------------------------

export const indexApps = () => invoke<AppEntry[]>("index_apps");

export const launchApp = (path: string) => invoke<void>("launch_app", { path });

export const openPath = (path: string) => invoke<void>("open_path", { path });

export const getRecentFiles = () => invoke<RecentFile[]>("get_recent_files");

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
