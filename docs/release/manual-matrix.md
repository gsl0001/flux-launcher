# Manual release matrix (WS-60)

Run before each release. These are the cases WS-57's `flux-testwin` harness
cannot produce: they need elevation, a packaged app, a second virtual desktop, a
real GPU, a dock, or a screen reader. Everything the harness *can* produce is
already gated in CI by the `integration` job, so nothing here duplicates a test.

`scripts/verify-release.ps1` prints this table as a checklist at the end of its
run, so the person doing the release has it in front of them rather than having
to remember the file exists.

Record the result of every row in the release issue. A row that cannot be run —
no second monitor, no Intel driver, no NVDA licence on the machine — is recorded
as **skipped with the reason**, not left blank.

| # | Case | Expected |
| --- | --- | --- |
| 1 | Elevated Task Manager, unelevated Flux | Listed; switch gives `Refused { Elevated }` with the WS-38 message; placement refused with the same message |
| 2 | Elevated Task Manager, `uiAccess` build | Switch and placement both succeed |
| 3 | UWP: Settings, Calculator, Store | Correct `exe`, correct icon, correct `aumid`; suspended and resumed, each still correct (WS-17) |
| 4 | Suspended UWP ghost | Absent from the list |
| 5 | Window on virtual desktop 2 | Listed and badged; Enter switches desktop and focuses |
| 6 | Fullscreen game (exclusive) | Placement refused with the fullscreen message; no crash, no minimize |
| 7 | Borderless fullscreen game | Placement works (it is an ordinary window); the outline is drawn |
| 8 | Chromium/Electron preview | A real thumbnail, not black |
| 9 | WGC border | No persistent yellow border on any previewed window (WS-25) |
| 10 | Dock / undock | Exact-match profile restores once; toast with a working Undo |
| 11 | Sleep / resume | Same, and no restore when no profile matches |
| 12 | Multi-DPI drag | A window placed on a 150 % monitor is correct after being dragged there from 100 % |
| 13 | Intel driver conflict | `Ctrl+Alt+Arrow` unavailable, so Settings shows it as held; other chords work |
| 14 | Screen readers | NVDA and Narrator read all five WS-50 announcements |

## Rows that are not testable in 0.2

Recorded here rather than silently skipped, because a checklist whose rows
cannot be run is a checklist people stop reading.

- **Rows 6, 7, 10, 11 and 12** exercise placement and layout restore, which are
  `placement.rs` and `layouts.rs` — Horizon 2. Mark them **N/A (0.2)** until
  those ship.
- **Row 2** needs a `uiAccess` build, which needs a signed binary in a trusted
  location. Mark **N/A** until signing lands.
- **Row 9** is expected to fail by construction on a directly distributed MSI:
  PA-24 in `docs/KNOWN-ISSUES.md` records why the yellow border cannot be
  removed without package identity. Confirm the *wording* in the Settings switch
  rather than the absence of the border.

## Update checks (PR-9)

0.2 has no updater, so there is nothing to turn off and nothing that can retry.
Confirm the negative: with the network blocked, the overlay shows no error
strip, no retry storm and no startup delay, because nothing is asked for.
Checking for a new version is manual — the releases page — and
`docs/KNOWN-ISSUES.md` says so in the same words.
