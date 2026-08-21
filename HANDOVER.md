# HANDOVER — Flux launcher build

Resuming? Read the spec (`docs/superpowers/specs/2026-08-20-flux-launcher-design.md`)
and plan (`docs/superpowers/plans/2026-08-20-flux-launcher.md`), then continue from
the first unchecked task below using superpowers:subagent-driven-development
(Opus implementer subagents, spec review + quality review per task).

## Decisions locked

- App name: **Flux** (renamed from Gola). Repo: C:\spy\contol-hud (name typo kept deliberately).
- Stack: Tauri 2 + React 18 + Vite + Tailwind v4 + framer-motion.
- Design: orange full-overlay mockup as blueprint; right panel = purple mockup's Tools + System.
- Full scope v1: launcher, recents, stats, workspaces, quick actions, active apps, settings UI, onboarding, animations.
- Execution mode: subagent-driven, Opus workers, controller orchestrates. Working on master (greenfield repo).

## Environment note (2026-08-20)

Machine lacked Rust + MSVC C++ workload + Windows SDK (VS Build Tools was an
empty shell install). Fix in progress: winget VS Build Tools with VCTools
workload, then Rustlang.Rustup; verify `cargo -V` and that `link.exe` exists
under VC\Tools\MSVC before re-running Task 1. Prefer `cargo add windows`
(0.6x line) over the plan's 0.58 pin if versions clash with Tauri.

## Version reality (differs from plan doc — trust this)

React 19.1 + framer-motion 13.1 (not React 18). Rust crates resolved:
windows 0.62.2, sysinfo 0.39.6 (breaking changes vs 0.31 — check docs),
lnk 0.6.4, systemicons 0.9.13, dirs 6.0.0, tauri 2.11.5 (tray-icon feature),
global-shortcut plugin 2.3.2, autostart 2.5.1. Two `windows` crates in tree
(ours + Tauri's transitive) — pass HWNDs as raw isize across that boundary.
Subagent shells may not have cargo on PATH — prepend %USERPROFILE%\.cargo\bin.

## Task progress

- [x] 1 Scaffold (df2a365 + review fixes 1a93776; both reviews approved)
- [x] 2 config.rs (3df1d33 + a00a8bc; atomic save, load->Result. NOTE for Task 8: invoke("get_config") can reject — surface the error, do NOT fall back to defaults in UI or the overwrite risk returns)
- [x] 3 apps.rs (12b90f5 + cc5b30e; 119 apps indexed; launch_command_line rejects `"` and `%`)
- [x] 4 recent.rs (8e0896f + 38b8417; field is last_used_ms, bounded 100-probe scan)
- [x] 5 stats.rs (d8042d6 + 48d796a; Stats = {cpu_pct, ram_pct, disk_pct, wifi_ssid} — NO connected field, Task 11 derives from wifi_ssid null-ness = "wifi associated" not "online")
- [x] 6 actions.rs (19fc4b1 + db920a3; calculator: URI not calc:; Task 12 MUST hide overlay before run_action("clipboard"); audio = get_audio_state/set_volume/toggle_mic_mute)
- [x] 7 windows_list.rs (a91a13e + ff260cc; elevated-process windows skipped by design; focus_window errs on stale hwnd)
- [x] 8 frontend lib (37023ce + 7f9ab6c; update() returns Promise<boolean>, serialized write queue; fuzzy dual-pass — DP/fzf-for-js is the marked upgrade if ranking feels off)
- [x] 9 theme + overlay shell (9d0f9fa + ae566f0; data-flux-surface = click-away contract on Card/rail/footer; view resets on show via refreshKey; seeded dev config at %APPDATA%\com.flux.launcher (onboarded:true) — Task 14 must reset it; dev-verify tip: find window by title via EnumWindows not MainWindowHandle, capture via DPI-aware BitBlt)
- [x] 10 center panel (95777ae + 89e8e28; Alt+1-9 launches pins; asset protocol enabled scoped to $APPDATA/icons; NOTE: ChatGPT desktop also binds Ctrl+Space on this machine — default hotkey contended, mention in onboarding/Task 13)
- [x] 11 right panel (124fb3e + c1c89c7; flux:visibility event architecture — Rust emits on show/hide, hide.ts DOM event for frontend hides, useVisibility()/useVisiblePoll(fn,ms) are the ONLY correct show/hide signals; onFocusChanged is unreliable under WebView2, never reintroduce it)
- [x] 12 bottom row (1e2183c + 3d1a24c; Wi-Fi tile dropped by design; ConfirmDialog = one at a time, Enter activates focused button)
- [x] 13 settings view (a961345 + 4bfe0eb; live hotkey rebind w/ Rust retry path; onboarded latched at show time; BOM fix in config load; tray-Settings→Settings-view routing still a ponytail note in lib.rs)
- [x] 14 onboarding (eabc1ab + 457a766 + inline minors; 4 steps, ONE update on Finish, onFinished re-snapshots App's onboarded latch so the overlay takes over in place; HotkeyCapture reused and still writes its own config by design; autostart truth-first via isEnabled(); AppGrid is a wizard-local tile picker, Settings' AppPicker stays the row-list; App's `error` split — full-screen ConfigError only when config is null, dismissible strip for failed saves; wizard state survives hide/show because the branch does not remount)
- [x] 15 animation polish (731fabd + inline minors; motion vocabulary in src/lib/motion.ts; MotionConfig reducedMotion="user"; --popover opaque surfaces; .flux-scroll recipe)
- [x] 16 final assembly (icon, tests, release build, README)

## BUILD COMPLETE (2026-08-21)

All 16 tasks done. Flux v0.1.0 builds, installs and runs.

Release artifacts (regenerate with `npm run tauri build`):

- `src-tauri\target\release\flux.exe`
- `src-tauri\target\release\bundle\msi\Flux_0.1.0_x64_en-US.msi`
- `src-tauri\target\release\bundle\nsis\Flux_0.1.0_x64-setup.exe`

Live verification of the release exe: tray icon present (orange "F", parked in
the hidden-icons flyout), Ctrl+Space shows the overlay, search returns app and
file hits with icons, the first Esc clears the query and the second dismisses,
Settings opens via the "Flux Settings" search command, tray → Quit Flux exits
cleanly. The user's config at %APPDATA%\com.flux.launcher\flux.config.json was
byte-identical before and after.

Test state at the final commit: `cargo test` 31 passed / 5 ignored, `npm test`
33 passed, `npm run build` clean.

Icon: `scripts/make-icon.ps1` draws the 512px source with System.Drawing (no
image tooling needed) into `src-tauri/icons/flux-source.png`; `npm run tauri
icon` generates the set. The mobile icon output it also writes was deleted —
Windows-only app.

The 7-Zip blank-icon quirk is FIXED, not documented around: `apps::is_blank_png`
fails an all-transparent extraction so the letter avatar draws. It needed
`image` as a direct dependency, but that crate was already in the tree via
`systemicons`, so the lock file gained exactly one line and no new crates.
Blank PNGs already sitting in the icon cache were removed once so they would be
re-extracted; three came back as zero-byte sentinels, as intended.
