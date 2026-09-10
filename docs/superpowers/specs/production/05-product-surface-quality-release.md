# 05 — Product Surface, UX, Quality & Release

Section: 05 of the Flux production specification
Date: 2026-09-03
Status: draft
Repo: C:\spy\contol-hud (Flux, currently v0.1.0)

**Depends on**
- **01 Platform & Architecture** — process split, elevated helper lifecycle,
  distribution and updater, capture pipeline, performance budgets, config
  schema and migration mechanism, diagnostics plumbing.
- **02 Search & Indexing** — the unified result pool, result kinds, ranking,
  cancellation and stability rules, prefixes, file index.
- **03 Window Switching & Placement** — window results, placement verbs, layout
  profiles.
- **04 Clipboard / Snippets / Quick Look / Selection Actions / Audio** — the
  feature engines this section gives a surface, a key and a settings page.

**Depended on by**
- 01 (which release gate each budget must satisfy, and what the diagnostics
  export must contain)
- 02, 03, 04 (the keyboard contract, the result-row contract, the settings
  controls each feature must expose, and their release milestone)

**Requirement prefixes.** `PS-` product & information architecture, `KB-`
keyboard, `ST-` settings, `OB-` onboarding & first run, `AX-` accessibility,
`PR-` privacy & security, `QA-` quality bars, test strategy and documentation
truth, `RL-` release plan. Every requirement carries a testable acceptance
criterion; where the test is manual it says so.

---

## 0. What this section owns, and the interfaces it assumes

This section is the product surface: what Flux *is*, what the user sees, what
every key does, what Settings contains, what first run feels like, what has to
be true before a build ships, and in which release each thing lands. It owns no
engine. Where behaviour depends on one, the interface is stated here as an
assumption so 01–04 can satisfy it or contradict it deliberately.

### 0.1 Interface assumed from 02 (search)

Search returns a single ranked array of results. Each result carries:

| Field | Meaning | Used by this section for |
| --- | --- | --- |
| `kind` | 02's enum, exactly (SI-1): `app`, `window`, `setting`, `file`, `clip`, `snippet`, `action`, `tool`, `semantic`. A folder is a `file` whose target is a directory; a custom `/command` and the web-search fallback are both `tool` rows. Where this document says `folder`, `command` or `web` below it means those | badge text, screen-reader name, Enter semantics |
| `name` | primary line, arbitrary text | row line 1 |
| `detail` | secondary line — a path, a category, an app name | row line 2 |
| `icon` | icon bytes or null | row leading art |
| `badge` | short kind label, e.g. `Window`, `Setting` | right-aligned chip |
| `actions` | ordered alternates, each with a verb, a key hint and a run fn | Tab menu, Shift/Ctrl+Enter |
| `previewable` | whether Space opens Quick Look on this row | Space semantics |
| `score`, `stability` | ranking inputs | never-reorder-under-the-cursor rule |

Prefixes are **optional narrowing, never required**: every source is reachable
by typing a bare word, and 02 is explicit that a mandatory prefix is the defect
that makes a launcher feel slow (SI-54). The prefix set is small and is not this
section's to invent — it is exactly:

| Prefix | Meaning | Owner |
| --- | --- | --- |
| `/` | custom commands, already shipped (`parseSlash`) | 02, SI-54 |
| `//` | enter clipboard mode; everything after it is the clipboard query | 04, CL-15 |
| `sel` | the full action list for the current selection | 04, SA-10 |
| `ext:`, `path:`, `in:`, `kind:`, `modified:`, `"phrase"` | filter tokens, anywhere in the query, not a leading mode | 02, SI-55 |

There is no `>`, `?`, `:`, `@` or `~` prefix: 02 decided against per-source modes
(SI-54, and its non-goal "a second search UI"), and the KB tables below bind no
such key.

**Result-restraint contract, owned by 02 and enforced here:** the dropdown
renders at most **8 rows** (SI-69), composed under 02's diversity quota (SI-68) —
files capped at 3, windows bounded per app by SI-27, everything else uncapped.
See PS-6 and PS-7.

### 0.2 Interface assumed from 03 (windows)

- `listWindows()` yields top-level windows as 03's `WindowInfo` (WS-1) with
  title, process, monitor, minimized, restricted and desktop flags and a
  thumbnail handle. Cloaked windows are dropped only when they are UWP ghosts on
  the current desktop; a cloaked window on another virtual desktop is kept and
  badged (WS-12).
- `focusWindow(h)` — 03's verified switch chain, WS-5 — plus
  `placeWindow(h, zone)` and `applyLayout(profile)` are the three verbs the UI
  binds.
- An app with more than one open window exposes those windows as sub-results
  (SI-25, expanded with `→`).

### 0.3 Interface assumed from 04 (clipboard, snippets, preview, selection, audio)

- `clipboardHistory(query)` → entries with type (`text`, `link`, `image`,
  `files`), source app and timestamp. There is no `secret` flag and no record of
  a declined copy: 04 owns capture and CL-5 drops excluded content **before any
  payload is fetched**, so nothing about it exists to return.
- `preview(path)` → a renderable preview or an explicit "no renderer" result.
- `selectionContext()` → what the previously-focused window had selected: text,
  file paths, or nothing; plus the active Explorer folder when there is one.
- `snippets` are 04's model (§3.1): `{ id, trigger, name, body, case_sensitive,
  word_boundary, enabled }` — a trigger and a human name, no tags. Expansion is
  a background service and is off until enabled (SN-8).
- `audioEndpoints()` / `setDefaultEndpoint(id, role)`.

### 0.4 Interface assumed from 01 (platform)

- Performance budgets, restated in §8 as release gates. **The numbers are owned
  by 01** (its §4.1 table) and §8.2 now carries 01's values, not an assumption.
- The elevated helper is an installed, signed Windows service that may be
  declined and enabled later; the unprivileged UI never requires it.
- Config schema versioning and forward migration is 01's mechanism; this
  section only states what must survive a migration (OB-9).
- The updater is the only outbound network call Flux makes on its own.

---

## 1. Product definition

### 1.1 Positioning

> **Flux is instant, local and free.** It switches to the window you already
> have open instead of launching a second copy, reaches every buried Windows
> setting — Settings app and Control Panel alike — by name, finds files by name
> and by content, previews them on the space bar, and keeps an unlimited
> clipboard history encrypted on your own disk. No account, no subscription, no
> AI upsell, and nothing leaves the machine.

Every clause is one a named competitor cannot say. Raycast is polished but
cloud-attached, subscription-gated and weakest at file search. PowerToys is free
and first-party but regressed on settings coverage and is fighting a speed
revolt. Flow is fast but needs an evening of configuration. Everything indexes
filenames only and has been in alpha since 2021. Ditto and CopyQ do clipboard
well and are separate tray apps with their own search box.

**PS-1.** The positioning paragraph above is the canonical product statement.
The README, the landing page and the in-app About screen carry it verbatim or a
strict subset of it.
*Acceptance:* a text diff between the three surfaces and this paragraph shows no
claim present in a shipping surface that is absent here.

### 1.2 Users

**Primary — Windows power users and developers switching from or alongside
macOS.** They know what Spotlight, Alfred and Raycast feel like, they type
rather than click, they already have Everything or PowerToys installed, and
their objection to a resident overlay is resource cost, not concept.

**Secondary — anyone who has installed Everything, PowerToys, Ditto, CopyQ,
komorebi, GlazeWM or Win11Debloat.** Installing a workaround is a demonstrated
rejection of something the shell shipped. They are reachable by the specific
claim ("clipboard history that survives a reboot"), not by the category one.

**Not a target for v1:** enterprise fleet deployment, users who have never
pressed Win to search, and macOS/Linux. Flux is a Windows product.

**PS-2.** Every feature admitted to 1.0 traces to a numbered recommendation or
convergent finding in `docs/superpowers/research-2026-09-03-windows-launcher-gap.html`,
or is infrastructure required by one.
*Acceptance:* the 1.0 feature list in §9 has a research citation per line; a
line without one is cut or the citation is added by amendment to this spec.

### 1.3 Product principles

These are decision rules, not slogans. Each has a research origin and a test.

**P1 — Result restraint over breadth.** "If I write teams, I want to get a
single result that will be the Teams app on my computer." Adding a source must
not add rows to a query the source has nothing to do with.
*Test:* PS-6, PS-7.

**P2 — Nothing leaves the machine.** No account, no sync, no telemetry, no
model API. The only outbound sockets are the updater and a web search the user
explicitly asked for by pressing Enter on a web row.
*Test:* PR-8.

**P3 — No account, no subscription, no AI upsell.** There is no paid tier, no
"Pro", no locked feature, and no chat box. Semantic search, if enabled, is a
bundled local ONNX model with no network path.
*Test:* PS-3.

**P4 — Keyboard-first, mouse-complete.** Everything is reachable by keyboard;
nothing is *only* reachable by keyboard. A mouse user can do every action the
keyboard can, through visible controls at usable target sizes.
*Test:* AX-8, AX-9.

**P5 — Failure is visible.** Flux's whole vocabulary for success is
disappearing, so an action that fails silently is indistinguishable from a click
that never registered. Every user-initiated failure surfaces in the red strip
(`src/lib/notify.tsx`) naming the thing that failed.
*Test:* QA-5.

**P6 — Never reorder under the cursor.** Once the user has moved the selection,
late-arriving results append below it; they never resort above it. This is a
correctness rule, filed against the incumbent as a Priority-1 defect, not a
polish item.
*Test:* QA-6 (and the mechanism is owned by 02).

**P7 — The first keystroke is never dropped.** The index is warm before the
hotkey is ever pressed. The exact failure users describe about Start menu
search must be impossible here.
*Test:* QA-7.

**PS-3.** No shipping build contains a paywall, an account prompt, a licence
key field, a trial timer, an upsell surface, or a network call to a model
provider.
*Acceptance:* a grep gate in CI over the frontend and Rust sources for
`subscribe|licen[cs]e key|upgrade to pro|sign in|api.openai|anthropic` returns
only allow-listed matches (the words in this spec's own help copy), and the
release binary's import table contains no HTTP client beyond the updater's.

### 1.4 Goals

1. Switch to a running window by name, in one keystroke, correctly, for
   multi-window apps.
2. Reach every Settings page and Control Panel applet by name.
3. Find files by name immediately and by content where an index exists.
4. Preview a highlighted file with the space bar.
5. Own an unlimited, encrypted, searchable clipboard history.
6. Expand snippets anywhere.
7. Place windows from the keyboard, and restore a saved layout after a wake.
8. Switch the default audio output by name.
9. Act on whatever is selected in the window you came from.
10. Be measurably, publishably faster and lighter than every alternative.

### 1.5 Non-goals (product level)

| Non-goal | Why |
| --- | --- |
| Replacing the taskbar or Start menu | Outside what any launcher can reach; the 24,046-vote taskbar request is positioning evidence, not a backlog item. |
| A tiling window manager | Placement is "invoke, name a zone, commit". Continuous tiling, gaps, workspaces-as-trees are komorebi's and GlazeWM's product. |
| Virtual desktop control | Undocumented COM whose GUIDs move most Windows releases; every tool in the space breaks 2–3× a year. PowerToys #58 has 338 👍 and zero maintainer comments in seven years. Never in a launch demo. |
| Live browser-tab access | No supported API; Chromium's tree needs `--force-renderer-accessibility`, a browser-wide CPU cost. A browser extension is a different product. |
| Cloud sync in v1 | Contradicts P2 and requires an account. Config is a file the user may sync themselves. |
| Telemetry, ever | Not "off by default" — absent. See PR-8. |
| MSIX / Microsoft Store | Container isolation breaks the APIs Flux depends on, `inputObservation` is partner-gated, and Tauri has no MSIX bundler. |
| Windows Timeline / ActivityFeed | Removed and unmaintained by Microsoft. |
| An extension marketplace in 1.0 | The extension API (rec 13) is a strategic bet for 1.1+, not a 1.0 commitment; see RL-7. |

**Rejected alternative — "become a window manager".** The largest vote cluster
in the research is window placement, which tempts a pivot into tiling. Rejected:
the demand that is *overlay-shaped* is a subset (bind a chord to a zone, name a
layout, restore after wake), the rest is a different product with a different
quality bar, and two 12k-star incumbents already serve it. Recorded so it is not
re-litigated.

**Rejected alternative — "ship an AI mode to match Raycast".** Rejected: the
builder-stream evidence is that this audience wants semantic retrieval and
resents chat-in-a-launcher, and the one structural advantage Flux has over the
polished incumbent is that it does not need an account. Local semantic search
(rec 11) is the sanctioned form and it is opt-in, bundled and offline.

---

## 2. Information architecture of the overlay

The overlay gains five new result kinds in 02's spelling — `window`, `setting`,
`snippet`, `action`, and `file` widened to the whole index — plus `clip`, which
appears **only inside clipboard mode** (CL-16), and two new modes (clipboard,
selection actions).
The strongest UX opinion in the research is that adding sources must not turn
the overlay into a wall of results. This section is how that is prevented.

### 2.1 The central decision: one list, kind badges, hard caps

**PS-4.** Search results are a **single ranked list**, not sectioned by source.
Each row carries a right-aligned kind badge. There are no group headers, no
"see more in Files", and no per-source sub-modes to enter.
*Acceptance:* the results listbox contains only `role="option"` children; a test
asserts no group/heading element is ever rendered inside `#flux-search-results`.

*Rejected alternative — sectioned results with headers per source.* It is the
obvious answer and it is wrong here for three reasons: sections re-introduce the
"enter an extension to finish your action" depth that makes Raycast feel slower
than Flow; sections force a decision about section order which is exactly the
relevance decision the single frecency pool already makes better; and with a
hard cap of 8 rows there is not enough material for a section to be worth its
header. Recorded so it is not re-litigated.

*Rejected alternative — a tab bar over the results (All / Apps / Files /
Windows).* Rejected: it is a mouse affordance for a keyboard problem, it adds a
mode the user must remember they are in, and prefixes (`@`, `~`, `:`) do the
same job with no persistent state.

**PS-5.** Every row states its kind in a badge whose text equals the
screen-reader kind name (AX-7). The badges are display labels for 02's kinds
(SI-1), one per kind and never a kind 02 does not have: `App` (`app`), `Window`
(`window`), `Setting` (`setting`), `File` and `Folder` (both `file`, by target),
`Snippet` (`snippet`), `Action` (`action`), `Command`, `Tool` and `Web` (all
`tool`), `Related` (`semantic`, SI-82), and `Clipboard` (`clip`, which is only
ever seen in clipboard mode). The badge is
`--text-tertiary` at `--text-badge`, right-aligned, and never the only carrier
of the distinction — line 2 also differs (a window shows its app and monitor, a
setting shows `Settings` or `Control Panel`).
*Acceptance:* snapshot test over one row of each kind; contrast of badge text on
`--popover` measured ≥ 4.5:1 for all six accents.

**PS-6.** The dropdown renders at most **8 rows** — 02's `LIMITS.total`, SI-69.
Beyond 8 there is no "show more" inside the dropdown; the query is the way to
narrow.
*Acceptance:* unit test — a query matching 400 items renders 8 `role="option"`
nodes.

**PS-7.** Composition within those 8 rows is **02's diversity quota, SI-68**,
and this section states no cap of its own. In force: `file` rows are capped at 3
unless the query carries a file filter token or nothing else matched; every
other kind is uncapped, because a user with five matching apps installed wants
to see five and no other source can flood the pool the way a million-file index
can; windows are bounded per app by the collapse rule instead (SI-25, SI-27),
which shows one row per app subtitled "3 windows", expandable in place with `→`,
with at most 3 windows of one app promoted to top-level rows for a query
(`MAX_PROMOTED_WINDOWS`).
*Acceptance:* with 40 open Explorer windows and 200 matching files, a query for
`e` yields no more than 3 file rows and, for Explorer, one collapsed window row
plus at most 3 title-promoted ones; the same fixture with five matching apps
returns all five app rows.

