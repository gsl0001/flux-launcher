import { invoke } from "@tauri-apps/api/core";

import reservedChords from "./reservedChords.json";

import type { SettingGlyph } from "./kinds";
import type { PerfReport } from "./perf";

import type { CustomCommand } from "./customCommands";
import type { Usage } from "./frecency";
import type { WidgetShape } from "./widgetShape";

export type { CustomCommand } from "./customCommands";

// Field names mirror the Rust structs exactly: they are plain serde
// serialisations with no rename, so snake_case crosses the bridge as-is.

export interface Workspace {
  name: string;
  icon: string;
  apps: string[];
}

/** How much of the right column's grid a module covers: 1×1, 2×1 or 2×2. */
export type ModuleSize = "small" | "wide" | "large";

/** One module on the right column, as saved. See `sidebarModules.ts`. */
export interface SidebarEntry {
  id: string;
  size: ModuleSize;
}

export interface FluxConfig {
  /** Which shape the file on disk is in (PA-40). Rust migrates on load, so what
   *  arrives here is always the current schema — or a higher one, which means
   *  the user ran a newer build and `setConfig` will refuse to save. */
  schema: number;
  onboarded: boolean;
  hotkey: string;
  accent: string;
  /** "noir" | "glass" | "solid" | "minimal" | "liquid"; resolved through `resolveSurface`. */
  surface: string;
  /** "workbench" | "sheet"; resolved through `resolveLayout`. How much of
   *  itself the overlay shows around the search field. */
  layout: string;
  /** "instant" | "subtle" | "smooth" | "cinematic"; resolved through
   *  `resolveMotion`. Kept as strings on both sides of the bridge so a
   *  hand-edited value cannot fail to deserialise. */
  motion: string;
  autostart: boolean;
  /** Whether window previews keep refreshing while the overlay is up. Off by
   *  default (PA-24): Windows paints a yellow capture border on anything a
   *  capture session is open on, so the default is one still per showing. */
  live_window_previews: boolean;
  /** Whether the desktop widget layer is up. */
  widgets: boolean;
  /** Where each card was left, in physical pixels, keyed by card name. A card
   *  with no entry has never been moved. */
  widget_pos: Record<string, [number, number]>;
  /** How big each card was pulled, as a multiplier on its drawn size. A card
   *  with no entry is at 1. */
  widget_scale: Record<string, number>;
  /** Which widget cards are drawn. Order on screen is the panel's, not this. */
  widget_cards: string[];
  /** How the widgets are dressed; resolved through `resolveWidgetTheme`. */
  widget_theme: string;
  /** Which utilities the tools card draws, in order. An unknown id is skipped
   *  rather than drawn, so a config from a newer build loses a tile. */
  widget_tools: string[];
  /** Whether the launch strip runs down rather than across; the count below
   *  then means tiles per column. */
  launch_vertical: boolean;
  /** How many tiles fit across the launch strip; the tiles are sized to suit.
   *  Clamped to 3..=8 on load. */
  launch_columns: number;
  /** Where the weather card looks. Empty means unset. */
  weather_place: string;
  /** Whether the user has told the weather card it may go online. */
  weather_connect: boolean;
  opacity: number;
  pins: string[];
  workspaces: Workspace[];
  /** The user's own `/commands`. Built-ins ship in `customCommands.ts` and are
   *  not stored, so this holds only what somebody actually wrote. */
  commands: CustomCommand[];
  /** Whether Flux keeps a clipboard history at all. Off until the user says
   *  otherwise: the listener is not installed while this is false. */
  clipboard_enabled: boolean;
  /** The byte budget the history is kept under. Clamped to 128 MiB..8 GiB on
   *  load as well as in the UI. */
  clipboard_budget_bytes: number;
  /** An age limit in days, or null for "until I delete it". */
  clipboard_max_age_days: number | null;
  /** Exe base names whose copies are never recorded. Lower-case, no paths. */
  clipboard_exclude: string[];
  /** The global shortcut that opens the clipboard view directly. */
  clipboard_hotkey: string;

  // Audio devices and quick toggles — section 04, AU-3, AU-5, QT-1, QT-2.
  /** Keeps the communications role on whatever device already has it, so a
   *  headset stays the meeting device while everything else moves (AU-3).
   *  False sets all three roles, which is what makes a switch look like one. */
  audio_keep_comms_device: boolean;
  /** Endpoint ids the cycle hotkey walks, in order (AU-5). Empty means every
   *  active output in enumeration order. An id that is not connected right now
   *  is skipped rather than dropped — it may be a dock. */
  audio_favourites: string[];
  /** The combo that moves the default output to the next device. */
  audio_cycle_hotkey: string;
  safe_mode_hotkey: string;
  /** Which toggles the card draws, in the order it draws them. An unknown id
   *  finds no tile rather than being rejected; a toggle this list does not name
   *  still draws, after the ones it does. */
  quick_toggles: string[];
  /** Night light and Focus assist (QT-2). Off by default: both depend on
   *  undocumented Windows internals and may stop working after an update. */
  quick_toggles_experimental: boolean;
  /** Writes only `AppsUseLightTheme`, leaving the taskbar light (QT-1). */
  dark_mode_apps_only: boolean;
  /** The overlay's right column as arranged in edit mode, in draw order.
   *  Empty means never arranged: the column draws `defaultLayout`. Rust checks
   *  only the shape; `sidebarModules.ts` owns what the ids mean. */
  sidebar: SidebarEntry[];
  /** Quick Look's opt-out from KB-9 (QL-1). Off by default: Space types a
   *  space unless it cannot be part of the query. On, Space always previews. */
  quicklook_space_always: boolean;

  // Snippets — section 04, SN-8 and SN-11.
  /** Whether the trigger hook is installed at all (SN-8). Off by default and
   *  deliberately so: the overlay path is a complete feature without it, and
   *  PA-19 sanctions the one `WH_KEYBOARD_LL` in the product only on the
   *  condition that the user turned it on knowing what it is. */
  snippets_expand_enabled: boolean;
  /** Exe base names expansion never fires in (SN-11). Terminals are *not* here
   *  by default; Settings offers a one-click "Disable in terminals" preset. */
  snippets_exclude: string[];
  /** Flips the list above into an allow-list: expand only in the exes it names.
   *  An empty allow-list therefore means nowhere. */
  snippets_exclude_is_allowlist: boolean;

  /** ST-14 / AX-6. "auto" follows Windows; "always" applies the treatment
   *  whatever the OS says. Anything else resolves to "auto" on read. */
  high_contrast: string;

  /** 05, §4.4. Off means the capture never fetches a bitmap at all. */
  clipboard_store_images: boolean;
  /** The same, for `CF_HDROP` file lists. */
  clipboard_store_files: boolean;
  /** CL-11's entry ceiling, 100..10,000. */
  clipboard_max_items: number;

  /** PA-38's opt-out from the exclusive-fullscreen guard. Off, which is the
   *  guard on; borderless fullscreen is unaffected either way. */
  show_over_fullscreen: boolean;

  /** The launcher dresses itself in `widget_theme` instead of its surface.
   *  Off by default — see `launcher_follows_widgets` in config.rs. */
  launcher_follows_widgets: boolean;

  /** ST-4 §4.2's per-source switches, keyed by `SOURCE_KINDS`. A missing key
   *  means on: SI-13 turns a source off only when the user said so. */
  sources: Record<string, boolean>;
}

/** The sources ST-4 §4.2 gives a switch, in the order Settings draws them.
 *  Mirrors `config.rs`'s `SOURCE_KINDS`; `sources.test.ts` pins the pair. */
