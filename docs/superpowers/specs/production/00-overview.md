# Flux 1.0 — Production Specification

Date: 2026-09-03
Status: draft for review
Repo: C:\spy\contol-hud (Flux v0.1.0 → 1.0)
Research basis: `docs/superpowers/research-2026-09-03-windows-launcher-gap.html`

## What this is

The specification for the shipping product — not a prototype, not a plan for
the next sprint. It is written to be built from by engineers who were not in
the room, and it is split into six documents so that each can be reviewed,
revised and signed off independently:

| # | Document | Owns |
| --- | --- | --- |
| 00 | This overview | Positioning, goals, non-goals, principles, the section map, shared conventions, glossary |
| 01 | [Platform & Architecture](01-platform-architecture.md) | Process split (unprivileged UI + elevated indexer), IPC, distribution and signing, capture subsystem, performance budgets, hotkey robustness, config/data layer, diagnostics, security posture |
| 02 | [Search & Indexing](02-search-and-indexing.md) | The unified result pool and every source in it, the file index, settings/Control Panel catalogue, ranking and result-stability rules, semantic search |
| 03 | [Window Switching & Placement](03-window-switching-and-placement.md) | Switch-don't-launch semantics, enumeration quality, keyboard placement, layout profiles and restore |
| 04 | [Clipboard, Snippets, Quick Look, Selection Actions & Devices](04-clipboard-snippets-preview-actions.md) | Six features end to end — clipboard history (including whether clips are in the pool, CL-16), snippets and expansion, Quick Look's renderers and limits, selection actions and OCR, audio device switching, quick toggles |
| 05 | [Product Surface, Quality & Release](05-product-surface-quality-release.md) | Information architecture, complete keyboard model, Settings, onboarding, accessibility, privacy statement, release gates and milestones |

Where two documents touch, the owner is named in both and the other references
rather than restates. When they disagree, the owner wins and the other is fixed.

## Why this product, in one paragraph

Five parallel research streams — community complaint sources, the competitive
landscape, public issue trackers sorted by reaction count, builder discourse,
and the Win32 API surface — converged on the same gap. Raycast for Windows left
beta in August 2026 with real polish, but it is cloud-attached,
subscription-gated, AI-forward and weakest exactly at file search. PowerToys is
free and first-party but fragmenting: its Command Palette migration produced an
active revolt over speed and regressed on finding Windows settings. Flow
Launcher is fast after "an evening configuring it." Everything is the gold
standard for filename search and has been in alpha since 2021, maintained by
one person. Nobody ships a launcher that switches to the window you already
have open — a request that has sat unbuilt with votes attached in every tracker
for six years.

## Positioning

**Instant, local, free.** A launcher that switches to what you already have
open, reaches every buried setting by name, finds files by name and by
content, previews them on the space bar, and keeps its clipboard — with no
account, no subscription, and nothing leaving the machine.

Section 05's PS-1 holds the canonical wording of this paragraph; this is its
short form. Search by *meaning* — local semantic search — is deliberately not
claimed here: it is a 1.1 feature (RL-7), off by default when it arrives.

Every clause is something a named competitor cannot say. Every clause is also
a commitment this specification has to make true, and Section 05 lists the
claims that must be verified before they appear on the landing page.

## Product principles

These are derived from the evidence, not chosen for taste. Each has a citation
in the research report, and each resolves design arguments in the sections
that follow.

1. **Result restraint over result breadth.** "If I write teams, I want to get a
   single result that will be the teams app on my computer." Adding a source
   to the pool never justifies a longer list; it justifies a better first
   result. Nesting — "enter the extension first" — is a defect.
2. **Latency, memory and result stability are correctness, not polish.** The
   first keystroke is never dropped. In-flight queries are cancelled per
   keystroke. Results never reorder under the cursor. Idle memory is bounded
   and shown. These are release gates, not aspirations.
3. **Nothing leaves the machine.** No telemetry, ever. No account. The only
   network calls are the updater and a web search the user explicitly picked.
   Indexes, clipboard and snippets are local, encrypted at rest, and deletable
   in one action.
4. **No AI upsell.** Where a model helps — semantic file search, text
   transforms on a selection — it is bundled, runs offline, and is never a paid
   tier or a chat box.