**PS-8.** A source that has been disabled in Settings contributes zero rows and
zero latency; a source that is still warming contributes a single status row
using the existing `hint` mechanism ("Indexing files… 41%") rather than being
silently absent.
*Acceptance:* toggle each source off; assert row counts and that the search
worker issues no query to that source.

### 2.2 The empty-query state

Unchanged in structure from what ships today, because it is already correct: the
resting overlay is a picture of the shortcuts, not a dashboard. Both existing
layouts (`workbench` and `sheet`, see `src/lib/appearance.ts` and
`src/views/Overlay.tsx`) are retained.

**PS-9.** With an empty query the overlay shows, in this order of visual weight:
the search field (the largest thing on screen), the pinned strip (`Alt+1`–`9`),
recents, and — in `workbench` — the live-windows strip, workspaces, tools,
system readout and quick actions. No search-result list is drawn.
*Acceptance:* existing behaviour; a test asserts `aria-expanded="false"` on the
combobox and zero options with an empty query.

**PS-10.** The new sources add **nothing** to the empty state except the
selection chip (PS-11). Clipboard, snippets and settings are typed-for, not
displayed at rest.
*Acceptance:* the empty-state DOM node count does not increase by more than the
chip between 0.1 and 1.0 builds (measured, recorded in the perf report).

*Rejected alternative — a "recent clipboard" strip at rest.* Rejected on
privacy grounds before UX ones: the resting overlay is what appears on a
projector when someone presses the hotkey by habit. Clipboard content is never
shown until the user asks for it by mode or by query. See PR-5.

### 2.3 The selection chip

**PS-11.** When the window that had focus before the overlay appeared has a
non-empty selection, a chip is drawn immediately above the search field showing
what Flux is holding: `"3 files selected"`, `"142 characters selected"`, or
`"C:\projects\flux — folder open"` for an Explorer window with no selection. The
chip is the affordance for `Tab` → selection actions and for the `Ctrl+Alt+A`
entry point.
*Acceptance:* with text selected in Notepad, invoking the overlay draws the chip
within the same frame as the overlay's entrance; with nothing selected, no chip
is drawn and the layout does not shift.

**PS-12.** The chip is dismissible with `Ctrl+Backspace` and dismissing it drops
Flux's copy of the selection immediately.
*Acceptance:* after dismissal, `selectionContext()` returns empty and the
selection-actions mode reports "nothing selected".

**PS-13.** The chip never renders the selected *content* — only its shape and
size. Selected text is not previewed in the chip.
*Acceptance:* a selection of the string `hunter2` produces a chip reading
`7 characters selected` and the string appears nowhere in the DOM.

### 2.4 Quick Look's place in the layout

**PS-14.** Quick Look opens as an **overlay-internal panel to the right of the
result list** on viewports ≥ 1100 px wide, and as a full-sheet layer over the
results below that. It never opens a second OS window.
*Acceptance:* at 1280×800 the results list and preview are side by side and both
scroll independently; at 1024×768 the preview covers the results and `Esc`
returns to them.

**PS-15.** Opening Quick Look does not move the selection, does not close the
dropdown, and does not steal focus from the search input — arrow keys keep
moving through results and the preview follows the selection.
*Acceptance:* with the preview open, `↓` advances the row and repaints the
preview; typing continues to filter.

**PS-16.** A file with no available renderer shows a named refusal — icon, name,
size, type, and "No preview for .psd files" — never a blank panel or a spinner
that never resolves.
*Acceptance:* previewing a `.psd` and a 4 GB `.iso` both produce the refusal
card within the preview budget; neither blocks the UI thread.

### 2.5 Workbench tabs and the desktop widget layer

**PS-17.** The four workbench tabs (`workbench`, `apps`, `workspaces`, `files`,
see `src/views/Overlay.tsx` and `src/components/WorkbenchTabs.tsx`) are
**browsing** surfaces; search is the **finding** surface. No new source gets a
tab. Clipboard and snippets are reached by mode key or by query, and their
management UI lives in Settings, not in a tab.
*Acceptance:* the `RAIL` array in `src/views/Overlay.tsx` has exactly the four
entries it has today in 1.0.

*Rejected alternative — a fifth "Clipboard" tab.* Rejected: it makes a
privacy-sensitive surface reachable by one arrow key from the resting overlay,
and the mode key already reaches it in one chord. The tab would also be the
fifth peer in a rail whose whole design note says peers are the problem.

**PS-18.** The desktop widget layer (`widgets`, `widget_cards`) gains no new
card kinds in 1.0. It is an ambient readout, and clipboard, selection and
preview are all content-bearing.
*Acceptance:* `widget_cards` accepts the same id set in 1.0 as in 0.1.

### 2.6 Wireframes

Prose-and-ASCII, at the level an engineer can build from. Tokens named are the
ones in `src/theme.css`.

**(a) Empty state — `workbench` layout, unchanged**

```
┌ overlay: full-screen, dim α = config.opacity ─────────────────────────────┐
│  [rail]  ┌───────────────────────────────────────────┐  ┌──────────────┐  │
│   ⌕      │  ⌕  Search apps, files and tools…    Type │  │  TOOLS       │  │
│   ▦      │                                  to search│  │  ▦ ▦ ▦       │  │
│   ▤      └───────────────────────────────────────────┘  │  ▦ ▦ ▦       │  │
│   ▣      ┌─ PINNED ───────────────┐ ┌ WORKSPACES ─┐     ├──────────────┤  │
│          │ ①② ③ ④ ⑤ ⑥ ⑦ ⑧ ⑨      │ │  Work  Dev  │     │  CPU 18 ▁▃▅  │  │
│   ⚙      └────────────────────────┘ └─────────────┘     │  RAM 47 ▅▅▅  │  │
│          ┌─ RECENT ────────────────────────────────┐    │  SSD 87 ▇▇▇  │  │
│          │ dashboard.tsx   C:\projects\…      2m   │    ├──────────────┤  │
│          │ notes.md        C:\Users\…        14m   │    │ QUICK ACTIONS│  │
│          └─────────────────────────────────────────┘    └──────────────┘  │
│          ┌─ OPEN WINDOWS ──────────────────────────┐                      │
│          │ [thumb] [thumb] [thumb] [thumb]         │                      │
│          └─────────────────────────────────────────┘                      │
│  ⚡ Flux is active v1.0    Press 1-9 for pins    Press Esc to close        │
└───────────────────────────────────────────────────────────────────────────┘
```

**(b) Typing state — `code`**

The reticle (`src/components/SearchBar.tsx`) has travelled from the field to
row 1. Badges right-aligned. Note one window row, one app row, no headers.

```
┌───────────────────────────────────────────────────────────────┐
│ ⌕  code                                            6 results  │
└───────────────────────────────────────────────────────────────┘
 ┌─────────────────────────────────────────────────────────────┐
 │▛ [VS] Visual Studio Code                          Window   ▜│  ← reticle
 │   flux — Visual Studio Code · Monitor 2                      │
 │▙                                                           ▟│
 │   [VS] Visual Studio Code                             App    │
 │        Launch a new window                                   │
 │   [ ]  Code page setup                            Setting    │
 │        Control Panel · Region                                │
 │   [f]  encode.rs                                     File    │
 │        C:\projects\flux\src-tauri\src                        │
 │   [▤]  const code = …                           Clipboard    │
 │        Copied from Code · 4m ago                             │
 │   [?]  Search the web for "code"                      Web    │
 └─────────────────────────────────────────────────────────────┘
   ↵ switch to window    ⇧↵ new window    ⇥ actions   ␣ preview
```

The hint strip under the dropdown is **contextual to the highlighted row** —
its verbs change as the selection moves. It is `--text-tertiary`,
`--text-label`, and `aria-hidden` (the row's accessible name carries the same
information; see AX-7).

**(c) Window-switch result, expanded**

Three Explorer windows collapse under one app row. `→` expands, `←` collapses.

```
 │▛ [E] File Explorer                          3 windows      ▜│
 │      ├ Downloads                        Window · Monitor 1   │
 │      ├ flux                             Window · Monitor 2   │
 │      └ src-tauri  (minimized)           Window · Monitor 2   │
 │   [E] File Explorer                                    App   │
```

**(d) Settings result**

```
 │▛ [⚙] Change account type                       Setting     ▜│
 │      Control Panel · User Accounts · control userpasswords2  │
```

Line 2 names *which* configuration system owns the page — the whole point of
the feature is that the user should not have had to know. `Enter` deep-links;
`Ctrl+Enter` copies the `ms-settings:` URI or the `.cpl` command.

**(e) File result with preview open (≥ 1100 px)**

```
┌──────────────────────────────┬──────────────────────────────────┐
│ ⌕  invoice                   │  invoice-2026-08.pdf             │
├──────────────────────────────┤  PDF · 214 KB · 12 Aug 2026      │
│▛[f] invoice-2026-08.pdf    ▜ │ ┌──────────────────────────────┐ │
│     C:\Users\…\Documents     │ │                              │ │
│ [f] invoice-template.xlsx    │ │      [rendered page 1]       │ │
│     C:\Users\…\Templates     │ │                              │ │
│ [▤] "invoice #4471"          │ │                              │ │
│     Copied from Chrome       │ └──────────────────────────────┘ │
└──────────────────────────────┤  ␣ close   ↵ open   ⌃↵ reveal    │
                               └──────────────────────────────────┘
```

