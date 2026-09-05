# 02 — Search & Indexing

| | |
| --- | --- |
| **Section** | 02 — Search & Indexing |
| **Date** | 2026-09-03 |
| **Status** | draft |
| **Repo** | `C:\spy\contol-hud` (Flux) |
| **Implements** | `docs/superpowers/research-2026-09-03-windows-launcher-gap.html` recommendations 01, 02, 05, 07, 09, 11 |
| **Extends** | `docs/superpowers/specs/2026-08-21-search-improvements-design.md`, `docs/superpowers/specs/2026-08-23-overlay-ranking-and-recents-design.md` |
| **Depends on** | **01 — Process architecture & performance budgets** (elevated helper, IPC, global latency/memory budgets, warm-start contract, crash/restart policy). This section never respecifies the process split; it states what it needs from it. |
| **Depended on by** | **03 — Window Switching & Placement** (consumes the window snapshot and owns the switch action itself) · **04 — Clipboard, Snippets, Quick Look, Selection Actions & Devices** (owns the clipboard, snippet, audio and preview engines this section ranks) · **05 — Product Surface, Quality & Release** (owns the overlay information architecture, the complete keyboard model, Settings, and the public performance claims) |

---

## 0. What this section is

Flux today ranks four sources — Start Menu apps, packaged/UWP apps, recent files/folders, and its own tools plus `/commands` — in **one pool**, scored by fuzzy match quality plus a capped frecency boost, with kind used only as a tiebreak. That architecture is in `src/lib/buildResults.ts`, `src/lib/fuzzy.ts` and `src/lib/frecency.ts`, and the research report explicitly endorses it: *"Flux's single-pool frecency ranking is already the right architecture — the risk is diluting it as sources are added."*

This section adds six more kinds to that pool without diluting it, and makes three guarantees the pool does not make today: **switch-don't-launch**, **result stability under the cursor**, and **a bounded, cancellable latency contract per source**.

Nothing here replaces the single pool. Where a decision would have re-imposed the apps-then-tools-then-files grouping that the 2026-08-21 spec deliberately removed, it is called out and justified — there is exactly one such decision (the diversity quota, SI-68) and it is a cap on composition, not an ordering.

### Non-goals

- **Window placement, tiling, saved layouts, and the foreground/focus-switch sequence.** Section 03 (WS-5, WS-29–WS-48). This section produces the window *snapshot* and the ranking that puts a window first; where a window ends up on screen, and the verified chain that brings it forward, are not search.
- **Clipboard capture, format-exclusion honouring, encryption at rest, and whether clipboard entries are in the pool at all.** Section 04 (CL-1–CL-21). This section specifies only how clipboard entries rank *inside* section 04's clipboard mode.
- **Quick Look rendering and its trigger.** Section 04 (QL-1–QL-15) for the renderers, Section 05 (KB-9) for the key. Search hands it a path and a kind.
- **The extension API.** Recommendation 13 is out of this section entirely; the source-registration interface here (SI-4) is deliberately internal and not a public contract.
- **A second search UI.** There is one search field. No separate "file mode", no separate "settings mode", no mode switcher. The only modal query form that exists is `/` for commands, which already ships.
- **Virtual desktops.** Report traps table: avoid. Windows on other virtual desktops are handled in SI-19 without any `IVirtualDesktop*` interface.
- **Cloud, account, or network-dependent search.** No source in this section may make a network request. The web-search fallback row in `buildResults.ts` opens a browser; it does not fetch.

---

## 1. The unified result pool, extended

### 1.1 Result kinds

`Result["kind"]` in `src/lib/buildResults.ts` is today `"app" | "file" | "tool"`. It becomes:

```ts
export type ResultKind =
  | "app"       // installed application (win32 or packaged) — existing
  | "window"    // an open top-level window                  — new
  | "setting"   // ms-settings: page or Control Panel applet  — new
  | "file"      // recent file/folder, or indexed file        — existing, widened
  | "clip"      // clipboard history entry                    — new
  | "snippet"   // text snippet / expansion                    — new
  | "action"    // parameterised system action                 — new
  | "tool"      // built-in tool, /command, web fallback      — existing
  | "semantic"; // Horizon 3, see §7                           — new, later phase
```

**SI-1.** Every kind above is a member of one ranked pool built by `buildResults`, scored by the same `score + boost` scale, and subject to one total cap. No kind is rendered in a fixed positional block.
*Acceptance:* a fixture query exists for which a `setting` row outranks an `app` row, and another for which the reverse holds, with no code path that orders by kind other than the tiebreak in SI-67 and the quota in SI-68.

**SI-2.** Each kind declares its identity key with a unique `namespace:` prefix. The full namespace list is:

| Kind | Key format | Example |
| --- | --- | --- |
| app | `app:<lnk path or AUMID>` | `app:C:\...\Chrome.lnk` |
| window | `win:<exe path lowercased>#<hwnd>` | `win:c:\...\chrome.exe#0x5041a` |
| setting | `set:<catalogue id>` | `set:ms-settings.powersleep` |
| file | `file:<absolute path>` | `file:D:\a\b.pdf` |
| clip | `clip:<sha256 of normalised content, 16 hex>` | `clip:9f2a...` |
| snippet | `snip:<snippet id>` | `snip:sig-work` |
| action | `act:<action id>[:<target id>]` | `act:audio.default:{0.0.0...}` |
| tool | `tool:<label>` / `cmd:<command id>` / `web` | `tool:Calculator` |
| semantic | `sem:<underlying key>` | `sem:file:D:\a\b.pdf` |

*Acceptance:* a unit test asserts every kind's key builder emits a key that starts with exactly one of these prefixes, and that no two builders can collide for distinct inputs.

**SI-3.** `KNOWN_PREFIXES` in `src-tauri/src/usage.rs` gains `"win:"`, `"set:"`, `"clip:"`, `"snip:"`, `"act:"`, `"cmd:"` and `"sem:"`. The comment above it already states that a namespace added later must be added there or its keys are rewritten as app keys by `migrate`; this requirement is that obligation discharged.
*Acceptance:* a Rust unit test feeds one key of every namespace through `migrate` and asserts every key is returned unchanged. The test enumerates the namespaces from the same constant the frontend key builders are checked against, so adding a kind without updating the list fails the build.

**SI-4.** Sources register through one internal interface so that adding a kind is additive, exactly as `buildResults` is additive today. A source supplies its items and says how one item becomes a row; scoring, ranking, the kind prior, the quota, the caps and the freeze/append machine are the pool's, never the source's:

```ts
export interface ResultSource<T> {
  /** The `ResultKind` every row from this source carries. */
  kind: ResultKind;
  /**
   * This epoch's candidate items. Asynchronous for every source, including the
   * in-memory ones, so the pool has one call shape rather than two.
   *
   * `signal` is aborted the moment a newer keystroke starts an epoch (PA-33,
   * SI-76): a source that reaches out of process must stop, not finish and
   * discard. A source that answers from memory may ignore it. A synchronous,
   * pure, in-memory source must still resolve within SYNC_BUDGET_MS (SI-85).
   *
   * `limit` is `POOL_CANDIDATES` (SI-69) — the ranking depth, not the display
   * cap. A source that queries out of process passes it down (the file helper's
   * `query_files(q, epoch, limit)`, SI-53), so "each source was asked for at
   * most 50" is true of the query and not merely of what the pool kept. A
   * source answering from an in-memory array may ignore it; the pool truncates
   * either way.
   */
  load(signal?: AbortSignal, limit?: number): Promise<T[]>;
  /** One item as a row: its key, kind, title, search fields and per-field
   *  weights, its primary verb and its KB-8 alternates. */
  toResult(item: T): ResultRowSpec;
  /** Below this many characters the source is not asked at all (SI-15, SI-61). */
  minQueryLength?: number;

  /** Called before the first query of a showing; resolves when the source can
   *  answer (SI-87). Optional. */
  warm?(): Promise<void>;
  /** Deadline after which this source is left out of the epoch (SI-84).
   *  Optional. */
  deadlineMs?: number;
}
```

`ParsedQuery` is not a parameter: the pool matches the query against the `searchText` fields a row declares, taking the best weighted field, which is what SI-16 and SI-23 ask for. Filter tokens (SI-55–SI-57) are parsed once by the pool and reach sources as their effect on the candidate set and on the quota lift (SI-68), not as an argument each source re-interprets.

`warm()` and `deadlineMs` are **optional members**, and both are honoured.

*Amended 2026-09-04, T13 final review.* This paragraph used to say "not yet implemented", and it said so beside a `load()` on the action source that awaited two COM round-trips on every keystroke — which is exactly what SI-19 and SI-85 forbid, sitting in the pool because the two members that would have fixed it were documentation rather than behaviour. Both now have callers:

- `warmSources(sources)` in `buildResults.ts` invokes `warm()` on every source that declares one, and `RefreshProvider` calls it the moment a showing is announced. A source that omits it is skipped, so this stays additive.
- `buildResults` races each `load()` against the source's `deadlineMs`. Past it, the pool composes and paints **without** that source rather than holding every other row behind it; the source's own answer is not cancelled — the abort signal is what does that — it is simply not waited for. A source with no deadline is awaited, which is right for one that answers from memory, and is not wrapped in a timer at all.

The file index (SI-45–SI-59) and content search (SI-60–SI-63) still need both when they land, and now find the call sites already there.

*Acceptance:* `buildResults` takes `sources: ResultSource[]`; the existing apps/recents/tools/commands paths are expressed as `ResultSource` values with no behaviour change, proven by `ranking.fixture.test.ts` keeping its four pinned expectations and changing only its call shape. A source registered in `src/lib/sources/index.ts` is asked with an `AbortSignal` that is aborted on the next epoch, and a test asserts a superseded epoch's source stops rather than finishing (SI-76). A test observes the `limit` argument each source is given rather than asserting the constant, which is what makes SI-69's "asked for at most 50" a claim about the query.

### 1.2 Per-kind contract

Each new kind is specified below as: **source · identity · row · primary action · secondary actions · frecency rule**.

---

#### WINDOW