export const SOURCE_KINDS = ["apps", "windows", "settings", "snippets", "web"] as const;

export type SourceKind = (typeof SOURCE_KINDS)[number];

/** Whether a source contributes rows. Absent means on. */
export const sourceEnabled = (config: Pick<FluxConfig, "sources">, kind: SourceKind): boolean =>
  config.sources?.[kind] !== false;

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

/** What a recent entry points at; `kind` crosses from `RecentKind` in Rust. */
export type RecentKind = "file" | "folder";

export interface RecentFile {
  name: string;
  path: string;
  /** Cached PNG of the file type's icon, or null for the letter avatar. */
  icon: string | null;
  last_used_ms: number;
  kind: RecentKind;
}

export interface Stats {
  cpu_pct: number;
  ram_pct: number;
  disk_pct: number;
  /** `null` means no associated Wi-Fi network, which is not the same as offline. */
  wifi_ssid: string | null;
  /** The quantities behind the three percentages, in GiB — what an expanded
   *  widget card prints once "is it full" has been answered. */
  ram_used_gb: number;
  ram_total_gb: number;
  disk_free_gb: number;
  disk_total_gb: number;
  /** Seconds since boot; formatted at the call site. */
  uptime_s: number;
  /** How busy the graphics adapter is, or `null` on a machine that publishes
   *  no counter for it — which is a different thing from idle, and drawn as
   *  no row rather than as a zero. */
  gpu_pct: number | null;
  /** Bytes per second across every interface since the previous poll. */
  net_down_bps: number;
  net_up_bps: number;
}

export interface AudioState {
  volume: number;
  muted: boolean;
  mic_muted: boolean;
}

/**
 * One top-level window as Flux knows it (WS-1).
 *
 * Field-for-field the Rust `windows_list::WindowInfo`: `isize`/`u32` as
 * `number`, `Option<T>` as `T | null`. Produced by the window store, never
 * constructed ad hoc — everything here is either read in one enumeration pass
 * or maintained across passes, and mixing the two is how `last_focused_at` ends
 * up meaning "when we last looked".
 */
export interface WindowInfo {
  /** Identity for the lifetime of the window, and only that. Windows recycles
   *  handles, so nothing that outlives a session may key on it — see
   *  `identity_key` for the durable form. */
  hwnd: number;
  pid: number;
  /** Full path of the process that owns the *content*: for a UWP window the app
   *  rather than ApplicationFrameHost.exe (WS-17). Empty for a restricted
   *  process whose image path could not be read (SI-34). */
  exe: string;
  /** Base name without the extension — what SI-23 matches on, and never the
   *  path (SI-24). */
  exe_name: string;
  /** AppUserModelID where the window has one: the most stable identity Windows
   *  offers, and what joins a window to a packaged app. */
  aumid: string | null;
  title: string;
  /** Stable for a window's whole life, and the only thing that tells a Terminal
   *  window from its find dialog. Part of `identity_key` for that reason. */
  class_name: string;
  /** The display device name of the monitor holding the window — stable across
   *  a topology change, which an HMONITOR is not. */
  monitor_id: string;
  /** The visible frame: x, y, width, height in virtual-desktop physical px.
   *  Meaningless while `minimized` — Windows parks those off-screen. */
  rect: [number, number, number, number];
  /** The rect Win32 actually positions, same space. Kept beside `rect` because
   *  the delta between them is the invisible resize border and is per-window
   *  rather than a constant (WS-35). */
  window_rect: [number, number, number, number];
  /** The monitor holding the window, same space and shape as `rect`. Its origin
   *  matches `currentMonitor()`'s `position`, which is how the overlay keeps
   *  each screen to its own windows. */
  monitor: [number, number, number, number];
  /** The visible frame intersects no attached monitor (SI-32) — the
   *  multi-monitor wake scramble. Computed in Rust against the real screen set,
   *  because `monitor` above names the *nearest* screen and so can never say
   *  "on none of them". Never true of a minimized window. */
  off_screen: boolean;
  minimized: boolean;
  maximized: boolean;
  /** DWM says it is not on screen. On the current desktop that is a suspended
   *  UWP ghost, which never reaches here; on another it is a real window
   *  (WS-12). */
  cloaked: boolean;
  /** `null` when `IVirtualDesktopManager` was unavailable — treated as `true`. */
  on_current_desktop: boolean | null;
  /** Opaque desktop GUID, for grouping only. Never interpreted or named. */
  desktop_id: string | null;
  /** The owning process refused to be opened — elevated or protected. Listed
   *  and ranked anyway, badged `Elevated`, and refused with a reason rather
   *  than silently failed (SI-34, WS-9). */
  restricted: boolean;
  /** Monotonic ms since Flux started, of the last foreground event naming this
   *  window; 0 for one never seen focused this session (WS-2). */
  last_focused_at: number;
  /** 0 = topmost among kept windows, ascending. `EnumWindows` order, which is
   *  z-order and therefore approximate MRU (SI-10). */
  z_order: number;
  /** Durable identity for cross-session matching and for re-resolving a handle
   *  that went stale under the user (WS-13, WS-41). */
  identity_key: string;
  icon: string | null;
}

/**
 * What a switch did (WS-8).
 *
 * A typed outcome rather than `void`, because "a `Result::Ok` that did not
 * actually change the desktop is a bug, not a degraded success": an elevated
 * window that refused and a window that came forward must not look the same to
 * the caller.
 */
/* Named for its subject rather than `SwitchOutcome`: audio already owns that
 * name in this module (AU-3), and two unrelated things called the same thing
 * is worse than one of them saying what it is about. */
export type WindowSwitchOutcome =
  | { outcome: "focused"; steps: number }
  /** The window still exists and is probably flashing in the taskbar. */
  | { outcome: "refused"; reason: RefusedReason }
  /** The 450 ms ceiling was reached with nothing ruled out (WS-6). */
  | { outcome: "timedOut"; steps: number };

export type RefusedReason = "elevated" | "notResponding" | "unknown";

export type ActionId =
  | "lock"
  | "sleep"
  | "shutdown"
  | "restart"
  | "screenshot"
  | "screen_record"
  | "snipping"
  // CL-21: Win+V. Named `windows_clipboard` because "clipboard" now means
  // Flux's own view everywhere else; the old id is still accepted as an alias.
  | "windows_clipboard"
  | "clipboard"
  | "terminal"
  | "calculator"
  | "settings_app"
  // Windows plus one key: the shortcuts people know exist and cannot recall.
  | "emoji"
  | "task_view"
  | "show_desktop"
  | "project"
  // Shell folders and settings pages, which are several clicks away otherwise.
  | "explorer"
  | "downloads"
  | "recycle_bin"
  | "sound_settings"
  | "bluetooth"
  | "task_manager";

// Config -------------------------------------------------------------------

/** Rejects when the config file exists but cannot be read (locked, no permission). */
export const getConfig = () => invoke<FluxConfig>("get_config");

export const setConfig = (cfg: FluxConfig) => invoke<void>("set_config", { cfg });

/**
 * Rebinds the global shortcut, live. Rejects when the combo is malformed or
 * already owned by another app — the old one is still in force in both cases,
 * so callers must leave the config field alone.
 */
export const setHotkey = (hotkey: string) => invoke<void>("set_hotkey", { hotkey });

/**
 * What a registration attempt came to (PA-35), and the four states ST-3 tells
 * apart: bound, unbound because the user cleared it, and the two ways a
 * registration can fail — a string Flux cannot parse, a combination another app
 * holds, or one Windows keeps for itself.
 *
 * The same words as `Registration` in `src-tauri/src/hotkeys.rs`, which
 * serialises them lowercase; `the_states_serialise_as_the_frontend_union` is the
 * test on that side.
 */