**(f) Clipboard mode** — entered by typing `//` at the start of the query
(04's CL-15, and the only prefix that enters a mode), by the `Ctrl+Alt+V`
shortcut, or by pressing Enter on the general pool's single "Search clipboard
history" row (CL-16). Clipboard entries appear **here and nowhere else**: they
are not in the general pool.

Mode is announced by a chip in the field, not by a different-looking overlay —
the same field, the same list, the same keys.

```
┌───────────────────────────────────────────────────────────────┐
│ ⌕ [Clipboard] //                                 412 items    │
└───────────────────────────────────────────────────────────────┘
 ┌─────────────────────────────────────────────────────────────┐
 │▛ "const code = require('./code')"            Text · 4m     ▜│
 │   https://learn.microsoft.com/…              Link · 11m      │
 │   [img 1280×720]                            Image · 1h       │
 │   3 files                                   Files · 3h       │
 └─────────────────────────────────────────────────────────────┘
   ↵ paste   ⌃↵ paste as text   ⇧↵ copy   ⇥ actions   Del delete
```

Content an app marked "don't record this" leaves **no row at all**, not even a
masked one: 04 owns capture and CL-5 drops it before any payload is fetched, so
there is nothing — not a hash, not a source, not a timestamp — to draw. The
place the user learns Flux declines such content is Settings → Clipboard's
standing line (CL-7) and the privacy statement (§7.1), not a per-copy tombstone.

*Rejected alternative — a masked "Secret" tombstone row naming the app and the
time.* It is a nicer explanation of an empty history and an earlier draft of this
section specified it, but it means recording something about a copy the source
asked Flux not to record, and the section that owns capture has decided against
it. Recorded here so the trade-off is visible; changing it means changing CL-5.

**(g) Selection-action mode** (`Ctrl+Alt+A`, or `Tab` on the selection chip)

```
┌───────────────────────────────────────────────────────────────┐
│  ▣ 142 characters selected — from Notepad          ⌫ dismiss  │
├───────────────────────────────────────────────────────────────┤
│ ⌕ [Selection] filter actions…                                 │
└───────────────────────────────────────────────────────────────┘
 ┌─────────────────────────────────────────────────────────────┐
 │▛ Search the web for this                        Action     ▜│
 │   Copy as lowercase                             Action       │
 │   Copy as Title Case                            Action       │
 │   Save as a snippet…                            Action       │
 │   Open as a path                                Action       │
 └─────────────────────────────────────────────────────────────┘
```

With files selected the list is file verbs instead — Copy path, Move to…,
Rename, Open with…, Preview — which is the deliberate route around the two-tier
Windows 11 context menu whose registry workaround was deprecated in 24H2.

---

## 3. Keyboard model, complete

### 3.1 Global shortcuts and their conflicts

**KB-1.** This table is **the complete registry of every global shortcut Flux
registers**. Sections 01–04 define the features; their defaults are these, and a
section that adds a global shortcut adds a row here. All rebindable, all
registered through the existing hotkey pipeline (`src/lib/hotkey.ts`,
`HotkeyCapture`), all subject to 01's registration classification (PA-35) and
its reserved-combination list.

| Action | Default | Defined by | Conflicts with | Fallback offered |
| --- | --- | --- | --- | --- |
| Show/hide the overlay | `Ctrl+Space` | KB-2 | IME language switch, ChatGPT Desktop, JetBrains/VS Code completion, **PowerToys Peek** | `Alt+Space` |
| Clipboard history | `Ctrl+Alt+V` | 04, CL-15 (`clipboard_hotkey`) | rare | `Ctrl+Shift+V` |
| Quick Look on the current Explorer/desktop selection | `Ctrl+Alt+Space` | 04, QL-1 + SA-4 | rare | `Ctrl+Shift+Space` |
| Act on the current selection | `Ctrl+Alt+A` | 04, SA-10 | rare | `Ctrl+Shift+A` |
| Cycle default audio output | `Ctrl+Alt+O` | 04, AU-5 (`audio_cycle_hotkey`) | rare | `Ctrl+Shift+O` |
| Capture text on screen (OCR) | **unbound** | 04, SA-5 (`ocr_hotkey`) | — | typed `sel ocr` is the default route |
| Place window: halves (cycling, WS-30) | `Ctrl+Alt+←` / `→` | 03, WS-31 | Intel/AMD display-rotation hotkeys on some OEM drivers | `Ctrl+Alt+Shift+[` / `]` |
| Place window: maximize | `Ctrl+Alt+↑` | 03, WS-31 | as above | `Ctrl+Shift+Alt+↑` |
| Place window: restore pre-placement state | `Ctrl+Alt+↓` | 03, WS-31 | as above | `Ctrl+Shift+Alt+↓` |
| Place window: quarters, reading order | `Ctrl+Alt+1` … `4` | 03, WS-31 | — | — |
| Place window: centre | `Ctrl+Alt+5` | 03, WS-31 | — | — |
| Place window: fill the work area | `Ctrl+Alt+6` | 03, WS-31 | — | — |
| Move window to previous / next monitor | `Ctrl+Alt+Shift+←` / `→` | 03, WS-31 | — | — |
| Restore the layout profile matching this topology | `Ctrl+Alt+Shift+R` | 03, WS-44 | — | — |

**No `Win+…` combination is ever registered, as a default or as a fallback** —
03's conflict policy (WS-31) and 01's reserved list (PA-37) both forbid it, and
an earlier draft of this table offered `Win+Alt+Arrow` as a placement fallback,
which it may not.

**Snippet expansion has no global shortcut and no leading prefix.** It fires on
a typed trigger — a per-snippet string of 2–32 characters with no whitespace,
matched on a word boundary by default (04, SN-2 and SN-10) — and the hook that
watches for it is not installed at all until the user enables expansion (SN-8).
An earlier draft of this table showed a `;;` prefix; there is none, though
nothing stops a user starting their own triggers with one.

*Acceptance:* a fresh install registers exactly this set and nothing else; a test
asserts that **no two rows share a combination — defaults and fallbacks in one
namespace** — and that no row, default or fallback, contains `Win`;
`getHotkeyStatus()` reports each as bound or unbound and Settings shows the
unbound ones inline.

*Amended 2026-09-04, T11 re-review — the halves fallback.* The halves row
previously offered `Ctrl+Shift+Alt+←` / `→`, which is the same chord as the
**Move window to previous / next monitor** default four rows below it: the
modifier sets are identical and only the spelling order differed, so the two
read as distinct in the table and are the same registration to Windows. That is
a collision inside the registry this requirement claims to be complete, and it
was found by the implementation, which recorded it in a `KNOWN` allow-list in
the uniqueness test rather than fixing it. An allow-list in the test that
enforces the rule is a way of turning the rule off, so the table is amended
instead: the halves fallback is now `Ctrl+Alt+Shift+[` and `Ctrl+Alt+Shift+]`.
Brackets rather than another arrow because the whole reason a halves fallback
exists is that some OEM display-rotation drivers take `Ctrl+Alt+Arrow`, and a
fallback that stays on the arrow cluster is one modifier away from the same
family of conflicts. Maximize and restore keep `Ctrl+Shift+Alt+↑` / `↓`, which
collide with nothing.

The rejected alternative was to keep the chord and say the fallback is only ever
registered after the primary was refused, with the monitor-move chord yielding
to it. It is rejected because it makes the registry's uniqueness conditional on
run-time history: two users with the same settings would have different keyboards
depending on which OEM driver was installed, and the acceptance test could no
longer be a statement about the table.

*Implementation note.* The code must follow: `KB1_ROWS` in
`src-tauri/src/lib.rs` still carries `Ctrl+Shift+Alt+Left` / `Right` as the
halves fallbacks, and `the_only_fallback_that_shadows_a_default_is_the_recorded_one`
must be replaced by a test asserting that **no** fallback equals any default,
with no allow-list.

**KB-2. `Ctrl+Space` stays the launcher default.** Recorded with its reasoning
because it is the single most contested key in this product.
- It is what Flux ships today (`README.md`, config default), and changing it
  would break every existing install's muscle memory for a conflict they have
  already resolved or not hit.
- `Win+Space` is not available: Windows owns it for input-language switching
  and it cannot be reliably taken — Flow Launcher documents the same
  limitation.
- The research's warning about `Ctrl+Space` is specifically that **Peek** should
  not have taken it, because Peek's job is a *file preview* and `Ctrl+Space` is
  Explorer's own toggle-selection chord. Flux's preview is on the bare space bar
  inside the overlay and on `Ctrl+Alt+Space` outside it. Flux therefore does not
  repeat that mistake even while keeping `Ctrl+Space` for the launcher.

*Acceptance:* first run detects a failed registration and surfaces KB-3 rather
than shipping a dead key.

**KB-3.** When a global shortcut cannot be registered because another process
holds it, Flux says so where the shortcut is configured and offers the fallback
from the KB-1 table as a one-click alternative. It never silently appears to
work.
*Acceptance:* register `Ctrl+Space` from a helper process, start Flux, and
Settings → General → Shortcuts shows the row in the failed state with the
"Use Alt+Space instead" button; pressing it rebinds live with no restart.

**KB-4.** While an elevated window has focus, UIPI blocks the hotkey unless the
build has `uiAccess="true"`. Until `uiAccess` ships (0.3, RL-4), the tray icon
is the documented way in and this limitation is listed in Known Issues (QA-42).
After `uiAccess` ships, the hotkey works over elevated windows.
*Acceptance:* manual matrix item M-9 — with Task Manager focused, the hotkey
does nothing on a 0.2 build and shows the overlay on a signed 0.3+ build
installed to `C:\Program Files\`.

### 3.2 In-overlay keys, by state

Focus is in the search input in every state below unless stated. `⌥` is not
used; `Win` is never bound in-overlay.

**KB-5.** State: **empty query**.

| Key | Effect | Screen reader announces |
| --- | --- | --- |
| any printable | begins a query, opens the dropdown | combobox expands; "n results" via live region |
| `↓` | moves into the pinned strip | the pin's name and slot |
| `Alt+1`–`Alt+9` | launches the pin in that slot; overlay hides | nothing (the overlay is gone) |
| `Tab` | if a selection chip is present, enters selection-action mode; otherwise moves focus to the next control | mode name, then result count |
| `Ctrl+,` | opens Settings in place | "Settings, page" |
| `Esc` | hides the overlay | — |
| `Ctrl+Alt+V`, or typing `//` | enters clipboard mode (CL-15) | "Clipboard history, n items" |

**KB-6.** State: **typing, dropdown open**.

| Key | Effect |
| --- | --- |
| `↓` / `↑` | move the selection; wraps at both ends; the reticle travels |
| `PageDown` / `PageUp` | move 5 rows, clamped, no wrap |
| `Home` / `End` | first / last row (with the input's text caret at an edge; otherwise text navigation wins) |
| `→` | expand a collapsed multi-window app row (SI-25), or expand a single-result collapse to the full list (SI-70); on any other row, move the text caret |
| `←` | collapse an expanded row; otherwise move the text caret |
| `Enter` | primary action for the row's kind — see KB-8 |
| `Shift+Enter` | alternate action — see KB-8 |
| `Ctrl+Enter` | reveal/inspect action — see KB-8 |
| `Ctrl+C` | copy the row's canonical text — a file's path, a setting's `ms-settings:` URI or `.cpl` command (SI-11, SI-12). `Ctrl+C` is bare and stands aside for a selection: with text selected in the query, the field's own copy is what the user is asking for, so the row's canonical text is copied only when the selection is empty |
| `Space` | types a space unless KB-9's condition holds, in which case it opens Quick Look — KB-9 is the rule and this row does not restate it |
| `Tab` | opens the actions menu for the highlighted row |
| `Alt+1`–`Alt+9` | launches the *pin* in that slot, not the nth result — the digit shortcuts never change meaning |
| `Ctrl+Backspace` | deletes the previous word (standard), and dismisses the selection chip when the query is empty |
| `Esc` | layered — see KB-10 |

**KB-7.** State: **preview open**. Arrow keys and typing continue to address the
result list; the preview mirrors the selection. `Ctrl+↑` / `Ctrl+↓` scroll the
preview; `Ctrl+Home` / `Ctrl+End` jump within it; `Space` closes it; `Esc`
closes it (KB-10).

**This is the only statement of the preview's scroll keys.** 04's QL-14 named
`PageUp`/`PageDown` and `Home`/`End` for the same job; those are KB-6's keys for
moving the selection five rows and jumping to the first and last row, and focus
never leaves the search field while the preview is open, so there is no state in
which they could mean two things. QL-14 now references this row.

**KB-8. Enter semantics per kind.** This table is the contract; 02/03/04
implement the verbs.

| Kind | `Enter` | `Shift+Enter` | `Ctrl+Enter` |
| --- | --- | --- | --- |
| `app`, running | **switch to its window** (in practice 02 suppresses the app row and offers the window instead — SI-20) | launch a new instance (SI-28) | open the install folder |
| `app`, not running | launch | **launch elevated (UAC prompt)** | open the install folder |
| `window` | focus that window — 03's verified chain, WS-5 | launch a new instance of its app (SI-28) | place it (opens the placement menu, WS-29) — deferred with WS-29, Horizon 2 |
| `setting` | open the page/applet (SI-44) | — | copy the `ms-settings:` URI or `.cpl` command (SI-11) |
| `file` | open with the default app | open with… (picker) | reveal in Explorer |
| `file`, a folder | open in Explorer | open a terminal there | copy the path |
| `clip` (clipboard mode only) | paste into the prior window (CL-18) | copy to the clipboard without pasting (CL-17) | paste as plain text (CL-19) |
| `snippet` | insert into the prior window (SN-9) | edit the snippet in Settings (SI-17, ST-9) | copy the body |
| `action`, and `tool` as a command | run | — | — |
| `tool`, the web-search fallback | search in the default browser | **search in a private window** | copy the URL |

**Closing a window is not on this table**, deliberately: 03's non-goal 6 rules
out destructive actions on foreign windows from a fuzzy result row, and an
earlier draft of this section bound `Shift+Enter` to it.

*Acceptance:* one integration test per cell, with a synthetic window set and a
temp filesystem; every cell tested, and a test asserts no binding invokes a
close-window verb.

*Implemented 2026-09-04, T16; the last three cells closed 2026-09-05, T4,
leaving one.* The three Explorer verbs — reveal, "open with…", a terminal in a
folder — are `run_program` with an argument (`src/lib/sources/shell.ts`), which
is what Explorer's own context menu runs, rather than a Rust command each.
**The app row's `Shift+Enter` is "launch elevated"**: `launch_elevated`
(`shellverbs.rs`) is `ShellExecuteEx` with the shell's `runas` verb, asked on
the target rather than on the `.lnk` because the shell resolves `runas` on a
shortcut into an ordinary launch. The UAC prompt is the consent, so nothing is
asked first, and `ERROR_CANCELLED` returns success: declining is an answer, not
a failure, and it raises no strip. The row that survives to be pressed is the
not-running one, because SI-20 suppresses an app whose window is within six
points of it and the window row carries SI-28's "launch a new instance"; a
packaged app keeps SI-28's verb instead, since `runas` on an AUMID is not
something the shell can do. **The web row's `Shift+Enter` is "search in a
private window"**: `default_browser` reads the ProgId at
`HKCU\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice`
and then that ProgId's `HKCR\<ProgId>\shell\open\command`, and answers with the
executable and its family's switch (`--inprivate` for Edge, `--incognito` for
the other Chromium browsers, `-private-window` for Firefox, `--private` for
Opera). The row spawns that program with the switch and the URL as two argv
entries, so a query containing `&` arrives whole. A browser with no switch in
the map is not an error: the ordinary open still happens and the row announces
which window it got, because a private window that is quietly not private is
the one outcome here worth interrupting for. `Ctrl+Enter` on that row still
copies the URL. **The one cell left open is the `window` row's `Ctrl+Enter`**:
placement is Horizon 2 and no part of it is in this build
(`src/lib/sources/windows.ts`), so the row carries no `ctrl` alternate and
`lib/keys.json` shows `—`. It is open because the verb has not been built, not
because the binding was declined, and it closes with WS-29.

**KB-9. The space bar rule.** Space is ambiguous — it is both a word separator
and Quick Look. The resolution: **Space previews only when it cannot be part of
the query.** Concretely, Space previews when the caret is at the end of the
query *and* the query is empty or already ends in a space *or* the query
matches the highlighted row exactly. In every other position it types a space.
The hint strip shows `␣ preview` only while the preview binding is live, so the
user is never guessing.
*Acceptance:* typing `visual studio` then Space types a space (query becomes
`visual studio `); pressing Space again previews. Typing `report.pdf` where the
top row is `report.pdf` and pressing Space previews.

*Rejected alternative — `Ctrl+Space` for preview, matching PowerToys Peek.*
Rejected explicitly: it is the mistake the research names, it collides with
Explorer's own selection toggle, and it is Flux's own launcher key.

*Rejected alternative — Space always previews, never types.* Rejected: it makes
multi-word queries impossible, and multi-word queries are how a content search
is actually used.

*Rejected alternative — Space previews only once the selection has been moved
with `↓`/`↑`.* This was section 04's earlier draft of the same rule (QL-1), and
it is the narrower of the two: it makes the top result — the row the launcher
tries hardest to get right — the one row that cannot be previewed without a
pointless `↓` then `↑`. It also ties a keyboard binding to the commitment state
02 maintains for result stability (SI-74), coupling two mechanisms that have no
reason to move together. **This rule, KB-9, is the single one; 04's QL-1 now
references it.** It is implementable from state the search field already holds:
caret position, query text, and the highlighted row's display name.
`quicklook_space_always` (04, §8) remains as the opt-out for users who never
type spaces.

**KB-10. Esc layering.** Esc peels exactly one layer per press, innermost
first:

1. an armed hotkey capture, a confirm dialog, or an open actions menu → close it
2. add-mode → cancel add-mode (existing behaviour, capture phase, `Overlay.tsx`)
3. an open Quick Look preview → close the preview
4. a mode (clipboard / selection actions) → return to ordinary search
5. a non-empty query → clear the query (existing behaviour, `SearchBar.tsx`)
6. an empty query → hide the overlay (existing behaviour, App's window listener)

*Acceptance:* a test drives all six layers in one session, asserting exactly one
layer is removed per press and that the overlay survives the first five.

*Implemented 2026-09-04, T16, and it found one.* `src/views/Overlay.escape.test.tsx`
is that session. Layer 4 leaked: with clipboard capture off, entering the mode
draws OB-7's consent question, whose "Turn on" button takes focus — so Esc there
never reached the field's handler, walked past every layer, and hit App's window
listener. The overlay closed instead of the mode. Peeling the mode is now a
function with two callers, the field's handler and the panel's, which is the
shape this defect keeps taking: one layer, one behaviour, however many places
can hold focus while it is up.

**KB-11.** No key in any state is bound to an irreversible destructive action
without a confirm step, and no confirm step defaults its focus to the
destructive button. There is exactly one carve-out: `Delete` on a single
clipboard row acts immediately (CL-17), because it removes one entry whose undo
is a re-copy and a confirm on every deletion makes pruning a history unusable.
Bulk deletion is not carved out — `Ctrl+Shift+Delete` (clear all) confirms, and
says that pinned items go too.
*Acceptance:* `Ctrl+Shift+Delete` in clipboard mode, "Delete everything Flux has
stored" (ST-15), "Rebuild index" (ST-17) and every quick action marked
destructive show a dialog whose initial focus is Cancel; `Delete` on one
clipboard row shows none.

**KB-12.** Every key in KB-5 through KB-10 appears in in-app help (QA-44) and
none of them is discoverable only by reading this document.
*Acceptance:* a test extracts the key list from the help component and diffs it
against a fixture generated from this table; a key added to one and not the
other fails the build.

*Implemented 2026-09-04, T16, with the two halves the other way round.* There is
one list — `src/lib/keys.json` — and the help page *renders* it rather than
being extracted from. A help component that holds its own copy of the keys is a
second source of truth by construction, and the acceptance's diff would then be
between two copies either of which could be the stale one. The test
(`SearchBar.keys.test.tsx`) diffs the fixture against the chords the handler
registers (`SEARCH_BAR_CHORDS`, `CLIP_MODE_CHORDS`, exported beside
`onKeyDown`), which is the comparison that catches a binding nobody documented.
**The page is a group on Settings → About**, not an eleventh rail entry: ST-1 is
a list of ten and adding to it would amend that requirement to save a click.

### 3.3 Screen-reader behaviour per key

**KB-13.** The search input keeps its existing combobox contract
(`role="combobox"`, `aria-expanded`, `aria-controls`, `aria-activedescendant`)
and the list keeps `role="listbox"` / `role="option"` with `aria-selected`.
Arrowing announces the highlighted option's full accessible name (AX-7). No
announcement is produced by a keystroke that does not change state.
*Acceptance:* NVDA and Narrator transcripts captured for the sequence
`hotkey → c o d e → ↓ ↓ → Space → Esc → Esc` match a recorded expectation.

*Implemented 2026-09-05, T16, across two files.*
`SearchBar.transcript.test.tsx` records the field, the arrowing and the
announcements into `docs/a11y/transcript-kb13.md`. The `Space` that opens the
preview and the `Esc` that closes it are driven in
`src/views/Overlay.escape.test.tsx` instead, because the preview panel is owned
by the view rather than by the search card. The recorded expectation therefore
covers five of the sequence's seven steps; the other two are asserted
behaviourally.

**KB-14.** Mode changes (clipboard, selection actions, add-mode) are announced
through a polite live region as `"Clipboard history. 412 items."` and the input's
`aria-label` changes to match the mode.
*Acceptance:* the live region is present in the DOM before the mode change, not
inserted with its text (the same rule the existing hotkey-status region follows,
`src/components/settings/General.tsx`).

**KB-15.** Actions that complete without closing the overlay announce their
outcome once, politely: `"Copied."`, `"Pasted into Notepad."`, `"Window moved to
the left half."`. Failures continue to use the red strip, which is
`role="alert"` (assertive) — `src/lib/notify.tsx`.
*Acceptance:* one transcript per outcome class.

---

## 4. Settings

Settings stays inside the same window and the same `SECTIONS` rail
(`src/views/Settings.tsx`), grows from six pages to nine, and reuses `Card`
(`title`, `tone`, `padding`, `action`) for every group. Every control applies
live through the single `update()` write queue. No page opens a modal except a
destructive confirm.

**ST-1.** The rail is exactly: **General, Search, Windows, Clipboard, Snippets,
Commands, Appearance, Privacy, Diagnostics, About** — in that order. Pins and
Workspaces become groups inside General rather than top-level pages.
*Acceptance:* `SECTIONS` matches this list; the rail renders without scrolling
at 1366×768 at 125% scaling.

*Run on 2026-09-05, against the running app.* Both halves hold. The rail is
the ten entries above, in that order, and at a 1093×614 CSS viewport, which is
1366×768 at 125%, it is 412.8px tall inside a 614px viewport, its
`scrollHeight` equals its `clientHeight`, the About entry's bottom edge sits
at y=480, and the document does not scroll horizontally. Measured and
screenshotted in `docs/release/verification-2026-09-05.md`.

*Amended 2026-09-04, T11 re-review.* The list above replaces the earlier
nine-page one (…Appearance, Privacy, **Advanced**, About), which the shipped
rail had already diverged from in two deliberate ways. The amendment is here
rather than only in the rail's own code comment, because ST-1 is a list and a
comment cannot amend a specification:

- **Commands** is a top-level page because it already was, before this section
  was written. A `/command` is authored content the user owns, exactly like a
  snippet, and folding it into General would put a list editor beside the
  shortcut rows. The cap this requirement stated was never "nine" for its own
  sake — it was "the rail must fit a 768 px-tall laptop at 125 % scaling", and
  ten rows at 36 px plus padding is ~380 px. The tenth row does not breach the
  constraint the cap existed to protect, so the constraint stays and the number
  goes.
- **Diagnostics** is the page §4.8 called Advanced, renamed. It carries §4.8's
  read-outs *and* §4.7's three actions, and "Advanced" sends a user looking for
  "why is Flux slow" past a word that reads as *here be dragons*. §4.8's heading
  and ST-17 are to be read as describing the Diagnostics page.

### 4.1 General

| Control | Type | Default | Validation |
| --- | --- | --- | --- |
| Launcher shortcut | hotkey capture | `Ctrl+Space` | ≥ 1 modifier (`chordFromEvent`); shows bound/unbound status inline |
| Clipboard shortcut | hotkey capture | `Ctrl+Alt+V` | as above; must differ from every other Flux shortcut |
| Quick Look shortcut | hotkey capture | `Ctrl+Alt+Space` | as above |
| Selection-actions shortcut | hotkey capture | `Ctrl+Alt+A` | as above |
| Audio-cycle shortcut | hotkey capture | `Ctrl+Alt+O` | as above |
| Start Flux with Windows | switch | off | registry is the truth; the switch mirrors `isEnabled()` and never the config (existing behaviour) |
| Overlay layout | segmented: Workbench / Command sheet | Workbench | — |
| Pins | reorderable list, max 9 | empty | duplicate path is a no-op; the 10th is refused with an inline reason |
| Workspaces | list editor | empty | name must be non-empty and unique |
| Desktop widgets | switch + card picker | off | unknown card id is skipped |
| Keep the communications device | switch | off | AU-3's `audio_keep_comms_device`; drawn beside the audio-cycle shortcut, because it is what that shortcut does |
| Audio favourites | reorderable list, Up and Down buttons, devices picked from a select | empty | AU-5's `audio_favourites`; output devices only, offered from `list_audio_devices`, so a favourite can only be added if it is a device on this machine; one that is unplugged is kept and stepped over, and the row reads "Not connected" beside a shortened id. **The order matters**: AU-5 cycles the favourites top to bottom, so it is set with Up and Down rather than left as the order they were added in. Buttons rather than a drag, per AX-8. Empty means the shortcut cycles every output device |
| Quick toggles order | reorderable list, Up and Down buttons | `wifi`, `bluetooth`, `dark_mode`, then everything else in the backend's order | QT-1's `quick_toggles`. Order only: `in_draw_order` drops nothing, so a toggle the list does not name still draws after the ones it does, which is what stops an older config from hiding a newer build's toggle. Buttons rather than a drag, per AX-8 |

**ST-2.** Two Flux shortcuts may not be identical; the second capture refuses
with the name of the setting that already holds it.
*Acceptance:* binding `Ctrl+Alt+V` to Quick Look while Clipboard holds it shows
"Clipboard history already uses this shortcut." and does not write.

**ST-3.** Every hotkey row shows one of three states — bound, unbound because
another process holds it, or unbound because registration failed — and the
unbound states name the fallback (KB-3).
*Acceptance:* three-state snapshot test.

*Implementation note, 2026-09-04 (T18) - three fields gained a control.*
`audio_keep_comms_device` (AU-3), `audio_favourites` (AU-5) and `quick_toggles`
(QT-1) were readable, migratable and honoured by the backend, and no surface in
the product could write any of them: a user could only reach them by editing
`flux.config.json` by hand. The three rows above are those controls. The first
two sit in the Shortcuts card beside the audio-cycle row, because both are what
that shortcut does when it is pressed; the third sits in the Quick toggles card
beside `dark_mode_apps_only` and `quick_toggles_experimental`.

*Owner ruling (2026-09-04, T14 review).* Four states, not three. ST-3's three
are the states a *registration* can be in, and they missed the row the user
switched off: KB-1 ships the OCR shortcut unbound, and a cleared field
reported as "unbound because another process holds it" accuses an app that
took nothing. So a row shows **bound** (silent), **switched off** (the user
cleared it, no fallback offered because there is nothing to repair), or
**not registered** carrying PA-35's reason for which of its three failures it
was — which is where ST-3's two unbound-by-failure states live, both offering
the KB-1 fallback. The snapshot test covers all of them plus the not-yet-known
state PA-32's index wait creates. The launcher row has no switched-off state
(01, PA-39).

### 4.2 Search

| Control | Type | Default | Notes |
| --- | --- | --- | --- |
| Sources: Apps / Windows / Settings & Control Panel / Files / Clipboard / Snippets / Web fallback | seven switches | all on except Clipboard, which follows the capture flag (OB-7, CL-9) | a source off contributes no rows and no latency (PS-8, SI-13). The Clipboard switch governs capture and clipboard mode; it never puts clips in the general pool (CL-16) |
| File index volumes | checkbox per fixed NTFS volume | **every fixed NTFS volume** (SI-45) | ReFS, removable and network volumes shown disabled with the reason "No MFT — use Windows Search" |
| Excluded folders | path list, add/remove | 02's default exclusion set (SI-46: system directories, build noise such as `node_modules`, `.git`, `target`, `.venv`, `dist`, and package caches) | duplicate/nested paths are collapsed; an invalid path is refused inline; exclusions are subtree exclusions (SI-46) |
| Excluded extensions | token list | `.tmp .obj .pdb .lock` | — |
| Content search | switch + "Windows Search index" / "Flux index" radio | on, Windows Search | Flux content index only offered once the elevated helper exists |
| Everything acceleration | switch, auto-detected | on when Everything's IPC window is present | **never required**: turning it off or losing Everything degrades to Flux's own index with no error |
| Semantic search (local) | switch + model status | **off** | shows model size on disk and "runs on this machine, no network" |
| Index health | read-only: files indexed, last USN, last full build, volume states | — | with a "Rebuild index" action behind a confirm |

**ST-4.** Everything integration is opportunistic and never a dependency. With
Everything absent, stopped mid-session, or a version whose IPC changed, search
continues from Flux's own index and no error is shown.
*Acceptance:* kill Everything mid-query; the next keystroke returns results from
Flux's index within budget and the Settings row flips to "Not detected".

**ST-5.** Semantic search is off by default and its switch states, in the
control's own description, that the model is bundled, runs locally and makes no
network call. Enabling it never downloads anything.
*Acceptance:* enable it with the machine's network adapter disabled; it works.

*Rejected alternative — semantic search on by default.* Rejected: it costs idle
RSS and CPU on machines that will never use it, and defaulting an AI-adjacent
feature on is precisely the move this audience punishes.

### 4.3 Windows

| Control | Type | Default |
| --- | --- | --- |
| Placement chords | one hotkey capture per command in WS-31, plus a single switch that disables the whole group | the KB-1 / WS-31 defaults |
| Placement gap | slider 0–32 px, DIPs at 96 dpi (WS-39) | 0 |
| Placement outline | switch — the 320 ms zone outline (WS-51) | on |
| Live window previews | switch — continuous 1 Hz capture instead of on-demand stills; the description states that Windows draws a yellow border on every previewed window while it is on | **off** (01, PA-24) |
| Include minimized windows in results | switch | on (SI-30) |
| Restore saved layout after wake | switch — automatic restore, WS-46 | off |
| Layout profiles | list: name, topology fingerprint, window→zone map; capture-current, apply, rename, delete (WS-43, WS-48; at most 16) | empty |

**ST-6.** A layout profile records the topology fingerprint it was captured
under (WS-42) and behaves as WS-42 and WS-45 specify: an exact fingerprint match
restores; a loose match (same monitors, moved or rescaled) is offered as a
manual restore and never applied automatically; and when a saved window's
monitor is missing, that window is placed on the primary monitor at the same
proportional position and the restore summary says so. Flux never scatters
windows silently, and it never refuses the whole profile because one monitor
changed.
*Acceptance:* capture on a 2-monitor setup, unplug one, apply — the windows
whose monitor survives land exactly, the orphaned one lands proportionally on
the primary, and the summary names both outcomes and any app that was not
running.

**ST-7.** Placement of a window owned by an elevated process fails visibly
(P5, WS-38), naming elevation as the reason, on builds without `uiAccess`
(that is, before 0.3 — RL-4; `uiAccess`, not the indexer helper, is what lifts
this).
*Acceptance:* place an elevated Task Manager; the red strip reads "Task Manager
runs as administrator — Flux cannot move it."

### 4.4 Clipboard

| Control | Type | Default | Validation |
| --- | --- | --- | --- |
| Capture clipboard history | switch | **off until first run asks** (OB-7, CL-9) | turning it off stops the listener within one event-loop turn and offers "delete everything Flux has stored" in the same action (CL-9) |
| Retention | radio: 24 hours / 7 days / 30 days / 90 days / Until I delete it — writes 04's `clipboard_max_age_days` | **Until I delete it** (CL-12's `null`) | changing to a shorter window prunes immediately and says how many entries were removed |
| Store size budget | slider/number, 128 MiB – 8 GiB (CL-12) | 1 GiB | eviction is oldest-unpinned-first to 10 % headroom; pinned items are exempt up to their own 256 MiB ceiling |
| Maximum entries | number, 100–10,000 | 10,000 — CL-11's hard ceiling | out-of-range clamps with an inline note |
| Item size caps | read-only, per CL-11 | text/HTML/RTF 8 MiB each, images 64 MiB, file lists 1024 paths | over the cap an item is stored truncated and badged, and pasting it is refused with a named reason — it is never silently skipped |
| Store images | switch | on | |
| Store file lists | switch | on | |
| Excluded apps | app list | password managers detected on the machine, pre-filled | |
| Encryption status | read-only | "Encrypted at rest with a key held by Windows DPAPI for your account" | with a "Where is this stored?" link to the Privacy page |
| Clear history | button | — | confirm dialog, focus on Cancel, states the entry count |

**ST-8.** Retention, entry cap and byte budget are enforced by the capture
service continuously, not only at startup (CL-12: eviction on write, plus an
hourly age prune).
*Acceptance:* set retention to 24 hours with a seeded 90-day history; entries
older than 24 hours are gone within 60 seconds and the count in Settings agrees.

### 4.5 Snippets

**ST-9.** A two-pane editor: a searchable list on the left, and on the right the
snippet's name, its trigger, the body (multi-line, monospace), its
`case_sensitive` / `word_boundary` / `enabled` flags (04, §3.1 — there is no tag
field), and a live preview of what will be typed including placeholders
(`{cursor}`, `{clipboard}`, `{date:FMT}`, SN-3).
*Acceptance:* creating a snippet with `{date:yyyy-MM-dd}` previews today's date
and expands to it.

**ST-10.** An abbreviation that collides with an existing one is refused inline,
naming the snippet that owns it. An abbreviation that is a strict prefix of
another is allowed and the longer one wins.
*Acceptance:* two unit tests over the trigger matcher.

**ST-11.** Expansion has a global off switch and a per-app exclusion list, both
on this page, and both take effect without a restart.
*Acceptance:* add Terminal to the exclusions; typing the trigger there inserts
literal text.

**ST-12.** Import and export: import from **Espanso YAML** and from Flux's own
JSON; export to Flux's own JSON. That is the whole list — 04 owns the snippet
engine and SN-4 rejects Alfred `.alfredsnippets` (a zip of macOS
keyword-expansion semantics, for a user who is by definition not migrating to a
Windows launcher) and Raycast (no documented export format; its snippets live in
an account-attached store). Import is additive, reports how many were added, how
many collided and which Espanso variables were mapped or taken literally, and
never overwrites without asking.
*Acceptance:* an Espanso fixture and a Flux-JSON fixture import with the
reported counts and mapping report; a file of the wrong shape is refused with a
named reason and writes nothing; no `.alfredsnippets` or Raycast importer exists in the build.
*Implementation note, 2026-09-04, T13 final review — the export half.* The
import had its tests and the export had none, and what it did was create an
object URL, click a synthetic link and call `revokeObjectURL` in the same tick.
The revoke races the WebView's own fetch of the blob: the file arrived, or
silently did not, depending on how that build scheduled the two — and nothing
about either outcome was observable from a test, which is part of why it
survived. It goes through the picker now, in the two halves `pick_bundle_path`
and `save_diagnostics_bundle` already use: `pick_snippets_export_path` returns
`null` for a cancelled dialog, which is an answer rather than a failure, and
`write_snippets_export` writes the store's own serialisation so the JSON never
crosses the bridge and back. Three tests: the path the picker returned is the
path the writer was handed, a cancelled picker writes nothing and says nothing,
and a failed write names Rust's reason.

*Rejected alternative — importing clipboard history from Ditto/CopyQ.*
Rejected. Snippets are authored content a user owns and wants to carry; a
clipboard history is an incidental byproduct, and bulk-importing another tool's
history would mean ingesting an unaudited store that may contain the exact
secrets Flux's own exclusion rules exist to refuse. Out of scope permanently,
not just for 1.0.

### 4.6 Appearance

Unchanged from what ships (`src/components/settings/Appearance.tsx`): six
accents, three surfaces, four motion presets, dim slider, live preview.

**ST-13.** The dim slider's minimum for the `glass` surface is raised to **0.60**
(it stays at its current minimum for `solid` and `minimal`). A stored `opacity`
below 0.60 is clamped **on read** for `glass` only, exactly the way accent and
motion resolve on read rather than validate on write. This is the fix for the
one AA corner (AX-4) and is chosen over lifting `--text-tertiary`, which would
have to out-shine `--text-secondary` to work.
*Acceptance:* the contrast test fixture that currently records 3.08:1 for
tertiary on glass at dim 0.5 over a pure white wallpaper records ≥ 4.5:1 at the
new floor, and a config containing `"opacity": 0.4` with `"surface": "glass"`
renders at 0.60 without rewriting the file.

*Amended 2026-09-04, T16.* **`minimal` takes a floor of 0.80**, where this row
left it "at its current minimum". Enumerating the full matrix (AX-4's
acceptance, now `src/lib/a11y/contrastMatrix.ts`) found the same failure one
surface along: tertiary text on `minimal` at its shipped 0.75 floor over a pure
white wallpaper measures **4.33:1**. It is the identical shape of defect and it
takes the identical fix, for this row's own stated reason — a tertiary tier
bright enough to clear it would have to out-shine secondary. At 0.80 it measures
4.72:1. The glass corner this row was written for measures 5.08:1 at 0.60, not
the 3.08:1 quoted above: the panel fill became near-opaque after that
measurement was taken, which fixed most of the gap on its own, and the floor
closes the rest. Every figure is in `docs/a11y/contrast-matrix.md`.

**ST-14.** Appearance gains one control: **High contrast** (auto / always on),
default auto, which follows the OS high-contrast setting (AX-6).
*Acceptance:* toggling Windows high contrast repaints Flux within one showing.

### 4.7 Privacy

**ST-15.** This page is prose plus four controls, and it is the in-app copy of
the statement in §7.1. It contains: the data inventory table (§7.2) rendered
live with each store's real path and current size; "Open the data folder";
"Export diagnostics…"; "Delete everything Flux has stored" (confirm, lists what
will go); and a single line stating the network policy with the updater's URL.
*Acceptance:* every path and size shown is read from disk at render time, not
hardcoded; deleting everything leaves Flux running with defaults and no orphan
files under `%APPDATA%\com.flux.launcher`.

**ST-16.** Diagnostics are section 01's three actions — **Copy diagnostics**,
**Open log folder**, **Save diagnostics bundle (.zip)** (PA-51) — surfaced here
and on the Privacy page. "Export diagnostics…" is PA-51's bundle: it writes to a
path the user picks, shows its full contents in a scrollable preview *before*
writing, and never uploads. It carries no clipboard content, no query text, no
window titles, and no unredacted paths — PA-47's redaction (basenames at INFO,
`%USERPROFILE%` substitution at every level, queries never logged at all) is the
mechanism, and it is applied at the logging layer rather than re-implemented
here. See PR-7.
*Acceptance:* the preview and the bundle's `diagnostics.md` member are
byte-identical; a fixture test asserts the export's schema is a closed set of
counters, timings and PA-47-redacted log lines, and PA-51's own acceptance (no
string matching `%USERNAME%`) applies to the bundle.

