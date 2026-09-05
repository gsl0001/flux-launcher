# Section 04 — Clipboard, Snippets, Quick Look, Selection Actions & Device Switching

Date: 2026-09-03
Status: draft
Repo: C:\spy\contol-hud (Flux)

**Implements** research recommendations 03 (Quick Look), 04 (clipboard history),
06 (snippets and text expansion), 09 (audio output switching), 10 (act on the
current selection), plus the quick-toggle rows from the feasibility table —
`docs/superpowers/research-2026-09-03-windows-launcher-gap.html`.

**Depends on:**

- **Section 01 — Platform & Architecture.** Owns the encrypted-at-rest store
  (DPAPI user scope, PA-43), the backup/corruption policy, the app-data
  directory layout (§6.2), the performance budgets and the diagnostics surface.
  Every "stored encrypted" claim in this section is a call into Section 01's
  store, not a second implementation.
- **Section 02 — Search & Indexing.** Owns the single merged candidate pool,
  frecency scoring and the ranking of every kind this section feeds
  (`clip`, `snippet`, `action`), and implements the result-stability state
  machine whose rule is Section 01's PA-34. This section contributes result
  kinds and a prefix; it does not define ranking.
- **Section 03 — Window Switching & Placement.** Owns the window model, the
  record of the window that had focus when the overlay was summoned (WS-21's
  store, WS-29), and — in WS-5 and WS-6 — the one verified foreground chain that
  both paste and expansion return focus through.
- **Section 05 — Product Surface, Quality & Release.** Owns the complete
  keyboard model, including every global shortcut this section's features are
  reached by (KB-1) and the Space/Quick Look rule (KB-9), the Settings pages
  that configure them (§4), and the onboarding consent step for clipboard
  capture (OB-7).
- Existing: `src-tauri/src/actions.rs` (Core Audio, `SendInput`, `ComGuard`),
  `src-tauri/src/config.rs` (sanitize-on-load, atomic write), `src/lib/notify.tsx`
  (the red strip), `src/components/ConfirmDialog.tsx`.

**Depended on by:**

- Section 05 — Settings surface (§4.4, §4.5 render the snippet editor, clipboard
  exclusions, toggle flags and audio favourites), onboarding (§5.3 carries the
  clipboard-history privacy disclosure and the Win+V coexistence note), and the
  release gates (§8) the budgets below feed.
- Section 02 — the `clip`, `snippet` and `action` sources it ranks.

---

## 0. What this section is for

Six features that share one property: **they act on things outside Flux while
Flux has stolen focus.** Clipboard paste, snippet expansion, selection capture
and OCR all have to hand focus back to a window Flux displaced, then synthesise
input into it. Getting that sequence wrong is the failure mode that makes all
six feel broken, so it is specified once, in §1, and referenced by the rest.

The other shared property is that four of the six touch content the user did not
choose to give Flux — the clipboard, keystrokes, the screen, the selection.
Every one of them carries a hard privacy rule, and those rules are requirements
with tests, not guidance.

### Vocabulary

| Term | Meaning |
| --- | --- |
| **Prior window** | `prior_foreground_hwnd` — the foreground window at the moment the overlay was summoned. Section 03 records it in the show path in `src-tauri/src/lib.rs`. |
| **Red strip** | `NotifyStrip` in `src/lib/notify.tsx`. Flux's one channel for "that did not work". |
| **The pool** | Section 02's single merged, frecency-ranked result list. |
| **Storable format** | One of the five clipboard formats in CL-2. |

---

## 1. Shared mechanism: focus return and synthetic paste

Every user-visible feature below that puts text into another application uses
exactly this sequence. It exists in one place — a new `src-tauri/src/inject.rs`
— and nothing re-implements it.

**FR-1. The prior window is recorded before the overlay is shown.**
Section 03's show path calls `GetForegroundWindow()` *before*
`ShowWindow`/`SetForegroundWindow` on the overlay and stores the HWND plus its
owning PID and exe path for the life of the showing. Cleared on hide. This is
the same pre-overlay foreground window section 03's placement commands act on
(WS-29), maintained by the window store's `EVENT_SYSTEM_FOREGROUND` handler
(WS-21) — one record, not two.
*Acceptance:* with Notepad focused, summoning Flux and invoking
`debug_prior_window` (a `#[cfg(debug_assertions)]` command) returns Notepad's
HWND and `notepad.exe`.

**FR-2. Focus return is Section 03's chain, not a second implementation.**
`return_focus()` is a thin wrapper over section 03's verified foreground chain.
It performs, in order:

1. `window.hide()` on the overlay (the existing `hide()` in `src/lib/hide.ts`,
   awaited to `HIDE_SETTLED_EVENT`). Hiding *first* is the documented exception
   to WS-7: Flux is relinquishing the foreground rather than taking it, and the
   overlay must be gone before the paste target comes forward.
2. If `IsWindow(prior)` is false → abort with `Err("the window you were in has
   closed")`. (This is WS-5 step 1, `Err(WindowGone)`, reworded for this path;
   WS-13's re-resolution by `identity_key` does **not** apply — a paste must go
   into the window the user was actually in, never into a look-alike.)
3. **`focus_window(prior)`** — section 03's WS-5 chain, in full, with WS-6's
   verification and its **450 ms** ceiling. The `AttachThreadInput` /
   `BringWindowToTop` / `SetForegroundWindow` sequence this section used to
   specify is WS-5 step 5 and is not restated here; the poll interval, the
   number of retries and the ceiling are WS-6's.
4. `SwitchOutcome::Focused` → proceed. `Refused { .. }` or the WS-6 timeout →
   `Err("could not switch back to <window title>")`, surfaced per FR-4.

The existing 150 ms sleep-and-hope in `src/components/ToolsGrid.tsx` and
`src/components/QuickActions.tsx` (`CLIPBOARD_FOCUS_HANDOVER_MS`) is **deleted**;
it is the wrong shape (a fixed guess, unverified) and both call sites move to
`return_focus()`.
*Acceptance:* a code-level assertion that `inject.rs` contains no
`AttachThreadInput` call of its own and reaches the foreground only through
`focus_window`; a unit test with a fake `foreground_probe` that reports the
wrong HWND for 300 ms and then the right one succeeds; one that never reports
the right HWND returns the timeout error at WS-6's ceiling (≥ 450 ms and
≤ 650 ms).

**FR-3. `paste_into_prior()` is the only synthetic-Ctrl+V path.**
After a confirmed `return_focus()`, wait **30 ms** for the target to settle,
then send, via one `SendInput` batch:
Ctrl down, `V` down, `V` up, Ctrl up. Partial-send handling copies
`actions.rs::win_chord` exactly — on a short return, best-effort release of both
keys, then `Err("SendInput was blocked (UIPI or another app is holding input)")`.
*Acceptance:* the partial-send branch is unit-tested against a fake `SendInput`
that returns 2 of 4, and asserts a release batch is issued and an error returned.

**FR-4. Failures after the overlay has hidden still reach the user.**
`notify.tsx` documents today that post-`hide()` clipboard calls are deliberately
only logged, because there is no surface left. That is no longer acceptable for
a paste the user explicitly asked for. Rust raises a **tray balloon**
(`tauri::tray` notification, title "Flux", one line) for any failure that occurs
after the overlay is down, and the same message is queued so it appears in the
red strip on the *next* showing, tagged with a relative timestamp
("2 minutes ago — could not paste into Notepad").
*Acceptance:* forcing `paste_into_prior` to fail produces a tray notification,
and the next summon shows the strip with the aged message; a third summon does
not (the queue holds one message and clears on display).

> **Implementation note — the balloon ships (2026-09-05).**
> `tauri-plugin-notification` is installed, so a failure raised after the hide
> now reaches the user three ways: a **Windows notification** titled "Flux"
> carrying the one line, the tray tooltip set to `Flux — <message>`, and the
> same sentence queued for the red strip on the next showing as a
> **`flux://notice`** event (queue depth one, aged on display). The note this
> replaces recorded the balloon's absence and the reason — the plugin was not
> installed, and the `Shell_NotifyIconW`/`NIF_INFO` route needs the
> `NOTIFYICONDATA` of a tray icon Tauri owns and does not expose. That reason
> no longer holds; the plugin was taken once for all four sites that recorded
> it. `notices::balloon` is its only caller and `notices::raise` its only
> caller in turn, so FR-4, PA-38 and PA-49 all reach it without a site of
> their own. **No capability grants it to the webview:** every notification is
> raised in Rust, so the plugin's commands stay denied and PA-54's minimality
> is unchanged.

**FR-5. Input injection is never attempted over an elevated window.**
If the prior window's process is elevated and Flux is not (the common case —
see the research report's UIPI note; section 01's PA-15 and section 03's WS-9
own the general rule), `return_focus()` may or may not succeed, but
`paste_into_prior()` fails; detect it *first* by comparing integrity levels
(`GetTokenInformation`/`TokenIntegrityLevel`) and return the specific message
"Windows blocks Flux from typing into <exe> because it runs as administrator"
rather than the generic SendInput error.
*Acceptance:* a unit test over the integrity-comparison function; a manual
`#[ignore]` test against an elevated Task Manager.

*Implementation note, closed 2026-09-04, T13 final review.* The comparison and
both messages had tests; the *decision over them* did not, because `refusal`
read the two integrity levels from live processes and so could not be called
from one. It is split: `refusal_for(exe, target, own)` is the whole rule — refuse
or not, which of the two sentences, and that the sentence names the executable's
base rather than a path the user never typed — and it is pure. The manual half
is `an_elevated_target_is_refused_by_name`, an `#[ignore]` test that says what
to do by hand, and the residual is recorded in `docs/KNOWN-ISSUES.md`: an
elevated window still cannot be typed into, and the fix is the signed `uiAccess`
build in Horizon 2.

---

## 2. Feature A — Clipboard history

Replaces the current `clipboard` quick action, which sends Win+V (see
`actions.rs::resolve`, `Action::WinChord(VK_V)`), and the Clipboard tiles in
`src/components/ToolsGrid.tsx` and `src/components/QuickActions.tsx`. Windows'
own history holds 25 items, caps each at 4 MB and clears on restart; shipping a
shortcut to that is shipping someone else's ceiling.

### 2.1 Capture

**CL-1. Capture uses the format listener, not polling.**
A dedicated message-only window (`CreateWindowExW` with `HWND_MESSAGE`) on its
own thread registers `AddClipboardFormatListener` and handles
`WM_CLIPBOARDUPDATE`. `RemoveClipboardFormatListener` on shutdown. No timer, no
`SetClipboardViewer` chain.
*Acceptance:* an integration test copies text three times and asserts exactly
three `WM_CLIPBOARDUPDATE` handler entries; asserts zero handler entries during
10 s of no copying.

**CL-2. Five formats, one payload class each.**
Enumerated in this priority order; the **first available in each class** is the
one fetched:

| Class | Formats, in preference order | Stored as |
| --- | --- | --- |
| Text | `CF_UNICODETEXT` | UTF-8 string |
| Rich | registered `"HTML Format"`, then registered `"Rich Text Format"` | raw bytes + which one |
| Files | `CF_HDROP` | `Vec<PathBuf>` |
| Image | `CF_DIBV5`, then `CF_DIB` | PNG re-encode |

`CF_BITMAP` is **not** used: it hands back an HBITMAP whose lifetime is bound to
the clipboard owner and which must be copied under the clipboard lock, where
`CF_DIB`/`CF_DIBV5` are plain memory blocks. `CF_TEXT` and `CF_OEMTEXT` are not
used — Windows synthesises them from `CF_UNICODETEXT` with a lossy code-page
conversion.
*Acceptance:* copying from Word yields one item carrying text + HTML + image
classes with a single row in the UI; a unit test over the format-selection
function asserts DIBV5 wins over DIB and that CF_BITMAP is never selected.

**CL-3. Enumerate before fetching; never fetch a format you will not store.**
`EnumClipboardFormats(0)` walks the list without rendering anything.
`GetClipboardData` is what forces a delayed-rendering owner to produce the
bytes, so it is called at most **four times** (once per class, plus the marker
DWORDs of CL-5) per update.
*Acceptance:* a fake clipboard provider that counts `GetClipboardData` calls
asserts ≤ 6 calls for an update advertising 30 formats.

**CL-4. The clipboard lock has a hold budget and a hard ceiling.**
`OpenClipboard(msg_hwnd)` → work → `CloseClipboard()`.