export type HotkeyState = "registered" | "unbound" | "invalid" | "taken" | "reserved";

export interface HotkeyStatus {
  state: HotkeyState;
  /** PA-35's message, absent for the two states with nothing to explain. */
  reason?: string;
}

/**
 * What state the launcher shortcut is actually in, as opposed to what the
 * config asks for. The two differ whenever the registration was lost — another
 * app held the combo at startup — and only this says so; `get_config` reports
 * the request, not the outcome.
 *
 * `null` means nothing is known yet: the registration waits for the app index
 * (PA-32), and a shortcut is never shown in a state it is not in.
 */
export const getHotkeyStatus = () => invoke<HotkeyStatus | null>("get_hotkey_status");

/**
 * PA-37 and WS-31: combinations Flux may never register.
 *
 * Every `Win` chord, because WS-31 forbids the whole family as a default and as
 * a fallback, plus the shell's own reserved set. The shell's set is checked
 * here as well as in Rust because PA-37 wants the warning *before* the user
 * commits, and a round trip to Rust to be told the chord is refused is a
 * commit; the list itself is the one `src-tauri/src/hotkeys.rs` compiles in, so
 * a chord added to the fixture reaches both sides.
 */
export const RESERVED_CHORDS: readonly string[] = reservedChords;

/** The modifier tokens, under every spelling either side uses. Membership, not
 *  position, is what tells a modifier from a key. */
const MODIFIERS = new Set(["ctrl", "alt", "shift", "win", "super", "meta", "cmd", "command"]);

const WINDOWS_KEYS = new Set(["win", "super", "meta", "cmd", "command"]);

/** One token, lowercased, with the abbreviations Windows documentation uses
 *  folded into the plugin's names. */
const normaliseToken = (token: string) => {
  const lower = token.trim().toLowerCase();
  if (lower === "del") return "delete";
  if (lower === "esc") return "escape";
  if (lower === "control") return "ctrl";
  return lower;
};

/**
 * A chord in a form two spellings of the same keys agree on: the modifiers
 * sorted and first, then the remaining keys in the order they were written.
 *
 * Sorting by name rather than trusting the last token to be the key is what
 * makes `Delete+Ctrl+Alt` canonicalise the same as `Ctrl+Alt+Delete`, so a
 * chord assembled in an order nothing enforces still matches the reserved list.
 */
const canonicalChord = (chord: string) => {
  const modifiers: string[] = [];
  const keys: string[] = [];
  for (const raw of chord.split("+")) {
    const token = normaliseToken(raw);
    if (!token) continue;
    if (MODIFIERS.has(token)) modifiers.push(token);
    else keys.push(token);
  }
  return [...new Set(modifiers.sort()), ...keys].join("+");
};

/** PA-37: the combination is one Flux may not register, warned about on the
 *  field rather than after a save that cannot land. */
export const isReservedChord = (chord: string) =>
  chord.split("+").some((token) => WINDOWS_KEYS.has(normaliseToken(token))) ||
  RESERVED_CHORDS.some((reserved) => canonicalChord(reserved) === canonicalChord(chord));

/** PA-35's wording, the same strings Rust returns, for the states the frontend
 *  decides on its own before anything is committed. */
export const HOTKEY_REASON: Record<Exclude<HotkeyState, "registered" | "unbound">, string> = {
  invalid: "That is not a shortcut Flux understands.",
  taken:
    "Another app already owns this shortcut. Flux cannot take it while that app is running.",
  reserved: "Windows keeps this shortcut for itself. Pick another.",
};

/**
 * The slot names of the shortcuts that are not the launcher's (KB-1).
 *
 * `launcher` is here so ST-2's conflict message can name it; it is not a slot
 * `setNamedHotkey` accepts, because `set_hotkey` owns that registration and its
 * restore-on-failure path is the one thing standing between a lost race and an
 * app with no way in. `SLOT_LAUNCHER`, `SLOT_AUDIO_CYCLE` and `SLOT_SAFE_MODE` in `lib.rs` are
 * the other half of these literals, pinned by `slot_names_match_the_frontend`.
 */
export const HOTKEY_SLOT = {
  launcher: "launcher",
  clipboard: "clipboard",
  audioCycle: "audio_cycle",
  safeMode: "safe_mode",
} as const;

export type HotkeySlot = (typeof HOTKEY_SLOT)[keyof typeof HOTKEY_SLOT];

/**
 * Rebinds one of KB-1's non-launcher shortcuts, live.
 *
 * Rejects, without writing anything, when the combo is malformed, already owned
 * by another Flux shortcut (ST-2, and the message names which), or refused by
 * Windows. An empty string unbinds the slot — KB-1's "unbound" state — rather
 * than registering something the user will never press.
 */
export const setNamedHotkey = (slot: HotkeySlot, hotkey: string) =>
  invoke<void>("set_named_hotkey", { slot, hotkey });

/**
 * What state each named slot is in, keyed by slot (KB-3, ST-3, PA-35).
 *
 * A slot absent from the map has not been attempted yet; one whose state is not
 * `registered` is unbound, which Settings shows inline with the reason and the
 * KB-1 fallback beside it. A shortcut is never left looking bound when it is
 * not.
 */
export const namedHotkeyStatus = () =>
  invoke<Record<string, HotkeyStatus>>("named_hotkey_status");

// Apps and files -----------------------------------------------------------

/**
 * PA-33: stamps a search command with the epoch it belongs to.
 *
 * Omits the argument object entirely when there is no generation, rather than
 * sending `{ generation: undefined }`. Both deserialise to `None` in Rust, but
 * only the first leaves the call identical to what it was before PA-33 — which
 * is what makes adding the stamp additive for every existing caller and every
 * existing test.
 */
const searchInvoke = <T>(cmd: string, generation?: number, args?: Record<string, unknown>) =>
  generation === undefined && args === undefined
    ? invoke<T>(cmd)
    : invoke<T>(cmd, { ...args, generation });

export const indexApps = (generation?: number) =>
  searchInvoke<AppEntry[]>("index_apps", generation);

export const launchApp = (path: string) => invoke<void>("launch_app", { path });

/** Runs a program with arguments, for a user's own `/command`.
 *
 *  `args` is an argv array rather than a command line, so there is no shell to
 *  interpret `&&` or `|` — see `run_program` in `apps.rs` and `splitArgs` in
 *  `customCommands.ts`, which is what builds it. */
export const runProgram = (path: string, args: string[]) =>
  invoke<void>("run_program", { path, args });

export const openPath = (path: string) => invoke<void>("open_path", { path });

/** KB-8's three Explorer verbs. Each is a command rather than a program name
 *  and an argument list, because two of the three used to spell a path into a
 *  command line that `cmd` or `rundll32` split again — see `shellverbs.rs`. */
export const openTerminalAt = (dir: string) => invoke<void>("open_terminal_at", { dir });

export const openWithDialog = (path: string) => invoke<void>("open_with_dialog", { path });

export const revealInExplorer = (path: string) => invoke<void>("reveal_in_explorer", { path });

/**
 * KB-8's `app`, not running, `Shift+Enter`: the shell's `runas` verb, which is
 * what raises the UAC prompt.
 *
 * The prompt *is* the consent, so nothing is asked here first. Declining it
 * resolves rather than rejects — the user answered the question — so a caller
 * that awaits this must not announce anything on the way back. See
 * `launch_elevated` in `shellverbs.rs`.
 */