*Amended 2026-09-04, T11 re-review.* The acceptance said "the preview and the
written file are byte-identical", which a zip cannot satisfy: PA-51's bundle is
an archive carrying the report plus the retained log files and the last seven
days of crash files, so the written file is never the report's bytes. What the
requirement is protecting is that the user consents to *the thing that is
written* — so the comparison is against the archive's `diagnostics.md` member,
and the surrounding members are named on screen under the preview.

*Implementation note, closed 2026-09-04.* `save_diagnostics_bundle` takes
`(path, report)` and writes the string it was handed, so the previewed text is
the archive's `diagnostics.md` byte for byte.

The command dropped its `perf` argument in the process, and that is correct
rather than a loss. PR-7 requires the export to carry latency histograms and
memory samples, and it still does: the preview is `copy_diagnostics(perf)`, so
the numbers are already inside the text before the writer ever sees it. A
second `perf` argument on the writer would be an input that could disagree with
the report it accompanies — which is the exact failure this amendment exists to
close, reintroduced one field lower down.

### 4.8 Advanced

**ST-17.** Read-outs, not settings, except where noted:

| Row | Shows | Action |
| --- | --- | --- |
| Helper service | installed / not installed / running / stopped / declined | Install…, Remove (both elevate) |
| Index health | per volume: state, file count, last USN, last full build, bytes on disk | Rebuild (confirm) |
| Performance | p50/p99 keystroke-to-paint, p99 cold invoke, idle working set, peak working set this session, index size | Copy readout |
| Capture | WGC available? border-suppression available? per-window failures this session | — |
| Logs | last 200 lines, in-app | Open log folder |
| Config | full path, schema version, last backup | Open folder, Re-run onboarding |
| Reset | restore every setting to default | confirm |

