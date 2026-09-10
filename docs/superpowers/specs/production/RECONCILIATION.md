# Reconciliation of the six production specification documents

Date: 2026-09-03
Scope: `docs/superpowers/specs/production/00`–`05`
Rule applied: 00's "Shared conventions" — where two sections touch, the
**owner's** decision wins and the other section is edited to reference the owner
rather than restate or contradict. No requirement ID was renumbered; superseded
decisions are marked in place with the reason, so a reader who remembers the old
text finds out what happened to it.

Ownership as declared in 00 and used throughout: **01** process model,
distribution, capture policy, performance budgets, hotkey robustness, data
layer, diagnostics · **02** the result pool, its kinds, ranking, prefixes and
tokens, the file and settings index, the stability state machine · **03** the
window data model, the foreground/focus-switch sequence, enumeration, placement,
layout profiles · **04** clipboard, snippets, Quick Look, selection actions,
audio, quick toggles · **05** overlay information architecture, the complete
keyboard model, Settings IA, onboarding, accessibility, the privacy statement,
release gates and milestones.

---

## 1. Contradictions found and resolved

| # | Section A said | Section B said | Owner | Resolution | Files edited |
| --- | --- | --- | --- | --- | --- |
| 1 | **02**: a `clip` result kind lives in the general pool with a 3-row diversity quota (SI-13–SI-15, SI-68), and left "clipboard entries in the default pool?" open | **04** (CL-16): clipboard entries do **not** enter the general pool; one "search clipboard history" row appears only when everything else is empty, and `//` enters clipboard mode. **05**'s wireframe (f) shows a clipboard mode | 04 | 04's decision stands. 02 scopes the `clip` kind to clipboard mode (new scope note above SI-13), rewrites SI-13/SI-14/SI-15 accordingly, removes `clip` from the SI-68 quota table and from the SI-67 tiebreak, and closes its open question 2 with 04's answer. 05's wireframe (f) now names `//` as the primary entry and KB-5 lists it | 02, 04, 05 |
| 2 | **04** (QL-1): Space previews only once the user has arrowed into the list | **05** (KB-9): Space previews only when it cannot be part of the query | 05 | KB-9 is the single rule. QL-1 now references it, records why the arrow-first rule was narrower (it makes the top row — the one the launcher tries hardest to get right — the only unpreviewable row, and couples a key binding to 02's stability commitment state), and keeps only the `quicklook_space_always` opt-out. KB-9 gained the rejected alternative; KB-6's Space row now defers instead of restating a third variant | 04, 05 |
| 3 | **03** (WS-5, WS-6): a seven-step verified foreground chain returning `SwitchOutcome`, 450 ms ceiling | **04** (FR-2): its own `AttachThreadInput` + poll-until-foreground, 400 ms ceiling | 03 | One mechanism. FR-2 is now a thin wrapper that calls `focus_window` (WS-5) with WS-6's verification and **450 ms** ceiling, keeping only what is paste-specific: hiding the overlay first, the 30 ms settle before `Ctrl+V` (moved into FR-3 where it belongs), clipboard save/restore, and the refusal to re-resolve a closed window by `identity_key`. WS-5 and WS-6 now state that they are the only foreground path in the product; WS-7 records FR-2's hide-first order as its one annotated exception | 03, 04 |
| 4 | **02** (SI-34): elevated windows included in the pool, and "focusing an elevated window works" | **03** (WS-9): switch stops at `Refused { Elevated }` before `uiAccess` | 03 for the switch, 01 for `uiAccess` | All three now agree: **enumerated and ranked (SI-34, WS-10), badged `Elevated`, switch refused with a visible reason (WS-9, WS-52) until the signed `uiAccess` build in Horizon 2 / v0.3 (PA-15, RL-4).** SI-34 rewritten; WS-9 gained the horizon and the "still listed" clause; 05's Known Issues line, which credited the *indexer helper* with closing this, now credits `uiAccess`; ST-7 likewise | 02, 03, 05 |
| 5 | **05** (PS-7, §0.1): 8 rows max, **3 rows of any one kind** | **02** (SI-68, SI-69): 8 total; `file` capped at 3, windows bounded per app by SI-27, everything else uncapped | 02 | 05 adopts 02's table. PS-7 rewritten to reference SI-68/SI-25/SI-27 and states why a flat 3-per-kind is wrong (a user with five matching apps wants five). SI-68 gained a note naming itself as the source for the whole spec. §0.1's restraint contract updated | 02, 05 |
| 6 | **05** (OB-7): clipboard capture off until an explicit one-time question | **04** (CL-9): off until explicitly enabled | agree | Confirmed, and cross-linked in both directions. CL-9 now names OB-7 as the onboarding half; OB-7's acceptance names 04's real flag (`clipboard_enabled`, not `clipboard.capture`). 02's SI-13 already respected "not enabled" and now cites CL-9 and OB-7. 04's open question 1 is marked decided rather than left open | 02, 04, 05 |
| 7 | **01** (PA-24): on-demand stills; "Live window previews" off by default | **03** (WS-26/27) defer correctly; **05**'s Settings IA had no such toggle | 01 owns the default, 05 owns where it lives | Added the **Live window previews** switch (default off) to 05's Windows settings page, with 01's yellow-border wording; PA-24 now names 05 §4.3 as its home and 03 as the surface behaviour | 01, 05 |
| 8 | **01** (PA-34) both freeze triggers; **02** §6.3 defers correctly | **02** (SI-74) listed a shorter commitment key set than PA-34 | 01 | SI-74's commitment list now matches PA-34 exactly (`↓ ↑ Home End PageDown PageUp Tab →` plus pointer hover) and says PA-34 is the rule. 05 states no third variant — P6 and QA-7 defer, and KB-6 no longer restates the Space/stability coupling | 02 |
| 9 | **05** (KB-1): quarters on `Ctrl+Alt+Shift+←…`, monitor move on `Ctrl+Alt+PageUp/Dn`, layouts on `Ctrl+Alt+Shift+1…9`, `Win+Alt+Arrow` fallbacks, snippet prefix `;;` | **03** (WS-31): quarters `Ctrl+Alt+1…4`, centre `5`, fill `6`, monitor move `Ctrl+Alt+Shift+←/→`, layout restore `Ctrl+Alt+Shift+R`, and **never** any `Win+…`. **04**: clipboard/audio/OCR hotkeys all unbound | 05 owns the table; 03 owns the placement chords in it | KB-1 rebuilt as **the complete registry**: it now carries WS-31's chords verbatim (resolving a direct collision — 05's quarters chord was 03's move-to-monitor chord), drops the `Win+Alt` fallbacks for `Ctrl+Shift+Alt` ones, adds the missing OCR row, names the defining requirement per row, and replaces the `;;` prefix with SN-2/SN-10's real trigger model. 04 adopts KB-1's defaults for `clipboard_hotkey` (`Ctrl+Alt+V`) and `audio_cycle_hotkey` (`Ctrl+Alt+O`) and records that the selection/Quick Look shortcuts are KB-1 rows. 03 notes WS-31 is KB-1's placement half. Acceptance now asserts no two rows collide and no row contains `Win` | 03, 04, 05 |
| 10 | Cross-references by ID, many wrong | — | — | Fixed: 03's `WS-13`→`WS-17` (UWP), `WS-29`→`WS-38` (restricted messaging), `WS-32`→`WS-41` (identity key), `WS-40`→`WS-38` (refusal message), `WS-33`→`WS-32` (chord registration failure), `WS-38`→`WS-44` (layout restore chord); 02's `SI-53`→`SI-68` (quota), `SI-52/SI-53`→`SI-67/SI-68` (SI-1 acceptance), `SI-74`→`SI-87` (`warm()`), `SI-78`→`SI-84/85` (sync budget), `SI-16`→`SI-28` (launch new instance); 05's `OB-5`→`OB-7` (clipboard consent, twice). Bare "Section 0N owns X" references throughout 01–05 now carry the ID | 01, 02, 03, 05 |
| 11 | **00** glossary kinds ("settings page", "indexed file", "clipboard entry"); **05** §0.1 kinds (`folder`, `command`, `web`); **04** AU-4 (`kind = audio`) | **02** SI-1 enum: `app window setting file clip snippet action tool semantic` | 02 | All three now use 02's spelling. 00's glossary rewritten; 05 §0.1 maps its badge vocabulary onto the enum and PS-5 states the mapping (a folder is a `file`; `Command`/`Web` are `tool`); 04's audio endpoints are `action` rows keyed `act:audio.default:<id>` per SI-2 | 00, 04, 05 |
| 12 | **00**: semantic search and Save/Open dialog navigation in Horizon 3 = 1.0 | **05** (RL-6, RL-7): 1.0 adds only selection actions; semantic search, dialog navigation and the extension API are 1.1+ | 05 | 00's goals table and horizon description follow 05: rec 10 in 1.0 (pulled forward by RL-6), recs 11 and 12 deferred to 1.1. 02 §7 and SI-79 now say the same, and SI-79 records that the 60 MB model cannot ship inside PA-30's 12 MB installer | 00, 02 |
| 13 | **02** (SI-42): supported matrix "Windows 10 22H2, Windows 11 22H2/23H2/24H2/25H2" | **00** and **05** (M-1): Win10 22H2, Win11 23H2/24H2/25H2 | 00 | SI-42 drops Windows 11 22H2 and cites 00's matrix | 02 |
| 14 | Mission Control | — | — | Verified: the only three mentions are removal/rejection records (00's non-goals, 03's WS-24 citing the removed design's own documentation, 03's non-goal 5). No section treats it as live | — |
| 15 | **02** (SI-9): `Ctrl+Enter` closes the window; **05** (KB-8): `Shift+Enter` closes it | **03** non-goal 6: closing windows from Flux is out — a destructive action on a foreign window from a fuzzy row | 03 | Close removed from both. SI-9 now offers `Ctrl+Enter` = place (WS-29) and cites the non-goal; KB-8's window row is Enter/focus, Shift+Enter/new instance, Ctrl+Enter/place, with the removal recorded; KB-11's example updated; 02's file table no longer adds a `close_window` command | 02, 05 |
| 16 | **03** (WS-3): `Ctrl+Enter` launches a new instance | **02** (SI-28) and **05** (KB-8): `Shift+Enter` does | 05 | WS-3 rebound to `Shift+Enter`, with `Ctrl+Enter` = place. 05's wireframe (b) hint strip already showed `⇧↵ new window` | 03 |
| 17 | Clip-row modifiers: **02** (SI-14) Ctrl+Enter copy / Shift+Enter plain text; **04** (CL-17) Ctrl+Enter plain text / Shift+Enter copy; **05** (KB-8) Ctrl+Enter copy, Shift+Enter unused | 04 owns the clipboard actions, 05 owns the bindings | 04's mapping, recorded in 05 | One mapping everywhere: Enter = paste, `Ctrl+Enter` = paste as plain text, `Shift+Enter` = copy without pasting, `Delete` = delete. SI-14 and KB-8 both corrected | 02, 05 |
| 18 | File-row modifiers: **02** (SI-12) Shift+Enter = open containing folder | **05** (KB-8): Shift+Enter = open with… | 05 | SI-12 follows KB-8; `Ctrl+C` (copy path) added to KB-6 so 02's binding is in the keyboard model | 02, 05 |
| 19 | `Tab` bound three ways: **05** (KB-6) action menu; **02** (SI-25) expand a window group; **02** (SI-70) expand a single-result collapse | — | 05 | `Tab` is the action menu, everywhere. `→` is the expand key, everywhere: SI-25 drops "(or Tab)", SI-70/SI-71's footer becomes "press → for all", and KB-6's `→` row names both cases | 02, 05 |
| 20 | **01** (PA-19, non-goal 7): **no** low-level keyboard hook, ever | **04** (SN-5): snippet expansion needs `WH_KEYBOARD_LL` | 01 | PA-19 now names 04's expansion hook as the one sanctioned `WH_KEYBOARD_LL` and states the conditions that make it acceptable (opt-in per SN-8, buffer-and-return per SN-5, never persisted per SN-6, `// av-exempt:` justification, named in PA-18's submission document). The global hotkey still uses `RegisterHotKey` only; non-goal 7 narrowed to match | 01 |
| 21 | Clipboard caps: **01** §6.2 (1,000 entries / 200 MB / 30 days); **04** (CL-11, CL-12: 1 GiB budget, 10,000 items, no default age limit); **05** §4.4 (10,000 entries, 30-day default, 1/4/16 MB item radio) | 04 owns clipboard retention | 04 | 01's data table and 05's Clipboard settings page both defer to CL-11/CL-12: byte budget 1 GiB (128 MiB–8 GiB), 10,000-item ceiling, retention defaulting to "Until I delete it", per-class item caps read-only (text 8 MiB, images 64 MiB, file lists 1024 paths) with truncate-and-badge rather than silent skip | 01, 05 |
| 22 | Data locations: **05** §7.2 put everything under `%APPDATA%\com.flux.launcher\` (`icons\`, `thumbs\`, `index\`, `clipboard.db`, `logs\flux.log` 7-day) and layouts inside `flux.config.json` | **01** §6.2 (three roots) and **03** (WS-48: a separate `layouts.json`) | 01, with 03 for layouts | 05's inventory rewritten to 01's real paths and retentions (roaming config/usage/layouts; `%LocalAppData%\Flux\cache|store|logs|crashes`; `%ProgramData%\Flux\index` with PA-41's ACL) and 01's log policy (5 files × 5 MB, PA-46) | 05 |
| 23 | **05** (§8.2): keystroke p50 ≤ 12 / p99 ≤ 30 ms, installer ≤ 30 MB (warns), idle CPU ≤ 0.1 %, index build 90 s (warns) | **01** §4.1 (p50 ≤ 8 / p99 ≤ 32, installer > 12 MB fails), **02** (SI-50), **03** (WS-59: idle CPU < 0.5 %) | 01, with 02 and 03 for their own | §8.2 restated in the owners' numbers with an owner column, including PA-27/PA-28/PA-29/PA-30, SI-50's build ceilings (now blocking, not warning), and WS-59's CPU figure. §0.4's "must be reconciled before 0.2 ships" hedge removed | 05 |
| 24 | **05** (QA-12, M-12, RL-8): NSIS installer offered second, tested, and counted | **01** (PA-12): MSI only; the NSIS target is removed | 01 | QA-12 rewritten to "the MSI is the only installer", M-12 and RL-8 updated | 05 |
| 25 | **05** (QA-10): any AV detection blocks the release | **01** (PA-17): >2 engines, or any of five named engines, fails; PA-18 owns submissions | 01 | QA-10 defers to PA-17/PA-18 and keeps only the release-notes obligation | 05 |
| 26 | **05** (QA-13): an older build meeting an unknown config schema writes a `.bak` and continues | **01** (PA-40): it loads with defaults and **never writes back** | 01 | QA-13 follows PA-40, and its acceptance now asserts the config is left byte-identical | 05 |
| 27 | **05** (ST-16, PR-7): the diagnostics export contains "no file paths… and nothing else" | **01** (PA-51, PA-47): the bundle includes redacted log lines and a reduced config | 01 | ST-16 and PR-7 now describe PA-51's three actions and PA-47's structural redaction (basenames at INFO, `%USERPROFILE%` substitution, queries never logged), keeping the never-uploaded guarantee exact rather than absolute-and-false | 05 |
| 28 | **05** (§0.3, PR-5, wireframe (f), AX-7, AX-10, §7.3): a masked "Secret" tombstone row records that a copy was declined | **04** (CL-5): excluded content is dropped before any payload is fetched; nothing is stored | 04 | The tombstone is removed from 05 and the trade-off recorded as a rejected alternative in wireframe (f), since it means recording something about a copy the source asked Flux not to record. PR-5 now states that not even a tombstone is written; AX-7's state suffixes replaced with ones that exist (`elevated`, `off-screen`, `stale`). **Worth the product owner's attention — see §3.1** | 05 |
| 29 | **05** (ST-12, OB-9): import snippets from Espanso, Alfred and Raycast | **04** (SN-4): Espanso only; Alfred and Raycast explicitly rejected with reasons | 04 | ST-12 and OB-9 offer Espanso YAML and Flux JSON only, and carry SN-4's reasoning | 05 |
| 30 | **05** (§0.3, ST-9): snippets are `{abbreviation, body, tags}` | **04** §3.1: `{id, trigger, name, body, case_sensitive, word_boundary, enabled}` — no tags | 04 | 05 uses 04's model; the editor shows the flags instead of a tag field | 05 |
| 31 | **05** (ST-6): a layout profile refuses to apply against a different monitor signature | **03** (WS-42, WS-45): exact match auto-restores, loose match offered manually, a missing monitor places that window proportionally on the primary and reports it | 03 | ST-6 rewritten to WS-42/WS-45's behaviour — Flux neither scatters windows silently nor abandons a whole profile because one monitor changed | 05 |
| 32 | **05** (§4.2): file index defaults to the system volume only; a short exclusion list | **02** (SI-45, SI-46): every fixed NTFS volume; a specified exclusion set | 02 | 05's Search page follows SI-45 and SI-46 | 05 |
| 33 | **05** (§4.3): placement gap slider 0–24 px | **03** (WS-39): 0–32, DIPs at 96 dpi | 03 | 05 follows WS-39; the placement-outline switch (WS-51) added, since 03 specifies it and Settings had no home for it | 05 |
| 34 | **05** (§0.1): prefixes `/ > ? : @ ~` assumed from 02 | **02** (SI-54, non-goals): no per-source modes; `/` only, plus filter tokens. **04**: `//` and `sel` | 02 for tokens, 04 for its modes | §0.1 replaced with the real prefix table (`/`, `//`, `sel`, and SI-55's filter tokens) and states that `>`, `?`, `:`, `@`, `~` do not exist. No KB row bound them, so nothing else changed | 05 |
| 35 | **03** (WS-25): a capture session lives ≤ 150 ms | **01** (PA-23): 250 ms first-frame timeout per window | 01 | WS-25 keeps the one-frame-then-close policy (which is 03's to own) and takes PA-23's 250 ms timeout instead of inventing a second number | 03 |
| 36 | **05** (KB-11): no destructive key without a confirm | **04** (CL-17): `Delete` on one clipboard row acts immediately, undo is a re-copy | 04 for the clipboard, 05 for the rule | KB-11 keeps the rule and names the single carve-out; bulk clear still confirms. CL-17 cross-references the carve-out so neither reads as an oversight. 05's wireframe (f) hint corrected from `⌫` to `Del` (Backspace leaves the mode, CL-17) | 04, 05 |
| 37 | **00**: browser history from the SQLite database "is in scope (Section 02)" | **02**: specifies no such source | 02 | 00 records it as considered and not in 1.0 | 00 |
| 38 | **00** (shared conventions): requirement prefixes listed as `PA- SI- WS- CL- PS-` | 04 uses `FR- CL- SN- QL- SA- AU- QT-`; 05 uses `PS- KB- ST- OB- AX- PR- QA- RL-` | 00 | 00 lists the prefixes actually in use, and requires cross-references to name the ID | 00 |
| 39 | **05** (§0.2): `listWindows()` yields "non-cloaked" windows | **03** (WS-12): cloaked-and-on-another-desktop windows are kept and badged | 03 | §0.2 follows WS-12 and names WS-5 as the switch verb | 05 |
| 40 | **01** (§1.6): the MSI registers and starts `FluxIndexer` at install time | **05** (OB-3): the helper is not requested during onboarding; it is requested on first use of the Flux index | unresolved — this **is** 01's open question 4 | Both sections now cross-reference each other at the point of disagreement and say that amending one means amending the other. **See §3.2** | 01, 05 |
| 42 | **02** (SI-33 acceptance): "a dependency-graph test asserts no `IVirtualDesktop`-family symbol is referenced anywhere in the tree" | **03** (WS-11): Flux uses exactly three **documented** `IVirtualDesktopManager` methods — `IsWindowOnCurrentVirtualDesktop` and `GetWindowDesktopId` are what produce SI-32's badge and WS-12's cloaked split, and `MoveWindowToDesktop` is refused | 03 owns the virtual-desktop surface | SI-33's acceptance rewritten to "no `IVirtualDesktop`-family symbol **outside `IVirtualDesktopManager`'s three documented methods**", naming `IVirtualDesktopManagerInternal` as the family the report's traps table is actually about. SI-33's body keeps its point — no *special handling* of a cross-desktop switch, which `SetForegroundWindow` does on its own — and now says which half was superseded. Added 2026-09-04 by the T3 spec review | 02 |
| 41 | **01** (PA-43): the clipboard store is one sealed DPAPI blob rewritten atomically | **04** (CL-10): a SQLite/WAL index plus per-item blobs | unresolved — engineering, not product | The invariant both agree on (DPAPI user scope, no plaintext searchable index on disk, corruption non-fatal) is preserved in PA-43; the layout question is flagged in both sections at the point of conflict. **See §3.3** | 01, 04 |

**Second pass, 2026-09-04 — conflicts surfaced by building Quick Look (T8).**

| # | Section A said | Section B said | Owner | Resolution | Files edited |
| --- | --- | --- | --- | --- | --- |
| 42 | **04** (QL-14): scrolling inside the preview is `PageUp`/`PageDown` and `Home`/`End` | **05** (KB-7): `Ctrl+↑`/`Ctrl+↓` scroll and `Ctrl+Home`/`Ctrl+End` jump | 05 | KB-7 wins, on the same ownership rule that settled QL-1 in KB-9's favour, and on a substantive collision: KB-6 already binds all four of QL-14's keys to moving the selection, in the same state, with focus never leaving the search field. QL-14's key list is replaced by a reference to KB-7 and the old list recorded as superseded; KB-7 now states that it is the only statement of these keys | 04, 05 |
| 43 | **01** (PA-53): `frame-src 'none'`, no `media-src`, asset protocol named only as `asset:` | **04** (QL-5, QL-4): PDFs render in an `<iframe>` on the asset protocol; video and audio stream from `<video>`/`<audio>` on it | 01, amended | PA-53 amended to `frame-src http://asset.localhost`, a new `media-src`, and both spellings of the asset origin. The compensating control is recorded in PA-53: the iframe carries `sandbox="allow-same-origin"` and nothing else (QL-15), the host is one fixed local origin, and removing the sandbox attribute reverts the row to `'none'` and takes the PDF path with it. The alternative was failing QL-5's PDF path outright | 01 |
| 44 | **01** (PA-55): the asset scope "is not widened" | Quick Look's first implementation widened it to `$HOME/**` so images, PDFs and media could be served | 01 | PA-55 holds, with the mechanism written in: the configured scope keeps the icon cache only, and `preview_file` grants per file at runtime via `Manager::asset_protocol_scope()` → `allow_file`. ~~bounded (64 LRU grants) and revoked on hide~~ — **superseded 2026-09-04 by row 46**: grants are allow-only, uncapped, and the ledger is never cleared, because `tauri`'s `forbid_file` is permanent. A grant lasts until the process exits. The static scope *is* the boundary because an asset-protocol request never reaches `validate_path`, so `$HOME/**` would have made every file in the profile readable by any renderer-side script — the exact escalation this row exists to prevent. `in_asset_scope` and its config-mirroring test are replaced | 01, 04 |
| 45 | **04** (QL-6): highlighter ≤ 120 KiB raw; (QL-7) Markdown ≤ 40 KiB gzipped, same chunk | Measured: 128.5 KiB raw / 43.0 KiB gz, and 45.6 KiB gz | 04, amended | Both budgets amended to the measurement with the reason on the line (132 KiB raw, 47 KiB gz), because every route under the old numbers changes what QL-6 and QL-7 name — dropping listed languages, or dropping `linkify`/`markdown-it`. QL-7 also corrected to its own chunk rather than the highlighter's. The gzip figure the budgets exist to protect is still met for the highlighter | 04 |
| 46 | **PA-55** (as ruled, point 3): grants are "bounded and revoked", `forbid_file` on eviction and on hide | `tauri` 2.11.5: `forbid_file` is permanent and takes precedence, with no removal — so a revoked path can never be previewed again in that process | 01, ruled again | `forbid_file` is not a revocation primitive and must not be used as one. Point 3 superseded (and row 44's mechanism with it): grants are allow-only, the 64-entry LRU cap goes with the revocation it existed for — an evicted entry could only be forgotten, never withdrawn — the ledger deduplicates instead of revoking and is never cleared, and the residual (a granted path stays servable until exit) is stated in PA-55 along with why it is not the load-bearing control — a renderer that can invoke `preview_file` can re-obtain any grant regardless. A regression test for preview → hide → preview is added to the acceptance | 01 |

## 2. Open questions remaining, deduplicated

| # | Question | Owning section | Recommendation on record |
| --- | --- | --- | --- |
| 1 | The legal entity name on the code-signing certificate — the permanent publisher identity in the UAC and SmartScreen dialogs, unchangeable later without resetting reputation (PA-16) | 01, OQ 1 | None. Gates the first signed build |
| 2 | The update origin: a domain still under the project's control in five years, since it is compiled in and pinned. Also decides GitHub Releases vs object storage | 01 OQ 2 · **same question as 05's Q2** | 05 recommends GitHub Releases, so that Flux operates no server at all and §7.1's claim is unambiguous. Needed by 0.2 |
| 3 | Is the `beta` channel public at 1.0? | 01, OQ 3 | None. The mechanism ships either way |
| 4 | Does the MSI register `FluxIndexer` unconditionally, or is the helper offered? | 01, OQ 4 · touches 05's OB-3 and closes 02's former OQ 1 | 05's OB-3/OB-4 already specify the offered path (requested on first use of the Flux index, declining a first-class outcome). Recommendation: keep OB-3 and make the MSI's service registration conditional. **Whichever is chosen, 01 §1.6 and 05 OB-3 must be amended together** |
| 5 | Which model for semantic search, and does it ship in the installer or download on enable? | 02, OQ 3 | None recorded. Note that PA-30's 12 MB installer ceiling rules out bundling a 60 MB model today, and RL-7 puts the feature in 1.1, so the decision is not urgent |
| 6 | Are placement chords on by default, or opt-in? | 03, OQ 1 | The spec assumes on by default with one visible switch in Settings and a first-run mention; the alternative is off by default with the overlay commands still working |
| 7 | Does `restore` (`Ctrl+Alt+↓`) also un-maximize a window Flux never placed? | 03, OQ 2 | The spec restores only Flux's own pre-placement state (WS-36) and does nothing otherwise |
| 8 | Should automatic layout restore ever default on once a profile is saved? | 03, OQ 3 | The spec says no — unprompted window movement is the largest trust cost in that section |
| 9 | Is Windows-history detection worth a one-time offer to turn `Win+V` off? | 04, OQ 2 | CL-20 says Flux never touches that key. If offered, it must be an explicit button stating exactly what it changes, and the onboarding copy changes with it |
| 10 | Should `selection_clipboard_fallback` be discoverable at all, or config-file only? | 04, OQ 3 | SA-3 puts it in Settings behind a warning; hiding it keeps synthetic `Ctrl+C` out of the product's surface area at the cost of the Electron apps UIA cannot reach |
| 11 | Does 1.0 ship a landing page and a domain, or is the README the product page? | 05, Q1 | If there is no page, QA-40's requirements collapse onto the README with no other change. Needed by the start of 0.3 |
| 12 | OV or EV code-signing certificate, and who holds it? | 05, Q3 | EV no longer grants automatic SmartScreen reputation, so it is a business call. Needed by the start of 0.3 |
| 13 | Is third-party packaging (winget, Scoop, Chocolatey) official or community? | 05, Q4 | RL-8 counts it either way; an official manifest is a maintenance commitment and a second signing surface. 01 §2.1 recommends shipping a winget manifest *after* the MSI has SmartScreen reputation |

**Closed during this pass, recorded so they are not reopened by accident:**
02's OQ 1 (file index default — decided by OB-3/OB-4, with the residue moved to
01's OQ 4), 02's OQ 2 (clipboard in the pool — decided by CL-16), and 04's OQ 1
(clipboard capture default — decided by OB-7).

## 3. Not resolvable by editing — needs the product owner or an engineering decision

### 3.1 The declined-copy tombstone (product owner, low stakes)

04's CL-5 drops content an app marked "don't record this" before any payload is
fetched, and stores nothing at all. 05's wireframe (f) and PR-5 wanted a masked
"Secret" row naming the source app and time, so that a user seeing a gap in
their history knows Flux *declined* rather than *failed*. I applied the
ownership rule — 04 wins, the tombstone is removed from 05 — because a tombstone
means recording something about a copy the source asked not to be recorded, and
that is a capture decision. **It is a genuinely good affordance and the product
owner may want it back**; adopting it means amending CL-5 (to write a
source-and-time-only row on the drop path) rather than amending 05.

### 3.2 Is the helper installed by the MSI, or offered on first use? (product owner)

This is 01's open question 4, and the two documents currently describe different
worlds: 01 §1.6 has the MSI registering and starting `FluxIndexer` during
install, in "the one UAC prompt the product ever shows"; 05's OB-3 has the
helper requested later, on first use of the Flux index, with declining a
first-class outcome (OB-4). Both are internally coherent and the fallback ladder
(01 §1.7) makes either workable. I did **not** pick one — it is a
trust-positioning call the specification explicitly reserves — and instead
cross-referenced both sides so neither can be implemented without noticing the
other. Whoever answers it must amend 01 §1.6 and 05 OB-3 in the same change.

### 3.3 Sealed blob versus SQLite/WAL for the clipboard store (engineering)

01's PA-43 specifies the clipboard store as a single DPAPI-sealed blob held
decrypted in memory and rewritten atomically with a 5-second debounce. 04's
CL-10 specifies a SQLite database in WAL mode plus per-item blob files, sealed
through 01's `seal`/`unseal`. A live WAL database cannot be a single sealed
blob: WAL implies the engine writing a journal beside a file it opens itself.
The privacy invariant both sections share — DPAPI **user** scope, and no
plaintext searchable index on disk — is unaffected, so I preserved it in PA-43
and flagged the layout question at both sites rather than inventing a design.
The two viable shapes are (a) seal the index and open it by unsealing into
memory, journal disabled, which fits PA-43 as written and costs a full rewrite
per debounce window, or (b) keep the WAL database in a DPAPI-protected directory
with per-record sealing and narrow PA-43's "one blob" rule to the snippet store,
which is faster but leaves database metadata (row count, sizes, timestamps) in
the clear. This needs an engineering decision before either section is built
from, and PA-43 is where the answer is recorded.

## 4. Sanity checks

```
$ grep -n -i "mission control" docs/superpowers/specs/production/*.md
00-overview.md:127: - **A separate Mission Control / Exposé view.** Built, shipped, and removed…
03-window-switching-and-placement.md:469: …which the removed Mission Control design already documented…
03-window-switching-and-placement.md:883: 5. **A separate Mission Control view.** Tried and removed…
```

All three are removal or rejection records. No section treats it as live.

```
$ grep -c "^\*\*[A-Z][A-Z]-[0-9]*\.\*\*" docs/superpowers/specs/production/0[1-5]*.md
01-platform-architecture.md:40
02-search-and-indexing.md:95
03-window-switching-and-placement.md:60
04-clipboard-snippets-preview-actions.md:0
05-product-surface-quality-release.md:84
```

The strict pattern undercounts: 01 and 05 write some requirements as
`**PA-24. Product decision: …**` (title inside the bold span), and 04 writes
*every* requirement that way, which is why it reports zero rather than being
empty. Counting the ID token itself gives the true totals, and each is a
complete unbroken run with no renumbering:

| Section | Requirements | Range |
| --- | --- | --- |
| 01 | 62 | PA-1 … PA-62 |
| 02 | 95 | SI-1 … SI-95 |
| 03 | 60 | WS-1 … WS-60 |
| 04 | 74 | FR-1…5, CL-1…21, SN-1…12, QL-1…15, SA-1…11, AU-1…6, QT-1…4 |
| 05 | 113 | PS-1…18, KB-1…15, ST-1…18, OB-1…11, AX-1…11, PR-1…9, QA-1…14 and QA-40…47, RL-1…9 |
