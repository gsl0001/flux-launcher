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

## Task progress

- [ ] 1 Scaffold
- [ ] 2 config.rs
- [ ] 3 apps.rs
- [ ] 4 recent.rs
- [ ] 5 stats.rs
- [ ] 6 actions.rs
- [ ] 7 windows_list.rs
- [ ] 8 frontend lib (commands/config/fuzzy)
- [ ] 9 theme + overlay shell
- [ ] 10 center panel
- [ ] 11 right panel
- [ ] 12 bottom row
- [ ] 13 settings view
- [ ] 14 onboarding
- [ ] 15 animation polish
- [ ] 16 final assembly (icon, tests, release build, README)