export const launchElevated = (path: string, args: string[] = []) =>
  invoke<void>("launch_elevated", { path, args });

/**
 * The default browser for `https`, and the switch that opens it private
 * (KB-8's web row, `Shift+Enter`).
 *
 * `flag` is `null` for a browser Flux does not have a switch for. That is an
 * answer rather than a failure: the caller opens an ordinary window and says
 * so, where a guessed switch would either be ignored or be taken as a file
 * name.
 */
export interface BrowserChoice {
  progid: string;
  program: string;
  flag: string | null;
}

export const defaultBrowser = () => invoke<BrowserChoice>("default_browser");

export const getRecentFiles = (generation?: number) =>
  searchInvoke<RecentFile[]>("get_recent_files", generation);

// Settings & Control Panel -------------------------------------------------

/** How a catalogue entry is invoked; crosses from the `type` field in
 *  `settings-index.json`. Never acted on in the frontend — it selects a glyph
 *  and a subtitle, and the launch goes back over the bridge by `id`. */
export type SettingKind = "ms-settings" | "cpl-canonical" | "cpl-file" | "shell-folder";

/** One Settings page or Control Panel applet the *current machine* can open —
 *  the catalogue is already filtered by build number and by the capability
 *  predicates (SI-41), so anything returned here is safe to offer. */
export interface SettingEntry {
  /** Stable slug; `set:<id>` is the ranking key (SI-2). */
  id: string;
  type: SettingKind;
  title: string;
  group: string;
  /** One of the fourteen category glyphs — never an extracted shell icon.
   *  Typed as the union `AppIcon` has geometry for; `settings_index.rs` only
   *  ever emits a name from `GROUPS`, and a Rust test holds the two lists
   *  together. */
  glyph: SettingGlyph;
  /** Breadcrumb for the subtitle, e.g. `["System", "Power & sleep"]`. */
  path: string[];
  /** Full alternative titles; matched at full weight (SI-38). */
  aliases: string[];
  /** Single words; matched at KEYWORD_WEIGHT (SI-38). */
  keywords: string[];
  /** The URI or command line, for the copy action. Display only. */
  command: string;
}

/** Why a settings launch did not happen. A named reason, so the notice the
 *  user reads can say something true — see `LaunchError` in `settings_index.rs`.
 *
 *  `retired` is SI-43: the entry has been dropped from the catalogue for the
 *  rest of the session, so the next `getSettingsIndex` will not return it and
 *  the user cannot pick the same dead row twice. */
export interface SettingLaunchError {
  reason: "unknown-setting" | "rejected" | "failed";
  id: string;
  detail?: string;
  retired?: boolean;
}

/** The reasons this build knows how to describe. Narrowed to the literals
 *  rather than to `string`: an unrecognised reason must fall out of the guard
 *  and take the generic message, not fall through a `switch` that has no arm
 *  for it and leave the user reading `Error: undefined`. */
const LAUNCH_REASONS: readonly SettingLaunchError["reason"][] = [
  "unknown-setting",
  "rejected",
  "failed",
];

/** True for the shape `open_setting` rejects with. A bridge rejection is
 *  `unknown` and may be anything — a serde failure crosses as a plain string —
 *  so the reason is checked against the closed list rather than assumed. */
export const isSettingLaunchError = (e: unknown): e is SettingLaunchError =>
  typeof e === "object" &&
  e !== null &&
  "reason" in e &&
  (LAUNCH_REASONS as readonly unknown[]).includes((e as { reason: unknown }).reason);

/** The catalogue, gated to this machine and minus anything this session has
 *  retired (SI-43). The first call probes the OS build, the hardware and
 *  System32, so it is not free. */
export const getSettingsIndex = (generation?: number) =>
  searchInvoke<SettingEntry[]>("get_settings_index", generation);

/** Opens one catalogue entry by id (SI-44). Rejects with a
 *  `SettingLaunchError`; the command waits up to ~1.5 s for an exit code, so it
 *  is slower to reject than it is to resolve. */
export const openSetting = (id: string) => invoke<void>("open_setting", { id });

// Usage --------------------------------------------------------------------

export type { Usage, UsageEntry } from "./frecency";

/** How often and how recently each result key was launched. Rejects only when
 *  the app data dir cannot be resolved; a missing or corrupt file reads empty. */
export const getUsage = () => invoke<Usage>("get_usage");

// Desktop widgets ----------------------------------------------------------

/** Opens or closes the desktop widget window. The config write is separate and
 *  the caller's: the window moving is what tells the user the switch took. */
export const setWidgets = (on: boolean) => invoke<void>("set_widgets", { on });

/** Remembers where one card was dragged to. Touches only that card's entry, so
 *  it cannot revert a setting changed while the card was on screen. */
export const setWidgetPosition = (card: string, x: number, y: number) =>
  invoke<void>("set_widget_position", { card, x, y });

/** Remembers how big one card was pulled. Same shape as the position write, and
 *  for the same reason: it touches only that card's entry. */
export const setWidgetScale = (card: string, scale: number) =>
  invoke<void>("set_widget_scale", { card, scale });

/** Gives this widget's window the card's click area. Physical pixels, relative
 *  to the window; `rect` is `[x, y, width, height]`. See `widget_shape.rs`. */
export const setWidgetShape = (
  shape: WidgetShape,
  radius: number,
  rect: [number, number, number, number],
) => invoke<void>("set_widget_shape", { shape, radius, rect });

/** Pins an app or unpins one, touching only that entry. The whole-config write
 *  `setConfig` does would post back a pin list the widget read when its window
 *  opened, undoing anything Settings changed in between. */
export const setPin = (path: string, pinned: boolean) =>
  invoke<void>("set_pin", { path, pinned });

/** Sets how many tiles fit across the launch strip. Touches only that field,
 *  for the same reason `setPin` does. */
export const setLaunchColumns = (columns: number) =>
  invoke<void>("set_launch_columns", { columns });

/** Dresses every widget. One value, every card. */
export const setWidgetTheme = (theme: string) => invoke<void>("set_widget_theme", { theme });

/** Why a theme file is not used — the `REFUSED_*` codes in `themes.rs`. */
export type ThemeRefusal =
  | "too-large"
  | "not-utf8"
  | "format-newer"
  | "format-unreadable"
  | "url-not-image-data"
  | "import"
  | "font-face-url";

/** A theme file from `%LocalAppData%\Flux\themes\` — see `themes.rs`. */
export interface UserTheme {
  /** `user:<file stem>`, which is what `widget_theme` stores. */
  id: string;
  name: string;
  hint: string;
  /** The built-in theme whose tokens apply underneath this one; Rust has
   *  already turned an unknown one into `slate`. */
  base: string;
  /** Empty when the file is refused. */
  css: string;
  /** The header's `format`, 1 when it has none. */
  format: number;
  /** Why the file is not used; null for a usable theme. */
  refused: ThemeRefusal | null;
}

export const listWidgetThemes = () => invoke<UserTheme[]>("list_widget_themes");

/** Broadcast when a file in the themes folder changes. Must match
 *  `THEMES_CHANGED_EVENT` in `themes.rs`. */
export const THEMES_CHANGED_EVENT = "flux:themes-changed";

/** Opens the themes folder in Explorer, seeding an example the first time. */
export const openThemesFolder = () => invoke<void>("open_themes_folder");

/** What `import_theme` did; see `Imported` in `theme_import.rs`. */
export type ImportedTheme =
  | { status: "cancelled" }
  | { status: "refused"; name: string; reason: ThemeRefusal }
  | { status: "imported"; id: string; name: string; file: string };

