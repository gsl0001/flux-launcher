# Handover — Flux production Horizon 1 build
_Updated: 2026-09-05T09:20Z · branch: feat/production-h1 · last commit: 4dfe17f_

## Goal
Build Horizon 1 of the Flux 1.0 production spec (`docs/superpowers/specs/production/`):
capture ladder, pool foundation with result stability, settings/Control Panel
catalogue, clipboard history, snippets, Quick Look, audio switching + toggles,
instrumentation, Settings/onboarding updates. Horizon 2/3 are blocked on the
product owner's open questions (RECONCILIATION.md §2) and are out of scope.

## Done
- Mission Control removed; spec + research committed (55cc12d)
- WAVE 1 COMPLETE — every task spec-compliant and quality-approved:
  T2 pool (64f6993), T1 capture (bfef4c6), T4 settings (merged before 16b37a8),
  T5 clipboard (b00b9df), T9 audio/toggles (96ed58f). Tree: 472 vitest / 214 cargo.

## In progress
- T10 platform: spec fixes MERGED (47cff70; PA-32 warm start + preboot buffer,
  PA-33 generation, PA-51 zip bundle, PA-49 per-window budgets, toolchain pins,
  CHANGELOG.md); re-review → 4 small items, fixed by the controller (c973403,
  8dff08d); SPEC-COMPLIANT. Quality → 1 critical (scrub_profile slices with
  lowercase offsets: verified panic + username leak) + 7 (rotation sort order,
  perf.ts timer snapshot + staleness, buffered sink, tokenised CSP tests, size
  gates moved into the build job, clippy/fmt gates); fresh implementer a1bef73
  fixing in a new worktree.
  NOTE: PA-46 guard test now forbids `eprintln!` in shipping Rust — use tracing.
- T3 windows MERGED (b2c27d6 + 4d0d376): WindowInfo, WinEvent store, verified
  focus chain `switch_to_window`, window source, SI-75 wired. Spec review → 10
  items (WS-17 UWP fallback, SI-32 badges dead in prod, SI-28 runProgram, WS-6
  ceiling at step 7, WS-2 amend, WS-21/22 measure-then-decide, WS-13/23 tests,
  WS-1 monitor_id TODO, four deviations to record, SI-33/WS-11 reconciliation);
  implementer a2679f3 fixing (worktree).
- T7 snippets: spec fixes MERGED (ca0702d); re-review → only the notice drain
  (`snippets_take_notice` has no caller) remains, forwarded to T6's shared notice
  channel with the FR-2 hide-first ordering ruling. Quality → 1 critical (Ring
  is not SPSC: producer writes tail) + 8 (liveness gating on UIPI, mouse-hook
  failure swallowed, orphaned hook thread, no Exit shutdown, surrogate-split
  batches, stale stage, dead SIGNAL → semaphore, save rollback); fresh
  implementer a850c1e fixing in a new worktree. Worktree removed. Note: `WidgetWindow.test.tsx` flaked twice in the
  full run under load (5 s timeouts) — the pre-existing flake parked on T12.
- T6 clipboard mode MERGED (773 vitest / 417 cargo on its base): `//` mode,
  clip source, paste via verified focus return with FR-2 hide-first ordering
  applied to snippets too, `VIEW_CLIPBOARD` hotkey view, `notices.rs` shared
  channel + aged queued strip + snippet drain. Spec review running (acfe271).
  Worktree removed.
- T8 Quick Look: spec fixes MERGED (abf095c); re-review → 2 left (PA-55 ruled
  allow-only: Tauri's forbid_file is permanent and broke re-preview; QL-1 eye click
  must select its row); fresh implementer a0790f3 fixing. PA-55 rewritten (4dfe17f).
- T3: quality fixes MERGED (a63b792; 437 cargo / 801 vitest); quality re-review
  running (a19d522). Worktree removed.
- T11 product surface MERGED (0adc7ec); spec review → 18 items (dead Save-bundle
  button: missing `path` arg; Advanced rows dropped; no high contrast;
  set_current_view never called; wipe-all only clears clipboard; Maximum entries
  shows the count; source switches; AX-7 elevated/off-screen; OB-8; OB-11 flow;
  SN-2 ceiling; ST-2 naming); fresh implementer a303117 fixing in a new worktree.

## Next steps
1. As each wave-2 task lands: merge → spec review → fix loop → quality review →
   fix loop (same reviewer agents via SendMessage where they exist).
2. Start T6 (clipboard mode UI + paste, CL-15…CL-24, FR-) once T3 is merged.
3. T11 Settings/onboarding (also: six T9 FluxConfig fields already in the TS
   type; `flux://notice` listener; `audio_cycle_hotkey` + `clipboard_hotkey`
   registration; live-previews toggle; quick-toggle tiles + 2 s visible poll).
4. T12 README/known issues/final review + the parked minors in the plan.
5. Delete HANDOVER.md in the final commit.

## Verify
`npm ci && npm run build && npx tsc --noEmit && npx vitest run` and `cd src-tauri && cargo test`
(the bundle-size tests read `dist/`; CI now builds before vitest — be24454)

## Gotchas
- Never register any `Win+…` chord (WS-31). Launcher default stays Ctrl+Space (KB-1).
- Clipboard capture is OFF until the one-time question (OB-7/CL-9).
- Clips do not enter the general pool; `//` enters clipboard mode (CL-16).
- Live previews default off; on-demand stills (PA-24). WGC border cannot be removed.
- `usage.rs::KNOWN_PREFIXES` must gain every new key namespace (SI-3) or the
  migration rewrites keys.
- `eprintln!` goes nowhere in release (`windows_subsystem = "windows"`); PA-46.
- DISK: the drive hit 100% mid-run (worktree target/ dirs). Finished worktrees
  are removed (`git worktree remove --force` + branch delete) as each task is
  approved; do the same for T3/T10/T7/T8/T6 when they close.
- Worktrees created by the Agent tool branch from `master`, not this branch;
  every wave-1 agent had to reset onto 55cc12d. Tell future agents the base SHA.
- Merge conflicts so far were all "both added": `Cargo.toml` windows features
  (take the union), `lib.rs` mod/generate_handler lines, `commands.ts` blocks.
- `settings-index.json` is regenerated by build.rs; `.gitattributes` pins LF.
- Spec says TWO non-zero kind priors (window +2, semantic −∞), not one.
