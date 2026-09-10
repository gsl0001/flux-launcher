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

| # | Case | Expected | 0.2 | 2026-09-05 |
| --- | --- | --- | --- | --- |
| 1 | Elevated Task Manager, unelevated Flux | Listed; switch gives `Refused { Elevated }` with the WS-38 message; placement refused with the same message | Run | BLOCKED (UAC) |
| 2 | Elevated Task Manager, `uiAccess` build | Switch and placement both succeed | N/A | N/A |
| 3 | UWP: Settings, Calculator, Store | Correct `exe`, correct icon, correct `aumid`; suspended and resumed, each still correct (WS-17) | Run | PASS |
| 4 | Suspended UWP ghost | Absent from the list | Run | PASS |
| 5 | Window on virtual desktop 2 | Listed and badged; Enter switches desktop and focuses | Run | PASS |
| 6 | Fullscreen game (exclusive) | Placement refused with the fullscreen message; no crash, no minimize | N/A | N/A |
| 7 | Borderless fullscreen game | Placement works (it is an ordinary window); the outline is drawn | N/A | N/A |
| 8 | Chromium/Electron preview | A real thumbnail, not black | Run | PASS |
| 9 | WGC border | No persistent yellow border on any previewed window (WS-25) | Run | PASS (wording) |
| 10 | Dock / undock | Exact-match profile restores once; toast with a working Undo | N/A | N/A |
| 11 | Sleep / resume | Same, and no restore when no profile matches | N/A | N/A |
| 12 | Multi-DPI drag | A window placed on a 150 % monitor is correct after being dragged there from 100 % | N/A | N/A |
| 13 | Intel driver conflict | `Ctrl+Alt+Arrow` unavailable, so Settings shows it as held; other chords work | Run | BLOCKED (no Intel) |
| 14 | Screen readers | NVDA and Narrator read all five WS-50 announcements | Run | PARTIAL |
| 15 | Per-machine MSI install | Fresh install places `flux.exe` in `C:\Program Files\Flux\` and nothing under either profile; the app launches from the Start Menu; upgrade over 0.1 and over the previous release both succeed; uninstall leaves no service, no firewall rule and no files (PA-12, PA-45) | Run | BLOCKED (elevation) |

## Results

The `2026-09-05` column is the first time any row was executed rather than
listed. It was run on Windows 11 26200 with an NVIDIA RTX 5060 Ti, against a
debug build of `feat/production-h1` at `b5a719d`, driven through the
DevTools protocol against the live WebView2 window. Every PASS has a
measurement or a screenshot behind it in
`docs/release/verification-2026-09-05.md`, which is also where the two
BLOCKED rows say what a person has to do to close them, and where row 14
says which half of it was run.

In short: rows 3, 4, 5, 8 and 9 pass. Row 14 is partial, because only two of
WS-50's five wordings have a verb in this build and nobody has listened to
either on NVDA or Narrator. Row 1 needs one UAC consent. Row 13 needs a desk
with Intel graphics. Row 15 needs the same consent as row 1: a per-machine
install elevates, and `msiexec /quiet` still raises a prompt for a package no
policy deploys, so the package was read out of its own MSI tables instead and
the install itself has never been run. The six `N/A` rows are unchanged.

Row 15 is new to this table. It exists because PA-12's acceptance has two
halves, the package and the install, and only the first can be checked without a
person at the keyboard; 01's PA-12 note and `docs/KNOWN-ISSUES.md` both point
here for the second. PA-30's installed-footprint number depends on it too: what
CI weighs is the MSI's `File` table, which is what the package declares it will
write rather than what a machine ends up holding.

`scripts/verify-release.ps1` still prints the `0.2` column and not this one:
the checklist's job is to say which rows are worth ticking on this release,
and a result from a previous run would read as one already ticked. Add the
new column's value to the release issue by hand, from this table.

## Rows that are not testable in 0.2

The `0.2` column above is the machine-readable half of this section, and
`scripts/verify-release.ps1` prints it: an `N/A` row comes out marked `N/A`
rather than as an empty checkbox, so the checklist does not read as six rows
somebody forgot. The reasons stay here, because a column cannot hold one.

Recorded rather than silently skipped, because a checklist whose rows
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