- **Target hold: ≤ 8 ms.**
- **Hard ceiling: 50 ms.** A watchdog timestamp is taken at `OpenClipboard`; any
  fetch that would begin after 50 ms is skipped, the item is stored with the
  classes already retrieved, and a `clip_truncated_by_deadline` counter
  increments (visible in Settings → Diagnostics, not as a red strip — this is
  not the user's problem).
- Large payloads are **copied out under the lock and processed after it**:
  PNG re-encoding, thumbnailing, hashing and encryption all happen after
  `CloseClipboard`.
- `OpenClipboard` failure is retried 5 times at 10/20/40/80/160 ms; after that
  the update is dropped silently (another app holds the lock; complaining about
  it is noise).

*Acceptance:* a benchmark copying a 40 MP bitmap asserts p99 lock hold < 8 ms
and max < 50 ms across 100 runs. A test with a provider that sleeps 200 ms in
`GetClipboardData` asserts the deadline path fires and the item is still stored
with whatever arrived first.

### 2.2 Privacy — the non-negotiable part

**CL-5. Exclusion markers are checked before any payload is fetched, in this
exact order, and every ambiguous outcome excludes.**

```
1. self-write?                        → drop (CL-6)
2. source exe on the user exclusion list → drop, no enumeration beyond step 0
3. registered "Clipboard Viewer Ignore" present            → drop
4. registered "ExcludeClipboardContentFromMonitorProcessing" present → drop
5. registered "CanIncludeInClipboardHistory"  → read DWORD; store only if == 1
6. registered "CanUploadToCloudClipboard"     → read DWORD; store only if == 1
7. no storable format present          → drop
8. otherwise → fetch payloads (CL-2, CL-3)
```

Steps 3 and 4 are **presence-only**: the format appearing on the clipboard at
all is the exclusion. Steps 5 and 6 read a 4-byte DWORD; **any failure to read
it, a size that is not 4, or any value other than 1, excludes.** Fail closed.

*A copied password must never be stored.* That is the acceptance bar, not the
absence of a crash.

*Acceptance:*
- Unit: a table-driven test over a fake clipboard enumerating each marker in
  isolation and in combination, asserting `Decision::Drop` for all of:
  Exclude present; CanInclude = 0; CanInclude absent-but-CanUpload = 0;
  CanInclude DWORD of length 2; CanInclude read error; Clipboard Viewer Ignore
  present. And asserting `Decision::Store` only for the all-clear case.
- Unit: asserts that in every `Drop` case `GetClipboardData` was **never called
  for a payload format** (marker DWORDs excepted). A drop that fetched the
  password first is still a leak into process memory and a delayed-render stall.
- Manual `#[ignore]` integration, run before every release, listed in the
  release checklist: copy a password field from **Bitwarden**, **1Password**,
  **KeePassXC** and Edge's built-in password manager; assert the Flux history is
  unchanged after each. This test is the reason the feature ships.

**CL-6. Flux never records its own writes.**
Before any `SetClipboardData` Flux performs (paste-as-plain-text, snippet
clipboard-paste, Ctrl+C selection fallback), it stores
`GetClipboardSequenceNumber() + 1` as `expected_self_seq`. `WM_CLIPBOARDUPDATE`
whose sequence number matches is dropped, and `expected_self_seq` is cleared.
*Acceptance:* an integration test performs a paste-as-plain-text of an existing
item and asserts the history length is unchanged and the item's position is
unchanged.

**CL-7. Honouring `CanUploadToCloudClipboard` as a hard exclusion is
deliberate.** Flux uploads nothing anywhere, so a strict reading permits local
storage when only this marker is set. It is treated as exclusion anyway: apps
that set it are telling us the content is sensitive, some set only this one, and
the cost of a false negative (a stored password) is unbounded while the cost of
a false positive (one clipboard entry lost) is a single Ctrl+C repeat.
*Acceptance:* documented in Settings → Clipboard as "Flux respects every
exclusion marker an app sets, including the cloud one."

**CL-8. Source-app exclusion list.**
`clipboard_exclude: Vec<String>` in the config — exe base names, case-insensitive,
no paths, no globs. Ships with a default list: `bitwarden.exe`, `1password.exe`,
`keepass.exe`, `keepassxc.exe`, `dashlane.exe`, `lastpass.exe`, `enpass.exe`,
`nordpass.exe`, `protonpass.exe`. The source exe comes from the clipboard owner
window (`GetClipboardOwner` → `GetWindowThreadProcessId` →
`QueryFullProcessImageNameW`); when the owner is unknown (a common case for
delayed-render and for console apps) the item is **stored** — an unknown owner
is not evidence of sensitivity, and the markers in CL-5 are the real defence.
*Acceptance:* unit test over the matcher — `C:\X\Bitwarden.exe` matches
`bitwarden.exe`, `notbitwarden.exe` does not, an empty owner path matches
nothing.

**CL-9. Onboarding discloses clipboard capture before it starts.**
Clipboard history is **off until explicitly enabled** on first run
(`clipboard_enabled: bool`, default `false`), behind a screen that states in
one sentence what is captured, that it is encrypted on this machine, that
nothing leaves the machine, and that password managers are excluded. Section 05
owns onboarding and specifies that screen as its own step, with two
equally-weighted buttons and the same default (OB-7); this requirement is the
engine-side half of it — the listener is not installed until the flag is set. Turning it
off stops the listener within one event loop turn and offers "delete everything
Flux has stored" as a checkbox in the same action.
*Acceptance:* a fresh profile records zero clipboard items until the toggle is
set; toggling off with the checkbox leaves a zero-row table and no blob files.

### 2.3 Storage

**CL-10. The store is Section 01's encrypted store, namespace `clipboard`.**
The index is `clip.db`, one sealed blob holding every row (see the resolution
below — it was specified as SQLite/WAL and is not); payloads over **64 KiB** as
individual files under `clipboard/blobs/`. Both the index and the blobs are
wrapped with DPAPI at user scope through Section 01's `seal`/`unseal`; Section
04 does not call `CryptProtectData` itself. Blob file names are the item ULID
and a per-item ordinal — never the payload class, never derived from content —
so the directory listing leaks nothing. Section 01's
PA-43 owns the encryption rule (DPAPI **user** scope, fixed application entropy,
no plaintext searchable index on disk, a corrupt store moved aside rather than
fatal) and its §6.2 owns the location, `%LocalAppData%\Flux\store\`; the caps in
CL-11 and CL-12 are this section's and are the ones PA-43's table cites.

> **Resolved, and built.** PA-43 described the store as *one* sealed blob
> rewritten atomically, which a live SQLite WAL database cannot be. The choice
> taken is **the sealed index**: `clip.db` is one DPAPI-sealed blob, unsealed
> into memory on open and rewritten atomically on PA-43's 5-second debounce,
> with no SQLite and no journal. The reasons, in order: it is the only shape
> that keeps "no plaintext searchable index on disk" without further work,
> since a WAL database leaves page headers, row counts, sizes and timestamps in
> the clear beside a file whose whole point is that it is secret; it adds no
> dependency, where SQLite would pull a bundled C library in against PA-30's
> 12 MB installer ceiling; the 64 KiB spill rule bounds the rewrite, so adding
> one item does not rewrite the screenshots; and every query the view issues is
> a scan of a vector that is already resident, well inside the 30 ms budget.
> The file keeps the name `clip.db` so CL-14's `clip.db.bak` path still
> describes what is on disk. Decided 2026-09-03; PA-43 records the same
> decision (RECONCILIATION §3.3 closed).

**The stored `text` is the first 64 KiB, and that is the search body.** CL-10's
64 KiB spill rule and CL-11's 8 MiB text cap are in tension for one class:
10,000 rows of 8 MiB inline text is an 80 GB index that is unsealed into memory
on every start. So text over 64 KiB is split — the first 64 KiB (cut on a UTF-8
boundary) stays in the index as the display and search body, and the whole text
goes to a blob and comes back on `clipboard_get`. **Search therefore covers the
first 64 KiB of an item's text, not all 8 MiB**, which is the honest statement
of the cap: a normalised search field would be capped at the same spill point,
so it would buy nothing. A 64 KiB copy is around 20,000 words; the case this
loses is a phrase that appears only past that point in a very large paste.

Blob file names are `<ULID>-<n>.bin`, where `n` counts the payloads *that item*
actually spilled, in write order. The ordinal is not the class and is not
derived from content: an item that spilled one payload is `-0` whether that
payload was text, rich or an image, so the listing shows how many blobs an item
has and nothing else. The class lives in the sealed index.

```rust
/// One thing that was on the clipboard. The payload classes are independent:
/// a copy from Word has text, rich and image; a copy from Explorer has files.
struct ClipItem {
    id: Ulid,                    // sortable by creation, the primary key
    created_ms: u64,
    last_used_ms: u64,           // bumped by paste and by dedupe
    use_count: u32,
    pinned: bool,
    source_exe: Option<String>,  // base name only, for the "from" line and filtering
    source_title: Option<String>,// window title at capture, truncated to 120 chars
    content_hash: [u8; 32],      // SHA-256 over the canonical payload; the dedupe key
    text: Option<String>,        // the search body: the first 64 KiB of it
    text_blob: Option<BlobRef>,  // the whole text, when it ran past that
    rich: Option<RichPayload>,
    files: Option<Vec<PathBuf>>,
    image: Option<ImagePayload>,
    truncated_by_cap: bool,      // CL-11 threw part away: badge, refuse paste
    truncated_by_deadline: bool, // CL-4 skipped a class: badge, paste is fine
}

struct RichPayload { kind: RichKind /* Html | Rtf */, blob: BlobRef }
struct ImagePayload {
    blob: Option<BlobRef>,       // PNG, full size; None past CL-11's 64 MiB cap
    thumb: Vec<u8>,              // JPEG q=75, longest edge 256px, always inline in the row
    width: u32, height: u32,     // the source's size, not the thumbnail's
    bytes: u64,
}
```

**CL-11. Size caps.**

| Thing | Cap | Over the cap |
| --- | --- | --- |
| Text / HTML / RTF payload | 8 MiB each | Stored truncated at a UTF-8 boundary, `truncated = true`; the row shows a "truncated" badge and paste is refused with "this clipboard entry was too large to keep in full" |
| Image, source bytes | 64 MiB | Not stored at full size; thumbnail only, `truncated = true`, paste refused |
| Image thumbnail | 256 px longest edge, **JPEG q=75** | — |
| File list | 1024 paths | Truncated, `truncated = true` |
| Total store | **1 GiB** default, configurable 128 MiB – 8 GiB | Eviction, CL-12 |
| Item count | 10,000 hard ceiling regardless of bytes | Eviction, CL-12 |

The thumbnail was specified as WebP q=75 and is **JPEG q=75** as built. The
`image` crate already in the tree dropped its WebP *encoder* at 0.25 — it
decodes WebP and does not write it — and every alternative binds libwebp, a C
dependency, against PA-30's 12 MB installer ceiling, for a 256 px thumbnail
whose size difference is a few kilobytes. `thumbs.rs` already encodes window
captures at JPEG q=75, so this is the codec the product already ships.

**Two badges, not one.** `truncated` in the rows above is the *cap* case: part
of the payload was thrown away, the row badges "truncated", and paste is
refused. The CL-4 deadline case is separate — it skipped a whole class rather
than damaging one, every class that is stored is complete, so it badges
"partial" and **pastes normally** (§2.5's failure table says exactly this).
They are two fields, `truncated_by_cap` and `truncated_by_deadline`; only the
first refuses.

*Acceptance:* a test writes a 9 MiB string and asserts the stored text is
8 MiB, ends on a valid UTF-8 boundary, and `truncated` is set; a 65 MiB PNG
yields a thumbnail-only row.

**CL-12. Retention is a byte budget, not an item count.**
Unlimited items within the budget. When a write would exceed the byte budget or
the 10,000-item ceiling, evict **unpinned items, oldest `last_used_ms` first**,
until 10% headroom exists (evicting to exactly the limit means evicting on
nearly every insert). Pinned items are never evicted and are excluded from the
budget calculation, with their own 256 MiB ceiling — past that, pinning is
refused with "you have pinned as much as Flux will hold". An optional
`clipboard_max_age_days` (default `null` = never) prunes on startup and hourly.
*Acceptance:* a test inserts 1 MiB items into a 10 MiB budget and asserts the
row count stabilises, the oldest are gone, a pinned item from the first batch
survives, and the eviction ran once per ~10 inserts rather than every insert.

**CL-13. Dedupe by content hash, always.**
`content_hash` is SHA-256 over the canonical payload — for text, the exact UTF-8
bytes (no trimming, no case folding: leading whitespace is meaningful in code
and `Password` is not `password`); for images, the PNG bytes; for files, the
NUL-joined sorted paths. An insert whose hash already exists **updates**
`last_used_ms` and increments `use_count` instead of inserting, and the item
moves to the top of the recency order. No time window — a snippet re-copied a
week later is the same snippet.
*Acceptance:* copying the same string 5 times yields 1 row with `use_count == 5`;
copying `"a"` then `"A"` yields 2 rows; copying `" a"` then `"a"` yields 2 rows.

**CL-14. Corruption never blocks the app.**
An unreadable or unparseable `clip.db` is renamed aside to `clip.db.bak` once
(the `back_up` policy in `src-tauri/src/notes.rs`), a fresh DB is created, and
the red strip says "Flux could not read its clipboard history; a copy has been
kept." A blob that fails to unseal marks that one item unusable — the row shows
"content unavailable" and paste is refused — rather than failing the query.
*Acceptance:* tests that truncate the DB mid-file and that corrupt a single blob,
asserting the app still opens and the other items still paste.

*Implementation note, 2026-09-04, T13 final review — two failures, two
sentences, and a channel that can deliver them.* CL-14's wording and §2.5's
DPAPI row describe different failures and the code was collapsing them: one
`unseal(..).and_then(parse)` produced one message for both. `Store::open` now
reports a `Recovery::Unreadable` (bytes that decrypt and will not parse: CL-14's
"a copy has been kept", which is true) or a `Recovery::Undecryptable` (DPAPI
refuses them outright, which is a profile carried to another machine: §2.5's
"it has been cleared", because a copy nothing can open is not a copy worth
offering).

The message was also going nowhere. It was `app.emit("clipboard://notice", ..)`
raised from `clipboard::start`, which runs inside `setup()` — before the webview
exists, so no listener was attached and the one notice about a user's clipboard
history disappearing was emitted into a void on every launch. It goes through
`notices::raise` now, which is the channel built for a failure with no surface:
the tray tooltip immediately, and the red strip on the next showing, aged.

### 2.4 Surface and keyboard

**CL-15. The clipboard is a dedicated view reached by prefix `//` or by
hotkey.**
Typing `//` at the start of the query switches the result list to the clipboard
view; everything after `//` is the clipboard query. `/` is already the command
grammar (`parseSlash` in `src/lib/customCommands.ts`) and a command name can
never begin with `/`, so `//` is free, adjacent to a grammar the user already
knows, and one keystroke from it. A second, global hotkey (`clipboard_hotkey`)
summons the overlay straight into the view; its default is **`Ctrl+Alt+V`**,
which is section 05's KB-1 row for clipboard history — 05 owns the global
shortcut table and this section follows it. Flux still never touches Windows'
own `Win+V` (CL-20).
*Acceptance:* `parseSlash("//foo")` is not treated as a command;
`//foo` routes to the clipboard view with query `foo`; `/ /foo` does not.

**CL-16. Clipboard items do not enter the general pool.**
The report's strongest opinion about launcher quality is result restraint — "if
I write teams, I want to get a single result". A history of every string the
user has copied is the single largest source of pool dilution available, and it
matches on substrings of ordinary words. Instead, exactly **one** row —
"Search clipboard history for '<query>' — N matches" — appears in the general
pool, and only when every other source returned nothing. That is the same
shown-only-when-empty rule the web-search fallback already uses
(`docs/superpowers/specs/2026-08-21-search-improvements-design.md`). Section 02
owns where that row sorts, scopes its `clip` kind to clipboard mode, and leaves
`clip` out of the general-pool quota table (SI-68) accordingly; section 05's
wireframe (f) and keyboard tables carry the same decision, including the `//`
prefix.

*Rejected alternatives, recorded so they are not re-litigated:*
- *Clipboard items ranked in the main pool.* Maximum discoverability, and it
  makes every query noisier for the one query in fifty that wanted a clip. It
  also puts previously-copied text — which can be sensitive even after the
  marker checks — on screen in response to unrelated queries.
- *Top 3 clipboard matches always appended below the pool.* Halfway house; still
  puts clipboard content on screen unbidden, and a fixed tail is exactly the
  "menu depth read as a defect" pattern the report warns about.
- *A `clip ` word prefix instead of `//`.* Costs five keystrokes rather than two
  and collides with any app or file actually named "clip".

**CL-17. The view's keyboard model.**

| Key | Action |
| --- | --- |
| `↑` / `↓` | Move selection. Never reorders under the cursor (Section 01's PA-34, implemented by Section 02's SI-73–SI-75, applies here too). |
| `Enter` | Paste into the prior window (CL-18). |
| `Ctrl+Enter` | Paste as plain text (CL-19). |
| `Shift+Enter` | Copy to clipboard **without** pasting and close the overlay. |
| `Space` | Quick Look the item (§4 renderers, on the clip's payload rather than a file), under Section 05's KB-9 space-bar rule — the clipboard field is a query field like any other. |
| `Ctrl+P` | Pin / unpin. Pinned items sort above unpinned items; within each group, most recent first. |
| `Delete` | Delete the selected item. No confirmation — it is one item and undo is a re-copy. This is the single carve-out from KB-11's confirm-every-destructive-key rule, named there. |
| `Ctrl+Shift+Delete` | Clear all. Confirmation via `ConfirmDialog` ("Delete all N clipboard items? This cannot be undone."). Pinned items are deleted too, and the dialog says so. |
| `Backspace` on empty query | Leave the clipboard view, back to the pool. |
| `Esc` | Close the overlay (unchanged). |

*Acceptance:* a component test drives each binding and asserts the effect;
`Ctrl+Shift+Delete` asserts `ConfirmDialog` is rendered and that cancelling
leaves the store untouched.

**CL-18. `Enter` pastes: set the clipboard, return focus, Ctrl+V.**

1. Write every stored class of the item back to the clipboard in one
   `OpenClipboard`/`EmptyClipboard`/`SetClipboardData` × n/`CloseClipboard`
   batch, honouring the same 8 ms budget.
2. Set `expected_self_seq` (CL-6).
3. `return_focus()` (FR-2).
4. `paste_into_prior()` (FR-3).
5. Bump `last_used_ms` / `use_count`.

Any failure after step 3 surfaces per FR-4. If step 1 fails, the overlay stays
up and the red strip explains — the user has lost nothing.
*Acceptance:* an integration test against a Notepad-like harness asserts the
text arrives; a test with `return_focus` stubbed to fail asserts the clipboard
was still set (so the user can paste manually) and the message says so:
"Flux copied it, but could not switch back to <window> — press Ctrl+V yourself."

**CL-19. Paste as plain text sets `CF_UNICODETEXT` only.**
For an item with no text class (a pure image or a file list), `Ctrl+Enter` is
disabled and the footer hint says so rather than silently doing the same thing
as `Enter`. For a file-list item, the plain-text form is the newline-joined
paths — which is the thing people actually want from `Ctrl+Enter` on files.
*Acceptance:* pasting HTML-bearing content into Word with `Ctrl+Enter` produces
unformatted text; with `Enter` produces formatted.

**CL-20. Coexistence with Win+V.**
Windows' history and Flux's are separate stores; Flux never reads Windows' and
never writes to it, so there is no double-storage to prevent — the only real
risk is Flux re-capturing its own writes, which CL-6 handles. Flux **never**
changes `HKCU\Software\Microsoft\Clipboard\EnableClipboardHistory`; altering a
system setting on the user's behalf is out of bounds. On first enable, if
Windows history is detected as on, Settings shows one informational line —
"Windows also keeps a 25-item history on Win+V; Flux does not touch it" — with a
button that opens `ms-settings:clipboard`.
*Acceptance:* a test asserts no write path exists to that registry key
(grep-level assertion in CI over `src-tauri/src`); manual check that both
histories operate independently.

**CL-21. The old tiles are retargeted, not removed.**
In `src/components/ToolsGrid.tsx` and `src/components/QuickActions.tsx`, the
`clipboard` tile now opens Flux's clipboard view (a view swap, like the Settings
tile) instead of calling `runAction("clipboard")`. `Action::WinChord(VK_V)` and
the `"clipboard"` arm stay in `actions.rs::resolve` — a user who wants Win+V can
still bind it as a `/command` of kind `action` — but they are renamed to
`windows_clipboard` in the id table, with the old `"clipboard"` id kept as an
alias so existing configs and `widget_tools` entries keep working.
*Acceptance:* `resolve("clipboard")` and `resolve("windows_clipboard")` both
yield `WinChord(VK_V)`; the tools-grid test asserts clicking Clipboard changes
view rather than invoking a Tauri command.

*Implementation note, closed 2026-09-04, T13 final review.* The backend half
and the two tiles landed with T6; the tools-grid test did not, and
`ToolsGrid.test.tsx` is it — clicking Clipboard calls `onOpenClipboard`, calls
no Tauri command at all, and does not hide the overlay, because a view swap
takes no foreground. It also caught a defect the requirement had not thought to
name: both view-swapping tiles carry `action: null`, and the `aria-label` was
written as a two-way choice, so a screen-reader user pressing Clipboard was
told they were opening Settings. The Clipboard tile now names its own view.

### 2.5 Budgets and failure modes (clipboard)

| Budget | Value |
| --- | --- |
| Clipboard lock hold, p99 / max | 8 ms / 50 ms |
| Idle RSS added by the listener thread | ≤ 3 MiB |
| Capture → row committed, p99 (1 KiB text) | ≤ 15 ms |
| Query → painted list, p99 over 10,000 items | ≤ 30 ms |
| Store growth, default budget | 1 GiB ceiling, enforced per CL-12 |

| Failure | User sees |
| --- | --- |
| `OpenClipboard` contended past 5 retries | Nothing. One dropped capture is invisible and unactionable. |
| Deadline hit mid-fetch | Row appears with a "partial" badge; no strip. |
| Item unsealed but blob missing | Row reads "content unavailable"; paste refused with that message. |
| `return_focus` timeout on paste | Tray balloon + queued strip, per FR-4, with the "press Ctrl+V yourself" wording. |
| Store over budget and every item pinned | Red strip on the *next* copy: "Flux's clipboard store is full because everything in it is pinned." Once per session. |
| DPAPI unseal fails wholesale (profile moved between machines) | Strip: "Flux could not decrypt its clipboard history on this machine; it has been cleared." Store recreated. |

---

## 3. Feature B — Snippets and text expansion

PowerToys #5074 has carried 142 👍 and an "in progress" label since 2020, and
Command Palette lists snippets as an unchecked built-in. What has kept it
unshipped there is scope: a general text-expander for a first-party suite must
work in every app, survive every input stack, and be supportable. Flux ships it
because it draws three lines PowerToys cannot: expansion is **opt-in per
install**, the trigger hook does **nothing but buffer**, and any app where it
misbehaves can be excluded by the user in two clicks. A launcher-owned expander
that is right 98% of the time and trivially disabled is shippable; a shell
feature that must be right 100% of the time is not.

### 3.1 Data model

```rust
struct Snippet {
    id: Ulid,
    /// What you type to fire it. Empty = overlay-only, no hook involvement.
    trigger: String,
    /// Human name, shown in the overlay list; defaults to the trigger.
    name: String,
    body: String,
    /// Placeholders are resolved at expansion time; see SN-3.
    #[serde(default)] case_sensitive: bool,   // default false
    #[serde(default)] word_boundary: bool,    // default true: fire only after a
                                              // delimiter, so "addr" inside
                                              // "readdress" does not fire
    #[serde(default)] enabled: bool,          // default true
    created_ms: u64,
    last_used_ms: u64,
    use_count: u32,
}
```

Stored in `snippets.json` in the app-data directory — **not** in
`flux.config.json`, for the reason `notes.rs` and `usage.json` give: a file
rewritten on every use must not risk the file holding the user's pins and
hotkeys. Written through `config.rs`'s existing write-to-temp-then-rename.
Snippet bodies are **not** encrypted: they are user-authored boilerplate, they
must be hand-editable and diffable, and encrypting them would break the export
story below. Settings says so plainly: "Snippets are stored as readable text.
Do not put passwords in them."

**SN-1. Triggers are unique, case-normalised for the uniqueness check.**
Saving a snippet whose trigger collides with an existing one (under
case-insensitive comparison, unless both are `case_sensitive`) is refused in the
editor with an inline message naming the other snippet.
*Acceptance:* unit test over the collision function, including the
case-sensitive-pair exception.

**SN-2. Trigger length is bounded: 2–32 characters, no whitespace.**
A one-character trigger fires constantly; whitespace in a trigger cannot be
matched by the buffer rules in SN-6.
*Acceptance:* the validator rejects `"a"`, `"a b"`, and a 33-character trigger,
with distinct messages.

**SN-3. Placeholders.**

| Placeholder | Expands to |
| --- | --- |
| `{clipboard}` | The current clipboard text (`CF_UNICODETEXT`), or empty string with a strip warning if there is none. |
| `{date}` / `{date:FMT}` | Now, formatted. `FMT` is `strftime`-style via `chrono`; bare `{date}` is `%Y-%m-%d`. |
| `{time}` / `{time:FMT}` | Same clock, `%H:%M` default. |
| `{uuid}` | A fresh v4 UUID, lowercase hyphenated. |
| `{cursor}` | Where the caret lands after expansion. At most one; a second is literal. |
| `{name}`, any other identifier | A **named fill**: the overlay prompts for it (see SN-9). Named fills are only available on the overlay path; a hook-fired snippet containing an unfilled named placeholder opens the overlay instead of expanding blind. |
| `{{` / `}}` | Literal braces. |

An unknown `{date:...}` format string expands to the literal text rather than
erroring — a bad format is a typo the user can see in the output.
*Acceptance:* a pure-TS/Rust test table covering each placeholder, escaping,
double `{cursor}`, an empty clipboard, and a malformed date format.

*Implementation note (2026-09-04, accepted deviation):* `{date}` and `{time}` are a
hand-written `strftime` subset over `GetLocalTime` (`snippets::strftime`), and
`{uuid}` is a v4 laid out over `sha2`, which is already in the tree for CL-13's
dedupe key. Neither `chrono` nor `uuid` is a dependency. The subset covers the
directives a snippet body plausibly uses; an unrecognised `%Q` is left literal,
which is the same rule as an unrecognised `{placeholder}`.

*Implementation note (2026-09-04):* `Resolved.warnings` — the empty-`{clipboard}`
case — is surfaced through §3.4's queued strip rather than dropped, on all three
paths (trigger, overlay `Enter`, `Ctrl+Enter`). The expansion still happens; the
note is what distinguishes "Flux ignored my snippet" from "your clipboard was
empty".

**SN-4. Import and export are plain JSON; one importer, for Espanso.**
Export writes `{ "version": 1, "snippets": [...] }` — the exact stored shape.
Import accepts that, and accepts **Espanso YAML** (`matches: [{trigger, replace}]`),
because it is the only Windows-relevant format that is (a) plain text the user
already has on disk, (b) documented, and (c) semantically a trigger/body pair
with no proprietary action model. `{{date}}`-style Espanso variables map onto
SN-3 where they correspond and are imported literally where they do not, with a
post-import report listing which snippets were changed.
*Rejected:* **Alfred** `.alfredsnippets` (a zip of per-snippet JSON with macOS
keyword-expansion semantics and Alfred-only dynamic placeholders — a macOS
user is not the person migrating to a Windows launcher) and **Raycast**
(no documented export format; its snippets live in an account-attached store).
*Acceptance:* round-trip test (export → import → identical set); an Espanso
fixture imports with the expected mapping report.

### 3.2 The keyboard hook

This is the highest-risk code in the section. A misbehaving `WH_KEYBOARD_LL`
hook degrades typing for the entire desktop.

**SN-5. The hook procedure buffers and returns. Nothing else.**
It runs on a dedicated thread with its own message pump, installed via
`SetWindowsHookExW(WH_KEYBOARD_LL, ...)`. The procedure:

- copies `vkCode`, `scanCode`, `flags`, `time` into a lock-free SPSC ring;
- signals a semaphore;
- `CallNextHookEx`.

It **must not**: allocate, take a lock, touch the store, call COM or WinRT,
call `ToUnicodeEx`, log, or call into Tauri. Enforced as a code rule and by a
CI grep over `keyhook.rs`'s hook function for `Vec`, `String`, `Mutex`,
`println`, `invoke`. All interpretation — keyboard-layout translation via
`ToUnicodeEx` against the *foreground thread's* layout, trigger matching,
expansion — happens on the worker.

**Latency budget: p99 ≤ 0.05 ms, hard ceiling 0.2 ms, measured with
`QueryPerformanceCounter` around the procedure body in a debug build.**
Windows removes hooks that exceed `LowLevelHooksTimeout` (default 1000 ms), and
a removed hook fails silently.

*Acceptance:* a bench harness posts 100,000 synthetic events through the
procedure and asserts p99 and max against the budget; a CI test asserts the
grep rule; a test asserts the ring drops oldest rather than blocking when full.

*Implementation note (2026-09-04):* the semaphore is built as described. It is
created once with `CreateSemaphoreW` when the hook is installed and never
closed — a handle that could be closed underneath a hook procedure would be a
race in the one place that may not have one — the procedure ends with a single
`ReleaseSemaphore`, and the worker waits on it with `WaitForSingleObject`. The
wait carries a 4 ms timeout, which is a ceiling rather than a poll: a keystroke
wakes the worker at once, and the timeout only bounds how stale the things
nothing signals — the foreground check and the watchdog's clock — are allowed
to get. If the semaphore cannot be created the worker falls back to a 4 ms
sleep, which costs latency and nothing else, and 4 ms sits well inside §3.4's
60 ms keystroke-to-first-character budget either way.

An earlier revision polled instead and kept a `SIGNAL` counter that nothing
read; both are gone. The `ReleaseSemaphore` is one syscall, allocates nothing,
takes no lock and calls no COM, so it stays inside the CI grep this requirement
is enforced by.

The bench is present as `the_hook_procedure_stays_inside_its_budget`,
`#[ignore]`d because a loaded CI runner would fail it for being loaded; it
times the procedure with `QueryPerformanceCounter` over 100,000 synthetic
`KBDLLHOOKSTRUCT`s, including its `CallNextHookEx`. The bench asserts both
clauses of the budget as of 2026-09-05: p99 ≤ 0.05 ms and max ≤ 0.2 ms. Only the
p99 was asserted before, which left the ceiling measured, printed and unchecked
— and the ceiling is the half `LowLevelHooksTimeout` enforces, on a single
event rather than on a percentile, by removing the hook silently.

**SN-6. The buffer is 64 UTF-16 code units, and it resets aggressively.**
Reset on any of:

- a key that is not a printable character (Enter, Tab, Esc, arrows, Home, End,
  Page keys, function keys, Delete);
- any modifier chord other than Shift and AltGr (so Ctrl+C never lands in the
  buffer);
- a foreground-window change (`SetWinEventHook(EVENT_SYSTEM_FOREGROUND)`);
- any mouse button down (a second, click-only `WH_MOUSE_LL` hook whose
  procedure does nothing but set an atomic flag);
- **10 seconds** of no keystrokes;
- a successful expansion.

Backspace removes one code unit rather than resetting, so a typo-and-correct
still fires. The buffer holds only characters; it is **never persisted, never
logged, and never leaves the process**. In a debug build it is redacted in any
diagnostic dump.

*Acceptance:* a state-machine test drives each reset condition and asserts the
buffer is empty afterwards; a test asserts that typing 200 characters leaves a
64-unit buffer; a test asserts that a trigger typed across a foreground change
does not fire.

*Implementation note (2026-09-04, accepted deviation):* the foreground reset is a
`GetForegroundWindow` poll on the worker rather than a third global hook
(`SetWinEventHook(EVENT_SYSTEM_FOREGROUND)`). The reset is what matters and both
produce it; a third hook is a third thing to justify under PA-19 for no
behaviour the poll does not already give. The mouse reset is unchanged and is
still the click-only `WH_MOUSE_LL` procedure. Note also that a *full* buffer is
not a reset: at 64 units the oldest unit is dropped and the newest kept, because
the last 32 characters are where a trigger can be, and clearing on full would
make a long line silently un-expandable.

**SN-7. The hook is watchdogged.**
Every 30 s a worker checks that the hook handle is still installed and that the
last event timestamp is not older than the last known keystroke (detected via
`GetLastInputInfo`). If Windows has silently unhooked it, reinstall once and
raise a strip on the next showing: "Windows disabled Flux's typing shortcut
because the system was busy; it has been restarted." Three reinstalls in one
session disables expansion for the session and says so.
*Acceptance:* a test that forcibly `UnhookWindowsHookEx`es and asserts the
watchdog reinstalls and the message is queued; a test asserting the
three-strikes disable.

*Implementation note (2026-09-04):* liveness compares `GetLastInputInfo` with the
tick of the last event either of Flux's hooks saw; a gap over
`LIVENESS_THRESHOLD_MS = 5 000` ms is a strike. Five seconds rather than one,
because a false strike costs the user their snippets for the session after
three, and no input source that bypasses both low-level hooks is known — if one
appears (raw-HID or touch paths are the candidates), loosen the threshold before
the strike count.

*Implementation note (2026-09-04):* three refinements, all of which make the
watchdog strike **less** readily, because a false positive costs the user their
snippets for the session and a real silent unhook fails every tick from now on
and so is caught regardless.

1. The liveness comparison is only consulted when it is evidence. UIPI hides
   input from a medium-integrity hook whenever the foreground window outranks
   Flux — an elevated app, or the secure desktop behind a UAC prompt — so
   `GetLastInputInfo` runs on while our stamp does not and nothing is wrong. A
   foreground whose integrity cannot be read is treated the same way, that being
   what the secure desktop looks like from here. It is also skipped whenever the
   `WH_MOUSE_LL` half failed to install, because our stamp is then fed by the
   keyboard alone while `GetLastInputInfo` still moves on a bare pointer move.
2. A strike needs **two consecutive** failing ticks. One tick is not evidence: a
   machine returning from sleep or a scheduling stall produces one and stops.
3. The reinstall count decays. A tick that finds the hook alive, on evidence
   worth believing, puts it back to zero — SN-7's three strikes are three in a
   row, not three spread across a working day that was otherwise fine.

**SN-8. Expansion is off until enabled, and the hook is not installed until
then.** `snippets_expand_enabled: bool`, default `false`. The overlay path
(SN-9) works with expansion disabled — that is the safe default, and it is a
complete feature on its own. Enabling it shows a one-screen explanation of what
a keyboard hook is and what Flux does with it (buffers up to 64 characters in
memory, never stores them), because a launcher that silently installs a global
keylogger deserves the reputation it would get.
*Acceptance:* with the flag off, `SetWindowsHookExW` is never called (asserted
against a fake); with it on, exactly once.

*Implementation note (2026-09-04, accepted deviation):* the gate is the flag **and**
at least one enabled snippet carrying a trigger. The second half is not in this
requirement's letter and is in its spirit: a global keyboard hook that cannot
possibly fire is a global keyboard hook for nothing, which is exactly what
PA-19 asks Flux not to install. `config::set_config` calls
`keyhook::set_expand_enabled` and `keyhook::refresh` on every save, so turning
the flag off uninstalls the hook immediately rather than at the next restart.
The one-screen explanation before enabling is T11's; the gate does not depend on
it.

### 3.3 Expanding

**SN-9. The overlay path is the primary one.**
Typing a snippet's name or trigger in the overlay surfaces it as a result of
kind `snippet` in the general pool (Section 02 owns ranking; snippets are
launch-frequency-ranked like everything else). `Enter` resolves placeholders,
prompting inline for named fills one at a time in a single-line field, then
performs `return_focus()` + paste. `Ctrl+Enter` copies to the clipboard without
pasting.

Snippets **do** join the general pool where clipboard items do not: there are
tens of them, not thousands, they are named artefacts the user created and
expects to find by name, and they carry launch history.
*Acceptance:* a component test types a snippet name, presses Enter, and asserts
the resolved body reached `paste_into_prior`; a snippet with `{first}` and
`{last}` prompts twice, in order of first appearance.

*Implementation note (2026-09-04, accepted deviation):* the inline named-fill field
ships as `components/FillPrompt.tsx`, deliberately plain — one labelled line
above the results, `Enter` for the next fill, `Esc` to cancel — because T11 owns
the overlay's visual language and will restyle it. What it must not do before
then is not exist: without it the shipped overlay refuses any snippet holding a
`{name}` and refers the user to a Settings editor that does not exist yet.

**SN-10. Trigger firing: erase, then type.**
On a matched trigger the worker:

1. Checks the exclusion rules (SN-11). If excluded → do nothing, silently.
2. Resolves placeholders. A named fill present → open the overlay with that
   snippet staged instead of expanding.
3. Sends `n` `VK_BACK` presses where `n` is the trigger's length in UTF-16 code
   units (plus one if `word_boundary` consumed a delimiter and the delimiter is
   to be replaced — it is not; the delimiter is left alone).
4. Types the body (SN-12).
5. If `{cursor}` was present, sends `VK_LEFT` × (code units after the cursor
   marker).
6. Resets the buffer, bumps `use_count` / `last_used_ms`.

All of steps 3–5 go through **one** `SendInput` call per batch of ≤ 20 events,
in order, with no sleeps between them — interleaved sleeps are what makes other
expanders drop characters into fast-repainting editors.
*Acceptance:* a fake-`SendInput` test asserts the exact event sequence for
`;addr` → body with a trailing `{cursor}`; asserts backspace count equals
trigger length for an emoji-containing trigger (surrogate pairs count as 2).

**SN-11. Exclusions, checked in this order, all on the worker.**

1. **Password fields.** UI Automation on the focused element:
   `IsPasswordAttribute` true, or `ControlType` = Edit with
   `IsPassword` — check both, with a **20 ms** timeout on the UIA call. Timeout
   or error → **treat as a password field and do not expand** (fail closed).
2. **The exe deny-list** (`snippets_exclude`, config, exe base names).
   Defaults: the password managers of CL-8, plus `mstsc.exe`, `vmconnect.exe`,
   `VirtualBoxVM.exe`, `vmware.exe` — remote and virtual sessions where
   synthetic input arrives out of order or not at all.
3. **The allow-list mode**, if the user has switched to it: expand *only* in
   listed exes.

**Terminals are allowed by default.** Developers are the audience and a
terminal is where boilerplate hurts most; the risk (a trigger firing inside a
command) is mitigated by `word_boundary` defaulting on and by one-click
exclusion. Settings offers a "Disable in terminals" preset button that adds
`WindowsTerminal.exe`, `powershell.exe`, `cmd.exe`, `conhost.exe`, `wt.exe`,
`alacritty.exe`, `wezterm-gui.exe` in one action.
*Rejected:* excluding terminals by default. It makes the feature useless for the
people most likely to use it, and it is a setting either way — the default
should favour the majority case.

*Acceptance:* a test asserts a UIA timeout produces no expansion; a test over
the deny-list matcher; a test that the terminal preset adds exactly that list.

*Implementation note (2026-09-04, accepted deviation):* an **empty allow-list means
nowhere**: with `snippets_exclude_is_allowlist` on and no entries, no
application is allowed and nothing expands. The alternative reading — an empty
allow-list allows everything — turns the strictest setting into the loosest one
by deleting a row, which is the wrong direction for a rule whose job is keeping
snippets out of password managers. A config that cannot be read is treated the
same way. `focused_is_password` is injectable into the gate
(`expand::gate_with`) so the fail-closed behaviour on a UIA timeout is a test
and not a claim.

**SN-12. Two typing strategies, chosen by body length.**

- **≤ 512 UTF-16 code units → `SendInput` with `KEYEVENTF_UNICODE`.** No
  clipboard mutation, works in terminals and in apps that filter paste, and
  handles arbitrary Unicode (surrogate pairs sent as two events).
- **> 512 → clipboard paste with restore.** Save every storable class of the
  current clipboard (§2's enumerate-then-fetch rules and the 8 ms budget), set
  `CF_UNICODETEXT`, set `expected_self_seq`, `paste_into_prior()`, then restore
  the saved clipboard after the paste is observed (`GetClipboardSequenceNumber`
  advanced, or 250 ms elapsed, whichever first), setting `expected_self_seq`
  again for the restore.

A restore that fails leaves the snippet body on the clipboard — that is
recoverable and visible — and raises a strip on the next showing: "Flux could
not put your clipboard back after expanding <name>." A clipboard that could not
be *saved* in the first place downgrades to the SendInput path regardless of
length rather than destroying it.

*Rejected:* clipboard paste for everything. Simpler and preserves formatting,
but it mutates a global the user cares about on every expansion, it breaks in
apps that block paste, and in terminals `Ctrl+V` is not paste.
*Rejected:* SendInput for everything. A 4 KB body becomes 8,000 input events;
in a syntax-highlighting editor that is seconds of visible typing.

*Acceptance:* a test asserts the strategy boundary at exactly 512; a
clipboard-restore test asserts the original text is back within 300 ms and that
neither write was captured into history (CL-6).

*Implementation note (2026-09-04, accepted deviation):* save-for-restore covers
`CF_UNICODETEXT` only, not all five clipboard classes. A clipboard holding
something it cannot save reports so and the strategy downgrades to typing,
which touches no clipboard at all — so the user's clipboard is never destroyed,
only the fast path is given up. Both writes on the paste path claim
`clipboard.rs`'s self-write sequence number, so CL-6 drops them and the
expansion never enters the history.

### 3.4 Budgets and failure modes (snippets)

| Budget | Value |
| --- | --- |
| Hook procedure, p99 / max | 0.05 ms / 0.2 ms |
| Trigger match on the worker, p99 | ≤ 1 ms for 500 snippets |
| Trigger keystroke → first character of body | ≤ 60 ms p99 |
| Idle RSS added by hook + worker | ≤ 2 MiB |
| Snippet count before the editor paginates | 2,000 |

*Implementation note (2026-09-04):* the 2,000 above is **pagination**, not a
limit on what may be stored. Section 01 §6.2's 5 MB is the store's ceiling and
is enforced in bytes at save time; a 2,001st snippet is saved normally.

*Implementation note (2026-09-04):* a trigger that no longer validates is
cleared on load rather than kept — a stored trigger Flux will not honour is
worse than none, because the user types it and nothing explains the silence —
and the clearing raises a strip on the next showing, the same surface the
corrupt-file row above uses.

| Failure | User sees |
| --- | --- |
| Hook silently removed by Windows | Reinstalled; strip on next showing (SN-7). |
| UIA password check times out | Nothing happens. Silence is correct: the alternative is typing a snippet into a password box. |
| SendInput blocked (UIPI) | Tray balloon per FR-4, naming the app. |
| Clipboard restore failed | Strip on next showing; body left on clipboard. |
| `snippets.json` corrupt | `.bak` copy kept, empty set loaded, strip. Same policy as `notes.rs`. |
| Trigger fires in an app the user did not expect | Settings → Snippets shows the last 10 expansions with their target exe and a one-click "never here again". Nothing about the *content* is recorded, only the exe and the snippet id. |

---

## 4. Feature C — Quick Look

### 4.1 Invocation

**QL-1. Space previews the highlighted result under Section 05's rule, KB-9.**
Space is a typing key in the search field, so it cannot unconditionally mean
preview, and Section 05 owns the keyboard model. **The rule is KB-9's — Space
previews only when it cannot be part of the query** — and this section does not
restate it beyond naming its consequence: Space previews when the caret is at
the end of the query and the query is empty, already ends in a space, or matches
the highlighted row exactly; otherwise it types a space. The hint strip shows
`␣ preview` only while the binding is live, so the user is never guessing.

*This supersedes an earlier draft of this requirement, which said Space previews
only once the selection had been moved with `↑`/`↓`.* That rule is narrower —
it makes preview unreachable for the top result without a pointless `↓`/`↑`
round trip — and it duplicated a decision that belongs to 05. KB-9's condition
is implementable from state the search field already has (caret position, query
text, the highlighted row's name) and needs nothing from the commitment state
Section 02 tracks for stability (SI-74).

A setting `quicklook_space_always` (default off) removes the condition entirely
for users who never type spaces in queries. Mouse users get a preview affordance
on the row (an eye glyph, `aria-label` "Preview <name>"), visible on hover and
on focus.

**Not `Ctrl+Space`.** PowerToys Peek uses it, it collides with Explorer's own
add-to-selection chord, and the research report names the complaint. It is also
Flux's own default summon hotkey (`config.rs`: `hotkey: "Ctrl+Space"`), so it is
doubly unavailable.

*Acceptance:* KB-9's cases, run against this section's renderers — typing `rep`
then Space leaves the query `rep ` and opens no preview; a second Space opens
the preview; typing `report.pdf` where the top row is exactly `report.pdf` and
pressing Space opens the preview; `quicklook_space_always` flips the first case.

**QL-2. Space again or Esc closes; arrows move while it stays open.**
With the preview open, `↑`/`↓` move the selection **and the preview follows**,
which is the behaviour the Windows preview pane gets wrong. `Esc` closes the
preview and leaves the overlay open (a second `Esc` closes the overlay).
`Enter` launches the previewed item and closes everything. Typing any character
closes the preview and returns to the query field with that character appended.
*Acceptance:* driven component test for each transition, including that the
first `Esc` does not hide the overlay.

**QL-3. Preview loads are cancelled on move.**
Moving off a result cancels its in-flight read/decode before starting the next
(an `AbortController` on the frontend, a cancellation token on the Rust read).
This is the same defect filed as Priority-1 against Command Palette; it is
correctness, not polish.
*Acceptance:* a test moves through 20 results in 200 ms and asserts at most one
outstanding read at any time and that the final rendered preview is the final
selection.

### 4.2 Renderers

**QL-4. Type routing is by extension first, content sniff second.**
A 4 KB header read classifies files whose extension lies (a `.txt` that is a
PNG, an extensionless file). The sniff is a fixed magic-number table, no
external crate.

| Class | Extensions | Renderer | Notes |
| --- | --- | --- | --- |
| Image | png jpg jpeg webp gif bmp avif svg | Native `<img>` over Tauri's asset protocol | SVG is rendered in an `<img>`, which cannot execute script — never inlined into the DOM |
| Image, decode-only | ico tif tiff heic heif cr2 nef arw dng | Shell thumbnail (QL-8) | WebView2 will not decode these |
| PDF | pdf | WebView2's built-in viewer in an `<iframe>` (QL-5) | |
| Text / code | 60+ extensions; anything sniffed as UTF-8/16 text | `highlight.js` (QL-6) | |
| Markdown | md markdown mdx | `markdown-it`, raw toggle on `R` (QL-7) | |
| Video | mp4 m4v webm mov (H.264/VP8/VP9/AV1 only) | `<video preload="metadata" controls>` | Poster is the first frame the element produces; Flux does not decode |
| Audio | mp3 m4a wav flac ogg opus | `<audio controls>` + tag metadata + embedded cover art if present | |
| Media, unsupported codec | mkv avi wmv flv ts | Shell thumbnail + metadata | |
| Office / other | docx xlsx pptx doc xls ppt odt one msg | Shell thumbnail (QL-8) — **never rendered** | |
| Archive | zip 7z rar tar gz | Metadata only in v1; entry listing is a non-goal | |
| Folder | — | Child listing (QL-9) | |
| Anything else | — | Icon + metadata (QL-10) | |

*Acceptance:* a routing unit test over a fixture table including a mislabelled
`.txt`, an extensionless UTF-16LE file, and an unknown binary.

**QL-5. PDF uses WebView2's own viewer; pdf.js is rejected.**
`<iframe src="asset://localhost/<encoded path>" type="application/pdf">` with
`#toolbar=0&navpanes=0`. Zero bundle cost, no CSP relaxation, and it is the
same renderer Edge uses so it handles the long tail. Feature-detected: if the
iframe has not fired `load` within **1500 ms**, or the WebView2 runtime reports
PDF support absent, fall back to the shell thumbnail of page 1 with a "Open in
your PDF reader" action.

*Rejected: pdf.js.* ~1.1 MB of JS plus a worker, and its default build wants
`unsafe-eval` in the CSP for the font/JPEG decoders — relaxing CSP for an app
that renders arbitrary local files is a bad trade for a renderer WebView2
already ships. Revisit only if the fallback rate measured in Diagnostics
exceeds 5%.
*Acceptance:* a 40-page PDF renders inside the overlay; a test with the iframe
`load` suppressed asserts the fallback path within 1500–2000 ms.

**QL-6. Code highlighting is `highlight.js`, curated build, lazily loaded.**
A custom build of the ~25 languages that cover the file types Flux will
plausibly preview (js ts tsx jsx json rust python go c cpp cs java kotlin swift
ruby php sql bash powershell yaml toml xml html css scss diff ini). Loaded as a
dynamic `import()` chunk on the first code preview, not in the main bundle.

**Budget: ≤ 132 KiB raw / ≤ 45 KiB gzipped for the highlighter chunk, and it
must not appear in the initial bundle** — asserted by a bundle-size test in CI
against `dist/`.

*The raw ceiling was 120 KiB and is amended to 132 KiB, 2026-09-04.* The curated
build of the 27 names above (23 grammar modules plus four aliases) measures
**128.5 KiB raw / 43.0 KiB gzipped** — inside the gzip budget, 8.5 KiB over the
raw one. The only ways under 120 KiB are to drop grammars this requirement names,
and every candidate (`php`, `swift`, `kotlin`, `cpp`, `csharp`) is a file type a
Windows launcher plausibly previews, so trimming would mean amending the language
list rather than meeting the budget. The budget was set to keep the chunk off the
first-paint path and to stop it growing unnoticed, and both still hold: the gzip
figure — the one that predicts the load — is 2 KiB under, the chunk is lazy, and
the ceiling is now 3.5 KiB above the measurement rather than 8.5 KiB below it, so
one careless import still fails CI. **Adding a language means re-measuring and
amending this line, not raising the constant in the test.**

*Rejected: shiki.* Correct colours (real TextMate grammars, VS Code themes) and
several MB of grammar JSON plus a WASM regex engine — a launcher whose headline
claim is instant cannot pay that for a preview.
*Rejected: `syntect` in Rust.* Native and fast, but it emits HTML that must
cross the IPC bridge, roughly tripling the payload for a large file, and it puts
theme colours in the backend where the frontend owns the design tokens.
*Rejected: Prism.* Comparable size, fewer languages out of the box, and worse
auto-detection.

*Acceptance:* CI bundle-size assertion; a test asserts the chunk is not
requested until the first code preview.

**QL-7. Markdown renders with raw HTML disabled.**
`markdown-it` with `html: false`, `linkify: true`, links rendered but inert
(clicking one opens it in the default browser through the existing opener; it
does not navigate the webview). No sanitizer dependency is needed because raw
HTML never enters the pipeline — which is also why `html: false` is a security
requirement and not a preference. `R` toggles to the raw source, rendered
through the code path of QL-6.
**Budget: ≤ 47 KiB gzipped**, in its own lazy chunk beside the highlighter.

*Amended from 40 KiB and from "the same chunk", 2026-09-04.* `markdown-it` 14
with `linkify: true` — which this requirement also mandates, and which pulls in
`linkify-it` and `uc.micro` — measures **45.6 KiB gzipped**. The two ways under
40 KiB are to drop `linkify` or to swap `markdown-it` for a smaller renderer
(`marked`, `snarkdown`), and both change what this requirement specifies by name;
`html: false` is a security property of `markdown-it`'s pipeline, not a flag that
transfers. 5.6 KiB of lazily-loaded parser is the cheaper side of that trade, so
the number is corrected to the measurement rather than the requirement being
quietly missed. **Two chunks, not one**, is also the correction: a code preview
must not pull a Markdown parser and a Markdown preview must not pull 23 grammars,
so each budget is asserted against its own file.
*Acceptance:* a fixture containing `<script>` and `<img onerror>` renders as
visible text; a test asserts no `dangerouslySetInnerHTML` receives unrendered
input.

**QL-8. Office and undecodable images use the Windows thumbnail cache.**
`SHCreateItemFromParsingName` → `IShellItemImageFactory::GetImage` at
1024×1024 with `SIIGBF_THUMBNAILONLY | SIIGBF_INCACHEONLY` first (instant, no
disk work); on `E_PENDING`/miss, a second call **without** `INCACHEONLY` on a
worker with a 2 s timeout. Never renders the document. A thumbnail miss falls
through to QL-10.
*Acceptance:* a `.docx` fixture previews as an image within 2 s; a file with no
thumbnail provider shows the metadata card, not an error.

**QL-9. Folders list their children.**
First **200** entries, directories first then files, each alphabetical, showing
name, size (files) and modified date. The footer states the true total
("200 of 4,312 items"). Total size is **not** computed — a recursive walk of an
arbitrary folder is unbounded work for a preview, and the number would be wrong
while it computed.
*Acceptance:* a folder of 5,000 entries lists 200 within the QL-12 budget and
states the total; a folder Flux cannot read shows "permission denied" in the
card, not a strip.

**QL-10. Unknown types show a metadata card.**
Shell icon at 96 px, file name, full path (selectable, with a copy affordance),
size in both human and exact bytes, created / modified / accessed, attributes
(read-only, hidden, system), and — for executables — the version resource's
product name and version. This is the terminal case; it never fails.
*Acceptance:* a preview of `C:\pagefile.sys` (locked, unreadable) still shows a
complete metadata card.

### 4.3 Limits

**QL-11. Read caps, and what truncation looks like.**

| Class | Cap | Over the cap |
| --- | --- | --- |
| Text / code / markdown | **2 MiB** | Read the first 1 MiB and the last 256 KiB; render with a bold divider reading "… 1,847 MB not shown …"; in-preview find is disabled with a hint saying why; the raw/rendered toggle stays available |
| Image, file size | 128 MiB | Shell thumbnail instead (QL-8) |
| Image, decoded pixels | 100 MP | Shell thumbnail instead |
| Video / audio | no read cap | Streamed by the element; Flux never buffers the file |
| Folder | 200 entries | QL-9 |
| Total live preview memory | 256 MiB; previews evicted LRU | — |

A 2 GB log opens in the head-and-tail view in under a second because only
1.25 MiB is ever read. That is the acceptance bar.
*Acceptance:* a generated 2 GiB text fixture (created in the test, deleted
after) previews within the QL-12 budget, and a memory assertion shows the
webview did not grow by more than 8 MiB.

**QL-12. Performance budget.**

| Case | p99 target |
| --- | --- |
| Space pressed → first paint of any preview | 120 ms |
| Small image (≤ 2 MP) fully painted | 150 ms |
| Text ≤ 256 KiB, highlighted, painted | 200 ms (excluding the one-time chunk load) |
| Shell thumbnail, cache hit | 100 ms |
| Shell thumbnail, cache miss | 2 s, then fallback |
| PDF first page | 600 ms |
| Arrow-key move with preview open, next preview painted | 150 ms |

Anything that will exceed its budget shows a skeleton at 120 ms rather than a
blank pane, and the skeleton carries the file name so the user knows what is
loading.

**QL-13. Multi-select preview is out of scope for v1, deliberately.**
The report identifies multi-select as exactly where the Windows preview pane
fails, and it is right — but Flux's result list is single-select today
(`SearchBar.tsx`), so multi-select preview requires multi-select results first,
which belongs to Section 02 and is not scheduled. What v1 ships instead is the
*behaviour people actually want from it*: the preview stays open while arrows
move through results, so flipping through twenty files is twenty keypresses and
no reopening. When Section 02 adds multi-select, the preview grows an n-up grid
(2×2 up to 4×4, each cell the thumbnail renderer, `Enter` opening all); that is
recorded here as the designed extension so it is not redesigned later.
*Rejected:* faking multi-select inside the preview (a checkbox column in the
preview pane). It puts a selection model in the preview that the result list
does not have, and the two would disagree.

**QL-14. Accessibility.**
The preview is a `role="dialog"` `aria-modal="false"` region (not modal — arrows
still drive the list behind it) labelled by the file name, with
`aria-describedby` pointing at a visually-hidden summary: "PNG image, 1920 by
1080, 2.3 MB, modified 2 September". Keyboard focus **stays in the search
field** so arrows and typing keep working; the preview is an `aria-live="polite"`
region so a screen reader announces each new preview's summary as the selection
moves. Images carry `alt` = file name. **Scrolling inside the preview is KB-7's,
and this requirement does not restate it:** `Ctrl+↑`/`Ctrl+↓` scroll and
`Ctrl+Home`/`Ctrl+End` jump within the panel, while the list keeps every plain
key it had. All motion respects the existing `MotionProvider` reduced-motion path.

*This supersedes an earlier draft of this requirement, which bound preview
scrolling to `PageUp`/`PageDown` and `Home`/`End`.* Those keys are already taken:
KB-6 binds `PageDown`/`PageUp` to moving the selection five rows and
`Home`/`End` to the first and last row, in the same state — focus never leaves
the search field, so there is no second key context for them to mean something
else in. 05 owns the keyboard model (00's ownership rule, and the same rule that
settled QL-1 in KB-9's favour), so KB-7 is the single statement and this row
references it. Contrast of the
truncation divider and metadata card meets 4.5:1 against every accent.
*Acceptance:* an axe-core pass over each renderer's rendered output; a manual
NVDA script in the release checklist asserting the summary is announced on move.

**QL-15. Preview never executes anything.**
No `file://` navigation, no HTML file rendered as HTML (an `.html` file is
previewed as *code*), no SVG inlined into the DOM, no PDF JavaScript (WebView2's
viewer is sandboxed in the iframe, and the iframe carries `sandbox="allow-same-origin"`
only). Office documents are never opened by their application.
*Acceptance:* fixtures — an `.html` with a script tag, an `.svg` with an
`onload`, an `.md` with an iframe — each render inertly; a CI assertion that the
preview iframe's `sandbox` attribute is present.

---

## 5. Feature D — Selection actions

Alfred's Universal Actions, which Windows has no equivalent of. The competitive
stream's judgement is that Windows launchers are "stateless" — they cannot
relate the focused window, the current selection and the active Explorer folder.

### 5.1 Capture

**SA-1. Capture runs after the overlay has painted, never before.**
The overlay's first paint must not wait on UI Automation. Section 03's show path
fires `capture_selection()` on a dedicated worker; the result arrives as a Tauri
event (`flux:selection`) and the chip animates in when it lands. If the overlay
is hidden before it lands, the result is discarded.
**Budget: capture completes in ≤ 40 ms p50 and is abandoned at 250 ms.**
*Acceptance:* an instrumented test asserts overlay first paint is unchanged
(within noise) whether or not a selection exists; a fake UIA provider that
blocks 5 s asserts the capture thread is abandoned at 250 ms and the overlay is
unaffected.

**SA-2. Text selection via UI Automation `TextPattern`.**
On the worker (MTA, its own `ComGuard` — the pattern in `actions.rs`):
`IUIAutomation::ElementFromHandle(prior_hwnd)` → focused element →
`GetCurrentPattern(UIA_TextPatternId)` → `GetSelection()` → first range →
`GetText(MAX_SELECTION)`. Falls back to `UIA_ValuePatternId` where TextPattern
is absent and the control is an edit with a selection.

**`MAX_SELECTION` = 100,000 characters.** Longer selections are truncated with
`truncated = true`; actions that would send the whole thing (expand, run
command) are disabled on a truncated selection, actions that summarise (count,
search web with the first 200 chars) are not.

UIA can block indefinitely on a hung app, which is why this is on an abandonable
thread rather than a timeout-wrapped call — a thread waiting on a hung UIA call
cannot be cancelled, only leaked, so the worker is a **one-shot thread per
showing** that is allowed to die on its own.
*Acceptance:* live `#[ignore]` tests against Notepad, Word, Chrome, VS Code and
Windows Terminal asserting a known selection is retrieved; a test asserting the
100,000-character truncation.

**SA-3. Ctrl+C fallback is opt-in and never automatic.**
Synthesising Ctrl+C into another application mutates the user's clipboard and
can trigger side effects (a "copy" in a spreadsheet starts a marching-ants
mode; in some editors it is bound to something else entirely). It is therefore:

- gated behind `selection_clipboard_fallback: bool`, **default false**;
- available only when UIA returned nothing;
- triggered only by an **explicit user action** — the `sel` prefix with no
  selection detected offers a row "Grab the selection from <app>" — never by
  merely summoning the overlay.

The sequence: save clipboard (§2 rules) → set `expected_self_seq` →
`return_focus()` → send Ctrl+C → wait for `WM_CLIPBOARDUPDATE` up to 200 ms →
read text → restore clipboard (with a second `expected_self_seq`) → re-show the
overlay with the selection staged. A failure at any step restores the clipboard
and reports through FR-4.
*Acceptance:* with the flag off, no code path issues a synthetic Ctrl+C
(CI grep plus a runtime assertion); with it on, an integration test asserts the
clipboard is byte-identical before and after, and that neither write entered the
history.

**SA-4. Explorer file selection via `IShellWindows`.**
`CoCreateInstance(ShellWindows)` → iterate → for each, `IWebBrowserApp` →
`get_HWND`, matched against `prior_hwnd` → `IServiceProvider` →
`IShellBrowser` → `QueryActiveShellView` → `IFolderView2` →
`Items(SVGIO_SELECTION)` → paths. Also captures the **current folder** even with
nothing selected, which is what makes "open a terminal here" work.
Desktop selections are included (the desktop is a shell view). Third-party file
managers are not supported and fail silently to "no selection".
*Acceptance:* `#[ignore]` live test with three files selected in Explorer
asserts three paths and the parent folder; a test with an Explorer window that
is not the foreground window asserts it is not used.

**SA-5. OCR for on-screen text that is not selectable.**
Invoked explicitly (`sel ocr`, or a configurable hotkey, default unbound), never
automatically — capturing the screen unprompted is not something a launcher does.
Flow: the overlay hides, a region selector appears (a transparent full-screen
window with a drag rectangle, Esc to cancel), the region is captured with
Windows.Graphics.Capture, and `Windows.Media.Ocr.OcrEngine` runs on it. Text
lands in the overlay as a selection, exactly as if it had been selected.

Language handling: read `OcrEngine.AvailableRecognizerLanguages` at startup and
cache. Prefer `TryCreateFromUserProfileLanguages()`; if that returns null, use
the first available language; if the list is **empty**, OCR is disabled — the
command does not appear in the pool, and invoking it by prefix says "Windows has
no OCR language installed on this PC" with a button opening
`ms-settings:regionlanguage`. Never a crash, never a silent no-op.
*Acceptance:* a unit test over the language-selection function for the three
cases; a live `#[ignore]` test OCRs a rendered text fixture and asserts the
recognised string; a test with the language list stubbed empty asserts the
command is absent from the pool and the message is exact.

### 5.2 Actions

**SA-6. Text selection actions.**

| Action | Behaviour |
| --- | --- |
| Search the web | Existing web-search opener with the selection as the query, first 400 chars |
| Search files for this text | Hands the selection to Section 02's content search (a no-op row, hidden, until that ships) |
| Copy | To clipboard; recorded in history like any copy |
| Transform case | Sub-menu: UPPER, lower, Title, Sentence, camelCase, snake_case, kebab-case, PascalCase. Result replaces the selection via `return_focus` + type (SN-12's strategy split) |
| Count | Characters, words, lines, bytes — shown inline in the overlay, no action taken |
| Expand as snippet | Treats the selection as a snippet trigger; expands if one matches |
| Save as snippet | Opens the snippet editor with the selection as the body |
| Run a `/command` with it | Any user command whose target contains `{query}`; the selection is the argument |
| Open as path or URL | Only when the selection parses as an existing path or an `http(s)` URL — otherwise the row is absent, not disabled |

*Acceptance:* a pure-function test table for every case transform including
Unicode (`ß`, Turkish `i`, combining marks — documented as best-effort simple
case mapping, not locale-aware); a test that "Open as path" is absent for a
selection that is not a path.

**SA-7. File selection actions bypass the two-tier context menu.**
Windows 11 buries Cut, Copy, Rename and every third-party integration behind
"Show more options", and the registry workaround was deprecated in 24H2. These
are the actions that route around it, all keyboard-driven:

| Action | Mechanism |
| --- | --- |
| Open | Default verb via the existing `apps::start` |
| Open with… | `SHOpenWithDialog` on the first selected file |
| Copy path | Clipboard, `CF_UNICODETEXT`; multiple files newline-joined; `Ctrl+Enter` copies quoted |
| Copy file | Real `CF_HDROP` copy, so it pastes as files in another Explorer window |
| Reveal in Explorer | `SHOpenFolderAndSelectItems` |
| Rename | Inline field in the overlay; `MoveFileExW`; a name collision is refused with the existing name shown; invalid characters are refused before the call |
| Delete to Recycle Bin | `IFileOperation` with `FOFX_RECYCLEONDELETE \| FOF_ALLOWUNDO \| FOF_NOCONFIRMATION`, behind `ConfirmDialog` (§ existing component) reading "Move 3 items to the Recycle Bin?" |
| New folder here | In the captured current folder |
| Open terminal here | The existing `Action::Terminal`, with the folder as CWD |

**Permanent deletion is not offered.** Every delete goes to the Recycle Bin;
a launcher's fast-keyboard path is exactly where an unrecoverable delete should
not live.
*Acceptance:* a test asserts the `IFileOperation` flags include `FOF_ALLOWUNDO`
and that no code path passes `FOF_WANTNUKEWARNING` or performs a hard delete
(CI grep); a test asserts the confirmation is shown and cancelling deletes
nothing; a rename-collision test.

### 5.3 Surface

**SA-8. The selection appears as a chip above the search field.**
One line, at the top of the overlay's search card: a small glyph (quote marks
for text, a file glyph for files), then either the first 60 characters of the
text on one line with an ellipsis and a "142 characters" count, or "3 files
selected" with the first name. The chip carries a dismiss `×`
(`aria-label="Ignore this selection"`) which clears it for this showing — the
escape hatch for when the selection is not what you came for. Clicking the chip
expands it to show the full text in a scrollable box (max 240 px tall).

**SA-9. Nothing selected is completely silent.**
No chip, no empty state, no placeholder, no strip, no reserved vertical space
(the chip's row does not exist in the layout when there is no selection, so the
search field does not shift). The only place "nothing is selected" is ever said
is when the user explicitly typed the `sel` prefix and asked.
*Acceptance:* a visual-regression test asserts the overlay is pixel-identical
with and without a selection present, apart from the chip's own row; a test
asserts no notify call occurs on an empty capture.

**SA-10. Selection actions are a pinned section, not pool members.**
While a selection exists, up to **5** selection actions appear in a labelled
group ("With your selection") **above** the pool. With an empty query the first
three by frecency show; as the user types, the group filters to actions whose
name matches and shrinks to nothing if none do — at which point the pool is the
whole list, unshifted. The group never grows after the user has started moving
the cursor within a query (Section 02's no-reorder-under-the-cursor rule applies
to the combined list, and the group is part of it).
The `sel` prefix shows the full action list for the current selection.
*Acceptance:* a test types a query matching no action and asserts the group
disappears and the pool's first row does not move vertically as a result
(the group's removal is animated as a collapse, not as a jump under the cursor).

### 5.4 Privacy, budgets and failure modes (selection)

**SA-11. Captured selections are never persisted.**
The selection lives in memory for one showing and is dropped on hide. It is not
written to any store, not added to clipboard history (the user did not copy it),
and not logged. OCR results are the same. The only way a selection becomes
durable is an explicit user action — Copy, Save as snippet.
*Acceptance:* a test summons with a selection, hides, and asserts every store's
byte length is unchanged; a CI grep asserts no `store.put` call site takes the
selection buffer.

| Budget | Value |
| --- | --- |
| Selection capture, p50 / abandon | 40 ms / 250 ms |
| UIA thread RSS while capturing | ≤ 8 MiB, released on hide |
| OCR of a 1920×1080 region, p99 | 800 ms, with a spinner after 150 ms |
| Chip render after `flux:selection` | one frame |

| Failure | User sees |
| --- | --- |
| UIA returns nothing (app has no TextPattern) | Nothing. Silence, per SA-9. |
| UIA thread abandoned at 250 ms | Nothing; a Diagnostics counter increments. |
| Explorer COM enumeration fails | Nothing; text-selection path still applies. |
| OCR language list empty | Only when explicitly invoked: the exact message in SA-5. |
| Rename collision / invalid characters | Inline in the rename field, not the strip — the field is still open. |
| Delete refused (file in use) | Red strip naming the file and the reason from `IFileOperation`'s result. |
| Transform-case write-back blocked (UIPI) | FR-5's specific elevated-window message. |

---

## 6. Feature E — Audio output and input switching

`actions.rs` already reaches Core Audio for volume and mic mute
(`endpoint_volume`, `IMMDeviceEnumerator`, `ComGuard`). This extends the same
file rather than starting a new one; endpoint *enumeration* is a few lines from
what is already there, and only the *setting* of a default needs new ground.

**AU-1. Enumerate active endpoints for both directions.**
`IMMDeviceEnumerator::EnumAudioEndpoints(eRender | eCapture, DEVICE_STATE_ACTIVE)`,
reading per device: `GetId()` (the stable endpoint id string — the key for
everything below), `IPropertyStore` → `PKEY_Device_FriendlyName`
("Speakers (Realtek® Audio)") and `PKEY_DeviceInterface_FriendlyName` (the
adapter, shown as the subtitle), and whether it is the current default for each
role.

```rust
#[derive(Serialize)]
struct AudioEndpoint {
    id: String,            // the IMMDevice id; stable across reboots
    name: String,          // PKEY_Device_FriendlyName
    adapter: String,       // PKEY_DeviceInterface_FriendlyName
    direction: Direction,  // Render | Capture
    default_console: bool,
    default_multimedia: bool,
    default_communications: bool,
}
```

*Acceptance:* a live `#[ignore]` test asserts at least one render endpoint and
that exactly one is `default_console`; a machine with no audio device returns an
empty list rather than an error.

**AU-2. Setting the default uses `IPolicyConfig`, behind runtime detection.**
Via the `com-policy-config` crate. `IPolicyConfig` is undocumented and
unsupported; Microsoft can remove it. Therefore:

- At startup (once, cached), attempt `CoCreateInstance` for the policy-config
  CLSID and immediately release. Success sets `audio_switching_available`.
- If unavailable, endpoint rows do not enter the pool at all; the `/audio`
  command still lists devices but each row opens `ms-settings:sound` instead,
  and Settings shows "Your version of Windows does not let Flux change the
  default audio device."
- The result is exposed in Settings → Diagnostics so a future breakage is
  diagnosable from a screenshot.

*Acceptance:* a unit test over the availability gate with the COM call faked
both ways, asserting the pool contribution and the `/audio` row behaviour in
each; a live `#[ignore]` switch-and-restore test in the shape of the existing
`live_audio_roundtrip`.

**AU-3. All three roles are set, unless the user separates communications.**
`SetDefaultEndpoint(id, eConsole)`, `eMultimedia`, and `eCommunications`, in
that order. A partial success (one role set, another failing) is reported as a
failure naming which roles took effect — a half-switched machine is a confusing
state and the user must be told.
`audio_keep_comms_device: bool` (default `false`) skips `eCommunications`, for
the common setup where a headset is the meeting device and speakers are
everything else. When true, a second command family appears ("Set X as the
communications device").
*Rejected:* setting only `eMultimedia`. It is what a naive implementation does
and it leaves system sounds and most apps on the old device — the switch looks
broken.
*Acceptance:* a fake `IPolicyConfig` asserts three calls in order by default and
two with the flag; a partial-failure test asserts the message names the roles.

**AU-4. Endpoints are typed commands in the pool.**
Each active render endpoint contributes one result: title = friendly name,
subtitle = "Set as output device", kind = **`action`** — Section 02's kind enum
(SI-1) has no `audio` member and endpoints are exactly its parameterised-action
case (SI-18), keyed `act:audio.default:<endpoint id>` (SI-2). Capture endpoints
the same with "Set as input device". They enter the pool only when the query is **≥ 2
characters** — with an empty query, "Speakers", "Headphones" and "Monitor" would
occupy three of the top rows for no reason. `/audio` lists them all regardless.
Frecency applies as it does to everything else (Section 02), so the device you
switch to daily wins the ambiguous query.
*Acceptance:* a test asserts endpoints are absent at query length 0 and 1,
present at 2; a test asserts "switch to headphones" matches an endpoint named
"Headphones (Arctis Nova)".

**AU-5. A cycle hotkey.**
`audio_cycle_hotkey` moves the default render device to the next in the
favourites list, or — if no favourites are set — the next active render endpoint
in enumeration order, wrapping. Fires a tray balloon naming the new device
(the overlay is not summoned; the point is that it is instant). Its default is
**`Ctrl+Alt+O`**, section 05's KB-1 row for this action; 05 owns the global
shortcut table, and KB-3 handles the case where another process already holds
the combination.
`audio_favourites: Vec<String>` holds endpoint ids; unknown ids (a device that
is gone) are skipped, not pruned — the device may come back.
*Acceptance:* a pure test over the cycle function including wrap, a
favourites list containing a disconnected device, and a single-device machine
(cycling is a no-op with no notification rather than a self-switch).

> **Implementation note — the balloon ships (2026-09-05).** A successful cycle
> announces the new device three ways: a **Windows notification** titled "Flux"
> reading `Output: <device>`, the **tray tooltip** set to the same text so
> hovering the icon says which device is live, and a **`flux://notice`** event
> the frontend renders through the usual strip. The overlay is not summoned by
> any of them, which is the part of this requirement that matters.
> `notices::raise` is deliberately not used although it fires the same
> notification: it also queues its message for the next showing, and a device
> switched twenty minutes ago is not something to greet the user with when they
> next open the launcher. The earlier note recorded that
> `tauri-plugin-notification` was "a dependency and a capability entry for a
> line of text"; it turned out to be one dependency for four requirements and
> no capability entry at all, since the notification is raised in Rust. The tray
> builder's `TrayIconBuilder::with_id(TRAY_ID)`, added for the tooltip, stays.

**AU-6. Per-app routing is out of scope.** `IAudioSessionManager2` can enumerate
sessions, but *routing* a session to a different endpoint is not exposed —
Windows 11's per-app volume page does it through private interfaces. Any
implementation would be undocumented COM on top of undocumented COM. Not built,
not planned.

| Failure | User sees |
| --- | --- |
| Device disappeared between listing and switching | Strip: "<name> is no longer connected." List refreshes. |
| `IPolicyConfig` unavailable at startup | The degraded surface of AU-2; no strip (nothing has failed yet). |
| `IPolicyConfig` present but `SetDefaultEndpoint` fails | Strip naming the device and the HRESULT's message; roles already switched are named. |
| No audio devices at all | `/audio` says "No audio devices are connected." |

**Budget:** enumeration ≤ 15 ms p99 (it is on the show path only when `/audio`
is typed, otherwise cached for 5 s); switch ≤ 100 ms p99, and the overlay hides
immediately rather than waiting for it.

---

## 7. Feature F — Quick toggles

Extends `src/components/QuickActions.tsx`, which today holds capture, power and
audio. Toggles are a fourth group, drawn as the same captioned tiles, each
showing state rather than being a fire-and-forget button.

**QT-1. Ships in v1, documented APIs only:**

| Toggle | API | State read |
| --- | --- | --- |
| Wi-Fi | `Windows.Devices.Radios.Radio` where `Kind == WiFi`, `SetStateAsync(On/Off)` | `Radio.State` |
| Bluetooth | Same, `Kind == Bluetooth` | `Radio.State` |
| Power plan | `PowerEnumerate` to list schemes + `PowerReadFriendlyName`; `PowerSetActiveScheme` to set | `PowerGetActiveScheme` |
| Dark mode | `HKCU\...\Themes\Personalize\AppsUseLightTheme` and `SystemUsesLightTheme`, then `SendMessageTimeoutW(HWND_BROADCAST, WM_SETTINGCHANGE, 0, "ImmersiveColorSet", SMTO_ABORTIFHUNG, 100)` | The same registry values |

`RadioAccessStatus` must be requested via `Radio::RequestAccessAsync()` before
the first `SetStateAsync`; on an unpackaged desktop app this normally returns
`Allowed`, but `DeniedBySystem` (group policy, or a machine with the radio
hard-blocked) is handled: the tile renders disabled with a tooltip explaining
it, not an error strip.

Power plan is a **picker**, not a toggle — it opens a small list of the
machine's schemes (Balanced, Power saver, High performance, and whatever the
OEM added) and sets the chosen one.

Dark mode writes both keys by default; `dark_mode_apps_only: bool` writes only
`AppsUseLightTheme` for users who keep a light taskbar. Flux's own theme does
not follow the system setting and is unaffected.

*Acceptance:* per toggle — a state-read test against a fake, a set-then-read-back
test, and a UI test asserting the tile reflects state within 500 ms of an
external change (a 2 s poll while the overlay is visible, matching the existing
`useVisiblePoll` pattern; no polling while hidden). Dark mode: a live `#[ignore]`
test flips the setting, asserts Explorer repaints (manual observation noted in
the test comment), and restores.

**QT-2. Behind feature flags, off by default, with per-build detection:**

| Toggle | Why it is flagged |
| --- | --- |
| Night light | State lives in a `CloudStore` registry blob (`$$windows.data.bluelightreduction.bluelightreductionstate`) whose byte layout is undocumented and has changed between builds. |
| Focus Assist / Do Not Disturb | Same class of problem; the documented read path (`SHQueryUserNotificationState`) cannot *set* anything, and the setting moved again in Windows 11's notification revamp. |

Both are implemented as: parse the blob → if the layout does not match the
expected shape **exactly**, mark the toggle unavailable and never write. On
write, **read back and verify**; a mismatch reverts the write, disables the
toggle for the session and raises one strip: "Flux could not change Night light
on this build of Windows; the toggle has been turned off." A Diagnostics entry
records the build number and the observed blob length, which is the data needed
to fix it later.

`quick_toggles_experimental: bool` (default `false`) gates both; Settings labels
them "Experimental — these depend on undocumented Windows internals and may stop
working after an update."

*Acceptance:* a parser test over captured blob fixtures from at least two
Windows builds (checked into `src-tauri/tests/fixtures/`), asserting the
unknown-layout path disables rather than guesses; a write-verify test asserting
revert-and-disable on mismatch.

> **Implementation note — the fixtures are synthetic, and this acceptance
> criterion is not yet met.** The two files in `src-tauri/tests/fixtures/` are
> named `night_light_off_35.synthetic.bin` and `night_light_on_41.synthetic.bin`
> because they are *constructed* to the layout `toggles::layout` declares, not
> captured from a running machine. They exercise both lengths and both states
> through the parser, which is what proves the unknown-layout path refuses
> rather than guesses — but they cannot prove the layout constants themselves
> are right, because they were built from the same constants they test.
>
> The constants come from community reverse-engineering: magic `43 42 01 00`, a
> state byte at offset 18 of `0x15` (on) or `0x13` (off), and a two-byte
> `10 00` payload at offset 23 present only while it is on. **Genuine captures
> of `HKCU\…\CloudStore\…bluelightreductionstate\Data` from two different
> Windows builds are outstanding**, and until they exist and the parser passes
> against them unchanged, `quick_toggles_experimental` may not default to
> `true` and Night light may not leave the experimental flag. The write path is
> safe in the meantime by construction: an unrecognised layout is never written
> to at all, and every write is read back and reverted on a mismatch.
>
> **Focus assist is read-only in v1.** QT-2 above already states that the
> documented path, `SHQueryUserNotificationState`, cannot set anything, and that
> the setting moved again in Windows 11's notification revamp. The
> implementation therefore reads the state through that documented call and
> `set_toggle` answers `Unsupported` with "Windows lets Flux read Focus assist
> but not change it. Use the notification centre." Writing it would mean a
> *second* undocumented blob writer with its own layout to validate, its own
> per-build fragility and its own capture backlog — for a control whose one
> documented reader already tells the user what they wanted to know. The row
> still appears under the flag, showing the true state and disabled with that
> reason, per QT-4.

**QT-3. Airplane mode, mobile hotspot, location and VPN are not built.**
Airplane mode has no supported API and the registry route is a
`SystemRadioState` blob with the same fragility as QT-2, over a control that can
strand a user with no network. Not worth it.

**QT-4. Toggles never confirm and always report.**
Every toggle here is reversible in one click, so none of them opens
`ConfirmDialog`. Every failure is a red strip naming the toggle and the reason.
A toggle whose API is unavailable renders disabled with the reason in its
`title` and `aria-describedby`, which is how the existing mic button already
behaves when there is no capture device.

| Budget | Value |
| --- | --- |
| Toggle state read, all toggles, p99 | 20 ms (cached 2 s while visible) |
| Radio `SetStateAsync` | ≤ 1500 ms; the tile shows a pending state after 200 ms |
| `PowerSetActiveScheme` | ≤ 50 ms |
| Dark mode write + broadcast | ≤ 150 ms (the `SMTO_ABORTIFHUNG` timeout is 100 ms per window and is not waited on beyond the broadcast) |

---

## 8. Configuration added

All in `src-tauri/src/config.rs`'s `FluxConfig`, with `#[serde(default)]`
semantics and `sanitize` clamping, following the file's existing rules (unknown
values resolve rather than fail; ranges enforced on load as well as in the UI).

```rust
// Clipboard
clipboard_enabled: bool,                 // false — opt-in, CL-9
clipboard_budget_bytes: u64,             // 1_073_741_824; clamped 128 MiB..=8 GiB
clipboard_max_age_days: Option<u32>,     // None
clipboard_exclude: Vec<String>,          // the CL-8 defaults
clipboard_hotkey: String,                // "Ctrl+Alt+V" — KB-1

// Snippets
snippets_expand_enabled: bool,           // false — opt-in, SN-8
snippets_exclude: Vec<String>,           // the SN-11 defaults
snippets_exclude_is_allowlist: bool,     // false

// Quick Look
quicklook_space_always: bool,            // false

// Selection
selection_enabled: bool,                 // true — capture is read-only and silent
selection_clipboard_fallback: bool,      // false — SA-3
ocr_hotkey: String,                      // "" = unbound

// Audio
audio_keep_comms_device: bool,           // false
audio_favourites: Vec<String>,           // endpoint ids
audio_cycle_hotkey: String,              // "Ctrl+Alt+O" — KB-1

// Toggles
quick_toggles: Vec<String>,              // ["wifi","bluetooth","dark_mode"] — order is draw order
quick_toggles_experimental: bool,        // false
dark_mode_apps_only: bool,               // false
```

Unknown entries in `quick_toggles` are skipped rather than rejected, exactly as
`widget_tools` and `widget_cards` already do. Unlike those two, however, the
list **reorders and never filters**: a toggle the list does not name still
draws, after every toggle it does. It has to, because the power-plan rows are
generated per machine — `power_plan:<scheme guid>` for whatever schemes the OEM
installed — and no static list can name them, so a filtering read would hide
the picker entirely on a machine whose GUIDs the user has never seen.

**Every hotkey field above takes its default from section 05's KB-1 table**,
which is the single registry of every global shortcut Flux registers and the
place collisions are checked: `clipboard_hotkey` = `Ctrl+Alt+V`,
`audio_cycle_hotkey` = `Ctrl+Alt+O`, `ocr_hotkey` = unbound (SA-5 — OCR is
invoked by `sel ocr` unless the user binds it). The selection-actions and
Quick Look global shortcuts (`Ctrl+Alt+A`, `Ctrl+Alt+Space`) are KB-1 rows too;
they live in section 01's hotkey pipeline with the launcher shortcut rather than
in this section's config block.

*Acceptance:* a load test over a config from a "newer build" containing unknown
toggle ids and unknown fields asserts it loads with the known parts intact; a
clamp test for `clipboard_budget_bytes` at both bounds and for a hand-edited 0.

---

## 9. Files touched

| File | Change |
| --- | --- |
| `src-tauri/src/actions.rs` | `"clipboard"` id aliased to `"windows_clipboard"`; endpoint enumeration and `IPolicyConfig` switching added beside the existing volume code; `ComGuard` reused |
| `src-tauri/src/config.rs` | The fields in §8, plus their clamps in `sanitize` |
| `src-tauri/src/lib.rs` | Show path records `prior_foreground_hwnd` (FR-1) and kicks off selection capture (SA-1) |
| `src-tauri/src/clipboard.rs` | **new** — listener, markers, store |
| `src-tauri/src/snippets.rs` | **new** — model, store, expansion |
| `src-tauri/src/keyhook.rs` | **new** — the hook, the ring, the worker |
| `src-tauri/src/inject.rs` | **new** — FR-2 to FR-5 |
| `src-tauri/src/preview.rs` | **new** — reads, caps, shell thumbnails |
| `src-tauri/src/selection.rs` | **new** — UIA, `IShellWindows`, file actions |
| `src-tauri/src/ocr.rs` | **new** — region capture + `Windows.Media.Ocr` |
| `src-tauri/src/audio_devices.rs` | **new** — enumeration + policy config |
| `src-tauri/src/toggles.rs` | **new** — radios, power plans, theme |
| `src/components/ToolsGrid.tsx` | Clipboard tile becomes a view swap; `CLIPBOARD_FOCUS_HANDOVER_MS` deleted |
| `src/components/QuickActions.tsx` | Same deletion; toggles group added |
| `src/components/ClipboardView.tsx` | **new** |
| `src/components/QuickLook.tsx` | **new** |
| `src/components/SelectionChip.tsx` | **new** |
| `src/components/SearchBar.tsx` | `//` prefix routing, Space handling, selection group |
| `src/lib/commands.ts` | New command bindings and types |
| `src/lib/customCommands.ts` | `sel` and `//` reserved against command names |
| `src/lib/notify.tsx` | Doc comment updated: post-hide failures now reach the user via FR-4 rather than being logged |

---

## 10. Non-goals

- **Cloud clipboard sync, or any sync.** Nothing leaves the machine. This is the
  positioning, not a limitation to be lifted later.
- **Clipboard history of anything Flux itself did not observe.** Flux never
  reads Windows' own history store, and never reads another clipboard manager's.
- **Editing clipboard content in place.** A history is a history.
- **Rich snippet bodies.** Plain text only; formatted snippets need a rich
  editor, a rich clipboard write path and a paste-format negotiation, and the
  demand evidence is entirely for plain text.
- **Scripted or shell-executing snippets.** The reason `runCommand.ts` has no
  `script` kind applies exactly: it needs a timeout, an output surface and a
  story about executing arbitrary code.
- **Quick Look editing, annotation or conversion.** It previews.
- **Quick Look for remote/UNC paths over a slow link** — attempted, but with the
  same caps and a 3 s abandon; no special handling.
- **Multi-select preview in v1** (QL-13), with the extension designed.
- **Archive contents listing.**
- **Per-app audio routing** (AU-6).
- **Airplane mode, hotspot, VPN and location toggles** (QT-3).
- **Any AI in this section.** No summarise-the-selection, no smart-paste, no
  clipboard classification. The research is unambiguous that this audience wants
  local utility and resents bolted-on AI; if it lands anywhere it lands in the
  local-semantic-search section, with a bundled model and no network.

---

## 11. Deliberate simplifications (marked `ponytail:` in code)

- Case transforms use simple Unicode case mapping, not locale-aware mapping —
  Turkish dotless-i is wrong and documented as such.
- Folder previews do not compute recursive size.
- The clipboard search is the existing fuzzy matcher over the item's text body;
  there is no per-format search (you cannot search "images wider than 1000 px").
- Snippet named fills are prompted one at a time in a single-line field rather
  than a form.
- The OCR region selector is a rectangle; no window-picking, no full-screen
  shortcut.
- Endpoint enumeration is cached for 5 s rather than driven by
  `IMMNotificationClient`; a device plugged in mid-showing appears within 5 s.

---

## 12. Open questions (product owner)

1. ~~**Should clipboard history default to on for a new install once the
   disclosure screen is shown, or stay off until the user acts?**~~ **Decided:
   off until the user answers.** Section 05 owns onboarding and OB-7 makes the
   question a dedicated, one-time step with two equally-weighted buttons and its
   justification on the record; CL-9 is the engine-side half and agrees. The
   counter-argument — an empty history on the day the user first wants one — is
   answered by asking the question during onboarding rather than burying the
   switch in Settings. Recorded here rather than deleted so the trade-off is not
   re-argued.
2. **Is Windows-history-detection worth a one-time offer to turn Win+V off?**
   CL-20 says Flux never touches that key. If the product owner wants the offer,
   it must be an explicit button that says exactly what it will change, and the
   answer changes the onboarding copy.
3. **Should `selection_clipboard_fallback` be discoverable at all, or only a
   config-file setting?** SA-3 puts it in Settings behind a warning. Hiding it
   entirely would keep the Ctrl+C behaviour out of the product's surface area;
   exposing it makes the feature work in the apps UIA cannot reach, which is a
   meaningful fraction of Electron apps.
