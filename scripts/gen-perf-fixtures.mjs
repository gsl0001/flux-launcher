// Regenerates the SI-89 corpora under `src/lib/__fixtures__/`.
//
// The fixtures are committed, not generated at test time: a corpus that is
// rebuilt on every run is a corpus that can change under a ranking test without
// anybody editing it, and SI-89's whole value is that two scoring changes are
// comparable against the same rows. This script exists so the shape is
// reviewable and a deliberate regeneration is one command.
//
//   node scripts/gen-perf-fixtures.mjs
//
// `apps.json`, `usage.json` and `window.ts` are older and hand-held; this
// script writes only the three corpora SI-89 adds.
import { writeFileSync } from "node:fs";

const OUT = new URL("../src/lib/__fixtures__/", import.meta.url);
const at = (name) => new URL(name, OUT);

// A fixed seed, so a regeneration with no edit above it is a no-op diff.
let seed = 0x9e3779b9;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 0x100000000);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const int = (n) => Math.floor(rnd() * n);

/** The frozen "now" every fixture's timestamps are relative to. */
const NOW = 1787600000000;

// ---------------------------------------------------------------------------
// windows.json — SI-89: ~40 windows, several Chrome, two Explorer, one
// minimized, one elevated, one off-screen, one with no resolvable exe.
// ---------------------------------------------------------------------------

const chromeTitles = [
  "New Tab - Google Chrome",
  "Inbox (12) - Gmail - Google Chrome",
  "Flux - GitHub - Google Chrome",
  "Docs - Google Chrome",
  "Maps - Google Chrome",
  "Calendar - Google Chrome",
];

const others = [
  ["C:\\Users\\ada\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe", "Chrome_WidgetWin_1", "buildResults.ts - flux - Visual Studio Code"],
  ["C:\\Users\\ada\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe", "Chrome_WidgetWin_1", "perf.ts - flux - Visual Studio Code"],
  ["C:\\Program Files\\WindowsApps\\Microsoft.WindowsTerminal\\wt.exe", "CASCADIA_HOSTING_WINDOW_CLASS", "PowerShell"],
  ["C:\\Users\\ada\\AppData\\Local\\slack\\slack.exe", "Chrome_WidgetWin_1", "general (flux) - Slack"],
  ["C:\\Windows\\System32\\notepad.exe", "Notepad", "notes.txt - Notepad"],
  ["C:\\Users\\ada\\AppData\\Roaming\\Spotify\\Spotify.exe", "Chrome_WidgetWin_0", "Spotify Premium"],
  ["C:\\Program Files\\Microsoft Office\\root\\Office16\\OUTLOOK.EXE", "rctrl_renwnd32", "Inbox - ada@example.com - Outlook"],
  ["C:\\Program Files\\Microsoft Office\\root\\Office16\\EXCEL.EXE", "XLMAIN", "budget-2026.xlsx - Excel"],
  ["C:\\Users\\ada\\AppData\\Local\\Figma\\Figma.exe", "Chrome_WidgetWin_1", "Flux overlay - Figma"],
  ["C:\\Users\\ada\\AppData\\Local\\Discord\\Discord.exe", "Chrome_WidgetWin_1", "#general | Flux - Discord"],
  ["C:\\Users\\ada\\AppData\\Local\\Postman\\Postman.exe", "Chrome_WidgetWin_1", "Postman"],
  ["C:\\Users\\ada\\AppData\\Local\\Obsidian\\Obsidian.exe", "Chrome_WidgetWin_1", "Daily - vault - Obsidian"],
  ["C:\\Users\\ada\\AppData\\Roaming\\Zoom\\bin\\Zoom.exe", "ZPContentViewWndClass", "Zoom"],
  ["C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe", "Chrome_WidgetWin_1", "Docker Desktop"],
  ["C:\\Users\\ada\\AppData\\Local\\1Password\\app\\8\\1Password.exe", "Chrome_WidgetWin_1", "1Password"],
  ["C:\\Program Files (x86)\\Steam\\steam.exe", "SDL_app", "Steam"],
  ["C:\\Program Files\\Adobe\\Adobe Photoshop 2026\\Photoshop.exe", "Photoshop", "hero.psd @ 100% - Photoshop"],
  ["C:\\Program Files\\Blender Foundation\\Blender\\blender.exe", "GHOST_WindowClass", "Blender"],
  ["C:\\Program Files\\Mozilla Firefox\\firefox.exe", "MozillaWindowClass", "Flux docs - Mozilla Firefox"],
  ["C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", "Chrome_WidgetWin_1", "Settings - Edge"],
  ["C:\\Windows\\System32\\Taskmgr.exe", "TaskManagerWindow", "Task Manager"],
  // WS-17: a UWP window's exe is the app's, never ApplicationFrameHost.exe.
  ["C:\\Program Files\\WindowsApps\\Microsoft.WindowsCalculator\\CalculatorApp.exe", "ApplicationFrameWindow", "Calculator"],
  ["C:\\Windows\\ImmersiveControlPanel\\SystemSettings.exe", "ApplicationFrameWindow", "Settings"],
  ["C:\\Program Files\\JetBrains\\IntelliJ IDEA\\bin\\idea64.exe", "SunAwtFrame", "flux - Main.java"],
  ["C:\\Program Files\\Sublime Text\\sublime_text.exe", "PX_WINDOW_CLASS", "notes - Sublime Text"],
  ["C:\\Program Files\\VideoLAN\\VLC\\vlc.exe", "Qt5152QWindowIcon", "demo.mp4 - VLC"],
  ["C:\\Program Files\\7-Zip\\7zFM.exe", "FM", "C:\\Downloads\\ - 7-Zip"],
  ["C:\\Windows\\System32\\mspaint.exe", "MSPaintApp", "Untitled - Paint"],
  ["C:\\Program Files\\obs-studio\\bin\\64bit\\obs64.exe", "Qt5152QWindowIcon", "OBS 30.0 - Profile: Untitled"],
  ["C:\\Program Files\\Mozilla Thunderbird\\thunderbird.exe", "MozillaWindowClass", "Inbox - Thunderbird"],
];