**SI-5.** *Source.* The existing `windows_list::get_active_apps` snapshot (`src-tauri/src/windows_list.rs`), which already filters invisible, tool-window, cloaked and own-process windows and returns `hwnd`, `title`, `exe`, `icon`, `minimized`, `rect`, `monitor`. It gains three fields: `z: u32` (0-based index in `EnumWindows` order, which is z-order and therefore approximate MRU), `aumid: Option<String>` (from `IPropertyStore`/`PKEY_AppUserModel_ID` on the HWND, used to join a window to a packaged app), and `app_key: Option<String>` (the `app:` key of the index entry this window's `exe` or `aumid` resolves to, computed backend-side because the backend already owns the app index).
**`app_key` is resolved on the frontend** (amended 2026-09-04). The clause above says "computed backend-side because the backend already owns the app index", and it does not: `apps::index_apps` produces the index on demand and nothing caches it in Rust, so computing `app_key` there would mean a second index with a second lifetime. `sources/windows.ts` joins against the `AppEntry[]` the overlay already holds — AUMID for a packaged app, the shortcut's target for a win32 one — which is the same answer from the same data. The join is one `Map` built once per epoch (`appLookup`), not a linear `apps.find` per window per field: four scans of a 230-entry index for each of a hundred windows on every keystroke is the kind of arithmetic that only shows up on someone else's machine. SI-22 still holds either way — a window whose exe is in no index appears with its executable's base name as its subtitle.

*Acceptance:* every entry returned by `list_windows` carries `z`, and on a live desktop at least one entry resolves `app_key` to a key present in the app index.

**SI-6.** The snapshot is refreshed on overlay show and thereafter by `SetWinEventHook` for `EVENT_OBJECT_CREATE`, `EVENT_OBJECT_DESTROY`, `EVENT_OBJECT_NAMECHANGE` and `EVENT_SYSTEM_FOREGROUND`, coalesced at 100 ms, so that the window pool is warm before the first keystroke rather than enumerated on it.
*Acceptance:* with the overlay closed, opening a new Notepad window and then invoking the hotkey and typing `note` yields the new window as a result with no enumeration performed after the keystroke (asserted by an instrumentation counter in a debug build).

**SI-7.** *Identity.* `win:<exe lowercased>#<hwnd>`. HWNDs are recycled, so a key is valid only for the lifetime of one snapshot generation; usage records for `win:` keys are written under the **owning app's** key instead (SI-10), never under the HWND key.
*Acceptance:* a test asserts no `win:` key is ever passed to `record_launch`; focusing a window records the owning `app:` key instead.

**SI-8.** *Row.* Title = the window title, trimmed, with a trailing app-name suffix stripped when it duplicates the app name (`Foo — Google Chrome` → `Foo` when the app name is already the subtitle's leading token). Subtitle = the app display name, then any of these that apply, joined by ` · `: `Minimized`, `Display 2` (only when more than one monitor is attached), `3 windows` (SI-25). Icon = the window's cached app icon, already produced by `apps::cache_icon` and shared with the app index.
*Acceptance:* a fixture window titled `Foo - Google Chrome` renders as `Foo` with subtitle `Google Chrome`; the monitor token is absent on a one-monitor fixture and present on a two-monitor one.

**SI-9.** *Actions.* Primary (Enter) = focus — which is section 03's verified switch chain (WS-5), not a bare `SetForegroundWindow`; this section decides *which* window is offered, 03 decides what happens when it is chosen. Secondary, per section 05's keyboard model (KB-8): `Shift+Enter` = launch a new instance of the owning app (SI-28); `Ctrl+Enter` = place the window (section 03's placement menu, WS-29); `→` = expand a multi-window group (SI-25); `Space` = Quick Look of the window's last capture (section 04, QL-1; section 01's PA-24 owns when that capture is taken). **Closing a window from a result row is a non-goal** — section 03, non-goal 6.
*Acceptance:* focusing a minimized window restores it; focusing a window on another monitor does not move it.

**SI-10.** *Frecency.* **A window has no launch history of its own and never accrues one.** Its boost is:

```
boost(window) = WINDOW_INHERIT * boost(usage[window.app_key]) + WINDOW_MRU_BONUS(z)
```

with `WINDOW_INHERIT = 0.85` and `WINDOW_MRU_BONUS(z) = max(0, 4 - z)` — the frontmost window scores +4, the second +3, and everything from the fifth back gets nothing. Focusing a window records a launch under the **owning app's** `app:` key, so a habit of switching to Chrome makes Chrome rank higher whether the answer is a window or the app itself.

Rationale for inheriting rather than zero: a user's launch history *is* their window-usage history — the windows that are open are open because those apps get launched. Rationale for the 0.85 damping: it keeps a window from outranking its own app row purely on inherited history when the app row is the better answer (add-mode, or the app has no window matching the query). Rationale for the z-order term: it is free (already in the enumeration order), it is the only per-window signal available without a foreground ledger, and it makes Alt-Tab order and Flux order agree.

*Rejected alternatives, recorded so they are not re-litigated:*
- **Zero boost for windows.** Simplest, and it makes the #1 recommendation feel broken: an app you have launched 200 times outranks its own open window on frecency alone, which is exactly the duplicate-spawning behaviour being fixed.
- **A separate per-window usage store keyed by HWND.** HWNDs recycle within minutes and windows do not survive a reboot; the store would be write-only garbage.
- **A foreground-activation ledger** (persist `EVENT_SYSTEM_FOREGROUND` timestamps per HWND). Strictly better data, and it needs a hook running whether or not the overlay is open, a persistence story, and a decay curve of its own. Deferred; z-order is 90% of it for none of the cost. Revisit only if the fixture tests show z-order mis-ordering real sessions.

*Acceptance:* with `usage.json` containing 50 launches of Chrome and none of Notepad, and one Chrome window and one Notepad window open, query `note` returns the Notepad window first; query `chrome` returns the Chrome window above the Chrome app row.

---

#### SETTING

**SI-11.** *Source.* A static catalogue shipped with the app (§3). Loaded once at tray start into memory; ~700 entries, well under 1 MB.
*Identity.* `set:<catalogue id>`, a stable slug that never changes even if the underlying URI does — the usage history is keyed on it.
*Row.* Title = human title (`Power & sleep`). Subtitle = the owning surface and the path, e.g. `Settings · System › Power & sleep` or `Control Panel · Power Options`. Icon = a per-category glyph from a fixed set of 14; **not** an extracted shell icon (extraction for 700 entries is a cold-start cost for no legibility gain, and Settings pages have no distinct icons anyway).
*Actions.* Primary = launch the `ms-settings:` URI or the Control Panel invocation (§3.4). Secondary: `Ctrl+Enter` = copy the URI/command to the clipboard, which is the one thing power users and support staff actually ask for.
*Frecency.* Ordinary: `boost(usage["set:…"])`, recorded on launch like any other row.
*Acceptance:* the catalogue is ready within the SI-87 budget and every entry produces a row with a non-empty title, subtitle and glyph.

---

#### FILE

**SI-12.** *Source.* Three, merged and de-duplicated by absolute path, in this precedence: (1) the recents ledger (`src-tauri/src/recent.rs`, unchanged), (2) the Flux file index (§4), (3) Windows Search (§5). A path present in more than one source produces exactly one row, carrying the best available metadata and the highest available match score.
*Identity.* `file:<absolute path>`, case-preserved for display and case-folded for the key, matching the existing format.
*Row.* Title = file name. Subtitle = `dirname(path)` as today, prefixed with a source badge only when the source is Windows Search fallback (SI-62). Icon = the cached type icon; `glyph: "folder"` for directories, as today.
*Actions.* Per section 05's KB-8: primary = open with the default app; `Shift+Enter` = open with… (picker); `Ctrl+Enter` = reveal in Explorer; `Ctrl+C` = copy path; `Space` = Quick Look (section 04, QL-1; the key itself is KB-9).
*Frecency.* Ordinary, unchanged. A file surfaced from the index rather than from recents has no history until it is opened once, which is correct.
*Acceptance:* a path present in both the recents ledger and the file index yields exactly one row, carrying the recents ledger's icon and the higher of the two scores.

---

#### CLIP

**Scope of the `clip` kind.** Section 04 owns the clipboard and has decided (CL-16) that **clipboard entries do not enter the general pool**. In the general pool the clipboard is represented by exactly one row — "Search clipboard history for '<query>' — N matches" — shown only when every other source returned nothing, on the same shown-only-when-empty rule as the web fallback; that row is a `tool`, not a `clip`, and this section ranks it exactly where the web fallback ranks. The `clip` kind below exists **only inside section 04's clipboard mode** (entered with the `//` prefix or the clipboard shortcut, CL-15/KB-1), where this section's matching, frecency and stability machinery rank clipboard entries against each other and nothing else.

**SI-13.** The clip source is registered only while section 04's clipboard capture is enabled (CL-9, and 05's OB-7 decides the default: off until the user answers). When capture is disabled the source is **not registered at all** rather than registered and returning nothing, so a disabled feature costs zero milliseconds on the keystroke path and cannot contribute a stale row — and the general pool's clipboard row (CL-16) is absent too. The same rule applies to every optional source in this section (Everything IPC, semantic).
*Acceptance:* with clipboard capture disabled, an instrumented build records no `clip` source invocation for any query, in either the general pool or clipboard mode.

**SI-14.** *Source.* The clipboard store owned by section 04 (CL-10), exposed to search as an in-memory list of the most recent `CLIP_SEARCHABLE = 2000` entries (text, link, image, file-path). Search never touches the store's encrypted-at-rest layer directly; it consumes a decrypted in-memory projection that section 04 maintains while the tray process runs.
*Identity.* `clip:<first 16 hex of sha256(normalised content)>` — content-addressed, so copying the same string twice is one entry with a bumped timestamp rather than two rows.
*Row.* Title = the first line of the text, whitespace-collapsed, capped at 120 chars; for images, `Image 1280×720`; for file paths, the file name. Subtitle = `Copied 4m ago · from Visual Studio Code` (source app captured at copy time). Icon = the source app's cached icon; a type glyph when unknown.
*Actions.* Owned by section 04 (CL-17, CL-18) and bound by section 05 (KB-8): primary = paste into the prior window (section 03's WS-5 chain returns focus, then `Ctrl+V` after a 30 ms settle — FR-2, FR-3); `Ctrl+Enter` = paste as plain text (CL-19); `Shift+Enter` = copy to clipboard without pasting; `Delete` = delete the entry (CL-17).
*Frecency.* Ordinary, but with `count` incremented on *paste*, not on capture — capture is not a choice the user made about that entry.
*Acceptance:* copying the same string twice yields one `clip` row with an advanced timestamp, not two rows.

**SI-15.** Inside clipboard mode, clipboard rows are **excluded when the query is shorter than `CLIP_MIN_QUERY = 3` characters and the query is not empty**: an empty clipboard-mode query lists the history by recency (CL-17's list), and one or two characters would match almost everything in it, which is worse than showing the recency list. There is no such floor for any other kind. In the general pool the question does not arise — clipboard entries are not in it (CL-16).
The resting list's order is section 04's CL-17: pinned items sort above unpinned items, and within each group most recent first.
*Acceptance:* in clipboard mode, query `a` with 2000 entries returns zero rows and the "keep typing" hint; query `api` returns them ranked normally; the empty query returns the recency list. In the general pool, no query of any length returns a `clip` row.

---

#### SNIPPET

**SI-16.** A snippet is matched against **both** its name and its trigger (section 04's `trigger` field), at full weight on each, taking the better of the two — the same `max`-of-fields shape as SI-23, and for the same reason. A trigger typed in full is an exact match for the purposes of the single-result collapse in SI-70, so typing `;sig` yields exactly one row.
*Acceptance:* a snippet named `Work signature` with trigger `;sig` is returned as the sole result for `;sig` and ranked normally for `signature`.

*Implementation note (2026-09-04, accepted deviation):* a full trigger match reaches
SI-70's collapse through a row-declared `exact?: string[]` on `ResultRowSpec`,
which the snippet source fills with the trigger. Only the collapse reads it: it
is not a search field — `searchText` already carries the trigger at full weight
— so declaring a string there cannot make a row score better, only let an exact
hit on it stand alone. Two rows claiming the same string is still an ambiguity
and still does not collapse.

**SI-17.** *Source.* The snippet store owned by section 04 (`snippets.json`, §3.1 of that section) — not `flux.config.json`. Snippets **do** join the general pool, where clipboard entries do not: there are tens of them, they are named artefacts the user created, and they carry launch history (SN-9).
*Identity.* `snip:<id>`, stable across renames (same rule as `CustomCommand.id` in `src/lib/customCommands.ts`).
*Row.* Title = the snippet's name. Subtitle = the first line of its expansion, capped at 90 chars, plus its trigger in monospace when it has one (`;sig`). Icon = a snippet glyph.
*Actions.* Per KB-8: primary = expand into the prior window (SN-9, SN-10); `Ctrl+Enter` = copy the expansion; `Shift+Enter` = edit the snippet in Flux Settings (`keepOpen: true`, ST-9).
*Frecency.* Ordinary. Snippets are matched on both name and keyword; see SI-16.
*Acceptance:* a snippet with a keyword renders it; the primary action expands into a fake focus target rather than into the overlay.

---

#### ACTION

*Implementation note (2026-09-05).* `Shift+Enter` opens Settings → Snippets on that snippet. Settings is a view of the launcher's own window rather than something Rust shows, so this is the frontend half of `request_view_staged` rather than a call to it: the row stages the snippet id, the installed opener swaps the view, `views/Settings.tsx` reads the staged id to open on Snippets rather than General, and `components/settings/Snippets.tsx` takes it, selects that row, scrolls to it and focuses it. The staged id is a **second** module cell rather than a second use of SN-10's, and the two must not be one: SN-10's means "expand this into the prior window", and a value left in it by a row that meant "edit this" would be taken by the next showing's search bar and typed into whatever the user was looking at. The row stays `keepOpen: true`, which is load-bearing rather than incidental, because a row that let the pool hide the overlay would take the editor down with it. The trigger is still shown in the row's subtitle after the body preview rather than in a monospace badge; that is presentation T11 owns, and the data is in the row either way.

**SI-18.** *Source.* A generated list, not a static one: system actions that carry a *parameter* enumerated at query time from live state. v1 populates it from three providers, all of which already exist or are owned by section 04 (audio endpoints, AU-1 and AU-4; quick toggles, QT-1):
*Acceptance:* with two audio output devices present, query `audio` returns one action row per device keyed on the device GUID, and renaming a device preserves its usage history.

| Provider | Rows it generates |
| --- | --- |
| Audio endpoints | `Switch audio output to <device>` and `Switch microphone to <device>`, one per active render/capture endpoint (`IMMDeviceEnumerator`) |
| Displays | `Use display <name> only`, `Extend`, `Duplicate` |
| Power | `Power plan: <name>` per scheme |

*Identity.* `act:<action id>:<target id>`, where `target id` is a stable device/scheme GUID rather than a display name, so renaming a device does not orphan its history.
*Row.* Title = the imperative sentence above. Subtitle = the provider name and current state (`Currently default`). Icon = a per-provider glyph.
*Actions.* Primary = perform. No secondary actions in v1.
*Frecency.* Ordinary, keyed on the GUID-bearing key.

**SI-19.** Action providers are enumerated **on overlay show**, not on keystroke, and cached for the lifetime of the showing. `IMMDeviceEnumerator` and display enumeration both take single-digit milliseconds but they are COM round-trips, and no COM call may sit on the keystroke path (SI-85).

*Implementation note, 2026-09-04, T13 final review.* This was specified and not built: `createActionSource().load()` awaited `listAudioDevices()` and `listToggles()` per epoch, which is per keystroke. What ships now is the shape SI-19 describes — a module-level snapshot (module-level, not per-source, because `defaultSources` builds a fresh source object every render), filled by `warm()` on show and served by `load()` without awaiting anything. A cold cache paints without the action rows and starts filling itself, which is SI-84's deadline behaviour reached the other way round. `ACTION_CACHE_MS` is a 30-second backstop for a showing left open: SI-19's "lifetime of the showing" is right for a showing measured in seconds, and a card left up for an hour should not still be offering headphones that were unplugged fifty minutes ago.
*Acceptance:* an instrumented build records zero COM calls between a keystroke and its paint.

---

## 2. Switch-don't-launch

This is recommendation 01 — four corroborating streams, six years unbuilt in every competitor. The ranking rules below are the whole feature; the platform work is already done in `windows_list.rs`.

### 2.1 Which wins

**SI-20.** When a query matches both an installed app and one or more open windows of that app, **the window wins and the app row is suppressed**, provided the best window's match score is within `SWITCH_MARGIN = 6` points of the app's match score. The app row is not shown separately; "launch a new instance" becomes `Shift+Enter` on the window row (SI-25).

The margin exists for the case where the app name matches well and the window title does not: query `chrome` against a Chrome window titled `Untitled — Google Docs` matches the app name strongly and the title weakly. Because a window row is scored on the *best* of title, app name and executable basename (SI-23), the window row inherits the app-name score, so in practice the margin only bites when the window's own identity has drifted far from the app's. Setting it at 6 — a little less than one word-boundary bonus (+8 in `fuzzy.ts`) — means an app row wins only when it is matching something the window genuinely is not.

*Acceptance:* with Chrome installed and one Chrome window open, query `chrome` returns exactly one Chrome-related row, of kind `window`, and pressing Enter focuses the existing window rather than launching a second copy — verified by asserting `focus_window` was called and `launch_app` was not.

**SI-21.** Suppression is per-app, not global: an app with no open window still produces its ordinary `app` row, in the same pool, at the same rank it would have had.
*Acceptance:* with Chrome running and Firefox installed but not running, query `firefox` returns the Firefox `app` row at its ordinary rank.

**SI-22.** When the app is *not* installed or not in the index (a portable exe, an elevated process whose `exe_path` failed, an app launched from a path with no Start Menu shortcut), the window row stands on its own with the executable's base name as its subtitle. Windows must never be dependent on the app index to appear.
*Acceptance:* a window belonging to an exe absent from the index is still returned for a query matching its title.

*Implementation note, 2026-09-05 — the Start Menu reader got wider.* `resolve_lnk_target` used to keep only the shortcuts that carry a plain filesystem path, which silently dropped a third of the Start Menu. It now falls back to the shell: `IShellLinkW::GetIDList` plus `SHGetPathFromIDListW` for IDList-only links, and then `MsiGetShortcutTargetW`/`MsiGetComponentPathW` (accepting only `INSTALLSTATE_LOCAL`) for MSI advertised ones. On the development machine that recovered **35 of 171** shortcuts — Task Manager, Command Prompt, both PowerShell ISEs, System Configuration, System Information, Services, Task Scheduler, WSL, Narrator, Magnify, On-Screen Keyboard and more — every one of which exists on disk. Most of the loss was plain IDList-only links rather than advertised ones. `IShellLinkW::Resolve` is deliberately not called: it can show a dialog and search the disk, inside a scan over hundreds of shortcuts. Three shortcuts remain unresolved by either reader — File Explorer, Control Panel and Run — because they name virtual shell folders rather than files; dropping them is still right, and the apps themselves reach the pool by other routes.

### 2.2 What is matched

**SI-23.** A window row's match score is:

```
score(window) = max(
  score(q, window.title)              * 1.00,
  score(q, app.name)                  * 0.95,
  score(q, basename(window.exe))      * 0.85,
)
```

using the existing `score()` in `src/lib/fuzzy.ts` unchanged. Weights below 1.0 on the non-title fields keep a title match preferred when both hit, without introducing a second scoring function. `basename` drops the `.exe`.

*Rejected:* summing the three fields (an app whose name repeats in every window title scores triple and floods); concatenating title, name and exe into one haystack (the gap penalty added on 2026-08-23 then measures distance across field boundaries, which is meaningless).
*Acceptance:* a unit test asserts the window score equals the weighted maximum of the three fields across a table of cases, and never their sum.

**SI-24.** Executable matching is on the base name only, never the full path. `C:\Users\x\AppData\Local\Programs\Slack\slack.exe` must not match the query `local` or `programs`.
*Acceptance:* a fixture window with that exe path returns no match for `appdata`.

### 2.3 Multi-window apps

**SI-25.** An app with two or more open windows produces **one collapsed row by default**, representing its most-recently-focused (lowest `z`) window, subtitled with `N windows`. Pressing `→` expands the row **in place** into one row per window, indented, ordered by z; `←` collapses it. (`→` and `←` are the only expand/collapse keys; `Tab` opens the row's action menu in every state — section 05, KB-6.) The collapsed row's Enter focuses the MRU window.
The collapse is a **source-level** step, not a pool-level one: it compares a window against its siblings, which the pool's per-item `toResult` cannot see. `ResultSource` therefore carries an optional `refine(scored)` hook, and the window source is its only user. It runs on that source's scored rows **before** the pool truncates them to `POOL_CANDIDATES` (SI-69) — so a group of more than 50 matching windows of one app would be collapsed from a truncated set rather than from all of them. Recorded rather than fixed: 50 matching windows of a single app is not a desktop anyone has, and truncating first would be worse, since the row that survives the truncation is not necessarily the MRU one the collapsed row is supposed to represent. *(Recorded 2026-09-04.)*

*Acceptance:* a fixture app with three open windows returns one row subtitled `3 windows`; the expand key renders three indented rows in z-order and the collapse key restores the single row.

**SI-26.** Exception — *title-distinct promotion*: a window whose **title** match score exceeds the collapsed row's score by `TITLE_PROMOTE_MARGIN = 8` (one word-boundary bonus) is promoted to its own top-level row, alongside the collapsed row for its siblings. Typing `gmail` with six Chrome windows open gives the Gmail window as its own row and `Google Chrome · 5 windows` below it, rather than either one arbitrary Chrome window or six Chrome rows.
*Acceptance:* a fixture with six Chrome windows, one titled `Inbox — Gmail`, returns for query `gmail` a promoted window row first; the same fixture for query `chrome` returns exactly one Chrome row carrying `6 windows`.

**SI-27.** At most `MAX_PROMOTED_WINDOWS = 3` windows of a single app may be promoted for one query; the rest stay in the collapsed group. This is the report's result-restraint finding applied literally: *"If I write teams, I want to get a single result."*

*Rejected alternatives:*
- **N rows always, one per window.** Honest and trivially implementable, and it makes eight browser windows consume the entire eight-row result list. Directly contradicts the strongest opinion in the research corpus.
- **One row per app with no expansion, always focusing the MRU window.** Maximum restraint, and there is then no keyboard route to the other five windows — the user is sent back to Alt-Tab, which is the surface the overlay exists to replace.
- **A separate window-switcher mode behind a prefix** (`w chrome`). A mode is a thing to learn, and the report names menu depth as a defect that makes Raycast feel slower than Flow.
- **Grouping by process id rather than by app.** Chromium runs one process per site-instance and Electron apps vary; pid grouping splits one app's windows into several groups. Group by resolved `app_key`, falling back to lowercased exe path.
*Acceptance:* a fixture with eight windows of one app, five matching by title, promotes exactly three and leaves the rest in the collapsed group.

### 2.4 Launching anyway

**SI-28.** `Shift+Enter` on any `window` row launches a **new instance** of the owning app through the existing `apps::launch_app`. On a collapsed multi-window row it does the same. When the owning app is not in the index (SI-22), `Shift+Enter` re-runs the window's own executable path with no arguments; when even that is unavailable (elevated process, `exe_path` returned `None`), the modifier is a no-op and the row's action list omits it rather than offering something that fails.
*Acceptance:* `Shift+Enter` on a window row calls `launch_app` with the owning app's path and never `focus_window`; on a row whose exe could not be read, the action is absent from the row's action list.

**SI-29.** The action is additionally exposed as a labelled entry in the row's action menu (section 05 owns the menu and its key, KB-6), so it is discoverable without knowing the modifier. Modifier-only affordances are not discoverable and the report is explicit that configuration burden is what makes Flow feel unfinished.

*Rejected:* a persistent second row (`Chrome` and `New Chrome window` both listed). Doubles the row count for every app that is running, for an action taken a small fraction of the time.
*Acceptance:* the action menu for a window row lists `Launch new instance` with its modifier displayed.

### 2.5 Minimized, cloaked, off-screen

**SI-30.** **Minimized** windows are included, ranked normally, and labelled `Minimized` in the subtitle. Focusing one restores it — `focus_window` already does `SW_RESTORE`. A minimized window is precisely the thing a user cannot find on the taskbar and most needs a launcher for.
*Acceptance:* a minimized fixture window is returned at its ordinary rank with `Minimized` in its subtitle, and activating it issues `SW_RESTORE`.

**SI-31.** **Cloaked** windows stay excluded, as `keep_window` already does. These are suspended UWP ghosts — a cloaked window is not on screen and focusing it produces nothing. The installed app's own `app` row remains available and launching it is the correct behaviour, so the user is never stranded.
*Acceptance:* a cloaked fixture window produces no row while its installed app still does.

**SI-32.** Windows on a **different monitor** are included with no penalty, and their subtitle names the monitor (`Display 2`) only when more than one monitor is attached. Windows entirely off the virtual desktop bounds (a rect that intersects no monitor — the multi-monitor wake scramble the report cites) are included, labelled `Off-screen`, and section 03 provides the placement verbs that recover them (WS-29's `center` and `next-monitor`, reached with `Ctrl+Enter` per KB-8).
*Acceptance:* on a two-monitor fixture the subtitle names the monitor; on a one-monitor fixture it does not; a window whose rect intersects no monitor is labelled `Off-screen`.

**SI-33.** Windows on another **virtual desktop** are included and switched to with no special handling: `SetForegroundWindow` switches desktops on its own, and the report's traps table is unambiguous that the *undocumented* interfaces break two to three times a year.

*Superseded in part by WS-11* (owner: section 03), amended 2026-09-04. This requirement originally said "no `IVirtualDesktop*` call" at all, which conflicts with WS-11's read-only use of the three **documented** `IVirtualDesktopManager` methods — `IsWindowOnCurrentVirtualDesktop` and `GetWindowDesktopId` are what produce the badge WS-12 requires and the demotion this section asks for, and neither is in the undocumented family the report warns about. `MoveWindowToDesktop` remains unused. See RECONCILIATION.md §1, row 42.
*Acceptance:* a dependency-graph test asserts no `IVirtualDesktop`-family symbol outside `IVirtualDesktopManager`'s three documented methods is referenced anywhere in the tree — in particular nothing from `IVirtualDesktopManagerInternal`.

*Implementation note, 2026-09-05.* The dependency-graph assertion is the CI step "No private virtual-desktop interface (SI-33)". It searches `src-tauri/src`, `Cargo.toml` and `Cargo.lock`, excludes comment lines and the specs, erases the permitted `IVirtualDesktopManager` from each line and then looks again, so `IVirtualDesktopManagerInternal` is caught by the same pattern that permits its prefix. `MoveWindowToDesktop` and the wrapper crates (`winvd` and its kind) are named too, because a crate that reaches the private interfaces would put the call in the tree without any of these names appearing in a Flux source file.

**SI-34.** Windows belonging to **elevated** processes appear when they survive the existing filter (their title is readable even when `OpenProcess` fails) but are dropped today because `exe_path` returns `None` and `active_windows` `continue`s. That is changed: a window whose exe cannot be read is kept, with `exe: ""`, `app_key: None`, `restricted: true` (section 03's `WindowInfo`, WS-10) and a subtitle of `Elevated`.

Enumerated and ranked is as far as this section goes. **Whether the switch succeeds is section 03's, and before the signed `uiAccess` build it does not:** WS-9 attempts steps 1–4 of the chain and then returns `Refused { Elevated }`, which surfaces as a named message (WS-52), never a silent no-op. Section 01 owns the fix — a signed binary with `uiAccess="true"` installed to `%ProgramFiles%` (PA-13, PA-15) — which ships in Horizon 2 / v0.3 (RL-4). From that build the full chain runs and elevated windows switch like any other.
*Acceptance:* with an elevated Task Manager open, query `task` returns its window, badged `Elevated`; on a build without `uiAccess`, Enter produces the WS-9 refusal with its reason visible; on the signed `uiAccess` build, Enter focuses it.

*Note, 2026-09-05.* There is no `hung` or `not_responding` field on `WindowInfo`. Neither this requirement nor WS-16 asks for one: "not responding" is a property of the window's thread at the moment of asking, not of a reading kept in a row, and `window_focus` reads it with `IsHungAppWindow` at the point of the switch, where it becomes `Refused { NotResponding }`. The integration row that produces a hung window (`windows_list::tests::integration::a_hung_window_is_marked_hung_and_is_still_listed`) asserts the mark through that call rather than through a column.

---

## 3. Settings & Control Panel index

Recommendation 02: the cheapest high-value item in the report, on ground the incumbent has just vacated.

### 3.1 What is catalogued

**SI-35.** The catalogue holds three entry types:
*Acceptance:* every entry in the shipped catalogue declares one of these four types, and the loader rejects any other value with a logged error.

| Type | Invocation | Source of truth |
| --- | --- | --- |
| `ms-settings` | `ms-settings:<page>` via the shell | Microsoft Learn, *"Launch the Windows Settings app"* — the documented `ms-settings:` URI reference, `https://learn.microsoft.com/en-us/windows/apps/develop/launch/launch-settings-app` |
| `cpl-canonical` | `control.exe /name <Microsoft.CanonicalName>` | Microsoft Learn, *"Canonical Names of Control Panel Items"*, `https://learn.microsoft.com/en-us/windows/win32/shell/controlpanel-canonical-names` |
| `cpl-file` | `control.exe <name>.cpl[,,<tab>]` | The documented applet list on the same page, plus the `rundll32 shell32.dll,Control_RunDLL` forms for applets with page arguments |

A fourth type, `shell-folder` (`explorer.exe shell:<known folder>`), is included for the dozen shell locations that are configuration surfaces rather than settings pages — `shell:ControlPanelFolder`, `shell:AppsFolder`, `shell:StartupApps`, `shell:NetworkConnections`.

**SI-36.** Coverage target: **every** page in the documented `ms-settings:` reference (approximately 250 URIs at the time of writing) and **every** canonical Control Panel name (approximately 45), plus the `.cpl` applets with documented tab indices. Partial coverage is the defect being fixed; a missing page is a bug with a fixture test, not a backlog item.
*Acceptance:* a test parses the shipped catalogue and asserts entry counts per type against pinned minimums, and asserts every `ms-settings` id in a checked-in list of documented URIs is present.

### 3.2 Data format

**SI-37.** The catalogue ships as one file, `resources/settings-index.json`, bundled as a Tauri resource and read at tray start. Schema:

```jsonc
{
  "schema": 1,
  "generated": "2026-09-03",
  "entries": [
    {
      "id": "power.advanced",              // stable slug; the usage key
      "type": "cpl-file",                  // ms-settings | cpl-canonical | cpl-file | shell-folder
      "invoke": "powercfg.cpl",            // URI, canonical name, cpl file, or shell: path
      "title": "Power Options (advanced)",
      "group": "System",                   // for the subtitle breadcrumb
      "path": ["System", "Power & sleep", "Advanced settings"],
      "aliases": [
        "usb selective suspend",
        "hard disk sleep", "turn off hard disk after",
        "processor power management", "minimum processor state",
        "pci express link state power management"
      ],
      "keywords": ["battery", "sleep", "hibernate"],
      "minBuild": 0,                       // inclusive; 0 = all supported builds
      "maxBuild": null,                    // exclusive; null = no upper bound
      "requires": ["battery"]              // capability predicates, SI-41
    }
  ]
}
```
*Acceptance:* the loader parses the shipped file with every field above present or explicitly null; an unknown field fails the schema test in CI.

**SI-38.** `aliases` are **full alternative titles** that participate in matching at full weight; `keywords` are single words that participate at `KEYWORD_WEIGHT = 0.7`. The distinction matters: `usb selective suspend` must be an alias, because it is what the user types verbatim and it must score like a title; `battery` must be a keyword, because dozens of pages relate to batteries and none of them should win outright on it.
*Word-anchored matching for `setting` rows.* Full weight is earned by the word **verbatim** above: an alias scores like a title because it is a complete alternative name the user typed. The catalogue puts ~325 rows of short, generic English — *Display*, *Sound*, *Connected devices*, *change my resolution* — into a pool that also holds a 230-app corpus, and on a three- or four-character query ordinary subsequence matching lets that generic English out-score the app the user meant. Measured against the shipped catalogue, 2026-09-04: `chr` returned **Advanced display** and **Display** above **Google Chrome**, and `code` returned **Connected devices** above **Visual Studio Code** — two of SI-89's four regression anchors, broken by the catalogue's mere presence. `setting` gets no `kindPrior` to correct this (SI-66 allows exactly two non-zero priors and `setting` is not one), and it should not: the fix belongs in matching, where the defect is.

> A `setting` row's `title`, `aliases` and `keywords` are matched **word-anchored**: the query matches a field only when every whitespace-separated query token is a **prefix of a whole word** of that field, with the tokens consuming words strictly left to right. A field the query does not match this way scores nothing for that row; it is not down-weighted, it is not matched.

Precisely, for field `f` and trimmed query `q`:

1. `words(f)` is the sequence of maximal runs of alphanumeric characters in `f`, lower-cased. Every other character is a separator — space, `-`, `_`, `.`, `/`, `\`, and also `&`, `(`, `)`, `—`, `›`. So `Power Options (advanced)` yields `power`, `options`, `advanced`, and the `(applet)` and `(Control Panel)` suffixes that disambiguate `cpl-canonical` rows from their `cpl-file` twins stay matchable as the words `applet`, `control`, `panel`.
2. `tokens(q)` is the same decomposition of `q`.
3. The field matches when there is a strictly increasing sequence of indices `i₁ < i₂ < …` into `words(f)` such that `tokens(q)[n]` is a prefix of `words(f)[iₙ]` for every `n`. Greedy left-to-right assignment finds it when it exists. Words may be skipped, so `power adv` matches `Power Options (advanced)`.
4. An empty query matches every field, as it does today.
5. When the field matches, it is scored by the **existing** `score()` in `src/lib/fuzzy.ts` and weighted by SI-38's 1.0 / 0.7 — this rule decides *whether* a field is matched, never how well. Relative order among fields that still match is unchanged.

The rule applies to the `setting` kind only. Every other kind keeps ordinary subsequence matching, so no app, tool, file or action row moves.

*Where it lives.* Not in `src/lib/sources/settings.ts`: `ResultSource.toResult(item)` never sees the query (SI-4), so a query-dependent choice of `searchText` cannot be made there. It is a per-row matching mode — `ResultRowSpec` gains `match?: "fuzzy" | "word-anchored"`, defaulting to `"fuzzy"`; `bestFieldScore` in `src/lib/buildResults.ts` selects the scorer from it; the predicate itself sits beside `score` in `src/lib/fuzzy.ts`. `settings.ts` sets `match: "word-anchored"` and nothing else changes. A row spec that omits the field behaves exactly as today, which is what keeps apps untouched.

Measured effect on the shipped catalogue's 738 title-and-alias fields — fields a query can reach at all, today versus under this rule: `code` 36 → **0**, `chr` 50 → **0**, `vs` 68 → **0**, `cla` 64 → **4** (all four genuine, e.g. the alias `classic regional format`, and all ranked below Claude). A weaker candidate — "every matched character *run* must begin at a word start" — was evaluated and **rejected as insufficient**: it leaves `co`+`de` matching *Connected devices* and `ch`+`r` matching *change my resolution*, since both are word-boundary runs, and it fixes neither anchor (`code` 36 → 2, `chr` 50 → 3, with the offending fields among the survivors). An alias-length floor was likewise considered and is **withdrawn**, subsumed by this rule: word-anchoring already refuses `chr` against `change my resolution`, and one rule for one field beats two overlapping ones.

The authoring consequence is worth stating, because it is the one thing this rule asks of the catalogue: when a title's words are split by punctuation, the run-together spelling must exist as an alias or the page becomes unreachable by it. `Wi-Fi` splits to `wi` + `fi`, so the query `wifi` reaches it only through its `wifi` alias — which the shipped catalogue already carries.

*Acceptance:* query `usb selective suspend` returns `power.advanced` as the single top result; query `power management` (which names no page exactly, so SI-70's collapse does not apply) returns several power-related rows with no single dominant one — `battery` itself collapses to the page named `Battery` under SI-70, which is correct. Against the shipped catalogue in the ordinary pool — not an apps-only one — all four SI-89 anchors hold: `code` → `Visual Studio Code`, `chr` → `Google Chrome`, `cla` → `Claude`, `vs` → `Visual Studio Code`; and SI-90's `chr` row is restored to the ordinary pool. The setting goldens keep theirs: `usb selective suspend` → `Power Options (advanced)`, `change account type` → `User Accounts`, `bluetooth` → `Bluetooth & devices`, `power o` → `Power Options`, `display` → `Display`.

**SI-39.** The catalogue is authored as TOML — hand-editable, reviewable in a diff — and compiled to the shipped JSON by the build. Authoring in the shipped format is rejected: a several-hundred-entry JSON array is unreviewable, and alias lists are the part that will receive the most churn from user reports.

*As built:* one file, `src-tauri/resources/settings-index.toml`, compiled to `src-tauri/resources/settings-index.json` by `src-tauri/build.rs`. Both the shape of the source and the compiler moved from the original wording, and both for the same reason:

- **One file, not a directory per group.** The group is already a field on every entry, so a directory would encode it twice and a mis-filed entry would be a silent contradiction between the two. One file also keeps the ~320 entries greppable, which is what alias churn actually needs.
- **`build.rs`, not `scripts/build-settings-index.ts`.** The validation rules the compile step enforces are the same rules the runtime loader applies to a user's overlay file (SI-40, SI-44). In `build.rs` they are one module, `src-tauri/src/catalogue.rs`, textually included by the build script and declared as a module by `settings_index.rs`. In TypeScript they would be a second implementation of the same rules in a second language, and the two would drift — at which point a catalogue that passes CI could still be rejected at runtime.

A bad entry — unknown type, group or predicate, empty title, multi-word keyword, duplicate id, inverted build range, shell metacharacter, malformed `.cpl` name, or an alias reachable from two groups — **fails the build**, not just CI.

*Acceptance:* CI runs `cargo build` (which regenerates `resources/settings-index.json` from the TOML) and then `git diff --exit-code -- src-tauri/resources/settings-index.json`; a committed JSON that does not match what the TOML compiles to leaves the tree dirty and fails the job. That diff is the drift guard — the `settings catalogue drift` step in `.github/workflows/ci.yml`. A unit test **cannot** be the guard and must not be mistaken for one: `build.rs` regenerates the file before any test binary is linked, so `the_toml_compiles_to_what_the_loader_reads` in `settings_index.rs` compares the fresh output against itself and passes over a corrupted committed file. It is the local compile check and is documented in place as exactly that.

**SI-40.** *Versioning and updates.* `schema` is bumped on any incompatible field change and the loader refuses a schema it does not know, falling back to no settings rows rather than mis-parsing. The catalogue itself ships with the app and is updated by app updates only. **There is no catalogue auto-update channel in v1** — that is a network call for a dataset that changes at Windows-release cadence, and the report's entire positioning is that nothing leaves the machine. A user-editable overlay file, `%APPDATA%\com.flux.launcher\settings-index.user.json`, is merged over the shipped catalogue on load (same schema; entries with an existing `id` replace it, new ids are appended), which covers the long tail without a network.
*Acceptance:* a file declaring `schema: 2` loads zero entries and logs once; a user overlay replacing one shipped id and adding one new id yields the expected merged entry count.

### 3.3 Availability gating

**SI-41.** An entry is offered only when all of the following hold:

1. `minBuild <= build < maxBuild`, where `build` is the OS build number from `RtlGetVersion` (not `GetVersionEx`, which lies to unmanifested processes).
2. Every predicate in `requires` is satisfied. The predicate set is closed and small: `battery` (`GetSystemPowerStatus` reports a battery), `bluetooth` (a Bluetooth radio is present), `touch` (`GetSystemMetrics(SM_DIGITIZER)`), `pen` (the digitizer's pen bits, or `SM_TABLETPC`), `domain-joined` (`USERDNSDOMAIN` is set). A predicate is named here only once its probe is written: an entry naming one that is not implemented fails the build with `unknown predicate`, rather than being silently hidden by a probe that always answers false.
3. For `cpl-file` entries, the named `.cpl` exists in `%SystemRoot%\System32` (a one-time `PathFileExists` sweep at warm time, ~45 stats).
4. For `cpl-canonical` entries, no check — `control.exe /name` fails visibly and rarely, and enumerating canonical names at runtime costs a shell round-trip per entry.
*Acceptance:* on a desktop with no battery, entries requiring `battery` are absent; removing a `.cpl` from the probe set removes its entry.

**SI-42.** `ms-settings` pages are gated by build number alone. There is no supported API that answers "does this Settings page exist on this machine": `Launcher.QueryUriSupportAsync` answers at scheme granularity only, and a missing page opens Settings at its home screen with no error. The build table is therefore the mechanism, and it is a data problem: each entry that is version-specific carries `minBuild`/`maxBuild` from the documentation, tested on the supported matrix, which is section 00's: Windows 10 22H2 and Windows 11 23H2, 24H2, 25H2.
*Acceptance:* a table-driven test asserts that filtering the catalogue at build 19045 (Win10 22H2) excludes every Windows-11-only entry, and that filtering at 26100 (24H2) includes the 24H2 additions.

**SI-43.** *Failure feedback.* When a `setting` row's invocation returns without the target surfacing — detectable only for `cpl-*` types, where `control.exe` exits non-zero — the row is marked unavailable for the remainder of the session and a one-line notice is shown through the existing `notify` path. `ms-settings` failures are undetectable and are not chased.
*Acceptance:* a stubbed `control.exe` returning non-zero marks the row unavailable for the remainder of the session and emits exactly one notice.

*Owner ruling, 2026-09-05 — a `cpl-file` row is never retired on an exit code, because on this build the exit code means nothing.* The measured fact, from SI-93's live row run on a Windows 11 26200 desktop: **`control.exe` exits 1 for all forty `cpl-file` entries, including every one whose applet demonstrably opened**, so an exit code cannot retire a row. The requirement's premise is false on this build and the behaviour is reversed accordingly. SI-43 rests on "detectable only for `cpl-*` types, where `control.exe` exits non-zero". Running SI-93's live row from its `#[ignore]` measured the opposite: `control.exe` exits **1 for all forty `cpl-file` entries**, including every one whose window was demonstrably on the screen (Power Options, Mouse Properties, Sound, Date and Time, Internet Properties), and a bare `control.exe` with no applet at all exits 1 as well. The exit code carries no information about whether the applet surfaced.

Shipping SI-43 as written would therefore have retired **all forty Control Panel rows**, each the first time a user opened it: the applet would appear, and Flux would report it as failed and stop offering it for the rest of the session. That is the opposite of the feature's purpose, so `open_with` no longer treats any exit code as failure. The one signal still worth acting on is a launcher that never started (`ControlOutcome::Failed`), which is a missing or unrunnable `control.exe` rather than a missing applet, and that alone retires a row. `ControlOutcome::Exited(_)` and `Spawned` are both success.

What is lost is the detection SI-43 wanted: on this build a genuinely missing applet is indistinguishable from a working one by exit code, so a dead `cpl-file` entry is now as undetectable as an `ms-settings` one, which SI-43 already accepted for that type and does not chase. The unit test is `a_non_zero_exit_within_the_watch_window_does_not_retire_the_entry`, named for the behaviour it now pins.

### 3.4 Invocation

**SI-44.** Invocation goes through a new `settings::open_setting(id)` Tauri command rather than the generic `open_path`, so the four types get four correct code paths and none of them passes user text to a shell. `ms-settings:` URIs are opened with `ShellExecuteW`; `control.exe` invocations use `Command::new` with argument vectors, never a constructed command line — the `.cpl` name comes from the catalogue and is validated against `^[A-Za-z0-9_.]+\.cpl$` before use.
*Acceptance:* a Rust test asserts a catalogue entry with a shell metacharacter in `invoke` is rejected at load with a logged error, and the rest of the catalogue still loads.

---

## 4. File index

Recommendation 07 — the highest-value item and the most demanding. **Section 01 owns the process split**: the MFT/USN reader runs in the elevated helper, the UI never elevates, and the transport between them is section 01's. This section specifies what the index contains, how it is queried, and what it costs.

### 4.1 Scope

**SI-45.** Volumes indexed: **fixed NTFS volumes only**. ReFS is excluded (it has no MFT). Removable and network volumes are excluded by default and cannot be enabled for MFT indexing at all — they are offered instead through the Windows Search fallback (§5) and a user-configurable watched-directory list.
*Acceptance:* on a machine with C: (NTFS), D: (ReFS), E: (USB), the helper reports exactly one indexed volume and names the other two with the reason each was skipped, visible in Settings.

**SI-46.** Exclusions, applied at index-build time and re-applied on USN records:
| Class | Rule |
| --- | --- |
| System | `%SystemRoot%\WinSxS`, `%SystemRoot%\Installer`, `\$Recycle.Bin`, `\System Volume Information`, `\$Extend`, anything with `FILE_ATTRIBUTE_SYSTEM` under `%SystemRoot%` |
| Build noise | Directory names `node_modules`, `.git`, `target`, `.venv`, `__pycache__`, `dist`, `build`, `.next`, `.gradle`, `Pods`, `vendor/bundle` |
| Package caches | `%LOCALAPPDATA%\Temp`, `%LOCALAPPDATA%\pip\Cache`, `%APPDATA%\npm-cache`, `~\.cargo\registry`, `~\.nuget\packages` |
| User | Any glob added in Settings, matched against the full path, case-insensitive |

Exclusions are **subtree** exclusions: excluding `node_modules` excludes everything beneath it, and the exclusion is evaluated against the reconstructed path, not the name alone.
*Acceptance:* a table-driven test asserts each rule class matches its examples and rejects near-misses — a directory genuinely named `node_modules_old` is indexed.

**SI-47.** Excluded entries are **not stored**. The alternative — store everything, filter at query time — keeps the memory budget honest only if the budget is set for the unfiltered count, and on a developer machine `node_modules` alone can be half the file count. Storing them would double the budget to hide results the user never wants.
*Acceptance:* on a synthetic volume containing 100k files of which 60k are under `node_modules`, the built index holds 40k records and reports 60k excluded.

### 4.2 Build and update

**SI-48.** *Initial build.* One pass over `$MFT` via `ntfs-reader`, reading `$FILE_NAME` and `$STANDARD_INFORMATION` per record, producing (FRN, parent FRN, name, flags, size, mtime). Paths are **never materialised at build time**; they are reconstructed on demand by walking parent FRNs, which is what keeps the memory budget achievable.
*Acceptance:* the built index for the synthetic volume holds one record per non-excluded file, and the parent-FRN edges form a tree with a single root per volume.

**SI-49.** *Incremental.* After the snapshot, tail the USN Change Journal (`usn-journal-rs`) from the USN recorded at snapshot time. `USN_REASON_FILE_CREATE`, `FILE_DELETE`, `RENAME_NEW_NAME`, `RENAME_OLD_NAME` mutate the index; every other reason updates mtime/size only. If the journal has wrapped past the recorded USN (detected by a `FirstUsn` beyond it), the volume is rebuilt from `$MFT` rather than being left silently stale.
*Acceptance:* an integration test writes a file, and the file is returned by a query within the latency in SI-50 without any rebuild.

**SI-50.** *Budgets.* These are this section's targets; section 01 owns the global process budgets they must fit inside.

| Metric | Target | Ceiling (fails the build) |
| --- | --- | --- |
| Steady-state RSS, helper, 1M indexed files | ≤ 90 MB | 110 MB |
| Steady-state RSS, helper, 3M indexed files | ≤ 240 MB | 300 MB |
| Initial build, 1M files, warm cache | ≤ 45 s | 75 s |
| Initial build, 1M files, cold | ≤ 90 s | 150 s |
| Peak RSS during build | ≤ 1.6× steady state | 2.0× |
| USN latency: file created → returned by a query, p95 | ≤ 1.5 s | 3 s |
| Query latency, first page, 1M files, p99 | ≤ 25 ms | 50 ms |

The report's figure is "roughly 100 MB RAM per million files"; 90 MB is that figure adopted as a target with the exclusions of SI-46 paying for the margin.
*Acceptance:* a benchmark harness builds against the synthetic volume of SI-92 at 1M and 3M files and asserts every ceiling in CI.

**SI-51.** *Startup.* The index is persisted and memory-mapped, so a restart does not rebuild. On start the helper maps the file, replays the USN journal from the persisted USN, and reports ready. Cold ready target: ≤ 800 ms for a 1M-file index.
*Acceptance:* restarting the helper against an existing index performs no `$MFT` read and reports ready within the SI-87 budget.

### 4.3 On-disk and in-memory format

**SI-52.** One file per volume, `%PROGRAMDATA%\Flux\index\<volume-guid>.fxi`, memory-mapped read-only by the helper and never by the UI process.

```
Header (128 B, fixed)
  magic      "FLUXIDX\0"
  version    u32          // bumped on any layout change; a mismatch rebuilds
  volume     GUID
  next_usn   u64          // journal position this index is current to
  records    u64
  arena_len  u64
  flags      u32          // dirty bit, set before mutation, cleared on flush

Record table  (records × 40 B, sorted by FRN for binary search)
  frn         u64
  parent_frn  u64
  name_off    u32         // into the arena
  name_len    u16
  fold_off    u32         // into the arena; case-folded, NFC-normalised name
  attrs       u16         // directory, hidden, system, …
  size        u64
  mtime       u64         // FILETIME

Name arena    (UTF-8, not NUL-terminated; names and folded names interleaved)

Bucket index  (256 × u32) — offset of the first record whose folded name
                            starts with each leading byte, for prefix pruning
```

Matching is a linear scan over the folded-name arena with a `memchr`-style prefilter on the query's rarest character, then the existing `score()` semantics applied to survivors. This is Everything's approach and it is fast enough: 1M names is ~18 MB of arena, and a prefiltered scan of that is single-digit milliseconds.

*Rejected:* a trigram inverted index (2–3× the memory for a scan that is already inside budget); SQLite FTS5 (a dependency, a second file format, and a query planner between the user and 18 MB of contiguous bytes); storing full paths per record (roughly triples the arena and is what the parent-FRN walk exists to avoid).
*Acceptance:* a round-trip test writes an index, reopens it and asserts byte-identical records; a version mismatch forces a rebuild rather than a mis-parse.

**SI-53.** The helper answers queries; it does not stream the index to the UI. The IPC call is `query_files(q: FileQuery, epoch: u64, limit: u32) -> Vec<FileHit>` where `FileHit` carries the reconstructed path, name, size, mtime, attrs and the raw match score. `limit` is `POOL_CANDIDATES` (SI-69), not the display cap, so the ranker has something to rank.
*Acceptance:* the helper's IPC surface exposes exactly this call for file search, and a test asserts the UI process never opens an index file handle.

### 4.4 Query grammar

**SI-54.** **There are no required prefixes.** A bare query searches file names alongside every other kind, in the one pool. The report is explicit that Raycast's "often needs you to enter an extension to finish your action" is the defect that makes it feel slower than a launcher with none, and a mandatory `f ` prefix is that defect in miniature.
*Acceptance:* a bare three-letter query returns file rows with no prefix, and a grep test asserts `parseQuery` contains no required-prefix branch.

**SI-55.** Optional filter tokens narrow a query. They are **tokens anywhere in the query**, stripped before the remainder is matched as a name:
| Token | Meaning |
| --- | --- |
| `ext:pdf`, `ext:pdf,docx` | Extension is one of these |
| `path:src/lib` | The reconstructed path contains this substring (`/` and `\` equivalent) |
| `in:downloads` | Immediate parent directory name matches |
| `kind:folder` \| `file` \| `image` \| `video` \| `audio` \| `doc` \| `code` | Type class, using the extension sets already in `src/lib/browse.ts` |
| `modified:today` \| `week` \| `month` \| `>2026-01-01` | mtime window |
| `"exact phrase"` | Case-insensitive substring, not a subsequence |

A query consisting **only** of filter tokens (e.g. `ext:pdf modified:today`) is valid and returns files ordered by mtime, since there is no name to score.
*Acceptance:* a table-driven `parseQuery` test covers every token, their combinations, and a token-only query.

**SI-56.** An unrecognised `word:` token is **not** treated as a filter. It is matched literally as part of the name, so a file genuinely called `TODO:notes.txt` is findable and a typo'd filter does not silently return everything.
*Acceptance:* `foo:bar` returns name matches for the literal string, not an empty filtered set; a test enumerates the valid token list from the same constant the parser uses.

**SI-57.** Parsing lives in a new pure module `src/lib/query.ts` exporting `parseQuery(raw: string): ParsedQuery` with `{ text, filters, phrases, epoch }`, unit-tested with no Tauri bridge, in the same shape as `parseSlash` in `src/lib/customCommands.ts`. Every source receives the `ParsedQuery`, not the raw string; sources that do not understand filters (apps, settings, windows) **return nothing when any file-only filter is present**, which is what makes `ext:pdf` behave like a narrowing rather than a suggestion.
*Acceptance:* `buildResults` with a file-only filter present returns zero `app`, `setting` and `window` rows.

### 4.5 Degradation

**SI-58.** When the elevated helper is unavailable — not installed, not running, refused elevation, crashed — file results come from **Windows Search** (§5) instead, with no admin required and no prompt. The overlay never blocks on the helper and never prompts for elevation from the search path; installing the helper is an explicit action in Settings with its own explanation.
*Acceptance:* with the helper stopped, a file query returns Windows Search results within its deadline and the rows carry the fallback badge of SI-62.

**SI-59.** **Everything IPC is an optional accelerator and never a dependency.** When `FindWindowW("EVERYTHING_TASKBAR_NOTIFICATION", null)` finds a running Everything **and** the user has opted in in Settings, Flux may query it via `WM_COPYDATA` as an additional file source. It is never installed, never suggested on a machine that lacks it, never required for a file result, and never on the critical path: its deadline is 60 ms and a miss is silent. The report names Flow Launcher's four-plus open bugs from exactly this dependency and Command Palette's regression from the same cause.
*Acceptance:* a test asserts that with the Everything integration disabled or Everything absent, every file-search acceptance criterion in this section still passes unchanged.

---

## 5. Content search

### 5.1 Phase 1 — Windows Search

**SI-60.** Content search is served by the Windows Search index (`SystemIndex`) through `ISearchQueryHelper` to build the SQL, executed over the `Search.CollatorDSO` OLE DB provider. No administrator rights, no helper process, available on every supported build. The query selects `System.ItemPathDisplay`, `System.ItemName`, `System.DateModified`, `System.Size` and `System.Search.Rank`, with an AQS `WHERE` clause built by the helper from the user's text and constrained to `SCOPE`s the index actually covers.
*Acceptance:* an integration test executes a content query against the live `SystemIndex` and asserts every selected column is populated.

**SI-61.** Content search runs **only when the query is at least `CONTENT_MIN_QUERY = 4` characters** and only as an async source with a 300 ms deadline. Content matches are the slowest and broadest source in the system; letting them fire on two characters would guarantee the late-arrival churn that SI-66 exists to prevent.
*Acceptance:* a three-character query issues no content query; a four-character one issues exactly one, and the next keystroke cancels it.

**SI-62.** *The limitation is surfaced honestly.* Windows Search only indexes locations the user has added to indexing options, and it will not tell the user that. Content rows carry a `Content · Windows Search` badge in the subtitle, and when the content source returns fewer than three rows for a query of four or more characters, the result list appends one dim, inert hint row (the existing `hint: true` mechanism in `buildResults.ts`): `Content search covers indexed locations only — review them`, which opens `control.exe srchadmin.dll`. The hint is shown at most once per overlay showing.

This is a positioning asset, not an apology. Every competitor has the same limitation and none of them says so.
*Acceptance:* a fixture asserts the hint row appears exactly once for a four-character query with two content hits, and never for a three-character query.

**SI-63.** Windows Search is also the **file-name** fallback of SI-58. In that mode it uses the same connection and a name-only AQS predicate, and its rows carry the same badge.
*Acceptance:* with the helper stopped, name results arrive from Windows Search carrying the same badge as content rows.

### 5.2 Phase 2 — own content index (later phase, interface only)

**SI-64.** Should Flux later build its own content index, it must satisfy this interface and nothing in this section may assume more:

```rust
pub trait ContentSearchProvider: Send + Sync {
    /// Answers within `deadline`, or returns what it has. Never blocks past it.
    fn search(&self, q: &ParsedQuery, deadline: Duration, cancel: &CancelToken)
        -> Vec<ContentHit>;
    /// Which paths this provider can answer for, so the UI can say so honestly.
    fn coverage(&self) -> Coverage;   // { roots: Vec<PathBuf>, complete: bool }
    fn ready(&self) -> bool;
}

pub struct ContentHit {
    pub path: PathBuf,
    pub score: f32,          // provider-native; normalised by the ranker
    pub snippet: Option<String>,  // the matched line, for the subtitle
    pub line: Option<u32>,
}
```

`coverage()` is the load-bearing method: it is what lets SI-62's honesty hint be generated from data rather than hardcoded to Windows Search. Requirements for the implementation are out of scope; this interface is not.
*Acceptance:* a stub provider implementing this trait substitutes for Windows Search in tests with no change to any caller.

---

## 6. Ranking model

### 6.1 Composition

**SI-65.** The final score of a row is unchanged in shape from `src/lib/frecency.ts`:

```
total = matchScore + boost(usage[key], now) + kindPrior(kind)
```

`matchScore` is `score()` from `src/lib/fuzzy.ts`, per-kind field weighting applied as specified in SI-23 (windows), SI-38 (settings aliases/keywords) and SI-16 (snippet name/keyword). `boost` is unchanged, `BOOST_CAP = 14`, bucketed decay.
*Acceptance:* a unit test reconstructs `total` for a table of rows and asserts it equals the sum of exactly these three terms.

**SI-66.** `kindPrior` is **zero for every kind except two**:

| Kind | Prior | Justification |
| --- | --- | --- |
| `window` | `+2` | Recommendation 01. A window that matches is nearly always a better answer than anything else that matches equally, because the user has already decided that thing matters enough to have it open. Small enough that it cannot beat a materially better match. |
| `semantic` | `-∞` for the lexical pool | Semantic rows never compete on this scale; see SI-82. |
| everything else | `0` | |

Priors are otherwise refused. The 2026-08-21 spec rejected "merge, but with a fixed bias toward apps" because it means tuning two overlapping knobs, and that reasoning holds for every kind added here. The window prior is the single exception and it is justified by the report's top-ranked recommendation, not by feel.
*Acceptance:* the fixture suite includes a case where the window prior changes the winner and a case where it does not, and grep asserts `kindPrior` has exactly two non-zero arms.

**SI-67.** *Tiebreak.* When totals are level, order by kind: `window`, `app`, `setting`, `action`, `tool`, `snippet`, `file`. (`clip` is absent because clipboard rows are never in the general pool, CL-16; inside clipboard mode every row is a `clip` and the tiebreak falls through to recency.) This replaces `KIND_ORDER` in `buildResults.ts` and keeps its documented property — kind is the weakest signal in the stack, applied only to genuine ties, never as a tier. Anything still level keeps input order, since `sort` is stable.
*Acceptance:* a fixture with two rows of equal total orders them by this list, and reversing the input order does not change the output.

**SI-68.** *Diversity quota.* At most `MAX_PER_KIND` rows of one kind may occupy the result list, applied **after** ranking, by dropping the lowest-ranked surplus:

| Kind | Cap |
| --- | --- |
| `file` | 3, raised to the full cap when the query carries a file filter token (SI-55) or when no other kind matched |
| `window` | no cap (SI-27 already bounds windows per app) |
| everything else (`app`, `setting`, `action`, `snippet`, `tool`) | no cap |
| `clip` | not applicable — clipboard entries are not in the general pool (CL-16); inside clipboard mode every row is a `clip` and the only cap is SI-69's total |

**This table is the source for the whole specification.** Section 05's information architecture references it (PS-7) rather than restating it. A flat "3 per kind" would be wrong for apps: a user with five matching apps installed wants to see five, and there is no source of dilution there — the quota exists because a million-file index and a clipboard history can each produce thousands of equally-good matches, and nothing else in the pool can.

This is the one place this section re-introduces a per-kind limit, and it is a deliberate revision of the 2026-08-21 decision, recorded here so the contradiction is visible rather than accidental. The reason it did not apply then and does apply now: with only 30 recent files in the pool, files could not flood it, and the measurement in the 2026-08-23 spec confirmed exactly one file appeared across nine realistic queries. With a million-file index, a three-letter query has thousands of files that match perfectly on score, and the pool has no mechanism that lets an app outrank them. A quota caps composition; it does not order.

*Rejected:* a score penalty on files (unpredictable, and it makes a genuinely-wanted file rank below a wrong app); requiring a prefix for files (SI-54); ranking files only when nothing else matched (that is the web-fallback rule, and it makes the file index invisible for every query that also names an app).

*Acceptance:* a fixture query matching 500 indexed files and two apps returns at most 3 file rows; the same query with `ext:pdf` appended returns up to the full cap in files; a fixture query matching five installed apps returns all five.

**SI-69.** *Result cap.* `LIMITS.total` stays **8**, which is the number section 05 renders (PS-6). The internal candidate pool per source is `POOL_CANDIDATES = 50`, so ranking has material to work with and the quota has something to drop.
*Acceptance:* a query matching 500 candidates renders 8 rows, and each source was asked for at most 50.

### 6.2 Exact match

**SI-70.** *Single-result collapse.* When exactly one candidate's display name equals the trimmed query case-insensitively, and no other candidate does, the result list is **that one row alone**. A dim footer reads `1 of 14 — press → for all`, and `→` expands to the ordinary ranked list for the same query. The expand key is `→` and not `Tab` because `Tab` opens the row's action menu in every state (KB-6); `→` is already the expand key for a collapsed multi-window row (SI-25), so one key keeps one meaning.

This is the report's strongest opinion about restraint implemented literally: *"If I write teams, I want to get a single result that will be the teams app on my computer."* It fires only on an exact full-name equality, so no partial query is affected and the 2026-08-23 fixture cases (`code`, `chr`, `cla`, `vs`) are untouched.
*Acceptance:* covered by SI-71.

**SI-71.** Ambiguity is handled by not collapsing: two apps both exactly named `Settings`, or an app and a window with the same name, produce the ordinary list. A collapse that guesses is worse than no collapse.
*Acceptance:* query `teams` with one app named exactly `Microsoft Teams` and none named `Teams` does not collapse; query `notepad` with an app named exactly `Notepad` collapses to one row; `→` then yields the full list; a second `→` does not toggle back (expansion is one-way for that query).

### 6.3 Result stability

Section 01 owns this rule (PA-34: the committed prefix). This section adds the
settle trigger, which PA-34 adopts, and specifies the state machine
`buildResults.ts` implements. The report calls this a correctness rule, not a
polish item: *"once the user is moving toward a selection, late-arriving results append below, they do not resort above."*

**SI-72.** Every query has a monotonically increasing **epoch**. Every source result carries the epoch it was requested for; results for any epoch other than the current one are discarded on arrival, without rendering.
*Acceptance:* a fake source returning rows stamped with a superseded epoch causes no render.

**SI-73.** The result list is in one of two states for a given epoch:

- **Fluid.** Late-arriving rows are merged into the pool and the whole list is re-ranked and repainted.
- **Frozen.** The rows currently rendered keep their identity, order and index. Late-arriving rows are **appended below the last rendered row**, in their own ranked order among themselves. No row above may move, be removed, or change index.
*Acceptance:* the state is observable in tests; SI-91 exercises both.

**SI-74.** The list becomes frozen at whichever of these happens first:

1. **Commitment.** The user moves the selection off index 0 — `↓`, `↑`, `Home`, `End`, `PageDown`, `PageUp`, `Tab`, `→` — or moves the pointer over a result row. (Typing is not commitment; typing starts a new epoch.) This is PA-34's list, restated here because it is what the state machine implements; PA-34 is the rule.
2. **Settle.** `SETTLE_MS = 250` ms have elapsed since the last keystroke of the current epoch.

It becomes fluid again only on a new epoch, i.e. a change to the query text.

The 250 ms figure: it is longer than every synchronous source's budget (SI-84, SI-85) plus the file index's p99, so a normal query is fully assembled before it freezes; and it is shorter than the fastest realistic keystroke-to-arrow-key interval, so a user who pauses to read never sees a re-sort. Content search (300 ms) and semantic (400 ms) deliberately land *after* the settle and therefore always append rather than re-sort — which is the intent, since they are the widest and least certain sources.
*Acceptance:* covered by the first three cases of SI-91.

**SI-75.** A row whose target disappears while frozen (a window closed, a file deleted) is **not removed**. It is marked stale, rendered dimmed, and activating it reports the failure through the existing `notify` path in `SearchBar.tsx` rather than launching something else. Removing it would shift every row below it under a cursor that is already on one of them, which is the exact defect being fixed.
*Acceptance:* an integration test freezes a list, closes the window backing row 2, and asserts rows 3–8 keep their indices and the selection does not move.

**SI-76.** Cancellation is hard, not advisory. On a new epoch every in-flight `queryAsync` receives an aborted `AbortSignal`, the helper IPC call is cancelled by epoch, and the Windows Search OLE DB command is cancelled via `ICommand::Cancel`. No source may compute past its cancellation; a source that returns after cancellation is a bug with a test. This is PowerToys `#39763` — *"MainListPage doesn't cancel queries"*, filed as Priority-1 — refused by construction.
*Acceptance:* an instrumented test types eight characters in rapid succession and asserts at most one in-flight request per source at any moment, and that exactly one epoch produced rendered rows.

---

## 7. Semantic search — Horizon 3, and 1.1 at the earliest

**Status: later phase.** Section 05 owns the release plan and places semantic search after 1.0 (RL-7); nothing in sections 1–6 may depend on this subsection. It is specified now so that the pool's shape does not have to change to accommodate it later.

**SI-77.** *Model.* A bundled ONNX sentence-embedding model, run through `ort` (ONNX Runtime) or `fastembed`, **CPU by default**, with DirectML as an opt-in execution provider in Settings. Target model: a small English embedding model in the `bge-small`/`all-MiniLM` class, int8-quantised, 384 dimensions.
*Acceptance (later phase):* the model loads through `ort` on a machine with no compatible GPU and produces 384-dimension vectors.

**SI-78.** *Explicitly not Phi Silica or the Windows AI APIs.* Per the report's feasibility ruling: even after the 2026 expansion beyond Copilot+ hardware they require an RTX 30-series or RX 9060-class GPU with 6+ GB VRAM, Developer Mode enabled, and vendor-supplied drivers (Windows Update drivers explicitly insufficient), and the user can delete the model from Settings. Flux must run on a normal PC. No Windows AI API may appear in the dependency graph.
*Acceptance:* a dependency-graph test asserts no Windows AI or Phi Silica symbol is referenced.

**SI-79.** *Budgets.* Model on disk ≤ 60 MB. It is **not** bundled in the 1.0 installer: section 01's PA-30 caps the MSI at 12 MB, so a bundled model would breach the budget that owns it. Whether a later release bundles it or downloads it on enable is open question 3 below, and semantic search is a 1.1+ feature either way (RL-7). Resident memory when loaded ≤ 200 MB, and the model is **lazily loaded on first semantic query and unloaded after 10 minutes idle** — a resident tray app may not hold 200 MB for a feature used occasionally. Embedding throughput target ≥ 300 short texts/second on a 2020-era 4-core CPU.
*Acceptance (later phase):* resident memory returns to its pre-query baseline within 11 minutes of the last semantic query.

**SI-80.** *What is embedded.* Deliberately not everything:
| Embedded | Not embedded | Why |
| --- | --- | --- |
| The first 2 KB of extracted text from documents under user-designated semantic roots (default: Documents, Desktop, and any folder added in Settings) | Every file in the index | A million filenames is a million embeddings for a signal that lexical matching already covers better |
| Clipboard text entries over 40 characters | Short clips, image clips | Short text has no semantic content worth a vector |
| Snippet names and bodies | — | Cheap, small, and exactly the thing users forget the name of |
| — | File names alone | A filename is 2–4 tokens; the embedding is noise |

*Acceptance (later phase):* the vector count after indexing the synthetic corpus equals the count of eligible items, and no filename-only vector exists.

**SI-81.** *Storage.* `%APPDATA%\com.flux.launcher\semantic.sqlite`: one table of `(key, dim384 BLOB, source, updated_ms)`, brute-force cosine scan at query time. At the expected ceiling of 200k vectors that is 300 MB of f32 — so vectors are stored int8-quantised (75 MB) and scanned quantised, with no ANN index. HNSW/`usearch` is rejected for the first release: it is a dependency and an index-maintenance story for a corpus that a linear scan handles in under 40 ms.
*Acceptance (later phase):* a 200k-vector scan completes within 40 ms p99 on the reference machine.

**SI-82.** *Labelling and ranking.* Semantic rows never compete on the lexical scale (SI-66). They are appended as their own group below the lexical results, under a `Related` divider, capped at `MAX_SEMANTIC = 3`, and each row carries a distinct badge and a plain-language reason in the subtitle: `Related · matched "quarterly revenue projections"` naming the passage that matched. A user must never be unable to explain why a row is in their result list.
*Acceptance (later phase):* a fixture asserts no semantic row ever appears above a lexical row; that the `Related` divider is present whenever a semantic row is; and that every semantic row's subtitle names the matched passage.

**SI-83.** *Phase gate.* Semantic search ships disabled by default, behind a Settings toggle that states the disk and memory cost before enabling. It is not part of the first release's acceptance criteria and not part of the published performance claims (section 05, QA-40) until it is on by default.
*Acceptance:* a fresh install performs no embedding work and loads no model until the toggle is enabled.

---

## 8. Query performance contract

Section 01 owns the global budgets — keystroke-to-paint p99, cold-invoke time, idle resident memory. This section allocates them per source.

**SI-84.** *Per-source budgets.* Measured from the keystroke that starts the epoch.
*Acceptance:* CI asserts every budget and deadline in this table against the synthetic corpus.

| Source | Kind of call | Budget (p99) | Deadline | On overrun |
| --- | --- | --- | --- | --- |
| Apps, tools, `/commands` | in-process, pure | 4 ms | — | fails the build |
| Windows | in-process, pure (snapshot pre-warmed, SI-6) | 4 ms | — | fails the build |
| Settings catalogue | in-process, pure | 4 ms | — | fails the build |
| Snippets | in-process, pure | 2 ms | — | fails the build |
| Actions | in-process, pure (enumerated on show, SI-19) | 2 ms | — | fails the build |
| Clipboard | in-process, pure | 6 ms | — | fails the build |
| File index | helper IPC | 25 ms | 120 ms | appended late, then dropped |
| Everything IPC (opt-in) | `WM_COPYDATA` | 20 ms | 60 ms | silently dropped |
| Windows Search (name fallback) | OLE DB | 120 ms | 300 ms | appended late, then dropped |
| Windows Search (content) | OLE DB | 200 ms | 300 ms | appended late, then dropped |
| Semantic | in-process inference | 250 ms | 400 ms | appended late, then dropped |

**SI-85.** *The synchronous budget is a hard sum.* Every source marked "in-process, pure" must together complete within `SYNC_BUDGET_MS = 16` — one frame — because they run on the keystroke path before the first paint. A source that cannot meet it becomes async and appends; there is no third option.
*Acceptance:* a benchmark runs the synchronous sources against the largest realistic corpus (5k apps, 700 settings, 200 windows, 2000 clips, 500 snippets) and asserts the total p99 is under 16 ms.

*Implementation note, 2026-09-04, T15 — what a per-source sample is.* The pool
dispatches every source into one epoch at once and they all run on the
webview's single thread, so wall clock per source is the *epoch's* wall clock
reported once per source: measured that way, a tool source with one row is
recorded at the same 5 ms as the 5,000-app source it was queued behind, and this
table says nothing about any source. The sample the ring holds is therefore the
time the source itself occupied the thread — the synchronous prologue of its
`load`, plus its rows, their scoring and its `refine` — for the sources marked
"in-process, pure", and the round trip for the ones that make one. SI-85's
number is the sum of the synchronous ones for one epoch, which is what a frame
budget is a claim about.

Readings, on the SI-85 corpus. The first, on a contended developer machine, put the synchronous total inside 16 ms with the app, settings and snippet sources each over their own row; a second machine put the total at 43.51 ms and five sources over. Both were readings of a pool that built a full row for every corpus item before asking whether it matched. With the scoring pass separated from the materialising one (T15), the same harness reports every source inside its row and the synchronous total at 3.03 ms quiet and 12.36 ms loaded. All four readings are tabulated in `docs/KNOWN-ISSUES.md`; the fixed CI runner is still the arbiter.

*Owner ruling, 2026-09-04, T15 review — the budgets stand, and what a sample
is.* Three questions were put to the owner by T15's harness. All three are
answered here rather than in the implementation note above, because two of them
change what this table means.

**1. The breaches do not re-rule the budgets.** T15 recorded app 6.82 ms,
settings 4.59 ms and snippets 3.80 ms against 4 / 4 / 2, with SI-85's total
inside 16 ms. Re-measured at review on a second developer machine and a later
tree, the same harness reported app **19.54** ms (p50 8.29), settings **10.50**,
snippets **6.68**, windows **5.61**, clips **17.36**, and SI-85's synchronous
total **43.51 ms against 16** — SI-85 itself breached, which the first reading
did not show. Two readings that disagree by three times are not two budgets
being wrong; they are one number that has never been taken on a fixed runner,
and RL-1's discipline — no number without a measurement that stands still — is
the same discipline that forbids relaxing a ceiling to fit one. The budgets are
therefore unchanged, and the sources get faster.

What the readings say about *why* is the useful part, and it is not corpus
size. The pool builds a complete row for every corpus item — `toResult` per
item, with its closures, its `dirname` and its formatted tooltip — and only
then asks whether the item matched, and then scores the surviving lead field a
second time. At 5,000 apps that is 5,000 row objects and 15,000 closures per
keystroke to keep at most `POOL_CANDIDATES` of them. That is an implementation
that would breach these budgets on any machine, and a budget raised to
accommodate it would be a budget describing the defect.

**2. The per-source budgets are ceilings, not a partition of SI-85.** The
"in-process, pure" rows sum to 22 ms and SI-85's frame is 16, which is
deliberate: not every source is asked on every epoch, and this table exists to
catch one source going rogue, not to divide a frame. A source inside its own row
while SI-85's total is over is still a failure, and the reverse is also true.

**3. A per-source sample is thread occupancy, not wall clock from the
keystroke.** The sentence above this table — "measured from the keystroke that
starts the epoch" — is amended, because taken literally it makes every source in
a single-threaded pool report the epoch's duration and this table say nothing.
The rule is: for the rows marked "in-process, pure", the sample is the time the
source itself occupied the thread, and SI-85's number is the sum of those for
one epoch. For the rows that leave the process, the Budget and Deadline columns
stay wall clock from dispatch, because a deadline is a claim about waiting.
PA-27 remains the wall-clock measurement of the keystroke, and it is the one
that would catch a synchronous source that blocked by waiting rather than by
working.

**SI-86.** *Cancellation.* SI-76, restated as a performance requirement: no source may hold CPU or an IPC slot for a superseded epoch. Every async source is cancellable and cancellation is observable in tests.
*Acceptance:* covered by the test in SI-76.

**SI-87.** *Warm before the first query.* Every source implements `warm()` and it is invoked when a showing is announced, before that showing's first query, not on the keystroke path and not at tray start. The overlay may not display an "Indexing…" state (`indexingRow()` in `buildResults.ts`) for any source whose `warm()` has resolved. *Amended 2026-09-05, T13 review.* This requirement said "at tray start", written before SI-19 settled where the action source's COM round-trips belong. A warm at tray start would take those round-trips minutes or hours before the showing that needs them and hold a stale device list ever after, which is what `ACTION_CACHE_MS` exists to prevent; a warm on show takes them while the overlay is drawing, the same gap SI-19 already claims for enumeration. The readiness targets below are measured from the announcement of a showing for every source whose `warm()` the show path calls; sources kept warm by an event rather than by `warm()` (the windows snapshot, via `flux:windows-changed`, SI-6) keep their from-process-start figures. Readiness targets:

| Source | Ready within |
| --- | --- |
| Settings catalogue | 50 ms |
| Snippets, tools, commands | 50 ms |
| Apps (Start Menu + packaged) | 2.5 s |
| Windows snapshot | 300 ms |
| Clipboard projection | 500 ms |
| File index (mapped + journal replayed) | 800 ms for 1M files |
| Windows Search connection (opened, not queried) | 1 s |
| Semantic model | lazy, never at warm |

This is the report's *"warm the index before the first hotkey, so the first keystroke is never dropped"* — the exact Start-menu failure users describe.
*Acceptance:* an integration test announces a showing, waits for `warmSources` to resolve, invokes the hotkey and types one character, and asserts no `hint` row is rendered and the first keystroke is present in the query.

**SI-88.** *Instrumentation.* Every source records per-query latency into a ring buffer of the last 500 queries, exposed to Settings → Advanced (ST-17) and to the published performance numbers section 05 gates on (QA-40). The numbers shown are measured, never estimated.
*Acceptance:* Settings renders measured p50/p99 per source, and a test asserts the values are read from the ring buffer rather than from constants.

---

## 9. Testing

**SI-89.** *Ranking fixtures.* `src/lib/ranking.fixture.test.ts` is extended, not replaced, keeping its existing four pinned expectations (`code`, `chr`, `cla`, `vs`) as regression anchors. New fixtures are added under `src/lib/__fixtures__/`:
*Acceptance:* every fixture listed exists in the repository and is loaded by at least one test.

| Fixture | Contents |
| --- | --- |
| `apps.json` | existing 230-app corpus, unchanged |
| `usage.json` | existing, unchanged |
| `windows.json` | ~40 windows: several Chrome, two Explorer, one minimized, one elevated, one off-screen, one with no resolvable exe |
| `settings.json` | the shipped catalogue, loaded directly |
| `files.json` | ~5,000 synthetic file records with realistic path shapes |
| `clips.json` | ~200 clipboard entries |

**SI-90.** *Golden queries.* A table-driven test asserting the expected top result — and, where it matters, the expected top *kind* — for a pinned list. The list is the specification of the ranking, and adding a kind means adding rows to it.
*Acceptance:* the table above is encoded as test data; adding a result kind without adding a row to it fails a coverage assertion.

*Implementation note, 2026-09-05.* The clipboard-mode `a` row is a live assertion rather than an `it.todo`: `ranking.fixture.test.ts` drives it through `buildClipResults` over `clips.json`, with a loader that filters the way `clipboard_store.rs` does, and the zero it asserts comes from SI-15's floor rather than from an empty fixture (raising the query to a needle the corpus holds makes the row fail with eight rows). `ext:pdf invoice` is the single remaining pending row, named explicitly by an assertion so it cannot be swapped for another; it waits on SI-55's query tokens, which are Horizon 2.

| Query | Expected top | Why |
| --- | --- | --- |
| `chrome` | `window` · Google Chrome, `6 windows` | SI-20 switch-don't-launch |
| `gmail` | `window` · Inbox — Gmail | SI-26 title-distinct promotion |
| `notepad` (running) | `window` · Notepad | SI-20 |
| `notepad` (not running) | `app` · Notepad | SI-21 |
| `usb selective suspend` | `setting` · Power Options (advanced) | SI-38 alias at full weight |
| `change account type` | `setting` · User Accounts | SI-36 coverage |
| `bluetooth` | `setting` · Bluetooth & devices | plain title match |
| `headphones` | `action` · Switch audio output to Headphones | SI-18 |
| `code` | `app` · Visual Studio Code | 2026-08-23 anchor, must not regress |
| `chr` | `app` · Google Chrome | 2026-08-23 anchor |
| `ext:pdf invoice` | `file` · an invoice PDF | SI-55, SI-68 quota lifted |
| `report` | ≤ 3 `file` rows | SI-68 quota |
| `a` (general pool) | zero `clip` rows at any query length | CL-16 |
| `a` (clipboard mode) | zero rows, "keep typing" hint | SI-15 |
| `teams` (app named exactly `Teams`) | one row, collapsed | SI-70 |

**SI-91.** *Stability tests.* Driven against a fake clock and fake sources with controllable arrival times:

- A late source arriving at 100 ms with the user idle re-sorts the list (fluid).
- The same source arriving at 300 ms does not re-sort (settled at 250 ms).
- The same source arriving at 100 ms after the user pressed `↓` at 60 ms appends below and does not re-sort.
- A row's target disappearing while frozen dims the row and moves nothing (SI-75).
- Eight keystrokes in 200 ms produce exactly one rendered epoch and cancel seven (SI-76).
*Acceptance:* all five cases run against a fake clock in CI, with no real timers.

**SI-92.** *Index correctness against a synthetic NTFS volume.* CI creates a VHDX, formats NTFS, and materialises a generated tree (deep paths, long paths beyond `MAX_PATH`, unicode and RTL names, hardlinks, junctions, sparse files, an excluded `node_modules` subtree, a file named `TODO:notes.txt`). Tests assert:

- Every non-excluded file in the tree is returned by an exact-name query, and no excluded one is.
- Path reconstruction by parent-FRN walk equals the real path for every record, including beyond 260 characters.
- Create, rename, move-across-directories and delete are each reflected within the SI-50 latency.
- A forced journal wrap triggers a rebuild and the index is correct afterwards.
- A hardlink appears once per name, not once per link.
- A junction is not traversed (no duplicate subtree, no cycle).
- The index survives a hard kill of the helper mid-write: the dirty bit is set, the next start rebuilds, and no query ever returns a torn record.
*Acceptance:* the synthetic-volume job runs on every pull request and every assertion listed is present.

**SI-93.** *Settings catalogue tests.* Every entry's `invoke` matches its type's validation pattern (SI-44); every `id` is unique; no alias is duplicated across entries with different `group`s (which would make one of them unreachable); build gating produces the expected entry counts at each pinned build number (SI-42); and an `#[ignore]`d live test on a real machine launches every `cpl-file` entry's applet and asserts `control.exe` exits zero.

*Implementation note, run on 2026-09-05 on a Windows 11 26200 desktop: PASS, after the row was rewritten to assert something true.* The exit-zero assertion is not satisfiable on this build (see SI-43's note), so `every_cpl_file_entry_exits_zero_on_this_machine` is now `every_cpl_file_entry_launches_on_this_machine`. It asserts the launcher **starts** for all forty entries, which is the part that still carries information, and it prints each entry's outcome instead of gating on it, so the next person to run this on another build can read what that build does rather than rediscover it. The run took 68 s and printed `Exited(1)` forty times. The row also closes every window it opened, so a run leaves the desktop as it found it, checked here by counting shell windows before and after (4 and 4).
*Acceptance:* all five catalogue assertions run in CI; the live applet test is `#[ignore]`d and documented in the contributor guide.

**SI-94.** *Window tests.* `keep_window` gains cases for the elevated-window change of SI-34. `active_windows` gains a test that two windows of one process produce two entries with distinct HWNDs and the same `app_key`. The `#[ignore]`d live desktop test additionally asserts `z` is strictly increasing and `app_key` resolves for at least one window.
*Acceptance:* the new window cases run in CI and the live desktop test remains `#[ignore]`d.

*Implementation note, 2026-09-04 (T18) - the live row asserts `identity_key`, not `app_key`.* SI-94's text says two windows of one process produce two entries with distinct HWNDs and the same `app_key`; the integration row `two_windows_of_one_process_are_two_entries_with_one_identity` in `src-tauri/src/windows_list.rs` asserts `identity_key`. It is the same field under the name section 03 gave it (WS-41): `app_key` was this document's word for the durable per-application identity, and 03 renamed it to `identity_key` so nothing would read it as the per-*window* key that `hwnd` already is. There is no `app_key` on `WindowInfo` to assert. The requirement's meaning is unchanged and no second field was added; only the name is 03's.

**SI-95.** *Performance tests in CI.* The benchmarks behind SI-50, SI-84, SI-85 and SI-87 run on every pull request against the synthetic corpus, and a ceiling breach fails the build. A latency regression is a failing test, not a note in a release — the guarantee in recommendation 05 is only worth making if it is enforced mechanically.
*Acceptance:* a deliberately introduced 2x latency regression in any source fails the pull request.

*Implementation note, 2026-09-04 (T18) - how the regression baseline is taken.* A ceiling alone did not satisfy the acceptance above: every source runs one to two orders of magnitude inside its budget, so a source could double on every pull request for a year and no ceiling would notice. `scripts/perf-gate.mjs` now also compares every measured field and every per-source p99 against the previously promoted numbers and fails with `::error::` on a rise of 2x or more, and `regressions` in `src/lib/perf/report.ts` is where that comparison lives.

The baseline is the committed `perf-report.json`, which is the last run somebody promoted. That is the right file for a developer gating their own bench run with `--local`, where the candidate is `perf-report.local.json`. It is the wrong file inside the `perf` job, because `perf:promote` has already overwritten it with this run's numbers by the time the gate runs; the job therefore copies the tracked report to `perf-baseline.json` before promoting and names it with `--baseline perf-baseline.json`. `perf:promote` runs the same comparison itself, against the tracked report it is about to overwrite, so a doubling stops the promote rather than being written down as the new normal.

A rise is only counted where the baseline value is above a noise floor. The fastest sources read in hundredths of a millisecond, and a busier runner reads 0.03 ms as 0.07 ms: a value that small cannot double meaningfully, and the second reading is the timer's grain rather than twice the work. Byte fields have no floor. A field or a source the baseline does not carry is not a regression, because a measurement taken for the first time has nothing to have risen from.

*Implementation note, 2026-09-04 (T19) - damping the gate, so that it fires on the code and not on the machine.* The gate as T18 left it would have failed its first hosted run for three reasons that are not regressions, and each is answered separately.

**The runner.** Every number here is a property of the machine as much as of the code, and the committed `perf-report.json` is stamped `"runner": "local"` because it was taken on a developer machine. Comparing that against a `windows-latest` candidate is comparing two machines. `regressions` in `src/lib/perf/report.ts` therefore compares only when `baseline.runner === candidate.runner`; on a mismatch it returns one warning naming both runners and no failures, and `scripts/perf-gate.mjs` and `scripts/perf-promote.mjs` print it as a `::warning::`. The ceilings are unaffected, because a budget is a claim about whatever machine measured it. The `perf` job's promote step says the same thing in place: on the first hosted run the mismatch is expected and the promote is what establishes the hosted baseline.

**Aggregates.** `sync_sources_p99` is the p99 of seven sources' costs added together, so its run-to-run spread is the sum of theirs: a single machine produced a **2.38x** spread on it while no source moved by anything close. Fields marked `aggregate` are held to `REGRESSION_FACTOR_AGGREGATE`, **3x**; per-source rows are single measurements and keep **2x**. 3x is still inside SI-95's acceptance, because a source that doubles inside a frame doubles the frame. `installed_footprint_bytes` is a sum as well and is deliberately not marked: file sizes are not sampled.

**Medians.** Both vitest benches and the Rust bench now measure three times over and report the **median** of the three rounds' percentiles rather than one round's. Each round's percentile is taken first and the median is of those; pooling the rounds' samples would hide a bad round inside a bigger population instead of discarding it. Because the reported numbers are steadier, the noise floor comes down from 0.5 ms to `REGRESSION_FLOOR_MS`, **0.25 ms** — a floor higher than it needs to be is a band of real doublings nothing reports. `docs/perf-report.md` states the median rule beside the per-source table.

---

## 10. Files this section changes

| Path | Change |
| --- | --- |
| `src/lib/buildResults.ts` | `Result.kind` widened (SI-1); `KIND_ORDER` replaced by SI-67; `kindPrior` added (SI-66); quota added (SI-68); sources taken as `ResultSource[]` (SI-4); freeze/append state machine (SI-73–75) |
| `src/lib/fuzzy.ts` | unchanged in scoring; used with per-field weights by callers (SI-23) |
| `src/lib/frecency.ts` | window inheritance rule (SI-10); `boost` otherwise unchanged |
| `src/lib/query.ts` | **new** — `parseQuery`, filter tokens (SI-55–57) |
| `src/lib/sources/*.ts` | **new** — one module per `ResultSource` |
| `src/lib/ranking.fixture.test.ts` | extended, existing assertions preserved (SI-89–91) |
| `src/lib/limits.ts` | unchanged — `MAX_PINS`, `MAX_WORKSPACE_APPS` are unrelated caps |
| `src/components/SearchBar.tsx` | epoch/commitment state (SI-74); modifier actions (SI-9, SI-28); expansion (SI-25); stale rows (SI-75) |
| `src-tauri/src/usage.rs` | `KNOWN_PREFIXES` extended (SI-3) |
| `src-tauri/src/windows_list.rs` | `z`, `aumid`, `app_key` fields (SI-5); elevated windows kept (SI-34); `SetWinEventHook` refresh (SI-6). The wider rewrite of this file — `WindowInfo`, the filter rules and the switch chain — is section 03's (WS-1, WS-5, WS-14–WS-20); these fields are the search-facing part of it |
| `src-tauri/src/settings_index.rs` | **new** — catalogue load, gating, `open_setting` (SI-37–44) |
| `src-tauri/src/files.rs` | **new** — helper IPC client, Windows Search fallback, Everything probe (SI-53, SI-58, SI-59) |
| `src-tauri/src/content.rs` | **new** — `ISearchQueryHelper` + OLE DB (SI-60–63) |
| `data/settings/*.toml`, `scripts/build-settings-index.ts`, `resources/settings-index.json` | **new** (SI-39) |
| helper crate (section 01) | MFT snapshot, USN tail, index format (SI-48–52) |

---

## 11. Open questions

Only decisions that belong to the product owner. Everything else in this document is decided.

1. ~~**Does the file index ship enabled by default, or opt-in behind the elevation prompt?**~~ **Decided by section 05, OB-3/OB-4:** the helper is not requested during onboarding; it is requested the first time the user turns on Flux's own file index, declining is a first-class outcome, and Windows Search answers file queries until then. What remains open is whether the *MSI* registers the service unconditionally at install time — that is section 01's open question 4, and it is a distribution decision, not a search one.
2. ~~**Clipboard entries in the default pool, or behind an explicit surface?**~~ **Closed. Section 04 owns the clipboard and has decided (CL-16): behind an explicit surface.** Clipboard entries never enter the general pool; the general pool carries at most one "search clipboard history" row, shown only when nothing else matched, and the `//` prefix or the clipboard shortcut enters clipboard mode where this section's ranking applies. Section 05's wireframe (f) and keyboard tables render the same decision. The privacy concern that motivated this question is answered by the same decision plus section 04's CL-5 exclusion handling, which is a release blocker (PR-5).
3. **Which model for semantic search, and does it ship in the installer or download on enable?** Bundling adds ~60 MB to a binary whose smallness is a selling point; downloading is a network call in a product positioned on making none. *No recommendation; this is a marketing-surface decision as much as an engineering one.*