/** Shows the picker and imports the chosen theme; Rust never takes a path from the page. */
export const importTheme = () => invoke<ImportedTheme>("import_theme");

/** Broadcast by Rust whenever something a widget draws from has changed on
 *  disk. Must match `WIDGETS_CHANGED_EVENT` in `widgets.rs`. */
export const WIDGETS_CHANGED_EVENT = "flux:widgets-changed";

/** Turns the launch strip on its side. */
export const setLaunchVertical = (vertical: boolean) =>
  invoke<void>("set_launch_vertical", { vertical });

/** Which utilities the tools card draws. Read-modify-write on the Rust side, so
 *  a card holding a stale config cannot revert anything else. */
export const setWidgetTools = (tools: string[]) =>
  invoke<void>("set_widget_tools", { tools });

/** Whether the overlay is the foreground window; see `lib/hideOnBlur`. */
export const overlayInFront = () => invoke<boolean>("overlay_in_front");

/**
 * Changes the named settings and nothing else, in one step on the Rust side,
 * and answers with the config as it now is on disk. Unlike a read followed by
 * `setConfig`, a widget's own write cannot land in between and be undone.
 */
export const patchConfig = (patch: Partial<FluxConfig>) =>
  invoke<FluxConfig>("patch_config", { patch });

/** The weather card's Connect button, and Settings' way to take it back. */
export const setWeatherConnect = (on: boolean) =>
  invoke<void>("set_weather_connect", { on });

/** Reconciles the desktop windows with the config — a window per card that is
 *  switched on, and none for the rest. */
export const syncWidgets = () => invoke<void>("sync_widgets");

/** Opens Settings from a widget's context menu. */
export const openWidgetSettings = () => invoke<void>("open_widget_settings");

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

/**
 * The store's current view (WS-21, SI-6).
 *
 * Answered from the map the store maintains rather than by enumerating, so a
 * keystroke never pays for an `EnumWindows` pass — see `window_store.rs`, whose
 * measurement is why the store holds a map at all.
 *
 * `generation` is PA-33's epoch stamp, carried for the fallback path: an empty
 * store enumerates, and that is the one call worth abandoning when the
 * keystroke behind it has already been superseded.
 */
export const listWindows = (generation?: number) =>
  searchInvoke<WindowInfo[]>("list_windows", generation);

/**
 * The event the window store emits when its list changed (WS-21, SI-6).
 *
 * Half of a contract with `window_store.rs`, whose own test pins the same
 * literal; a rename on one side alone stops the list refreshing. The payload is
 * the new list, so a subscriber that only wants the windows need not call
 * `listWindows` again.
 */
export const WINDOWS_CHANGED_EVENT = "flux:windows-changed";

/**
 * Switch to a window through the verified chain (WS-5), re-resolving a handle
 * that went stale under the user by `identity_key` (WS-13).
 *
 * Rejects only with `WindowGone`, which is the one error meaning "your list is
 * stale"; everything else comes back as a `SwitchOutcome` the caller reports.
 */
export const switchToWindow = (hwnd: number, identityKey?: string) =>
  invoke<WindowSwitchOutcome>("switch_to_window", { hwnd, identityKey: identityKey ?? null });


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

// Media --------------------------------------------------------------------

/**
 * Whatever holds the machine's current media session — Spotify, a browser tab,
 * a video player. `null` is the ordinary "nothing is playing" answer rather
 * than a failure, and it is also what a session with no title reads as.
 */
export interface NowPlaying {
  title: string;
  /** Empty for the many sessions that carry no artist — a video, a browser
   *  tab — in which case the card draws one line instead of two. */
  artist: string;
  playing: boolean;
  /** What the session says it will accept. A live stream has no previous
   *  track, and drawing a live-looking button for one would be a lie. */
  can_next: boolean;
  can_previous: boolean;
  /** The AppUserModelID of whatever is playing, so "Paused" is attributable. */
  source: string;
  /** Where the track is and how long it runs, in seconds. Both 0 when the
   *  session publishes no timeline — a live stream, or an app that never
   *  reports one — in which case the card draws no progress line at all. */
  position_s: number;
  duration_s: number;
}

export const getNowPlaying = () => invoke<NowPlaying | null>("get_now_playing");

/**
 * The cover of whatever is playing, as a `data:` URL, or null when there is
 * none. Its own command rather than a field on `getNowPlaying`, because the two
 * change at completely different rates — see `media.rs`. Call it when the title
 * changes, not on every poll.
 */
export const getMediaArt = () => invoke<string | null>("get_media_art");

/**
 * The logo of a packaged app, by its AppUserModelID — the shape a media
 * session reports itself as. `null` for a Win32 session, which reports
 * something else entirely and gets no logo rather than a wrong one.
 */
export const getAppLogo = (aumid: string) =>
  invoke<string | null>("get_app_logo", { aumid });

/** "playpause" | "next" | "previous". Rejects when nothing is playing, and
 *  when the app that is playing refuses the request. */
export const mediaControl = (action: MediaAction) =>
  invoke<void>("media_control", { action });

export type MediaAction = "playpause" | "next" | "previous";

// Notes, to-dos and reminders ----------------------------------------------

/**
 * One line of the list. A task with no `due_ms` is a to-do; one with a time on
 * it is a reminder. There is no second kind of record — see `notes.rs`.
 */
export interface Task {
  id: string;
  text: string;
  done: boolean;
  /** Epoch milliseconds, absent when there is no time on it. */
  due_ms?: number;
  /** A colour tag by name — see `TASK_TAGS` in `WidgetCards`, which owns what
   *  the names mean. A name this build does not know draws no tag rather than
   *  failing, because the file is hand-editable. */
  tag?: string;
}

export interface Notes {
  tasks: Task[];
  note: string;
}

export const getNotes = () => invoke<Notes>("get_notes");

/** Writes the whole list. Safe as a whole-blob write, unlike the config:
 *  exactly one window ever draws this file. */
export const setNotes = (notes: Notes) => invoke<void>("set_notes", { notes });

// Clipboard history --------------------------------------------------------
// The backend of the `//` clipboard view. Capture is off until
// `clipboardSetCapture(true)`, and nothing an app marked as excluded ever
// reaches these calls — the filtering happens before a payload is fetched.

/** One row of the clipboard list. Deliberately light: the full text and the
 *  full-size image stay on disk until `clipboardGet` asks for them. */
export interface ClipRow {
  id: string;
  created_ms: number;
  last_used_ms: number;
  use_count: number;
  pinned: boolean;
  /** The exe that owned the clipboard, base name only. Often absent. */
  source_exe: string | null;
  source_title: string | null;
  /** Which payload classes this item carries: "text" | "rich" | "files" |
   *  "image". They are independent — a copy from Word has three. */
  kinds: string[];
  /** The first ~240 characters, for the row. Never the whole payload. */
  preview: string;
  files: string[] | null;
  /** A `data:image/jpeg;base64,…` thumbnail, when there is an image class. */
  thumb: string | null;
  width: number | null;
  height: number | null;
  bytes: number;
  /** Either badge fired, for a caller that only draws one. */
  truncated: boolean;
  /** A size cap threw part of the payload away: badge "truncated", and paste
   *  is refused — what Flux holds is not what was copied. */
  truncated_by_cap: boolean;
  /** The capture deadline skipped a later class: badge "partial". Paste is
   *  still allowed, because every class that is here is whole. */
  truncated_by_deadline: boolean;
  /** A payload went missing or will not decrypt: the row reads "content
   *  unavailable" and paste is refused. */
  unavailable: boolean;
}