*Ruling, 2026-09-04, T11 re-review — what Reset does not touch.* Reset restores
"every setting" and `onboarded` is not one: it is the first-run latch, and this
table gives re-running setup its own control on the Config row two lines above.
A Reset that also dropped the user into the wizard would make that control
meaningless and would ambush anyone who pressed Reset to fix their shortcuts.
`reset_config` therefore writes a fresh default config with the existing
`onboarded` carried across, which is correct as implemented
(`src-tauri/src/datastore.rs`). Reset likewise does not touch the clipboard
store or the snippets — those are PR-3's button on the Privacy page, and the
Reset card says so.

**ST-18.** The performance readout is live and is the same instrumentation the
landing page's numbers come from (QA-40). If Flux cannot substantiate a number
here, it may not appear on the site.
*Acceptance:* the readout's fields and the site's claims are generated from one
fixture; a mismatch fails CI.

*Owner ruling, 2026-09-04, T15 review — an empty claims registry is the right
answer and not yet a checked one.* `PUBLISHED_CLAIMS` being empty is correct:
no fixed-runner measurement exists, so nothing may be published, and a registry
that listed a number anyway would be the defect this requirement exists to
prevent. It is accepted on that ground and on no other — it is not a passing
grade, it is an empty room.

*Closed, 2026-09-05, T15 re-review.* Both halves are now code. The Performance card renders from `PERF_FIELDS` through `panelReadings`, so a field added to the list appears in the panel and cannot drift from it. The README scan covers the whole file: every `ms`/`MB`/`MiB`/`GiB`/`KiB` figure must be a registered claim or an allowlisted non-measurement carrying its reason, and an allowlist entry whose figure has left the README fails. The 450 ms poll timeout is allowlisted as reasoned above. The registry stays empty, which is still the correct state.

Two halves of this acceptance are still open, and both are code, not prose.

- *The readout is not generated from the fixture.* `PERF_FIELDS` in
  `src/lib/perf/report.ts` is the fixture ST-18 names, and Settings →
  Diagnostics does not read it: its Performance card is eight hand-written rows
  with their own labels, and its own comment calls them "ST-16's eight
  readings". "The readout's fields and the site's claims are generated from one
  fixture" is met on the site's side and not on the readout's. The card renders
  from `PERF_FIELDS`, or the two lists drift and nothing fails.
- *The README is only checked inside a generated block.* The test scans between
  two comment delimiters, so a number written into ordinary prose is invisible
  to it and the "no claim in the README" half can never fail. The README does
  carry one figure today — "a 450 ms ceiling" in the window-switching section.
  That one is **not** a performance claim and needs no registration: it is the
  WS-6 poll timeout the code enforces, a statement of what Flux does rather than
  of how fast it was measured to be. But the test cannot tell the difference,
  and that is the problem. The scan covers the whole file, and every `ms`/`MB`
  figure in it is either a registered claim or an allowlisted non-measurement
  with the reason written beside it.

---

## 5. Onboarding & first run

The existing five steps (Welcome, Appearance, Shortcut, Pins, Workspace —
`src/views/Onboarding.tsx`) are kept and two are added, giving **seven**. The
existing single-write-at-Finish rule is kept: an abandoned run leaves the config
untouched, and only the hotkey step writes early because a global shortcut is
registered with Windows the moment it is accepted.

**OB-1.** Steps, in order: **Welcome · Appearance · Shortcut · Pins · Workspace
· Clipboard · Search & speed**. The last two are new. The step counter and the
button labels continue to come from the single `STEPS` record list.
*Acceptance:* `STEPS.length === 7` and the progress indicator derives from it.

**OB-2.** No step blocks. Every step past Welcome can be advanced without
answering, and skipping is a visible, equally-weighted control — never a
greyed-out "later" link.
*Acceptance:* a run that presses the primary button on every step and a run that
skips every optional choice both end with a working launcher.

### 5.1 The elevation moment

**OB-3.** The elevated helper is **not** requested during onboarding. *(This is
the product side of section 01's open question 4, which asks whether the MSI
registers `FluxIndexer` unconditionally at install time. 01's §1.6 describes the
unconditional branch; this requirement describes the offered one. Whichever the
product owner picks, both must be amended together.)* It is
requested the first time the user turns on Flux's own file index (Settings →
Search → Content search → Flux index, or the "Make file search instant" card on
the Search & speed step). The request screen states, in this order: what the
helper does (reads the NTFS master file table and tails the change journal),
why it needs administrator rights (the MFT is not readable otherwise), what it
does *not* do (no network, no file contents leave the machine, it indexes names
and — if content search is on — text extracted locally), and what happens if you
decline.
*Acceptance:* the copy is asserted against a fixture; the UAC prompt is only
raised after an explicit second click on "Install the helper".

**OB-4.** Declining is a first-class outcome. On decline: Flux says "File search
will use the Windows Search index instead", the Search page shows the Flux index
as "Not installed" with an Install button, and nothing else degrades. Flux never
re-asks unprompted; it asks again only if the user opens the same control.
*Acceptance:* decline the UAC prompt; search still returns files via
`ISearchQueryHelper` within budget, no error strip appears, and no second prompt
is raised for the rest of the session or on the next launch.

### 5.2 Initial index build

**OB-5 (index).** The index build never blocks the launcher. From the moment
onboarding finishes, apps, settings, windows, tools and recents are all
searchable; the file index reports progress as a single hint row in the results
("Indexing files… 41% — 812,000 so far") using the mechanism that already backs
"Indexing apps…".
*Acceptance:* press the hotkey 2 seconds after Finish on a machine with a
1M-file volume; typing an app name returns it within the keystroke budget while
the file index is still building.

**OB-6.** Progress is also visible outside the overlay — the tray tooltip and
Settings → Advanced → Index health both show it — and a build that fails says
which volume failed and why (not NTFS, access denied, journal wrapped) rather
than sitting at a percentage.
*Acceptance:* run against a ReFS volume; it is reported as unsupported with the
Windows Search fallback named, and the other volumes finish.

### 5.3 Clipboard capture consent

**OB-7. Clipboard capture is off until the user answers the question, and the
question is asked once, on its own onboarding step, with two equally weighted
buttons: "Turn on clipboard history" and "Not now".** Neither is pre-selected as
a default action by styling; keyboard focus starts on "Turn on clipboard
history" because that is the feature's value proposition and the user is reading
the explanation next to it. If onboarding is abandoned before this step, capture
stays off.

*Justification, recorded because this is the most consequential default in the
product.* A launcher that begins recording everything you copy the moment it is
installed — silently, because it was "on by default" — is behaviourally the
thing this product's whole positioning says it is not, and it is the single
easiest bad-faith reading of an app that also reads the MFT and captures the
screen. Equally, shipping it off with no prompt buries a table-stakes feature
behind a settings page nobody opens, which wastes the strongest free-vs-paid
wedge in the research. An explicit, one-time, plainly-worded choice is the only
option that serves both. The step states, in its body: what is stored, where,
that it is encrypted, that it never leaves the machine, that password managers'
opt-out markers are honoured, and that it can be turned off and wiped in one
click.
*Acceptance:* a fresh install with onboarding completed and "Not now" chosen has
04's `clipboard_enabled = false` and registers no clipboard format listener
(CL-1, CL-9); a fresh
install with onboarding abandoned at step 3 likewise.

**OB-8.** When capture is turned on, the first thing the user sees on the next
overlay showing is a one-time inline note: "Flux is keeping your clipboard.
Ctrl+Alt+V opens it; Settings → Privacy deletes it." Shown once, dismissible,
never again, **in either overlay layout**.
*Acceptance:* the flag survives a restart; the note does not reappear; a user on
the Command sheet layout sees it too.

*Amended 2026-09-04, T11 re-review.* The original said "the next overlay showing
**that includes a clipboard row**". That qualifier is dropped, because it makes
the note conditional on the one thing the note exists to explain: CL-16 keeps
clips out of the general pool entirely, so a clipboard row only appears after the
user has already found `Ctrl+Alt+V` or `//`. Gating the note on a clipboard row
means the user who most needs telling that the shortcut exists is exactly the
user who never gets told. The note is owed by the act of turning capture on, and
it is paid on the next showing.

*Implementation note.* `ClipboardNote` is rendered by the workbench layout only
(`src/views/Overlay.tsx`); the Command sheet must render it too, or a user on
that layout never sees the note and the flag is never retired.

### 5.4 Imports

**OB-9 (imports).** Onboarding offers **snippet import only**, on the Search &
speed step, from an Espanso YAML file or a Flux JSON export (ST-12, SN-4), and
only when such a file is found in the default location or the user picks one. No
clipboard history is imported from any tool (see the rejected alternative in
§4.5). No Ditto/CopyQ integration ships.
*Acceptance:* with an Espanso `match` file present in its default location, the
step offers it by name and imports on confirm; with none present, the control is
absent rather than disabled.

### 5.5 Migration for existing installs

**OB-10.** An existing `flux.config.json` (v0.1-era, `onboarded: true`) is
migrated forward by 01's mechanism with these product guarantees: existing
`hotkey`, `accent`, `surface`, `motion`, `layout`, `opacity`, `pins`,
`workspaces`, `commands` and every widget field survive byte-for-byte in
meaning; new fields take the defaults in §4; **no new shortcut is registered
without being shown**; clipboard capture is off (OB-7 applies to upgraders too);
and the file index is not built until the user asks.
*Acceptance:* a fixture v0.1 config loads on a 1.0 build with zero settings
changed and zero background work started that was not running before.

**OB-11.** An upgraded install shows a one-screen "What's new in Flux 1.0" sheet
on its first showing, listing the new features with their keys, and offering
"Set these up" (which opens the two new onboarding steps as a standalone flow)
and "Not now". It is shown once.
*Acceptance:* the flag is written on dismissal and survives a restart; the sheet
does not appear on a fresh install (which had onboarding instead).

---

## 6. Accessibility

Target: **WCAG 2.2 AA** for the overlay, Settings and onboarding.

**AX-1. Focus on show.** When the overlay appears, focus moves to the search
input in the same frame the window becomes visible, and a focus-visible
indicator is present on whatever holds focus at all times. When the overlay
hides, focus returns to the window that had it before — Flux never leaves focus
on a hidden window.
*Acceptance:* automated check that `document.activeElement` is the input after
the show event; manual matrix item M-3 verifies the previous window regains
focus on hide, including after an action that failed.

*Implemented 2026-09-04, T16, and it was not true before.* Nothing moved focus
on a showing at all — the field was focused only by the paths that *change* it
(add-mode, the clipboard tiles, closing the actions menu), so a plain
`Ctrl+Space` left focus wherever React had put it and the first character of a
query went nowhere. It is a layout effect keyed on the showing, not on mount:
the window is hidden and shown rather than created and destroyed.

**AX-2. Focus containment.** While the overlay is up, Tab cycles within it and
never reaches the desktop behind. The cycle order is: search input → selection
chip (if present) → dropdown-bypass → pinned strip → the rest in visual order →
footer → back to the input.
*Acceptance:* Tab pressed 60 times from a fresh showing never leaves the
overlay and returns to the input.

**AX-3. Live regions.** Two, both present in the DOM before they have anything
to say: a polite region for result counts, mode changes and action outcomes, and
the existing assertive `role="alert"` strip for failures. Result counts are
announced debounced at 250 ms so that fast typing does not produce a stream.
*Acceptance:* typing `chrome` at 60 wpm produces at most two count
announcements; the final one is correct.

*Implemented 2026-09-04, T16, with one rule this row does not state.* **An
outcome cancels a pending count.** A count scheduled a moment before the user
pressed Enter or `Ctrl+C` lands 250 ms later, on top of "Copied." or "Switched
to Notepad." — so the region's last word is a number about a list the user has
already left. The debounce timer is cleared by every other announcement, which
makes the outcome the thing that is heard.

**AX-4. Contrast, all combinations.** Every text tier clears 4.5:1 (and every
non-text UI indicator 3:1) across the full matrix of 3 surfaces × the dim range
× 6 accents × the wallpaper extremes (pure black, pure white, a mid-grey and a
saturated photograph), measured by compositing the real stack, as `theme.css`
already does. **The known failures are both on the tertiary text tier over a
pure white wallpaper, and ST-13's dim floors resolve both without changing the
tier.**

*Amended 2026-09-05, T16, once the matrix was enumerated rather than sampled:
the 3.08:1 figure this paragraph used to quote no longer describes the build.
The panel fill became near-opaque after that measurement was taken, so tertiary
on `glass` over pure white now measures 4.97:1 at dim 0.5 and 5.08:1 at ST-13's
0.60 floor: the glass floor is margin, not the fix. The failure the enumeration
actually found is tertiary on `minimal`, which is 1.04:1 undimmed and 4.33:1 at
the 0.75 floor that shipped, and is resolved by ST-13's `minimal` floor of 0.80
at 4.72:1. Every figure is in `docs/a11y/contrast-matrix.md`.*

