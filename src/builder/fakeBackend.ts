/**
 * A stand-in for Flux's Tauri backend, so the real launcher and widgets run in
 * a plain browser with sample data. The review page uses it for screenshots;
 * the theme builder (plan 5) will use it for its live preview.
 *
 * Icons are generated, never real app logos, because this page is published.
 */
import type {
  AppEntry,
  AudioDevices,
  AudioState,
  FluxConfig,
  ImportedTheme,
  NowPlaying,
  Notes,
  RecentFile,
  Stats,
  ToggleGroup,
  ToggleInfo,
  UserTheme,
  WindowInfo,
} from "../lib/commands";
import type { Usage } from "../lib/frecency";
import { NO_THEME_STATUS, type ThemeStatus } from "../lib/themeStatus";
import type { Preview } from "../lib/preview";
import { wallpaperCrop } from "./sampleWallpaper";

export type FakeOptions = {
  /** A widget theme id, or "surface" for the launcher's own surface. */
  theme: string;
  layout?: "workbench" | "sheet";
  motion?: string;
  /** Starts with the launcher hidden. */
  hidden?: boolean;
  /** Space opens Quick Look whatever the query, for the preview shots. */
  quicklookSpaceAlways?: boolean;
  /** What `list_widget_themes` answers; `theme` can then be `user:<stem>`. */
  userThemes?: UserTheme[];
  /** What `import_theme` answers; cancelled by default. */
  importResult?: ImportedTheme;
  highContrast?: "auto" | "always";
  /** What `theme_status` answers; safe mode off and nothing disabled by default. */
  themeStatus?: ThemeStatus;
  /** Builder frames only: `window.isTauri`, the Liquid wallpaper and the
   *  window plugin's sizes, so Liquid previews as it does in Flux. Off for the
   *  review page, whose baselines were captured without them. */
  asTauri?: boolean;
};

const PIN_NAMES = [
  "Claude",
  "ChatGPT",
  "Google Chrome",
  "WhatsApp",
  "Git CMD",
  "VLC media player",
  "File Explorer",
  "Visual Studio Code",
  "Antigravity",
];

const pinPath = (name: string) => `C:\\P\\${name}.lnk`;

/** Shortcuts whose app has a window open in `list_windows`, so the running
 *  dots and the workspace pips have something to show. */
const RUNNING_TARGETS: Record<string, string> = {
  Claude: "C:\\x\\claude.exe",
  "File Explorer": "C:\\x\\explorer.exe",
};

/** A rounded square in a colour picked from the name, with its first letter. */
export function neutralIcon(name: string): string {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const hue = hash % 360;
  const letter = name.trim().charAt(0).toUpperCase() || "?";
  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' width='64' height='64'>` +
    `<rect width='64' height='64' rx='14' fill='hsl(${hue} 55% 45%)'/>` +
    `<text x='32' y='42' font-family='Segoe UI, sans-serif' font-size='30' ` +
    `font-weight='700' fill='white' text-anchor='middle'>${letter}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

const SAMPLE_PLACE = "Springfield";

/** Open-Meteo's two answers, in its own shape, for the weather card. Times are
 *  the place's local time on the review suite's frozen date, 2026-12-14 18:49,
 *  so the forecast strip starts at 7pm. */
export function sampleWeather(url: string): unknown {
  if (url.includes("geocoding-api.open-meteo.com")) {
    return { results: [{ name: SAMPLE_PLACE, latitude: 40, longitude: -89 }] };
  }
  const time = Array.from({ length: 48 }, (_, i) => {
    const hour = String(i % 24).padStart(2, "0");
    return `2026-12-${i < 24 ? 14 : 15}T${hour}:00`;
  });
  return {
    current: {
      time: "2026-12-14T18:45",
      temperature_2m: 7.2,
      weather_code: 2,
      apparent_temperature: 4.6,
      wind_speed_10m: 14.3,
      relative_humidity_2m: 71,
    },
    hourly: { time, temperature_2m: time.map((_, i) => 9 - Math.abs(i - 14) * 0.5) },
    daily: { temperature_2m_max: [10.4], temperature_2m_min: [2.1] },
  };
}

/** A generated sleeve, as the `data:` URL `get_media_art` answers with, so the
 *  record and the wash behind the card have colours to show. */
const SAMPLE_COVER =
  "data:image/svg+xml," +
  encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' width='120' height='120'>` +
      `<defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'>` +
      `<stop offset='0' stop-color='#d9480f'/><stop offset='1' stop-color='#5f3dc4'/>` +
      `</linearGradient></defs><rect width='120' height='120' fill='url(#g)'/></svg>`,
  );

