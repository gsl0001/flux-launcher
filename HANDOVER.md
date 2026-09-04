# Handover — Flux production Horizon 1 build
_Updated: 2026-09-05T06:30Z · branch: feat/production-h1 · last commit: 8e92b0a_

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
- T6 clipboard mode + paste + hotkey: implementer started in a worktree pinned
  to 4d0d376.
- T7 snippets: spec fixes MERGED (ca0702d); re-review → only the notice drain
  (`snippets_take_notice` has no caller) remains, forwarded to T6's shared notice
  channel with the FR-2 hide-first ordering ruling. Quality → 1 critical (Ring
  is not SPSC: producer writes tail) + 8 (liveness gating on UIPI, mouse-hook
  failure swallowed, orphaned hook thread, no Exit shutdown, surrogate-split
  batches, stale stage, dead SIGNAL → semaphore, save rollback); fresh
  implementer a850c1e fixing in a new worktree. Worktree removed. Note: `WidgetWindow.test.tsx` flaked twice in the
  full run under load (5 s timeouts) — the pre-existing flake parked on T12.
- T6 clipboard mode (a977678) additionally owns FR-2's CLIPBOARD_FOCUS_HANDOVER_MS
  call-site migration and FR-4's post-hide notice channel (tooltip + aged queued
  strip + single notice listener); T7 adopts it after merge.
- T8 Quick Look MERGED; spec review → 11 items, led by PA-55 (`$HOME/**` asset
  scope rejected → runtime per-file `allow_file` grants, 64 LRU, revoke on hide)
  and PA-53 amended (frame-src + media-src for asset origin). Fresh implementer
  ac9889a fixing in a new worktree (the original T8 worktree was removed).
- T3: SPEC-COMPLIANT (c8b74d9). Quality → 2 critical (store clone per event +
  lock across icon I/O; every windows-changed emission restarts the epoch and
  kills the settle freeze) + 10; fresh implementer aa22e33 fixing in a new
  worktree (the original T3 worktree was removed).
- T11 product surface MERGED (715 vitest / 410 cargo on its base); spec review
  running. Worktree removed. Known gaps it reported: ST-14 high-contrast not
  built; Search page placement/file-index controls are honest placeholders;
  Privacy inventory sizes partial (needs a dir-walk command); clipboard hotkey
  opens the overlay until T6 lands mode entry.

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