*Acceptance:* the contrast fixture is extended to enumerate the full matrix and
runs in CI; zero cells below their bar. The enumeration is 6,060 cells: 3
surfaces × 4 wallpapers × each surface's dim steps from its ST-13 floor to 1.0
in 0.05 increments × 6 accents × 10 roles, plus the opaque popover's 60.
`docs/a11y/contrast-matrix.md` records the worst cell of each surface ×
wallpaper × role, 130 rows. The Known Issues entry for this is deleted from
`README.md` as part of the same change.

**AX-5. Reduced motion.** `MotionConfig reducedMotion="user"` continues to
govern, and every new surface (preview panel, mode chips, selection chip,
placement preview, clipboard list) follows the same rule the reticle already
had to solve by hand: layout animations must be read from the preference
directly where framer's handling does not cover them.
*Acceptance:* under an emulated `prefers-reduced-motion: reduce`, no element in
any new surface travels; the reticle cuts, the preview cross-fades at zero
duration, and the existing 500 ms entrance budget test is extended to the new
sections.

**AX-6. High contrast.** Under Windows high-contrast mode Flux drops glass and
blur entirely, paints on system colours, and draws a 2 px border on every
interactive element. The accent is replaced by the system highlight colour.
*Acceptance:* manual matrix item M-8 across the four Windows high-contrast
themes; no invisible control, no colour-only distinction.

*Run on 2026-09-05, against the running app, and it found three defects.*
Both selectors were exercised: `forced-colors: active` emulated in the
webview, and `[data-high-contrast="always"]` applied to the live document.
(1) The forced-colours token block was written on a bare `:root`, which loses
to the `:root[data-accent="…"]` and `:root[data-surface="…"]` blocks App
selects with attributes on `<html>`, so the accent stayed `#f59e0b` and
`--panel-blur` stayed at glass's 8px: exactly the two things this requirement
forbids. (2) `--dim` is written inline by App from the opacity setting, and an
inline declaration outranks any selector, so the backdrop stayed at 0.85 and
the system colour still had 15% of a wallpaper in it. (3) The rule painting
every interactive element `Canvas` was erasing every selected state with it,
so the rail showed ten identical entries and the accent, surface, motion and
high-contrast option groups showed no chosen option: an invisible control and
a colour-only distinction, which is this requirement's own acceptance read
back to it. All three are fixed; `aria-pressed`, `aria-current`,
`aria-selected` and `aria-checked` now take `Highlight`/`HighlightText`.
After the fix: zero elements with a real `backdrop-filter`, zero interactive
elements without a 2px border, `--accent` = `Highlight`, `--dim` = 1.

What is still owed is the OS-level half. The four Windows high-contrast
themes were not applied, because emulation resolves the system colour
keywords against Chromium's default palette rather than against each theme,
and the desktop this ran on was shared with two other agent sessions that a
theme switch would have repainted. `docs/KNOWN-ISSUES.md` says so.

**AX-7. Screen-reader names per result kind.** Each option's accessible name is
`"{name}, {kind}, {detail}"` plus the state suffixes that matter: `", minimized"`
for a minimized window, `", 3 windows"` for a collapsed group, `", elevated"`
for a restricted window (WS-10, SI-34), `", off-screen"` (SI-32), `", stale"`
for a row whose target has disappeared (SI-75), and `", previewable"` where
Space will preview. The
badge is `aria-hidden` because its text is already in the name. **The order
above is the order the suffixes are spoken in**, so two rows in the same state
are always described the same way round.
*Acceptance:* one fixture per kind, asserted against the computed accessible
name, and one fixture carrying several suffixes at once, asserted against the
order above.

*Ruling, 2026-09-04, T11 re-review.* `accessibleName`
(`src/lib/resultName.ts`) pushes `elevated` and `off-screen` *before* the group
count, and its own comment claims that is what this row says. It is not: the
list here runs minimized → group count → elevated → off-screen → stale →
previewable, and the code is what changes. The order stays as written because a
group count is a fact about the row and the other four are facts about a
window, and reading the count first is what tells a listener whether the rest of
the sentence is about one window or several.

*Scheduling note, 2026-09-04 — the `", previewable"` suffix is deferred to the
accessibility task (T11) with the rest of this row, and that is deliberate.* The
Quick Look task built the preview and the Space binding but renders no result
row, so implementing one of AX-7's six suffixes there would have put half of this
requirement in a file that owns none of it, in a different shape from the other
five. The suffix also depends on §0.1's `previewable` field, which 02 does not
yet emit — Quick Look derives previewability from the `file:` key prefix instead,
which is right for a keyboard binding and wrong for an accessible name, since the
name must say what Space will do on *this* row under KB-9's condition. T11
implements all six suffixes together, reading `previewable` once 02 supplies it
and falling back to the same `file:`-prefix test until then. **Until T11 lands,
a screen-reader user is not told which rows preview**, which is a real gap and is
recorded here rather than in a commit message.

**AX-8. Keyboard-only completeness.** Every action in the product is reachable
without a mouse, including: reordering pins, editing a snippet body, resizing
and repositioning desktop widgets, capturing a layout profile, and deleting a
clipboard entry.
*Acceptance:* a scripted keyboard-only run performs one instance of each and is
part of the manual matrix (M-5); widget move/resize gets explicit arrow-key
bindings as part of this requirement.

**AX-9. Mouse completeness and target size.** Every keyboard action has a
visible mouse equivalent, and every interactive target is at least **24 × 24 CSS
px** (WCAG 2.2 AA, 2.5.8), with 44 × 44 preferred for primary controls. The
existing 32 px rail buttons and 24 px switches pass; anything smaller is
enlarged or given an enlarged hit area.
*Acceptance:* an automated sweep of the rendered DOM finding every element with
a click handler and asserting that each one is focusable or names its keyboard
equivalent; plus a measurement pass against the running app, since the suite's
DOM has no layout — zero below 24 px in either axis, recorded with the manual
matrix.

*Implemented 2026-09-04, T16, in halves.* The sweep is
`src/lib/a11y/sweep.ts`, and it finds the click handlers the only way that
catches the shape this requirement is about — off React's props on the rendered
node, so a `<div onClick>` is found rather than only the elements that were
already controls. It asserts the *reachability* half: every one of them takes
focus or names the key that does its job (`data-flux-key-equivalent`, which the
result rows carry because focus never leaves the search field). **The 24 px
measurement is not automated**: the suite runs in jsdom, which has no layout, so
every box measures zero and a green sweep would mean nothing. Sizes stay a
review item against the running app, recorded in `docs/KNOWN-ISSUES.md`.

*Run on 2026-09-05, and it is no longer a review by eye.* The measurement
half was run over the DevTools protocol against the live WebView2 window:
every element the sweep calls interactive, measured with
`getBoundingClientRect`, across the overlay at rest, the overlay with
results, the Quick Look panel, the clipboard consent sheet, the What's new
sheet, all seven onboarding steps and all ten Settings pages. 475 boxes,
nine distinct controls under 24px. Six were real and are fixed: the Recent
card's "View all" (17.7px tall), the pin drag handle (20.1px wide), the pin
reorder arrows (22px wide), a workspace member's Remove (20px tall), the
Background dim slider (6px tall, which is now a 24px box drawing the same
6px track on its track pseudo-element), and onboarding step 5's startup
checkbox row (20px tall). Three are exempt and recorded rather than changed:
an inline link inside a sentence, which 2.5.8 exempts, and two `sr-only`
file inputs whose visible trigger clears the bar. The whole list, and the
23.5px tolerance the display's 1.83 device-pixel ratio forces, is
`docs/a11y/target-sizes.md`. The measurement still cannot run in CI, and
that is what the Known Issue now records.

**AX-10. No colour-only meaning.** The selected row is marked by the reticle
(structure) and a background wash, not by hue; telemetry states carry a label as
well as a colour; a stale or refused row carries the word as well as the dimming
(SI-75, WS-52).
*Acceptance:* a greyscale render of each wireframe state remains unambiguous —
manual review item, recorded with the screenshots.

*Recorded 2026-09-04, T16, in `docs/a11y/greyscale-review.md`* — the states, the
question each must answer with the hue taken out, and what answers it. One state
failed: a stale row was dimming and nothing else, which is the colour-only case
this requirement exists for and the first thing a greyscale render flattens. It
carries the word `Gone` now, beside the dimming and beside `accessibleName`'s
`, stale`.

**AX-11.** Text scales to 200 % without loss of content or function; the overlay
scrolls rather than clipping (the `short` viewport variant already does this).
*Acceptance:* at 1366×768, 200 % text, both layouts: no clipped control, no
horizontal scroll.

*Run on 2026-09-05, against the running app, and Settings failed it.* At a
683×384 CSS viewport with a device scale factor of 2, which is 1366×768 at
200%, the overlay passes: `scrollWidth` equals `clientWidth`, no element's
box extends past the viewport in x, and the Recent card scrolls inside itself
rather than clipping. Settings did not. The rail is `self-start`, so its ten
entries were taller than the row and ran off the bottom of a page whose
`body` is `overflow: hidden`; focusing About scrolled it into view, so a
keyboard could reach it, and a wheel event over the rail moved nothing, so a
mouse could not. Diagnostics and About were pointer-unreachable, which is a
loss of function and not only of content. Fixed by giving the rail
`max-h-full` and its own scroller, which changes nothing at full size, where
it is still 412.8px tall and does not scroll.

Both layouts were measured, with the config's `layout` set explicitly to each
in turn, and both give the same answer: no horizontal scroll, and no element
whose box leaves the viewport.

---

## 7. Privacy & security (product level)

### 7.1 The statement Flux ships

Verbatim, in Settings → Privacy and on the site:

> **Flux runs entirely on your computer.**
> There is no account, no sign-in, and no server. Flux does not send your
> searches, your files, your clipboard, your window titles, or anything about
> how you use it to anyone — including us. There is no telemetry, and there is
> no setting to turn telemetry on, because none was built.
>
> Flux makes three kinds of network request, and you ask for two of them
> yourself. It checks for updates, and only if you leave update checks on. When
> you press Enter on a "search the web" result, it opens that search in your
> browser — because you asked it to. And while the weather card is on and you
> have set a place, Flux asks Open-Meteo where that place is and what the
> weather there is; turn the card off or clear the place and it stops.
>
> What Flux keeps, it keeps in one folder on this machine, and you can look
> inside it, export it, or delete all of it from this page.
>
> Flux honours the markers apps use to say "don't record this". Password
> managers set them on copied passwords, and Flux never stores that content.

**PR-1.** This statement is testable, clause by clause, and every clause has a
corresponding requirement below. A clause that cannot be tested is removed from
the statement rather than kept as marketing.
*Acceptance:* each sentence maps to a requirement id in a table checked in
alongside the copy.

*Implementation note, 2026-09-04, T13 final review.* The table is
`docs/PRIVACY-CLAUSES.md` and `Privacy.clauses.test.ts` asserts that every
sentence of `PRIVACY_STATEMENT` — the shipped copy, exported from
`src/components/settings/Privacy.tsx` — appears in it. The two can no longer
drift in either direction: a sentence edited in the page and not in the table
fails, and so does a row in the table that names no requirement.

*Amended 2026-09-04, T13 final review — the third kind of request.* The
statement said Flux makes "exactly two kinds of network request" while the
weather card had, since before that sentence was written, been asking
`geocoding-api.open-meteo.com` for a place and `api.open-meteo.com` for its
forecast (`WidgetCards.tsx`, `WeatherCard`). PR-1 says a clause that cannot be
tested is removed rather than kept as marketing; this one could be tested, and
it failed. The statement now says three, names the weather card as the third,
and says what turns it off. PR-8 below is amended to match.

### 7.2 Data inventory

Locations are section 01's (its §6.2 owns them, split across a roaming root, a
local root and a machine root); this table names them, it does not choose them.
Sizes are indicative.