/** Playing, but at a fixed point: the fake answers every poll the same, so the
 *  position line never moves between screenshots. */
const SAMPLE_TRACK: NowPlaying = {
  title: "Sample Track",
  artist: "Sample Artist",
  playing: true,
  can_next: true,
  can_previous: true,
  source: "C:\\x\\player.exe",
  position_s: 83,
  duration_s: 215,
};

const SAMPLE_NOTES_MD = [
  "# Project notes",
  "",
  "Plans for the **spring release**, kept short.",
  "",
  "## This week",
  "",
  "- Finish the design review",
  "- Send the weekly update",
  "- Book a meeting room",
  "",
  "> Ship the small things first.",
  "",
  "Run `npm test` before every push.",
].join("\n");

/** Quick Look's answer for a recent file: rendered Markdown for `notes.md`,
 *  plain text for any other file, and a listing for a folder. Dated on the
 *  review suite's frozen day, so the metadata line never changes. */
export function samplePreview(path: string): Preview {
  const name = path.split("\\").pop() ?? path;
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  const isDir = extension === "";
  const modified = new Date("2026-12-14T16:30:00").getTime();
  const text = extension === "md" ? SAMPLE_NOTES_MD : `Sample contents of ${name}.`;
  const meta = {
    path,
    name,
    extension,
    size_bytes: isDir ? 0 : text.length,
    created_ms: modified,
    modified_ms: modified,
    accessed_ms: modified,
    read_only: false,
    hidden: false,
    system: false,
    is_dir: isDir,
    icon_data_url: null,
    product_name: null,
    product_version: null,
  };
  const slice = {
    body: text,
    tail: null,
    truncated_head: false,
    truncated_tail: false,
    omitted_bytes: 0,
    total_bytes: text.length,
  };
  if (isDir) {
    return {
      meta,
      body: {
        type: "folder",
        entries: [
          { name: "notes.md", is_dir: false, size_bytes: SAMPLE_NOTES_MD.length, modified_ms: modified },
          { name: "Drafts", is_dir: true, size_bytes: null, modified_ms: modified },
        ],
        total: 2,
      },
    };
  }
  return {
    meta,
    body:
      extension === "md"
        ? { type: "markdown", ...slice }
        : { type: "text", ...slice, language_hint: null },
  };
}

/** A complete config: every page of Settings reads some field of it. Where
 *  the sample has no opinion, the value is Flux's own default (config.rs). */
export function sampleConfig(o: FakeOptions): FluxConfig {
  const followsWidgets = o.theme !== "surface";
  return {
    schema: 2,
    onboarded: true,
    hotkey: "Alt+A",
    accent: "flux",
    surface: "noir",
    layout: o.layout ?? "workbench",
    motion: o.motion ?? "instant",
    autostart: false,
    live_window_previews: false,
    widgets: true,
    widget_pos: {},
    widget_scale: {},
    widget_cards: [],
    widget_theme: followsWidgets ? o.theme : "noir",
    widget_tools: ["calculator", "terminal", "snipping", "task_manager"],
    launch_vertical: false,
    launch_columns: 8,
    weather_place: SAMPLE_PLACE,
    weather_connect: true,
    opacity: 0.7,
    pins: PIN_NAMES.map(pinPath),
    workspaces: [
      { name: "Code", icon: "code", apps: ["Visual Studio Code", "Git CMD", "Claude"].map(pinPath) },
      { name: "Research", icon: "work", apps: ["Claude", "File Explorer"].map(pinPath) },
      { name: "Web", icon: "web", apps: ["Google Chrome", "ChatGPT"].map(pinPath) },
    ],
    commands: [],
    clipboard_enabled: false,
    clipboard_budget_bytes: 1024 * 1024 * 1024,
    clipboard_max_age_days: null,
    clipboard_exclude: ["keepass.exe"],
    clipboard_hotkey: "Ctrl+Alt+V",
    audio_keep_comms_device: false,
    audio_favourites: [],
    audio_cycle_hotkey: "Ctrl+Alt+O",
    safe_mode_hotkey: "",
    quick_toggles: ["wifi", "bluetooth", "dark_mode"],
    quick_toggles_experimental: false,
    dark_mode_apps_only: false,
    sidebar: [],
    quicklook_space_always: o.quicklookSpaceAlways ?? false,
    snippets_expand_enabled: false,
    snippets_exclude: [],
    snippets_exclude_is_allowlist: false,
    high_contrast: o.highContrast ?? "auto",
    clipboard_store_images: true,
    clipboard_store_files: true,
    clipboard_max_items: 10_000,
    show_over_fullscreen: false,
    launcher_follows_widgets: followsWidgets,
    sources: { apps: true, settings: true, snippets: true, web: true, windows: true },
  };
}