const windows = [];
const base = (over) => {
  const exe = over.exe ?? "C:\\Windows\\System32\\notepad.exe";
  return {
    hwnd: 0x10000 + windows.length * 4,
    pid: 2000 + windows.length,
    exe,
    exe_name: exe ? exe.split("\\").pop().replace(/\.exe$/iu, "").toLowerCase() : "",
    aumid: null,
    title: "Untitled",
    class_name: "Notepad",
    monitor_id: "\\\\.\\DISPLAY1",
    rect: [120, 80, 1280, 800],
    window_rect: [113, 80, 1294, 807],
    monitor: [0, 0, 1920, 1080],
    off_screen: false,
    minimized: false,
    maximized: false,
    cloaked: false,
    on_current_desktop: true,
    desktop_id: null,
    restricted: false,
    last_focused_at: NOW - windows.length * 1000,
    z_order: windows.length,
    identity_key: `${exe.toLowerCase()}|${over.class_name ?? "Notepad"}`,
    icon: null,
    ...over,
  };
};

for (const title of chromeTitles) {
  windows.push(
    base({
      title,
      exe: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      class_name: "Chrome_WidgetWin_1",
    }),
  );
}
for (const title of ["Downloads", "C:\\Projects\\flux"]) {
  windows.push(base({ title, exe: "C:\\Windows\\explorer.exe", class_name: "CabinetWClass" }));
}
for (const [exe, className, title] of others) {
  windows.push(
    base({
      title,
      exe,
      class_name: className,
      aumid:
        className === "ApplicationFrameWindow"
          ? title === "Calculator"
            ? "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App"
            : "windows.immersivecontrolpanel_cw5n1h2txyewy!microsoft.windows.immersivecontrolpanel"
          : null,
    }),
  );
}
windows.push(
  base({
    title: "Ledger 2026 - Notepad",
    exe: "C:\\Windows\\System32\\notepad.exe",
    class_name: "Notepad",
    minimized: true,
    rect: [-32000, -32000, 0, 0],
  }),
);
windows.push(
  base({
    title: "Registry Editor",
    exe: "C:\\Windows\\regedit.exe",
    class_name: "RegEdit_RegEdit",
    restricted: true,
  }),
);
windows.push(
  base({
    title: "Sticky Notes",
    exe: "C:\\Windows\\System32\\StikyNot.exe",
    class_name: "PNIDUI",
    off_screen: true,
    rect: [-4200, 300, 400, 500],
  }),
);
windows.push(
  base({
    title: "Elevated helper console",
    exe: "",
    class_name: "ConsoleWindowClass",
    restricted: true,
    identity_key: "|ConsoleWindowClass",
  }),
);

writeFileSync(at("windows.json"), `${JSON.stringify(windows, null, 1)}\n`);