| What | Where | Encrypted? | Retention | How to delete |
| --- | --- | --- | --- | --- |
| Settings | `%AppData%\com.flux.launcher\flux.config.json` | no (no secrets in it) | until changed | Settings → Advanced → Reset, or delete the file |
| Config backups | `flux.config.json.bak`, `flux.config.json.v<n>.bak` | no | one corruption slot, one per schema (PA-40) | delete the files |
| Launch history (frecency) | `%AppData%\com.flux.launcher\usage.json` | no | 500 entries, LRU | delete the file (search degrades to match-quality ranking and rebuilds) |
| Layout profiles | `%AppData%\com.flux.launcher\layouts.json` (WS-48 — a separate file, not inside the config) | no | 16 profiles | Windows page |
| App icon cache | `%AppData%\com.flux.launcher\icons\` | no | 200 MB, 90 days | delete the folder (refills itself) |
| Widget notes and tasks | `%AppData%\com.flux.launcher\notes.json`, plus `notes.json.bak` (bytes that would not parse) and `notes.json.last` (a list that was emptied) | no (authored by the user) | until deleted | delete the files, or clear the card |
| Your own settings-catalogue entries | `%AppData%\com.flux.launcher\settings-index.user.json` | no | until deleted | delete the file (the shipped catalogue is unaffected) |
| Window thumbnails | `%LocalAppData%\Flux\cache\thumbs\` | no | 500 MB, 30 days | delete the folder |
| Quick Look previews | `%LocalAppData%\Flux\cache\preview\` | no | 200 MB, 7 days | delete the folder |
| Clipboard history | `%LocalAppData%\Flux\store\clipboard\` (`clip.db` + blobs, CL-10) | **yes** (DPAPI, user scope — PA-43) | CL-11 / CL-12 caps, Settings → Clipboard retention | Settings → Privacy → Delete everything, or Clipboard → Clear history |
| Snippets | `%LocalAppData%\Flux\store\snippets.json` | no (authored by the user; Settings says so) | until deleted | Snippets editor, or delete the file |
| Windows Search fallback cache | `%LocalAppData%\Flux\index\user\` | no (filenames only) | 200 MB | delete the folder |
| Semantic vectors (1.1+, off by default) | `%AppData%\com.flux.launcher\semantic.sqlite` (SI-81) | **yes** (DPAPI, user scope) | with the feature | disable semantic search, or delete the file |
| Machine file index | `%ProgramData%\Flux\index\` — helper-owned, unreadable by unprivileged users (PA-41) | no (filenames only, ACL-protected) | until rebuilt | Settings → Search → Rebuild, or uninstall the helper |
| Logs | `%LocalAppData%\Flux\logs\flux-YYYY-MM-DD.jsonl`; helper logs under `%ProgramData%\Flux\logs\` | no (redacted at write time, PA-47) | 5 files × 5 MB (PA-46) | Advanced → Open log folder |
| Crash reports | `%LocalAppData%\Flux\crashes\` | no | 10 files (PA-48) | delete the folder |
| Diagnostics export | wherever the user saves it | no | user-owned | user deletes it |

**PR-2.** The inventory in Settings → Privacy is generated from the same table
as this document, with live paths and sizes.
*Acceptance:* adding a store without adding a row fails a test that enumerates
**the data roots this build actually writes to** against the table. A test that
fabricates its own tree and then walks it asserts that the fixture agrees with
the table, which is not the same statement and cannot catch a store nobody
remembered to add to either.

*Correction, 2026-09-04, T11 re-review — the table now matches the disk.* The
inventory above was written ahead of the build and had drifted from it in three
ways, all of which are corrected in place rather than left as "indicative":

- **The icon cache is roaming, not local.** `apps.rs`, `recent.rs`,
  `packaged.rs` and `windows_list.rs` all resolve it as
  `app_data_dir()\icons`. The path in the table now says so.
- **Two stores had no row at all** — `notes.json` (the desktop widget's notes
  and tasks) and `settings-index.user.json` (SI-40's user additions to the
  settings catalogue). Both are user-authored content in the roaming root, and
  a Privacy page that claims to list everything may not omit them. Rows added.
- **Six rows describe stores this build does not write yet**: layout profiles
  (`layouts.json`, WS-48), Quick Look previews, the Windows Search fallback
  cache, semantic vectors, the machine file index and the helper's logs. They
  stay in the table as the commitment they are; the shipped inventory carries a
  row for a store the moment that store exists, and not before — a row measuring
  a path nothing writes to would report zero for ever and read as a broken
  measurement.

*Implementation note, closed 2026-09-04.* `INVENTORY` now carries the two rows,
and `every_path_on_disk_has_a_row` walks the real roots. Three things the walk
had to settle, recorded because each is a decision rather than a detail:

- **What a walk of a real root is allowed to skip.** Three things, each named
  in code with its reason rather than passed over silently: WebView2's
  `EBWebView` folder, which the runtime writes beside Flux's stores because
  Tauri points the webview at the app data directory and which PR-3 leaves
  alone; and `flux.exe` and `uninstall.exe` at the local root, which are what a
  pre-0.2 NSIS install left behind, for the reason below.
- **The config-backups row claims `flux.config.*`, not `flux.config.json.*`.**
  A real profile turned out to hold `flux.config.backup-<date>.json`, which the
  narrower prefix did not claim. Anything named from the config, beside the
  config, is a copy of the config. `flux.config.json` itself is excepted by
  `named_exactly`, so one file belongs to one row — otherwise the page counts
  the config twice and the wipe deletes it as a backup of itself.
- **A root that does not exist is not a failure.** A fresh machine has written
  nothing and the table is still true of it. The cost is that the walk is
  vacuous on clean CI, which is why the opposite direction —
  `a_store_with_no_row_fails_the_walk` — is a second test over a fixture: that
  one asserts the walk can still find an unclaimed store, which is the property
  a real-root walk cannot demonstrate on a machine that is not already broken.

*Ruling — the install directory does not move; PA-12 landed, 2026-09-04.* The
`*.exe` skip existed because Tauri's NSIS target installs per-user into
`%LocalAppData%\<product>`, which is this build's local **data** root, so a
developer's machine had `flux.exe` and `uninstall.exe` sitting beside the
stores. That was not a reason to move the data root or to give the binaries a
row: an installed program is not data. It was a reason to land 01's PA-12,
which removes the NSIS target and installs per-machine to `%ProgramFiles%\Flux\`
— and PA-12 has now landed (`bundle.targets` is `["msi"]`), so a 0.2 install
never puts binaries there. What went with the condition is the open-ended
pattern, not the tolerance: the `*.exe` skip is narrowed to the two named
executables a pre-0.2 install leaves, `flux.exe` and `uninstall.exe`, tolerated
by name rather than by shape. A machine carrying them in `%LocalAppData%\Flux\`
is a stale install and the walk says so in `not_a_store`; anything else
unclaimed at that root is still an offence.

**PR-3.** "Delete everything Flux has stored" removes every row above except
the user's own exported diagnostics, and Flux keeps running on defaults.
*Acceptance:* after the action the data folder contains only a freshly written
default config; no handle to a deleted store is left open.

### 7.3 Threat model, product level

| Threat | What Flux does | Residual risk |
| --- | --- | --- |
| **Malicious local process reads Flux's stores** | Sensitive stores are DPAPI-encrypted to the user account, so another *user* on the machine cannot read them | A process running **as the same user** can decrypt them — that is the OS's trust boundary and Flux does not claim otherwise. Stated plainly in the privacy page rather than implied away. |
| **Shoulder-surfing the overlay** | Clipboard content is never shown at rest (PS-10) and never in the general pool at all (CL-16) — it takes the `//` prefix or the clipboard shortcut to put any of it on screen; previews of clipboard text are truncated to one line; a "Blur clipboard previews until I focus a row" option is available on the Clipboard page | A user who deliberately opens their own history in public sees it. |
| **Screen sharing / recording captures the overlay** | The overlay window is *not* excluded from capture by default (it would break legitimate demos and screenshots); clipboard mode sets `WDA_EXCLUDEFROMCAPTURE` on the overlay for as long as that mode is open, and says so with a small "hidden from screen capture" chip | Between mode entry and the compositor honouring the flag there is a sub-frame window; unmeasurable in practice, recorded anyway. |
| **Lost or stolen laptop** | DPAPI keys are tied to the user account, so an offline attacker needs the account password or a DPAPI-recoverable backup; Flux documents that **BitLocker is the actual defence** and says so rather than implying DPAPI is one | Without BitLocker, an attacker with the account password gets everything the user had. |
| **Password copied into history** | PR-5 | An app that sets no marker and is not on the exclusion list will have its content stored. Mitigated by pre-filling the exclusion list with detected password managers. |
| **AV/EDR treats Flux as spyware** | QA-32 (clean-scan gate), MSI-preferred distribution, signed builds, documented behaviour | Heuristic engines will still flag new versions occasionally; the response is a submission process, not a code change. |
| **Malicious file previewed** | Previews are rendered in the webview with no script execution, no external resource loading, and a size ceiling; archives and executables are never parsed, only described | A webview renderer bug remains a webview renderer bug. |

**PR-4.** The threat-model table ships in the docs, not only in this spec, and
its "residual risk" column is published as written. Flux does not claim a
protection it does not have.
*Acceptance:* the published page and this table are generated from one source.

*Implementation note (2026-09-05).* Not generated, but checked, which is the enforceable form of the same guarantee. `docs/threat-model.md` carries the table and §7.3 above is the source; `netpolicy::tests::no_threat_row_is_lost_on_the_way_to_the_docs` parses both and fails the build if a row is added, dropped, reordered or reworded on one side only. A generator was considered and not built: the rows are prose a human writes and reviews, and a build step that rewrites the published page turns a review of the words into a review of a template. What PR-4 is actually protecting against is a residual-risk column softened in the docs and left honest in the spec, and a diff test catches that in the direction it happens.

### 7.4 The clipboard opt-out commitment

**PR-5.** Before storing any clipboard item, Flux enumerates formats and honours
every opt-out marker: `ExcludeClipboardContentFromMonitorProcessing`,
`CanIncludeInClipboardHistory` (false), and `CanUploadToCloudClipboard` (false).
Marked content is **never written to disk in any form** — not the text, not a
hash, not a truncated preview, and not a tombstone naming the app and the time.
04's CL-5 owns the check order and its fail-closed rule (any unreadable or
malformed marker excludes), and CL-5 additionally requires that in every drop
case no payload format was ever fetched — a drop that read the password into
process memory first is still a leak. Nothing about a declined copy is recorded
anywhere, which is why there is no row in wireframe (f) for it.
*Acceptance:* copy a password from 1Password, KeePassXC and Bitwarden; the
database contains no bytes of the secret (asserted by scanning the raw file for
the known plaintext) and gains no row of any kind. This test is a **release
blocker**: a failure stops the release, it does not file a bug.

**PR-6.** Format enumeration precedes any data fetch, and any fetch is bounded,
so a delayed-rendering source cannot stall the global clipboard lock for the
desktop.
*Acceptance:* against a synthetic delayed-render clipboard owner that never
responds, Flux abandons the fetch within 200 ms and other applications' copy and
paste continue to work.

### 7.5 Network

**PR-7.** Diagnostics export is **local-only** — Flux writes a file, and never
uploads (PA-51: "It is written, never sent"). It contains: version and build
SHA, Windows build, hardware and WebView2 version, monitor count and DPI,
feature flags, helper and index state, index counts and sizes, latency
histograms, memory samples, error counts by class, and log lines redacted by
PA-47. No window titles, no queries, no clipboard or snippet content, and no
path that has survived PA-47's basename-and-`%USERPROFILE%` redaction.
*Acceptance:* ST-16's schema test, plus a fuzz test that seeds the app with
distinctive path and query strings and asserts none appear in the export.

**PR-8.** The only outbound connections a shipping build makes are (a) the
updater, to the update endpoint, only when update checks are on, (b) the
browser launch for a web-search result the user pressed Enter on — which is an
`open` call, not a socket Flux holds — and (c) the weather card's place lookup
and forecast, only while that card is on and a place is set. There is no
analytics endpoint, no crash reporter upload, and no model API.
*Acceptance:* a release build runs for 24 hours of scripted use under a network
monitor, with update checks off and no weather place set; zero outbound
connections are recorded. This is a **release gate**, run per release.

*Amended 2026-09-04, T13 final review — the weather card was always there.*
(c) is not a new capability; it is a capability this requirement had failed to
name since the card shipped. The fix is in three places, and the third is what
stops it happening again: the statement in §7.1 says three kinds,
`netpolicy::OUTBOUND` is the list the product surface reads its clauses from
rather than restating them, and the two hosts are on the PA-52 allow-list with
a test asserting that every host any row names is. The acceptance gains "no
weather place set", because a card the user has configured is a request the
user asked for and a monitor run with it on would be measuring the wrong thing.

*Owner ruling, 2026-09-04.* Opt-in and user-initiated is what makes this
admissible under PR-4's "Flux does not claim a protection it does not have".
The card is off in the shipped default (`widget_cards` is clock and meters),
`weather_place` is empty, and the card renders "Set a location in Settings"
and the sentence naming Open-Meteo until one is set. A request nobody asked
for would not have been admissible at any wording.

*Owner ruling, 2026-09-05, where the third kind is disclosed.* The weather card's empty state carries the sentence, and that is the disclosure a user meets before any request is possible. It is not sufficient on its own: the empty state is visible only while the widget layer is on screen and disappears the moment a place is set, and the place is typed on Settings → General, not on the card. The field's hint on Settings → General must therefore also name both halves of the request and how to stop it, in the statement's own words: the place lookup, the forecast, and that clearing the place ends both.

**PR-9.** Update checks can be turned off, and turning them off is a supported
configuration — Flux keeps working, and says how to check for updates manually.
*Acceptance:* with checks off and the network blocked, no error strip, no
retry storm, no startup delay.

*Implementation note (2026-09-04).* 0.2 ships **no updater**, so there is
nothing to turn off and the acceptance is met by the absence: nothing is
asked for, so nothing can fail, retry, or delay startup. Settings therefore
carries no update section and no update toggle — a control over a check that
does not exist is worse than no control. Checking for a new version is
manual: the releases page, against Settings → About → Version. The product says so as well as this file does: the About card carries, beneath the Version row it refers to, "Flux 0.2 does not check for updates. To see whether a newer version exists, open the project's releases page and compare it with the version above." That sentence is the requirement's "says how to check for updates manually", and it is tested where the user reads it (`About.updates.test.tsx`) rather than promised in a release note. Also recorded in `docs/KNOWN-ISSUES.md` and as a release step in `docs/release/manual-matrix.md`. The updater's origin is already on PA-52's allow-list, so the network gate is ready for the real thing.


---

## 8. Quality bars & release criteria

### 8.1 Definition of done, per feature

**QA-1.** A feature is done only when all of the following hold. This list is
the PR checklist template.

1. Its keys are in the KB tables of this document and in in-app help (KB-12).
2. Its failures surface through `notify` with a named message (P5).
3. Its settings exist with defaults and validation as specified in §4.
4. Its screen-reader names, live-region announcements and focus behaviour are
   specified and tested (§6).
5. Its data, if it stores any, is in the inventory table (PR-2).
6. It has unit tests on both sides of the bridge and an integration test on the
   harness where it touches the OS.
7. It is within budget (§8.2) with the feature enabled, measured, not assumed.
8. It degrades explicitly when its dependency is absent (no Everything, no
   helper, no WGC, no NTFS).
9. Its known limitations are in Known Issues (QA-42).
10. It is reachable by mouse and by keyboard (P4).

### 8.2 Performance budgets as release gates

**These numbers are owned by Section 01** (§4.1) **and Section 02** (SI-50 for
the index). They are restated here as release gates, in the owners' values;
where a row is this section's own it says so.