/**
 * What Quick Look reads: one item at the size of a pane rather than the size of
 * the payload.
 *
 * `ClipContent` is the paste path's read and is unbounded by design — 8 MiB of
 * text, a rich blob nothing on screen consumes, a 64 MiB PNG as base64. Moving
 * the selection through the list must not ask for that on every row.
 */
export interface ClipPreview {
  id: string;
  /** Capped at 16 KiB by the backend, whatever the payload holds. */
  text: string | null;
  /** That cap cut the text. Not a reason to refuse a paste — the store still
   *  holds the whole of it. */
  text_truncated: boolean;
  files: string[] | null;
  /** A `data:` URL: the stored thumbnail, or a small full-size image for a row
   *  that has no thumbnail. */
  image: string | null;
  /** There is an image and it was too large to send: the pane says so. */
  image_too_large: boolean;
  truncated: boolean;
  truncated_by_cap: boolean;
  truncated_by_deadline: boolean;
  unavailable: boolean;
}

/** The whole of one item, for paste. Quick Look reads `ClipPreview` instead. */
export interface ClipContent {
  id: string;
  text: string | null;
  /** "html" | "rtf", when there is a rich class. */
  rich_kind: string | null;
  rich: string | null;
  files: string[] | null;
  /** `data:image/png;base64,…` at full size; absent when only the thumbnail
   *  was kept. */
  image: string | null;
  truncated: boolean;
  /** Paste is refused for this one; `clipboardWrite` rejects it. */
  truncated_by_cap: boolean;
  truncated_by_deadline: boolean;
  unavailable: boolean;
}

export interface ClipCounters {
  captured: number;
  deduped: number;
  dropped_by_marker: number;
  dropped_by_source: number;
  dropped_self_write: number;
  dropped_lock_busy: number;
  truncated_by_deadline: number;
  lock_hold_max_ms: number;
  lock_hold_over_target: number;
  lock_hold_over_ceiling: number;
  evicted: number;
  full_of_pins: boolean;
}

export interface ClipStatus {
  enabled: boolean;
  items: number;
  pinned: number;
  used_bytes: number;
  pinned_bytes: number;
  budget_bytes: number;
  /** Clipboard-change messages handled since start. */
  updates: number;
  counters: ClipCounters;
  /** Whether Windows' own Win+V history is on, so Settings can say so. Flux
   *  never changes it. */
  windows_history: boolean | null;
}

/** Pinned first, then most recently used. An empty query lists everything. */
export const clipboardList = (query?: string, limit?: number, generation?: number) =>
  searchInvoke<ClipRow[]>("clipboard_list", generation, { query, limit });

export const clipboardGet = (id: string) =>
  invoke<ClipContent>("clipboard_get", { id });

/** CL-17's Quick Look read — capped text, no rich class, the thumbnail rather
 *  than the full image. `clipboardGet` is the paste path's. */
export const clipboardPreview = (id: string) =>
  invoke<ClipPreview>("clipboard_preview", { id });

/** Rejects with "you have pinned as much as Flux will hold" past the pinned
 *  ceiling. Pinned items are never evicted. */
export const clipboardPin = (id: string, pinned: boolean) =>
  invoke<void>("clipboard_pin", { id, pinned });

export const clipboardDelete = (id: string) =>
  invoke<void>("clipboard_delete", { id });

/** Deletes everything, pinned items included. Confirm before calling. */
export const clipboardClear = () => invoke<void>("clipboard_clear");

/** Puts an item back on the clipboard and marks the write as Flux's own so it
 *  is not re-captured. Returning focus and sending Ctrl+V are the caller's.
 *  `plainText` writes text only. */
export const clipboardWrite = (id: string, plainText?: boolean) =>
  invoke<void>("clipboard_write", { id, plainText });

/** Turns capture on or off within one event-loop turn, and optionally deletes
 *  everything already stored in the same action. */
export const clipboardSetCapture = (enabled: boolean, deleteExisting?: boolean) =>
  invoke<void>("clipboard_set_capture", { enabled, deleteExisting });

/** Exe base names — no paths, no globs; anything else is dropped. */
export const clipboardSetExclusions = (exclude: string[]) =>
  invoke<void>("clipboard_set_exclusions", { exclude });

/**
 * Each setting is left alone unless it is named. Passing no `maxAgeDays` means
 * "not saying" rather than "no limit" — saving the budget alone used to wipe
 * the age policy — so clearing it is `clearMaxAge: true`, which is the
 * "Until I delete it" option.
 */
export const clipboardSetRetention = (
  budgetBytes?: number,
  maxAgeDays?: number,
  clearMaxAge?: boolean,
  maxItems?: number,
) =>
  invoke<void>("clipboard_set_retention", {
    budgetBytes,
    maxAgeDays,
    clearMaxAge,
    maxItems,
  });

/** 05, §4.4's "Store images" and "Store file lists". Either may be omitted,
 *  which leaves that one as it was. */
export const clipboardSetClasses = (storeImages?: boolean, storeFiles?: boolean) =>
  invoke<void>("clipboard_set_classes", { storeImages, storeFiles });

export const clipboardStatus = () => invoke<ClipStatus>("clipboard_status");

/**
 * The back half of CL-18: return focus to the prior window and send Ctrl+V.
 *
 * Deliberately *not* one call with the clipboard write. CL-18 orders the steps
 * write → hide → focus → paste, and the split is what makes its failure rule
 * implementable: a write that fails happens while the overlay is still up, so
 * it reaches the red strip and the user has lost nothing, while everything from
 * the hide onwards has no surface left and reports through FR-4 instead.
 *
 * The caller's contract is therefore: `priorWindow`, `clipboardWrite`,
 * `hideAndSettle`, then this. Hiding before taking the foreground is WS-7's one
 * documented exception (FR-2) — Flux is relinquishing the foreground, not
 * claiming it, and the overlay must be gone before the paste target comes
 * forward. The handle is read *first* and passed in because `hide()` clears
 * FR-1's record, so by this point there is nothing left to look up.
 *
 * Rejects with the sentence the user should read; Rust has already raised the
 * tray tooltip and queued the same sentence for the next showing (FR-4), so a
 * caller with nowhere left to report may log and move on.
 */
export const pasteIntoPrior = (hwnd: number) => invoke<void>("paste_into_prior", { hwnd });

/**
 * The window that had the foreground when the overlay was summoned (FR-1), or
 * null when nothing was recorded — Flux was already in front, which is the
 * second press of the hotkey.
 *
 * A bare handle, because both things the exe is wanted for — FR-4's "could not
 * paste into Notepad" and SN-11's deny-list — re-derive it at the moment they
 * need it, which is also the moment it is true.
 */
export const priorWindow = () => invoke<number | null>("prior_window");

/** The clipboard store's own change signal, so an open clipboard view refreshes
 *  when a copy lands or an item is deleted from elsewhere. */
export const CLIPBOARD_CHANGED_EVENT = "clipboard://changed";

// Audio devices and quick toggles ------------------------------------------
//
// Spec 04, AU-1 … AU-6 and QT-1 … QT-4; `audio_devices.rs` and `toggles.rs`.

export type AudioDirection = "render" | "capture";

/** The three default-device slots Windows keeps. A switch sets all three
 *  unless the user has asked to keep a separate communications device. */
export type AudioRole = "console" | "multimedia" | "communications";