5. **Switch, don't spawn.** A running window outranks launching a second copy.
6. **Keyboard-first, mouse-complete.** Every action has a key; every key has a
   visible affordance.
7. **Failure is visible.** An action that fails says so, in the overlay, with a
   reason. Silent no-ops are bugs.
8. **Ship what can ship.** Undocumented Windows interfaces that break on every
   build are not features; they are support tickets. Section 01 and 03 name the
   traps and the sections do not walk into them.

## Goals for 1.0

Ranked as the research ranked them. Section numbers name the owner.

| Rank | Feature | Owner | Horizon |
| --- | --- | --- | --- |
| 01 | Switch to the running window, don't launch a second copy | 02 (ranking), 03 (action) | 1 |
| 02 | Every Settings page and Control Panel applet by name | 02 | 1 |
| 03 | Space-bar Quick Look | 04 | 1 |
| 04 | Native clipboard history, free and unlimited | 04 | 1 |
| 05 | Latency, memory and result-stability guarantee | 01 | 1 |
| 06 | Snippets and text expansion | 04 | 1 |
| 07 | Own file index — filenames via MFT+USN, content via Windows Search | 01 (helper), 02 (index) | 2 |
| 08 | Keyboard window placement and layout restore | 03 | 2 |
| 09 | Audio output switching by name | 04 | 1 |
| 10 | Act on the current selection; file actions that bypass the context menu | 04 | 3 — in 1.0, pulled forward by RL-6 |
| 11 | Local semantic search with a bundled model | 02 | 3 — deferred to 1.1 (RL-7); the model is not in the 1.0 installer (SI-79, PA-30) |
| 12 | Save/Open dialog navigation | 04 | 3 — deferred to 1.1 (RL-7) |
| — | Fix `PrintWindow` capture returning black on Chromium/Electron | 01 | 1 (defect) |

Recommendation 13 from the research — a third-party extension API — is
deliberately **not** in 1.0. It is the widest structural gap in the market and
also the one whose window is closing (Microsoft has JS/TS support on the
Command Palette roadmap); it is a strategic decision for after 1.0 proves the
core, and it is recorded here so it is not forgotten.

## Non-goals for 1.0

Each of these is a real request with votes attached. Each is out, and the
reason is recorded so it is not re-litigated.

- **Virtual desktop creation, switching or naming.** The documented API has
  three methods; everything else is undocumented COM that breaks 2–3× a year.
  PowerToys #58 has 338 👍 and zero maintainer comments in seven years.
- **Moving or restyling the taskbar; hiding Start's Recommended section.** The
  two largest vote counts in the corpus (24,046 and 17,479) and outside what a
  launcher can reach. Read as proof the taskbar has failed as a switching
  surface; do not build against it.
- **An automatic tiling window manager.** komorebi and GlazeWM exist. Flux
  places windows on command; it does not manage them.
- **A separate Mission Control / Exposé view.** Built, shipped, and removed at
  the product owner's request on 2026-09-03. Window switching lives in the
  overlay's result list and active-apps strip.
- **Live browser tab access.** No supported API; UIA needs
  `--force-renderer-accessibility` with browser-wide CPU cost. Live tabs are a
  browser extension, which is a different product. Reading browser *history*
  from each browser's SQLite database was considered a candidate source and is
  **not in 1.0**: Section 02 specifies no such source, and this overview follows
  the owning section rather than the other way round.
- **MSIX / Microsoft Store distribution.** Container isolation breaks global
  hooks; `inputObservation` is partner-only. Direct distribution only.
- **Windows AI / Phi Silica dependence.** Requires specific GPUs, Developer
  Mode and vendor drivers; the user can delete the model. Models are bundled.
- **Cloud sync of any kind.** Not in 1.0; would need a privacy story this
  positioning does not yet have.
- **Telemetry.** Never, not as a non-goal for 1.0 but as a product commitment.
- **Per-app audio routing, tabs for arbitrary windows, minimise-to-tray of
  foreign windows, hot corners.** Requested; not launcher-shaped.

## Release horizons

Section 05 owns the release plan and gates; this is the shape.