| Budget | Value | Owner | Measured how | Gate |
| --- | --- | --- | --- | --- |
| Cold invoke: hotkey → first painted frame | p50 ≤ 60 ms, p99 ≤ 120 ms, hard fail > 200 ms | 01, PA-28 | in-app instrumentation, 50 scripted invocations | blocks release |
| Keystroke → repainted results | p50 ≤ 8 ms, p99 ≤ 32 ms, hard fail > 50 ms | 01, PA-27 | as above, on a 250k-file index | blocks release |
| Process start → tray icon + hotkey registered | p50 ≤ 900 ms, p99 ≤ 2 s | 01, §4.1 | scripted | blocks release |
| First keystroke after boot is never dropped | 100 % over 20 cold-start trials (PA-32), extended to 200 for the release gate | 01, PA-32 | scripted, cold boot | blocks release |
| Idle working set, UI process tree, no file index | p50 ≤ 120 MB, p99 ≤ 150 MB, hard fail > 200 MB — the tree, including WebView2 children | 01, PA-29 | 10-minute idle sample after one show/hide and one search | blocks release |
| Idle working set, helper at 1M files | p50 ≤ 100 MB, p99 ≤ 120 MB; 02's own ceiling is tighter at 110 MB and is what CI asserts | 01 PA-29, 02 SI-50 | as above, helper measured separately | blocks release |
| Peak working set, 24-hour session | ≤ 400 MB across UI tree and helper, no upward trend over the last 12 hours | this section | soak | blocks release |
| Idle CPU, hooks installed, overlay hidden | ≤ 0.5 % of one core over 60 s | 03, WS-59 | soak | blocks release |
| Full index build, 1M files | ≤ 45 s warm / ≤ 90 s cold; ceilings 75 s / 150 s | 02, SI-50 | harness, synthetic volume | blocks release |
| Overlay entrance, end to end | ≤ 500 ms every preset (deliberately outside PA-28's budget, which ends at a typeable field) | this section, PA-28 | existing motion budget test | blocks release |
| Installer size | ≤ 12 MB; installed footprint ≤ 40 MB | 01, PA-30 | build output | blocks release |

**QA-2.** Every gate above is asserted by an automated run whose output is
attached to the release, not by a developer's recollection.
*Acceptance:* the release artifact includes `perf-report.json`; a missing or
failing field blocks the tag.

**QA-3.** No claim appears in the README or on the site that is not a field in
`perf-report.json` from the build being released.
*Acceptance:* QA-40's generator.

### 8.3 Test pyramid

**QA-4.** Frontend unit tests (vitest): ranking and restraint rules, the Esc
layering machine, keyboard semantics per kind, hotkey chord parsing, the config
resolvers, the motion budget, the contrast matrix, the accessible-name fixtures.
*Acceptance:* line coverage on `src/lib` ≥ 85 %, and every table in §3 has a
test that reads from a shared fixture.

**QA-5.** Rust unit tests: config load/save/migrate/backup, MFT and USN parsing
against recorded volume images, clipboard format enumeration and marker
handling, settings-URI table integrity (every entry resolves), window filtering
including cloaked windows, snippet trigger matching.
*Acceptance:* `cargo test` green; the `#[ignore]`d machine-touching tests
continue to exist and are run in the manual matrix.

**QA-6. Integration harness.** A test binary that fabricates the OS conditions
CI cannot otherwise reach: synthetic top-level windows (multiple per process,
minimized, cloaked, elevated-simulated, across virtual monitors), a synthetic
NTFS volume image with a scripted USN stream, a scripted clipboard owner
including a delayed-rendering one and one that sets each opt-out marker, and a
fake `ISearchQueryHelper`. Every KB-8 cell, every degradation path in QA-1.8,
and PR-5/PR-6 run here.
*Acceptance:* the harness runs headless in CI on a Windows runner in under 10
minutes.

**QA-7. Result-stability test.** With a query in flight, results arriving late,
and the selection moved down two rows, the selected row's identity never
changes and no row is inserted above it.
*Acceptance:* a deterministic test over a scripted arrival order; this is the
mechanised form of P6.

**QA-8. Manual matrix.** Run in full before every minor release and before 1.0;
smoke subset (marked ★) before every patch.

| # | Dimension | Cases |
| --- | --- | --- |
| M-1★ | OS | Windows 10 22H2, Windows 11 23H2, 24H2, 25H2 |
| M-2★ | Displays | single; dual same-DPI; dual mixed-DPI (100 % + 150 %); triple with one portrait |
| M-3★ | Focus | overlay show/hide returns focus; after a failed action; after a preview |
| M-4 | Elevated apps | hotkey over Task Manager; placing an elevated window; switching to one; with and without `uiAccess` |
| M-5 | Keyboard-only | AX-8's scripted run |
| M-6 | Fullscreen | exclusive-fullscreen game; borderless game; a DRM video; overlay invocation and dismissal from each |
| M-7 | Capture | a Chromium window, an Electron app, a hardware-accelerated video, a protected window — thumbnails present or explicitly refused, never black |
| M-8 | High contrast | four Windows high-contrast themes |
| M-9 | Wake and dock | sleep/wake with monitors changed; undock; layout restore |
| M-10 | Volumes | NTFS, ReFS, network drive, BitLocker-locked volume, removable media inserted mid-session |
| M-11 | Locale | a non-English Windows UI language, an IME active, a right-to-left display language |
| M-12★ | Install | fresh MSI (the only installer, PA-12), upgrade over 0.1, upgrade over the previous release, uninstall leaves no service, no firewall rule and no files under either profile (PA-45) |

*Acceptance:* the matrix is a checklist file in the repo with a dated, signed-off
run per release; an unrun ★ row blocks a patch release.

**QA-9. Crash-free target: ≥ 99.9 % of sessions, measured locally.** With no
telemetry there is no fleet number, so the target is enforced two ways: (a) a
200-hour aggregate soak across the manual matrix machines with zero unhandled
Rust panics and zero webview crashes, per release; (b) any crash reproduced from
a user's local diagnostics export is a release blocker for the next patch.
*Acceptance:* the soak log is attached to the release; a single panic resets the
soak.

**QA-10. Antivirus clean-scan gate.** Section 01 owns this gate and its
threshold: PA-17 fails the release if more than **two** engines flag the MSI or
either executable, or if **any** of Microsoft Defender, Kaspersky, ESET,
Bitdefender or Norton flags it, scanned through VirusTotal with the report URL
in the build log; PA-18 owns the submission process that clears a detection.
This section adds only the reporting obligation: outstanding detections and
filed submissions are listed in the release notes (QA-46).
*Acceptance:* a scan report per release; zero unacknowledged detections. Flux
reads the MFT, watches the clipboard and captures the screen — it will be
flagged, and the plan is a process, not a hope.

**QA-11. Signed-build gate.** Every shipped binary and installer is
Authenticode-signed with the production certificate. From 0.3, `uiAccess="true"`
requires it. An unsigned artifact cannot be published.
*Acceptance:* the release pipeline verifies signatures on every artifact and
refuses to publish otherwise.

**QA-12. The MSI is the only installer.** Section 01's PA-12 removes the NSIS
target from `bundle.targets` entirely: the NSIS bundle is a documented
false-positive magnet, and it installs per-user to `%LocalAppData%`, which would
silently break `uiAccess`. There is no second download to offer.
*Acceptance:* the site has one download button; a build emits an `msi` and no
`nsis` directory (PA-12).

**QA-13. Rollback plan.** Every release keeps its predecessor's installers
published and linked from a "previous versions" page. The updater will not
auto-apply a release for 72 hours after publication (manual "check now" ignores
the delay), so a bad build is caught by early adopters before it reaches
everyone. Downgrading is supported, on 01's terms (PA-40): the config's schema version is
recorded, and an older build that meets a **higher** schema version loads what it
understands with serde defaults and **never writes the file back**, showing
"This settings file was written by a newer version of Flux; changes will not be
saved." It does not overwrite the newer config with a lossy downgrade, so
returning to the newer build loses nothing.
*Acceptance:* install 1.0, downgrade to 0.3, launch — it starts, keeps every
setting it understands, shows PA-40's note, and leaves `flux.config.json`
byte-identical; re-upgrading restores every setting.

**QA-14.** A release is cut only when: every gate in §8.2 passes, the ★ matrix
rows are signed off, QA-10 and QA-11 pass, PR-5 and PR-8 pass, and the Known
Issues list has been reviewed against the changes in the release.
*Acceptance:* the release checklist is a file, committed, with the run's date and
the commit it describes.

---

## 9. Release plan & milestones

The research's three horizons map to three releases. Version numbers are the
product's; 01 owns the mechanics of publishing them.

### 9.1 v0.2 — "Instant, and it switches" (Horizon 1)

No new privileges, no new distribution requirements.

| Feature | Research origin |
| --- | --- |
| WGC capture replacing `PrintWindow` | defect found in the research |
| Switch to the running window | rec 01 |
| Settings + Control Panel index | rec 02 |
| Space-bar Quick Look | rec 03 |
| Clipboard history, encrypted, unlimited | rec 04 |
| Latency / memory / stability instrumentation and readouts | rec 05 |
| Snippets and expansion | rec 06 |
| Audio output switching | rec 09 |
| The IA, keyboard model and Settings IA in this document | §2–§4 |
| Onboarding steps 6 and 7, minus the elevation moment | §5 |

**RL-1. Acceptance gate for 0.2:** every §8.2 budget met with all of the above
enabled; PR-5 and PR-8 pass; the full manual matrix runs with M-4 recorded as a
known limitation (no `uiAccess` yet); AX-4's contrast matrix is green including
the ST-13 fix; the README's contrast Known Issue is deleted.

**RL-2.** 0.2 ships with the yellow WGC capture border on still frames avoided
by capturing on demand rather than continuously; if a border is ever visible it
is listed in Known Issues with the reason (no package identity, hence no
`graphicsCaptureWithoutBorder`).
*Acceptance:* manual matrix M-7 records whether a border appeared, per window
class.

### 9.2 v0.3 — "The architectural commitments" (Horizon 2)

| Feature | Research origin |
| --- | --- |
| Flux's own file index (MFT + USN) behind the elevated helper | rec 07 |
| Windows Search index as fallback and first content path | rec 07 |
| Everything acceleration, opportunistic and never required | rec 07 |
| Keyboard window placement | rec 08 |
| Saved layout profiles and restore after wake | rec 08 |
| Signed build, `uiAccess="true"`, `C:\Program Files\` install | traps table |
| AV false-positive submission process | traps table |
| The elevation moment in onboarding (§5.1) | this spec |

**RL-3. Acceptance gate for 0.3:** the helper can be declined and the product
still works end to end (OB-4); a 1M-file index builds within budget and search
stays within the keystroke budget while it builds; QA-11 passes; M-4 passes with
`uiAccess`; M-9 and M-10 pass in full.

**RL-4.** `uiAccess` is a build requirement from 0.3, not a distribution
nicety, and the hotkey-over-elevated-windows Known Issue is closed by it.
*Acceptance:* a 0.3 build installed to Program Files responds to the hotkey while
Task Manager has focus.

### 9.3 v1.0 — "Instant, local, free"

1.0 adds **no new feature areas**. It is 0.3 with every gate in §8 met, the
accessibility target reached, the documentation true, and the surfaces polished.
That is what 1.0 means: the point at which the positioning paragraph in §1.1 is
true in every clause and testable in every clause.

**RL-5. 1.0 means, precisely:**
1. Every requirement in this document is met or explicitly deferred with a
   recorded reason in the release notes.
2. Every §8.2 budget is met and published.
3. WCAG 2.2 AA is met across overlay, Settings and onboarding (§6), with the
   audit attached.
4. PR-5 and PR-8 pass; the privacy statement is true clause by clause.
5. The manual matrix passes in full on all four Windows builds.
6. A 200-hour soak with zero panics (QA-9).
7. Clean AV scan or acknowledged submissions (QA-10); signed artifacts (QA-11).
8. Known Issues is current, and every entry has either a workaround or a
   recorded decision not to fix.
9. No feature in the product is undocumented, and no documented feature is
   absent.

**RL-6.** Anything not on the 0.2/0.3 lists is out of 1.0 by default, including
selection actions if they are not ready — with one exception: **act on the
current selection (rec 10) is pulled forward into 1.0** because the selection
chip and mode are specified here, they are the differentiator with no Windows
rival, and the context-menu opening they exploit is timing-sensitive. If it
slips, it slips to 1.1 as a whole feature; it does not ship half-built.
*Acceptance:* a 1.0 build either has the selection chip, the mode, and the
actions list, or has none of them and no dead affordance.

**RL-7.** Horizon 3 items — local semantic search (rec 11), Save/Open dialog
navigation (rec 12), the extension API (rec 13) — are 1.1 and later, each a
separate product decision. The extension API's window is closing (Microsoft has
TypeScript support on the Command Palette roadmap), which is a reason to decide
early, not a reason to ship it inside 1.0.
*Acceptance:* none of the three appears in a 1.0 build, including behind a flag.

### 9.4 Success metrics without telemetry

**RL-8.** Flux measures itself with these, and only these:

| Signal | Source | 1.0 target |
| --- | --- | --- |
| Download counts per release | release host | — (baseline) |
| GitHub stars | public | 2,000 within 6 months of 1.0 |
| Issues opened per 1,000 downloads | public | trending down release over release |
| Median time to first response on an issue | public | ≤ 48 hours |
| Crash reports reproduced from user diagnostics exports | inbound, opt-in | ≤ 1 per 1,000 downloads |
| Performance complaints in issues | public, labelled | zero unresolved at release |
| "Switched from X" mentions in issues and threads | manual tally, quarterly | tracked as the positioning check |
| Packaging by third parties (winget, Scoop, Chocolatey) | public | present in at least two by 1.0 |

*Acceptance:* a dated metrics note per release, compiled by hand from public
sources. There is no dashboard, because a dashboard would need data Flux
deliberately does not collect.

**RL-9.** Opt-in local diagnostics are the only user-side instrument, and their
purpose is debugging a specific user's specific problem — never aggregation.
Flux never asks for one unprompted; a maintainer asks for one in an issue
thread, and the user chooses to attach it.
*Acceptance:* PR-7; and no code path uploads or auto-attaches an export.

---

## 10. Documentation & support

### 10.1 Claims that must be true

**QA-40.** Every performance number in the README, on the landing page and in
in-app copy is generated from the released build's `perf-report.json`. A number
that cannot be generated cannot be published.
*Acceptance:* the docs build fails on a number with no matching field.

**QA-41.** Every privacy claim maps to a requirement (PR-1) and is re-verified
per release by PR-5 and PR-8. Claims are worded as what Flux *does not do*, not
as what it *cannot* do, except where an OS boundary genuinely makes it
impossible — and the difference is stated (see the DPAPI row in §7.3).
*Acceptance:* the claim→requirement table is checked in and is part of the
release checklist.

**QA-42. Known Issues.** The README's list is carried forward, with entries
closed as this spec closes them and new ones added for the limitations this spec
creates. State at 1.0:

*Carried forward and still open:*
- Hotkey contention — the default is popular and whoever registers first wins;
  Settings says so inline and the tray icon is always a way in (KB-3).
- Some windows cannot be captured — protected/DRM content and some
  exclusive-fullscreen games return a blank frame; Flux shows the icon card
  rather than a black rectangle.
- Wi-Fi means associated, not online.
- Some icons show a letter instead, because Windows returns a blank icon for a
  few executables.

*Carried forward, closed by this spec's releases:*
- The contrast corner — closed in 0.2 by ST-13's glass dim floor.
- A hung window parks a preview tile — closed in 0.2 by racing each capture
  against a deadline (01 owns the mechanism).
- Advertised shortcuts are missed (MSI shell-item-list `.lnk`s, including
  `System Tools\Command Prompt.lnk`) — closed in 0.2 by walking the ItemIDList.
- Store apps show a letter, not their real icon — closed in 0.2 by reading the
  logo from the package manifest.
- Elevated windows are skipped in the switcher — **listed** from 0.2 (SI-34,
  WS-10: enumerated, badged `Elevated`, and refused with a visible reason if the
  switch cannot be made), and switchable from 0.3, when the signed `uiAccess`
  build lifts the UIPI ceiling (PA-15, WS-9, RL-4). It is `uiAccess` that closes
  this, not the indexer helper.
- Ad-hoc `text-white/NN` values outside the three tiers — closed in 0.2 by the
  mechanical pass, and enforced afterwards by AX-4's matrix.

*New, created by this spec:*
- **Yellow capture border.** Windows Graphics Capture draws a border around a
  window being captured; suppressing it needs `graphicsCaptureWithoutBorder`,
  which needs package identity an unpackaged Tauri app does not have. Flux
  captures on demand rather than continuously so the border is momentary rather
  than permanent, but on some Windows builds a brief border may appear on a
  window as its thumbnail refreshes.
- **Elevated windows before 0.3.** Without `uiAccess`, the hotkey does nothing
  while an elevated window has focus, elevated windows cannot be switched to
  (`Refused { Elevated }`, WS-9) and cannot be moved (WS-38). They are still
  listed and badged. Use the tray icon; 0.3 fixes all three for signed installs
  under Program Files.
- **Clipboard history is a mode, not part of search results** (CL-16). Typing
  `//`, pressing `Ctrl+Alt+V`, or taking the "search clipboard history" row that
  appears when nothing else matched is how you reach it. This is deliberate —
  copied text never appears in response to an unrelated query.
- **ReFS and network volumes are not fast-indexed.** No MFT, so those volumes
  fall back to the Windows Search index and are slower and less complete.
- **Clipboard capture is off until you turn it on** (OB-7) — deliberate, and
  the most common "why is my history empty" question.
- **Snippet expansion does not work in some elevated or protected windows**, for
  the same UIPI reason as the hotkey.
- **Space previews only when it cannot be typed** (KB-9) — the rule is stated
  in help because it is the one keyboard behaviour that is not guessable.
- **Windows Search content results depend on Windows' own indexer** — if the
  user has disabled it, content search returns nothing until the Flux index is
  installed.

*Acceptance:* the Known Issues section of the README is diffed against this list
in CI; drift fails the build.

### 10.2 In-app help

**QA-43.** Help lives in Settings → About → "Keys and what they do", is
reachable from the overlay footer, and is a single scrollable page — not a tour,
not a video, not a link to a website.
*Acceptance:* it renders with no network access.

**QA-44.** The help page's key list is generated from the same fixture the
keyboard tests read (KB-12), so help and behaviour cannot disagree.
*Acceptance:* the fixture-diff test.

**QA-45.** Every empty state in the product carries its own one-line instruction
— the existing "Nothing pinned. Press + Add and pick an app." is the model — and
no empty state is a blank panel.
*Acceptance:* a sweep over every list surface with an empty data set; each
renders text.

**QA-46.** Release notes state, per release: what is new, what is fixed, what is
still broken (linked to Known Issues), the performance numbers for that build,
and any outstanding AV detections.
*Acceptance:* the release-notes template is a file; a missing section blocks the
tag.

**QA-47.** Support is GitHub issues, with an issue template that asks for the
Windows build, the Flux version, and — optionally, with the user's own decision —
a diagnostics export (RL-9). The template never asks for a file path, a screenshot
of the overlay, or clipboard content.
*Acceptance:* the template is checked in and reviewed against PR-7.

---

## 11. Open questions

Only genuine product-owner decisions are listed. Everything else in this
document is decided.

**Q1 — Does 1.0 ship a landing page and a domain, or is the GitHub README the
product page?** This section assumes a landing page exists (QA-40 generates its
numbers). If there is no page, the requirements collapse onto the README with no
other change. *Needed by:* the start of 0.3.

**Q2 — What is the update endpoint and who operates it?** PR-8 permits exactly
one outbound host; which host, and whether it is a GitHub releases URL or a
self-operated endpoint, is a decision with a privacy consequence (a self-operated
endpoint sees IP addresses on every check). This section's recommendation is
GitHub releases, so that Flux operates no server at all and the claim in §7.1 is
unambiguous. *Needed by:* 0.2, since the updater ships with it.

**Q3 — Is the code-signing certificate an OV or an EV certificate, and who
holds it?** QA-11 and `uiAccess` make signing a build requirement from 0.3. EV
no longer grants automatic SmartScreen reputation, so the cost/benefit is a
business decision, not a technical one. *Needed by:* the start of 0.3.

**Q4 — Do we accept third-party packaging (winget, Scoop, Chocolatey) as
official, or only as community?** RL-8 counts it as a success signal either way,
but an official manifest is a maintenance commitment and a second signing
surface. *Needed by:* 1.0.