export interface AudioEndpoint {
  /** The `IMMDevice` id — stable across reboots and across renames, so it and
   *  not the name is what the `act:audio.default:<id>` key is built on. */
  id: string;
  name: string;
  /** The adapter, shown as the subtitle. Empty when the device publishes
   *  none, which is not worth drawing an empty line for. */
  adapter: string;
  direction: AudioDirection;
  default_console: boolean;
  default_multimedia: boolean;
  default_communications: boolean;
}

export interface AudioDevices {
  endpoints: AudioEndpoint[];
  /** False when `IPolicyConfig` is not on this build of Windows (AU-2). Rows
   *  then leave the ranked pool entirely and open `ms-settings:sound`. */
  switching_available: boolean;
}

/** What one switch did. `partial` is its own case on purpose: a machine with
 *  media on the new device and calls still on the old one is a confusing
 *  state, and AU-3 requires the user be told which half took. */
export type SwitchOutcome =
  | { status: "switched"; device: string; roles: AudioRole[] }
  | {
      status: "partial";
      device: string;
      applied: AudioRole[];
      failed: AudioRole[];
      message: string;
    }
  | { status: "failed"; device: string; message: string }
  | { status: "gone"; device: string; message: string }
  | { status: "unsupported"; message: string; open_uri: string };

/** Every active endpoint, both directions, plus whether switching works here.
 *  A COM round-trip, so it is called on overlay show and cached rather than
 *  on a keystroke (SI-19). */
export const listAudioDevices = () =>
  invoke<AudioDevices>("list_audio_devices");

/** Sets the default device. `roles` omitted means all three (AU-3). */
export const setDefaultAudioDevice = (id: string, roles?: AudioRole[]) =>
  invoke<SwitchOutcome>("set_default_audio_device", {
    id,
    roles: roles ?? null,
  });

/** The cycle hotkey's action (AU-5). `null` means there was nothing to cycle
 *  to — a single-device machine stays silent rather than firing a balloon
 *  that claims a change. */
export const cycleOutputDevice = () =>
  invoke<SwitchOutcome | null>("cycle_output_device");

export type ToggleGroup =
  | "radio"
  | "appearance"
  | "power_plan"
  | "experimental";

export interface ToggleInfo {
  /** `"wifi"`, `"bluetooth"`, `"dark_mode"`, `"night_light"`,
   *  `"focus_assist"`, or `"power_plan:<scheme guid>"` — the parameterised
   *  form, keyed on the GUID so renaming a scheme keeps its history. */
  id: string;
  label: string;
  group: ToggleGroup;
  /** `null` when the state could not be read. Never drawn as "off", which
   *  would be a lie the user might act on. */
  on: boolean | null;
  available: boolean;
  /** QT-4: goes in the tile's `title` and `aria-describedby`, exactly as the
   *  mic button already does when there is no capture device. */
  unavailable_reason: string | null;
}

export type ToggleOutcome =
  | { status: "ok"; id: string; on: boolean }
  | { status: "denied"; id: string; message: string }
  | { status: "unsupported"; id: string; message: string }
  | { status: "disabled_for_session"; id: string; message: string }
  | { status: "failed"; id: string; message: string };

/** Every toggle with its state and, when it cannot be used, why (QT-1, QT-4). */
export const listToggles = () => invoke<ToggleInfo[]>("list_toggles");

/** Sets one toggle. `on` is ignored for a power plan — choosing the scheme is
 *  the action. Never confirms, always reports (QT-4). */
export const setToggle = (id: string, on: boolean) =>
  invoke<ToggleOutcome>("set_toggle", { id, on });

/** What Settings → Diagnostics shows for the audio half (AU-2). The probe runs
 *  once at startup, so this is a read of a cached fact and not a COM call. */
export interface AudioDiagnostics {
  switching_available: boolean;
  /** The HRESULT message from the failed probe, when there was one. */
  probe_error: string | null;
  /** `RtlGetVersion`'s build number — the number that identifies *which*
   *  Windows stopped answering, when a future one does. */
  windows_build: number;
  /** Counted rather than listed: Diagnostics is a screenshot people paste into
   *  an issue, and device names are the user's hardware. */
  endpoint_count: number;
}

export const audioDiagnostics = () =>
  invoke<AudioDiagnostics>("audio_diagnostics");

/** One thing that went wrong with an undocumented blob (QT-2). The build and
 *  the length are exactly the data needed to fix the layout later. */
export interface ToggleDiagnostic {
  toggle: string;
  reason: string;
  windows_build: number;
  blob_len: number;
}

export const togglesDiagnostics = () =>
  invoke<ToggleDiagnostic[]>("toggles_diagnostics");

// -- Diagnostics (PA-31, PA-49, PA-50, PA-51) -------------------------------

/** PA-29's memory reading and the rest of what Settings → Diagnostics shows.
 *  Private working set, summed over `flux.exe` and its `msedgewebview2.exe`
 *  children — attributing only the host would report about a third of it. */
export interface ProcessStats {
  host_bytes: number;
  webview_bytes: number;
  total_bytes: number;
  process_count: number;
  log_bytes: number;
  uptime_ms: number;
  version: string;
  /** PA-31's build SHA, from `build.rs`; `unknown` where there was no git. */
  commit: string;
}

export const processStats = () => invoke<ProcessStats>("process_stats");

/** PA-51's Markdown block, ready for the clipboard. The perf numbers are passed
 *  *in* because their ring buffers live here — see `lib/perf.ts`. */
export const copyDiagnostics = (perf: PerfReport) =>
  invoke<string>("copy_diagnostics", { perf });

/** PA-51's "Open log folder". */
export const openLogFolder = () => invoke<void>("open_log_folder");

/**
 * PA-49: which view is on screen, so a rebuilt window comes back to it.
 *
 * The string is `FluxView`, but typed as a plain string here to keep this
 * module free of a dependency on `openView.ts` — which imports this one.
 */
export const setCurrentView = (view: string) => invoke<void>("set_current_view", { view });

/**
 * PA-51's bundle: the diagnostics written to a file rather than the clipboard.
 * Resolves with the full path it wrote. **It is written, never sent** (PR-7).
 *
 * `report` is the text ST-16's preview put on screen. The backend no longer
 * assembles its own copy: a second reading of the clock, the counters and the
 * log tail would write a document the user never saw.
 *
 * Called through the same `invoke` as everything else, so a build whose backend
 * does not carry the command rejects with Tauri's own "not allowed"/"not found"
 * string — which the Diagnostics page shows verbatim beside the button rather
 * than pretending the bundle was saved.
 */
export const saveDiagnosticsBundle = (path: string, report: string) =>
  invoke<string>("save_diagnostics_bundle", { path, report });

/**
 * ST-16's "a path the user picks", as its own call.
 *
 * Separate from the write so the preview can sit between them: pick a path,
 * read the report, show it, write it. Resolves `null` when the dialog was
 * cancelled, which is an answer rather than a failure.
 */
export const pickBundlePath = () => invoke<string | null>("pick_bundle_path");

/** ST-17's Logs row: the last `lines` log lines, already PA-47-redacted. */
export const logTail = (lines = 200) => invoke<string[]>("log_tail", { lines });

/** ST-17's Capture row. */
export interface CaptureDiagnostics {
  wgc_available: boolean;
  /** Always false before the packaged build (PA-24). */
  border_suppression: boolean;
  failures: number;
}

export const captureDiagnostics = () => invoke<CaptureDiagnostics>("capture_diagnostics");

/** ST-17's Reset row. Resolves with the config Rust wrote. */
export const resetConfig = () => invoke<FluxConfig>("reset_config");

/** ST-15's "Open the data folder" — the data root, not the log folder. */
export const openDataFolder = () => invoke<void>("open_data_folder");

