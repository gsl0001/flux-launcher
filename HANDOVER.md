# Handover — Flux Horizon 1, wave 4 (finish fully)
_Updated: 2026-09-05T12:00:00Z · branch: feat/production-h1 · last commit: 3f82080_

## Goal
The owner said "keep going, finish horizon 1 fully" after the third
whole-implementation review returned READY (255/255 in-scope requirements
implemented or deviation-recorded). Wave 4 closes every DEVIATION-RECORDED row
and KNOWN-ISSUES residual that work on this machine can close; only items that
need other hardware, a hosted CI runner, a second Windows release, a signing
certificate, or a RECONCILIATION §2 owner decision may remain, and each must
say so.

## Done
- Waves 1–3 + T18/T19: nineteen tasks, three whole-implementation reviews,
  final verdict READY (3f82080; plan outcome section records it).
- Coverage tables: `docs/superpowers/plans/2026-09-05-horizon-1-coverage{,-2,-3}.md`.

## In progress
Deviation audit DONE (`docs/superpowers/plans/2026-09-05-deviation-audit.md`):
of 54 deviations, 27 NO-WORK-OWED (accepted narrowings), 12 CLOSABLE-NOW, 12
PARTIAL, 2 Horizon-2 (WS-50, WS-58), 1 owner (PR-9); all 29 ignored tests can
run here. Six tasks; five agents running in parallel:
- Release build (a70e021, worktree): `npm run tauri build` MSI, PA-30 gates live,
  PA-62 on the MSI, `verify-release.ps1` measured PA-28/PA-29, WS-59 (d) idle
  CPU, install/uninstall test; records figures in KNOWN-ISSUES' RL-1 table.
- Live tests (ae79942, worktree): runs all 29 `#[ignore]` desktop tests,
  converts the deterministic ones to the `FLUX_INTEGRATION` gate, amends specs
  and KNOWN-ISSUES per outcome.
- W4-T3 test/harness gaps (a0df80f): SI-33 CI assertion, `--hang-after` rebuilt
  + hung-window row (integration 13→14), SN-5 max clause, SI-90 clip row.
- W4-T4 missing verbs (a83dd0f): `runas` launch-elevated, private-window web
  search via default-browser flags, SI-17 snippet deep link; keys.json no `—`
  except window Ctrl+Enter.
- W4-T5 notifications + defects (accaf02): tauri-plugin-notification (must pull
  no HTTP client), `.lnk` advertised shortcuts via ItemIDList/MsiGetShortcutTarget,
  capture timeout in thumbs.rs.
Still to dispatch: W4-T2 remainder (8 manual-matrix rows, AX-9 24 px pass,
AX-6, AX-11, ST-1 1366×768) after the live-test agent frees the desktop; W4-T6
document reconciliation (owns KNOWN-ISSUES + specs) last.

## Next steps
1. Merge the release-build and live-test branches (unions in KNOWN-ISSUES.md
   and spec notes); verify; review each.
2. Dispatch the audit's implementer tasks (disjoint files, worktrees, reset onto
   this branch first); spec + quality review loops as before.
3. Fourth whole-implementation review (resume ad7e1e3) → regenerate coverage.
4. Open the PR to master (remote: github.com/gsl0001/flux-launcher) and delete
   this file in the final commit.

## Verify
`npm ci && npx tsc --noEmit && npx vitest run --no-file-parallelism && npm run a11y:docs -- --check && npm run perf:report && git diff --exit-code docs/perf-report.md perf-report.json`
`cd src-tauri && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test && cargo build --bin flux-testwin && FLUX_INTEGRATION=1 cargo test integration:: -- --test-threads=1`

## Gotchas
- Agent worktrees branch from master: every implementer must `git reset --hard
  feat/production-h1` first; remove worktrees when done (disk).
- Bash cwd sticks after `cd src-tauri`; prefix repo commands with `cd /c/spy/contol-hud &&`.
- A `FLUX_BENCH=1` run writes only the gitignored `perf-report.local.json`; the
  tracked report is per-runner (stamped `local`); never promote laptop numbers.
- Reviewers must NOT edit spec files while implementers run; amendments come
  back as text and are applied by the coordinator.
- Generated docs (`docs/a11y/*.md`, `docs/perf-report.md`) are LF-pinned;
  `git checkout -- docs/a11y` after a test run if they show modified.
- `cargo test` never rebuilds `flux-testwin.exe`; the driver now builds it.
