# Handover — Flux production Horizon 1 build
_Updated: 2026-09-03T21:30:00Z · branch: feat/production-h1 · last commit: 55cc12d_

## Goal
Build Horizon 1 of the Flux 1.0 production spec (`docs/superpowers/specs/production/`):
capture ladder, pool foundation with result stability, settings/Control Panel
catalogue, clipboard history, snippets, Quick Look, audio switching + toggles,
instrumentation, Settings/onboarding updates. Horizon 2/3 are blocked on the
product owner's open questions (RECONCILIATION.md §2) and are out of scope.

## Done
- Mission Control removed; spec + research committed (55cc12d)

## In progress
Wave 1 dispatched: T1 (thumbs.rs WGC ladder), T4 (settings catalogue), T5
(clipboard backend), T9 (audio/toggles) each in an isolated worktree on their
own branch; T2 (pool foundation) on this tree. Plan:
`docs/superpowers/plans/2026-09-03-production-horizon-1.md`.

## Next steps
1. Merge wave-1 branches into feat/production-h1 (conflicts expected only in
   `lib.rs` generate_handler! list and `Cargo.toml` deps).
2. Spec review + quality review each wave-1 task; fix loops.
3. Wave 2 sequentially: T3, T6, T7, T8, T10, T11, T12.

## Verify
`npx tsc --noEmit && npx vitest run` and `cd src-tauri && cargo test`

## Gotchas
- Never register any `Win+…` chord (WS-31). Launcher default stays Ctrl+Space (KB-1).
- Clipboard capture is OFF until the one-time question (OB-7/CL-9).
- Clips do not enter the general pool; `//` enters clipboard mode (CL-16).
- Live previews default off; on-demand stills (PA-24). WGC border cannot be removed.
- `usage.rs::KNOWN_PREFIXES` must gain every new key namespace (SI-3) or the
  migration rewrites keys.
- `eprintln!` goes nowhere in release (`windows_subsystem = "windows"`); PA-46.