- **Horizon 1 — 0.2.x:** everything that needs no new privileges and no new
  distribution requirements. The capture fix, switch-don't-launch, the
  Settings/Control Panel catalogue, Quick Look, clipboard history, snippets,
  audio switching, and the instrumentation that makes the performance
  guarantee measurable. Flux becomes visibly better than the free
  alternatives.
- **Horizon 2 — 0.3.x:** the architectural commitments. The elevated indexer
  and the file index, the Windows Search fallback, keyboard placement and
  layout restore, the signed build with `uiAccess` installed to Program Files,
  and the antivirus false-positive process.
- **Horizon 3 — 1.0:** selection actions and OCR, plus every gate met. 1.0 adds
  no new feature area beyond selection actions (RL-5, RL-6): it is 0.3 with the
  budgets met, WCAG 2.2 AA reached, and every landing-page claim verified true
  (Section 05, "claims that must be true"). **Local semantic search and
  Save/Open dialog navigation are 1.1, not 1.0** (RL-7), along with the
  extension API.

## Shared conventions

Every section follows these so the six documents read as one.

- **Requirement IDs** are prefixed per section and numbered, and are stable once
  a section is approved: a removed requirement is marked withdrawn, not
  renumbered. The prefixes in use are `PA-` (01); `SI-` (02); `WS-` (03);
  `FR-`, `CL-`, `SN-`, `QL-`, `SA-`, `AU-`, `QT-` (04); and `PS-`, `KB-`, `ST-`,
  `OB-`, `AX-`, `PR-`, `QA-`, `RL-` (05). A cross-section reference always names
  the ID, never just the section.
- **Every requirement has an acceptance criterion** an engineer can turn into
  a test or a manual check. "Fast" is not a criterion; "p99 keystroke-to-paint
  under N ms measured as defined in PA-x" is.
- **Rejected alternatives are recorded** beside the decision that rejected
  them, with the reason, so they are not proposed again.
- **Existing files are cited by path** wherever a requirement changes current
  behaviour, so the diff is predictable.
- **Open questions** appear only where the product owner genuinely has to
  choose. Everywhere else the section decides and records why.
- **Windows versions.** Supported: Windows 10 22H2, Windows 11 23H2, 24H2,
  25H2. Behaviour that differs by version is called out where it occurs.
- **Numbers from the research** (votes, stars, memory figures) are quoted as
  of 3–4 September 2026 and will drift; they justify priorities, they are not
  requirements.

## Glossary

- **Overlay** — the full-screen dimmed sheet that is Flux's main window.
- **Pool** — the single ranked list every result kind is merged into
  (`src/lib/buildResults.ts`).
- **Frecency** — the frequency-and-recency weight applied to match scores
  (`src/lib/frecency.ts`).
- **Result kind** — Section 02's enum (SI-1) and its spelling, used everywhere:
  `app` (win32 or packaged), `window`, `setting`, `file` (a recent file, an
  indexed file, or a folder), `clip` (clipboard mode only — CL-16), `snippet`,
  `action`, `tool` (built-in tools, `/commands` and the web fallback), and
  `semantic` (1.1+). Display badges may read `Folder`, `Command` or `Web`, but
  the kind underneath is one of these nine (PS-5).
- **Helper** — the elevated companion process that owns the file index
  (Section 01).
- **Result stability** — the rule that results never reorder under the cursor
  (Section 01's PA-34 defines it, including both freeze triggers; Section 02's
  SI-72–SI-76 implement the state machine).
- **WGC** — Windows.Graphics.Capture, the capture API replacing `PrintWindow`.
- **UIPI** — User Interface Privilege Isolation, the reason an unprivileged
  process cannot receive input while an elevated window has focus.
- **uiAccess** — the manifest flag that lifts the UIPI ceiling for a signed
  binary installed to a protected location.
- **Horizon** — one of three release bands; not a date.

## How to review this specification

Read 00 (this), then 05 for the product as a user sees it, then 01 for what it
costs to build, then 02–04 for each feature area. Disagreements are filed
against the owning section. A section moves from `draft` to `approved` when
its open questions are closed and its requirements have no acceptance
criterion left blank.