function sampleAnswers(o: FakeOptions): Record<string, unknown> {
  const now = Date.now();
  const apps = PIN_NAMES.map((name) => {
    const path = pinPath(name);
    const target = RUNNING_TARGETS[name] ?? path;
    return { name, path, target, icon: neutralIcon(name), kind: "win32" } satisfies AppEntry;
  });
  // Local wall-clock times, read against the review suite's frozen date of
  // 2026-12-14 18:49: one line overdue, one due in two days.
  const at = (local: string) => new Date(local).getTime();
  const userThemes: UserTheme[] = o.userThemes ?? [];
  const notes: Notes = {
    tasks: [
      { id: "t1", text: "Send the weekly update", done: false, due_ms: at("2026-12-14T09:00:00"), tag: "red" },
      { id: "t2", text: "Review the design draft", done: false, due_ms: at("2026-12-16T10:00:00") },
      { id: "t3", text: "Book a meeting room", done: false, tag: "blue" },
      { id: "t4", text: "Renew library books", done: false },
      { id: "t5", text: "Water the plants", done: true },
    ],
    note: "Bring the charger and the spare notebook.",
  };
  const recents = (
    [
      ["Q3 report.docx", "C:\\Users\\me\\Documents\\Q3 report.docx", "file", 12],
      ["Projects", "C:\\Users\\me\\Documents\\Projects", "folder", 58],
      ["budget.xlsx", "C:\\Users\\me\\Documents\\budget.xlsx", "file", 62],
      ["Screenshots", "C:\\Users\\me\\Pictures\\Screenshots", "folder", 125],
      ["notes.md", "C:\\Users\\me\\Documents\\Projects\\notes.md", "file", 140],
    ] as const
  ).map(
    ([name, path, kind, mins]) =>
      ({
        name,
        path,
        kind,
        icon: kind === "file" ? neutralIcon(name.split(".").pop() ?? name) : null,
        last_used_ms: now - mins * 60000,
      }) satisfies RecentFile,
  );
  const win = (hwnd: number, title: string, exe_name: string, minimized = false): WindowInfo => ({
    hwnd,
    pid: hwnd,
    exe: `C:\\x\\${exe_name}`,
    exe_name,
    aumid: null,
    title,
    class_name: "X",
    icon: neutralIcon(title),
    monitor_id: "m1",
    rect: [0, 0, 1280, 800],
    window_rect: [0, 0, 1280, 800],
    monitor: [0, 0, 1920, 1080],
    off_screen: false,
    minimized,
    maximized: false,
    cloaked: false,
    on_current_desktop: true,
    desktop_id: null,
    restricted: false,
    last_focused_at: 0,
    z_order: hwnd,
    identity_key: `k${hwnd}`,
  });
  const toggle = (id: string, label: string, group: ToggleGroup, on: boolean): ToggleInfo => ({
    id,
    label,
    group,
    on,
    available: true,
    unavailable_reason: null,
  });
  return {
    get_config: sampleConfig(o),
    index_apps: apps,
    get_recent_files: recents,
    list_windows: [
      win(11, "Claude", "claude.exe"),
      win(12, "Windows PowerShell", "powershell.exe", true),
      win(13, "Projects - File Explorer", "explorer.exe"),
      win(14, "Settings", "systemsettings.exe"),
      win(15, "New tab - Microsoft Edge", "msedge.exe"),
    ],
    list_toggles: [
      toggle("wifi", "Wi-Fi", "radio", true),
      toggle("bluetooth", "Bluetooth", "radio", true),
      toggle("dark_mode", "Dark mode", "appearance", false),
    ],
    get_stats: {
      cpu_pct: 64,
      ram_pct: 48,
      disk_pct: 88,
      gpu_pct: 12,
      wifi_ssid: "Home",
      ram_used_gb: 7.7,
      ram_total_gb: 16,
      disk_free_gb: 57,
      disk_total_gb: 476,
      uptime_s: 86400,
      net_down_bps: 0,
      net_up_bps: 0,
    } satisfies Stats,
    get_usage: {} satisfies Usage,
    get_notes: notes,
    // A scalar, as the Rust side sends it: the card prints it as a percent.
    get_audio_state: { volume: 0.4, muted: false, mic_muted: false } satisfies AudioState,
    get_now_playing: SAMPLE_TRACK,
    get_media_art: SAMPLE_COVER,
    list_audio_devices: { endpoints: [], switching_available: false } satisfies AudioDevices,
    list_widget_themes: userThemes,
    import_theme: (o.importResult ?? { status: "cancelled" }) satisfies ImportedTheme,
    set_widget_shape: undefined,
    theme_status: o.themeStatus ?? NO_THEME_STATUS,
    "plugin:window|is_visible": !o.hidden,
    "plugin:window|available_monitors": [],
    "plugin:app|version": "0.2.4",
    "plugin:event|listen": 1,
  };
}