// ---------------------------------------------------------------------------
// files.json — SI-89: ~5,000 synthetic file records with realistic path shapes.
// ---------------------------------------------------------------------------

const roots = [
  "C:\\Users\\ada\\Documents",
  "C:\\Users\\ada\\Downloads",
  "C:\\Users\\ada\\Pictures",
  "C:\\Projects\\flux\\src",
  "C:\\Projects\\flux\\docs",
  "C:\\Projects\\atlas\\lib",
  "D:\\Archive\\2025",
  "D:\\Archive\\2026",
  "C:\\Users\\ada\\OneDrive\\Shared",
  "C:\\Users\\ada\\AppData\\Local\\Temp\\build",
];
const folders = ["reports", "invoices", "notes", "designs", "exports", "meetings", "specs", "assets", "logs", "drafts", "", "q1", "q4", "archive"];
const stems = ["invoice", "report", "budget", "meeting-notes", "design-review", "roadmap", "changelog", "screenshot", "receipt", "contract", "index", "readme", "summary", "backup", "export", "timesheet", "proposal", "onboarding", "retro", "postmortem", "benchmark", "spec"];
const exts = ["pdf", "docx", "xlsx", "png", "txt", "md", "ts", "rs", "json", "csv", "pptx", "zip", "jpg"];

const files = [];
for (let i = 0; i < 4998; i += 1) {
  const folder = pick(folders);
  const dir = `${pick(roots)}${folder ? `\\${folder}` : ""}`;
  const name = `${pick(stems)}-${String(int(9999)).padStart(4, "0")}.${pick(exts)}`;
  files.push({ name, path: `${dir}\\${name}`, icon: null, last_used_ms: NOW - int(90) * 86400000, kind: "file" });
}
// Two named anchors, so a golden query has something it can find by name in a
// corpus that is otherwise deliberately anonymous.
files.push({
  name: "invoice-acme-2026.pdf",
  path: "C:\\Users\\ada\\Documents\\invoices\\invoice-acme-2026.pdf",
  icon: null,
  last_used_ms: NOW,
  kind: "file",
});
files.push({ name: "flux", path: "C:\\Projects\\flux", icon: null, last_used_ms: NOW, kind: "folder" });

// One line, not pretty-printed: 5,000 records at one field per line is a
// 60,000-line diff every time the seed moves.
writeFileSync(at("files.json"), `${JSON.stringify(files)}\n`);

// ---------------------------------------------------------------------------
// clips.json — SI-89: ~200 clipboard entries.
// ---------------------------------------------------------------------------

const texts = [
  "git rebase -i origin/master",
  "https://github.com/flux/flux/pull/412",
  "Kind regards,\nAda",
  "SELECT * FROM windows WHERE hwnd = ?;",
  "C:\\Users\\ada\\Documents\\invoices",
  "ada@example.com",
  "The quick brown fox jumps over the lazy dog.",
  "0x7ffd12ab",
  "npm ci && npx vitest run",
  "cargo clippy --all-targets -- -D warnings",
];

const clips = [];
for (let i = 0; i < 200; i += 1) {
  const isImage = i % 17 === 0;
  const isFiles = i % 23 === 0 && !isImage;
  const text = pick(texts);
  clips.push({
    id: `clip-${String(i).padStart(3, "0")}`,
    created_ms: NOW - i * 60000,
    last_used_ms: NOW - i * 60000,
    use_count: int(5),
    pinned: i % 40 === 0,
    source_exe: pick(["chrome", "code", "WindowsTerminal", "slack", null]),
    source_title: pick(["Google Chrome", "Visual Studio Code", "PowerShell", null]),
    kinds: isImage ? ["image"] : isFiles ? ["files"] : i % 5 === 0 ? ["text", "rich"] : ["text"],
    preview: isImage || isFiles ? "" : text,
    files: isFiles ? ["C:\\Users\\ada\\Downloads\\build.zip"] : null,
    thumb: null,
    width: isImage ? 1920 : null,
    height: isImage ? 1080 : null,
    bytes: isImage ? 2400000 : text.length,
    truncated: i % 31 === 0,
    truncated_by_cap: i % 31 === 0,
    truncated_by_deadline: i % 37 === 0,
    unavailable: i % 53 === 0,
  });
}

writeFileSync(at("clips.json"), `${JSON.stringify(clips, null, 1)}\n`);

console.log(`windows=${windows.length} files=${files.length} clips=${clips.length}`);