/**
 * PR-2 / ST-15: §7.2's inventory with the sizes Rust read from disk just now.
 *
 * The paths come from Rust rather than being restated here, because PR-2's
 * whole point is that there is one table — a second copy in TypeScript is the
 * drift the requirement exists to catch.
 */
export interface DataEntry {
  /** Stable key the page joins its prose columns onto. */
  id: string;
  what: string;
  path: string;
  bytes: number;
  exists: boolean;
}

export const dataInventory = () => invoke<DataEntry[]>("data_inventory");

/** PR-3. Names what went and what would not go. */
export interface WipeReport {
  removed: string[];
  failed: string[];
  /**
   * The defaults the wipe wrote in place of the deleted config. `null` when the
   * rewrite itself failed, in which case the reason is in `failed`.
   */
  config: FluxConfig | null;
}

export const wipeAllData = () => invoke<WipeReport>("wipe_all_data");

/** ST-15's network line. */
export interface NetworkPolicy {
  updater_origin: string;
  hosts: string[];
  /** PR-8's kinds of outbound request, from `netpolicy::OUTBOUND`. Read rather
   *  than restated, so the page cannot claim a policy the build does not have. */
  outbound: OutboundKind[];
}

/** One row of PR-8's list. */
export interface OutboundKind {
  id: string;
  what: string;
  when: string;
  hosts: string[];
  user_initiated: boolean;
}

export const networkPolicy = () => invoke<NetworkPolicy>("network_policy");

/**
 * The one channel Rust announces a completed background action on (AU-5, FR-4).
 *
 * `clipboard://notice` is the clipboard half of the same idea. Both carry a
 * plain string and neither summons the overlay: the point of the audio-cycle
 * key is that it is instant, so it says what it did and leaves the user where
 * they were.
 */
export const NOTICE_EVENTS = ["flux://notice", "clipboard://notice"] as const;

/** PA-46's live log-level change: "info", "debug", "trace", or any
 *  `EnvFilter` directive. Takes effect without a restart. */
export const setLogLevel = (level: string) =>
  invoke<void>("set_log_level", { level });

/** PA-50: whether there is a crash the user has not been told about. */
export interface CrashNotice {
  at_ms: number;
  unacknowledged: boolean;
  count: number;
}

export const crashNotice = () => invoke<CrashNotice>("crash_notice");

/** Dismissal, so reopening Settings is quiet. */
export const acknowledgeCrash = (atMs: number) =>
  invoke<void>("acknowledge_crash", { atMs });

/** PA-48's acceptance: panics a worker thread so the crash file, the log line
 *  and the "the app is still usable" half can be exercised by hand.
 *
 *  Registered under `#[cfg(debug_assertions)]`, so in a release build this
 *  rejects with "command not found" rather than doing anything. Nothing in the
 *  UI calls it; it is here so the command exists on this side of the bridge
 *  too, where a developer can reach it from the console. */
export const debugPanicWorker = () => invoke<string>("debug_panic_worker");
// ---------------------------------------------------------------------------
// Snippets — section 04 §3, section 02 SI-16 and SI-17
// ---------------------------------------------------------------------------

/** One snippet, exactly as `snippets.rs` stores it. */
export interface Snippet {
  id: string;
  /** What you type to fire it. Empty = overlay-only, no hook involvement. */
  trigger: string;
  /** Human name, shown in the overlay list; falls back to the trigger. */
  name: string;
  body: string;
  case_sensitive: boolean;
  /** Fire only after a delimiter, so `addr` inside `readdress` does not. */
  word_boundary: boolean;
  enabled: boolean;
  created_ms: number;
  last_used_ms: number;
  use_count: number;
}

/** What the Espanso importer changed, per snippet (SN-4). */
export interface SnippetImportNote {
  trigger: string;
  note: string;
}

export interface SnippetImportReport {
  imported: number;
  skipped: number;
  notes: SnippetImportNote[];
}

/**
 * The result of asking to expand (SN-9, SN-10).
 *
 * `needsFill` is not a failure: SN-3's named placeholders are prompted for, one
 * at a time, in order of first appearance, and the overlay answers by calling
 * again with `fills`. Modelling the question as a successful outcome is what
 * keeps it out of the notify channel, which is for things that went wrong.
 */
export type ExpandOutcome =
  | { outcome: "expanded"; chars: number }
  | { outcome: "needsFill"; names: string[] }
  | { outcome: "excluded"; reason: string }
  | { outcome: "copied" };

export const snippetsList = () => invoke<Snippet[]>("snippets_list");

export const snippetsGet = (id: string) =>
  invoke<Snippet | null>("snippets_get", { id });

/** Create or update. Rejects on SN-1's trigger collision and SN-2's bounds,
 *  with the message the editor shows inline. */
export const snippetsUpsert = (snippet: Snippet) =>
  invoke<Snippet>("snippets_upsert", { snippet });

export const snippetsDelete = (id: string) =>
  invoke<void>("snippets_delete", { id });

/** SN-4: the stored shape, as a string for the user to save. */
export const snippetsExport = () => invoke<string>("snippets_export");

/**
 * ST-12's export, in two halves for the reason `pick_bundle_path` is separate
 * from `save_diagnostics_bundle`: `null` is a cancelled picker, which is an
 * answer and not a failure, and the write is Rust's so the frontend never
 * builds a blob URL it has to revoke.
 */
export const pickSnippetsExportPath = () =>
  invoke<string | null>("pick_snippets_export_path");

/** Writes the store's own serialisation to `path`, and returns it. */
export const writeSnippetsExport = (path: string) =>
  invoke<string>("write_snippets_export", { path });

/** SN-4: accepts a Flux export or an Espanso `.yml`, and reports the mapping. */
export const snippetsImport = (text: string) =>
  invoke<SnippetImportReport>("snippets_import", { text });

/**
 * SN-9's primary verb: resolve, return focus to the window the user was in
 * (FR-2), and type or paste the body there.
 *
 * The overlay must already have hidden and awaited `HIDE_SETTLED_EVENT` before
 * calling this — FR-2 step 1 is the frontend's, because the awaited event is.
 */
export const snippetsExpand = (id: string, fills: Record<string, string>, hwnd: number) =>
  invoke<ExpandOutcome>("snippets_expand", { id, fills, hwnd });

/**
 * Which named fills a snippet still wants, without injecting anything (SN-3).
 *
 * The fill loop runs *before* the overlay hides, because a prompt shown after
 * it would be a prompt on a window that is no longer on screen — so the loop
 * asks this, and `snippetsExpand` is called once, at the end, with the answers.
 */
export const snippetsNeedsFill = (id: string, fills: Record<string, string>) =>
  invoke<string[]>("snippets_needs_fill", { id, fills });

/** SN-9's `Ctrl+Enter`: the resolved body on the clipboard, nothing typed. */
export const snippetsCopy = (id: string, fills?: Record<string, string>) =>
  invoke<ExpandOutcome>("snippets_copy", { id, fills });

/** SN-11's one-click "Disable in terminals"; returns the new exclusion list. */
export const snippetsTerminalPreset = () =>
  invoke<string[]>("snippets_terminal_preset");

/** The one-line message §3.4 queues for the next showing, taken once. */
export const snippetsTakeNotice = () =>
  invoke<string | null>("snippets_take_notice");

/**
 * FR-1: forget the window the overlay was summoned in front of.
 *
 * Called from `hide.ts` on every dismissal, because the record belongs to one
 * showing and this is where a showing ends.
 */
export const clearPriorWindow = () => invoke<void>("clear_prior_window");