/** Commands not answered above that return a list, so an empty one is a
 *  true answer. Anything else gets `null`, which every caller of a command
 *  returning an object already has to handle. */
const LIST_COMMANDS = /^(get_settings_index|snippets_list|toggles_diagnostics|log_tail)$/;

type Callback = (payload: unknown) => void;

/** Installs the fake on `window`. Call it before the app's entry is imported. */
export function installFakeBackend(o: FakeOptions): void {
  const answers = sampleAnswers(o);
  const callbacks = new Map<number, Callback>();
  const listeners: Record<string, number[]> = {};
  let next = 0;
  const w = window as unknown as Record<string, unknown>;

  // The weather card asks Open-Meteo itself, not the backend. The review page
  // is screenshotted and published, so it never reaches the real service.
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (/^https:\/\/([a-z-]+\.)?open-meteo\.com\//.test(url)) {
      return new Response(JSON.stringify(sampleWeather(url)), {
        headers: { "Content-Type": "application/json" },
      });
    }
    return realFetch(input, init);
  };

  const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  w.__fluxCalls = calls;
  // Edited in place by a test, then `flux:themes-changed`, as a saved theme file.
  w.__fluxUserThemes = answers.list_widget_themes;
  w.__fluxEmit = (event: string, payload: unknown) =>
    (listeners[event] ?? []).forEach((h) => callbacks.get(h)?.({ event, id: 0, payload }));
  if (o.asTauri) w.isTauri = true;
  w.__TAURI_EVENT_PLUGIN_INTERNALS__ ={ unregisterListener: () => {} };
  w.__TAURI_INTERNALS__ = {
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { windowLabel: "main", label: "main" },
    },
    plugins: {},
    callbacks,
    transformCallback: (fn: Callback) => {
      next += 1;
      callbacks.set(next, fn);
      return next;
    },
    unregisterCallback: (id: number) => callbacks.delete(id),
    runCallback: (id: number, data: unknown) => callbacks.get(id)?.(data),
    convertFileSrc: (p: string) => p,
    invoke: async (cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args });
      if (cmd === "plugin:event|listen" && args) {
        const event = String(args.event);
        (listeners[event] ??= []).push(Number(args.handler));
      }
      if (cmd === "preview_file") return samplePreview(String(args?.path));
      if (o.asTauri) {
        if (cmd === "wallpaper_backdrop") return wallpaperCrop(args as Parameters<typeof wallpaperCrop>[0]);
        const dpr = window.devicePixelRatio;
        if (cmd === "plugin:window|inner_size" || cmd === "plugin:window|outer_size")
          return { width: Math.round(window.innerWidth * dpr), height: Math.round(window.innerHeight * dpr) };
        if (cmd === "plugin:window|inner_position" || cmd === "plugin:window|outer_position") return { x: 0, y: 0 };
        if (cmd === "plugin:window|scale_factor") return dpr;
      }
      if (cmd in answers) return structuredClone(answers[cmd]);
      return LIST_COMMANDS.test(cmd) ? [] : null;
    },
  };
}
