# Overlay Ranking and Recents — Design Spec

Date: 2026-08-23
Status: approved
Repo: C:\spy\contol-hud (Flux v0.1.0)

## What this is

Three changes to the Ctrl+Space overlay, in dependency order:

1. **The fuzzy scorer stops producing ties**, which is what actually buries the
   app you meant under one you have never opened.
2. **Frecency starts working again.** Four entries in the real `usage.json` are
   stored under a key format nothing can read, so the launch history that is
   supposed to break ties is partly invisible.
3. **Recents broaden** from files to apps, folders and files in one list.

`PinnedGrid` and `Alt+1-9` are untouched. The launch bar the request asked for
already exists — it is `PinnedGrid`, sitting directly below the search, its
tiles launchable by position.

## The findings this rests on

Measured against the real machine on 2026-08-23: the live 230-app index (137
Start Menu shortcuts, 93 packaged), the 40 newest entries in Explorer's Recent
folder, and the live `usage.json`. Read-only; nothing under
`%APPDATA%\com.flux.launcher` was modified.

### Files are not burying apps

Across nine realistic queries, exactly one file appeared anywhere in the
results. The premise the work started from — "apps should rank above files" —
describes a problem this launcher does not have. Apps already dominate.

### Apps bury apps, because the scorer ties constantly

```
"chr"    total  fuzzy  boost
  22      22     0.0   Character Map
  22      22     0.0   Chartlog · Journal
  22      22     0.0   Google Chrome        ← three-way dead tie

"code"
  28      28     0.0   Crop Images: Adobe Express Photos   ← ranked first
  28      28     0.0   Visual Studio Code
```

`fuzzy.ts` scores +2 per matched character, +8 at a word boundary, +4 for a
character adjacent to the previous match. There is no penalty for the distance
between matched characters and no bonus for matching at the start of the name,
so `c-o-d-e` scattered across "CrOp images: aDobe Express" scores exactly what
"Visual Studio **Code**" scores.

When totals tie, `Array.prototype.sort` is stable, so the winner is whichever
came first in an index sorted alphabetically. That is the whole tiebreak today.

### Frecency cannot break those ties, for two separate reasons

**Four keys are orphaned.** `appKey(path)` builds `app:${path}`, but these four
entries are stored bare and can never be looked up:

| launches | key | `app:` twin |
| --- | --- | --- |
| 9 | `C:\ProgramData\...\Start Menu\Programs\Video` | none — invisible |
| 6 | `OpenAI.ChatGPT-Desktop_...!ChatGPT` | yes, count 2 — history split |
| 4 | `Claude_pzs8sxrjxfjjc!Claude` | none — invisible |
| 3 | `Microsoft.BingWeather_...!App` | yes, count 1 — history split |

Claude has four recorded launches and receives a boost of zero. It reads as a
key-format change that never migrated the existing file.

**And the boost is too small anyway.** `BOOST_CAP` is 8, but with these counts
the actual boosts are 1–3 against ties of 22–28. Repairing the keys alone does
not change the ordering of any query tested.

### Recents throw away more than they keep

Of the 40 newest entries in Explorer's Recent folder: 18 files, **15 folders**,
7 dead links. `recent.rs` drops directories at `parse_recent` — *"neither
belongs in a recent files list"* — so more than a third of recent activity never
reaches the frontend.

### Caveat on the numbers above

The app index used for measurement came from `Get-StartApps`, whose `AppID` for
desktop apps is not the `.lnk` path `apps.rs` stores. Key lookups for individual
desktop apps in that harness are therefore unreliable, and the ChatGPT and
Chrome rows should not be read as proof about those specific keys. Two findings
do not depend on the harness at all and are load-bearing here: the tie evidence,
which is pure scoring over names; and the four orphaned keys, which were read
directly out of the real `usage.json`. The Claude entry matches its bare key
character for character.

## 1. The scorer

`score()` in `src/lib/fuzzy.ts` gains three things:

- **A gap penalty.** Subtract for the distance between consecutive matched
  characters. A match spread across a long name scores below a tight one.
- **A start-of-name bonus**, distinct from the existing word-boundary bonus. A
  name beginning with the query is a better answer than one matching in its
  third word.
- **Length folded into the score**, not applied afterwards. For the same match,
  a shorter name scores higher. Keeping it inside `score()` rather than as a
  sort-time comparator means it is one number the fixture test can inspect, and
  it leaves exactly one tiebreak outside the scorer (kind, section 3).

Both existing passes — greedy and boundary-preferring — keep running and the
better result still wins. The change is to how a completed match is valued, not
to how one is found.

**The full ordering, stated once so the three sections cannot drift:**

1. fuzzy score (now including gap penalty, start bonus and length)
2. plus the frecency boost — the two share one unit, as they do today
3. ties broken by kind: app, then file, then folder
4. anything still level keeps its input order, as `sort` is stable

Ordering must never again fall through to alphabetical index position, which is
what step 3 exists to prevent.

**Tuning is empirical, not theoretical.** The constants are chosen by running
the real index and adjusting until the pinned expectations below pass. Scores
are unnormalised integers today and stay that way; frecency is blended into the
same units and normalising would silently rescale the boost.

## 2. Frecency

**Migrate on load.** `usage::load` gains a `migrate` step beside the existing BOM
strip, in the same shape as `config::sanitize`. Any key that is not `web` and
carries none of the known prefixes — `app:`, `file:`, `tool:` — is an app key
written by an older build and is rewritten to `app:${key}`. Where both forms
exist the counts add and the newer `last_used_ms` wins.

No separate write path. `load` is called inside `record_at`'s
read-modify-write, so the repaired map is persisted the next time anything is
launched. The migration is idempotent, so running it on every load is harmless.

The prefix list is the one fact this depends on: a namespace added later must be
added there too, or its keys will be rewritten as app keys. The list lives next
to the migration with a comment saying so.

**Then re-tune the boost.** With the keys repaired, `BOOST_CAP` and the shape of
`boost()` are adjusted so that a genuinely frequent app outranks a same-scoring
one that has never been opened. The specific values come from the fixture test
below, not from this document.

## 3. Kind as the only tiebreak outside the scorer

Step 3 of the ordering above. When score plus boost is otherwise level, order by
kind: app, then file, then folder.

This is deliberately the weakest signal in the stack, and the reason is
recorded in `buildResults.ts`: the original apps-then-tools-then-files order was
an artifact of three sources being built separately, and merging them into one
pool was a deliberate fix. A hard tier would undo that. Applying kind only to
genuine ties gives the requested apps-first behaviour without letting a barely
matching app beat a file the user clearly meant.

## 4. Recents broaden

**Rust.** `parse_recent` stops returning `None` for directories. `RecentFile`
gains `kind: "file" | "folder"`, serialised as a plain lowercase string like
every other enum crossing this bridge. Dead links are still dropped.

`LIMIT` rises from 20 to 30. On the machine measured, keeping folders takes the
survivors of a 40-entry scan from 18 to 33 — an 83% larger list — so the old
cap would now be reached by roughly the same span of history the user could see
before. 30 is a starting value, chosen to keep `PROBE_CEILING` meaningful rather
than from a measurement; the mixed list is worth looking at once before it is
settled.

**Frontend.** `RecentFiles` becomes `Recent` and merges three sources:

- **Recent apps** — `usage.json` joined against the app index, ordered by
  `last_used_ms`. No new backend: the overlay already fetches both.
- **Recent folders** and **recent files** — from the broadened `recent.rs`.

One list, newest first, each row carrying an icon that marks its kind. The card
keeps its existing 46vh cap and internal scroll.

Opening a folder goes through `openPath`, exactly as a file does — the shell
already treats a directory as something to open.

**No filter chips.** A mixed list ordered by recency may read perfectly well,
and chips are a control the user has to notice, learn and keep using. They are
the first thing to add if the list turns out noisy, and they are out of scope
until it does.

## Testing

**A fixture regression test, from the real machine.** The measurement harness
becomes a checked-in test: the 230-app index and a copy of `usage.json` as JSON
fixtures under `src/lib/__fixtures__/`, with the expected top result pinned per
query — `code` → Visual Studio Code, `chr` → Google Chrome, `cla` → Claude,
`vs` → Visual Studio Code. It fails against today's code, which is what makes it
worth keeping.

The fixture is a snapshot of one machine and will drift from it. That is
acceptable and intended: its value is as a fixed corpus that makes scoring
changes comparable, not as a description of the current install.

**Unit tests** for `migrate` in Rust: a bare key with no twin, a bare key with a
twin whose counts must add, a `web` key left alone, an already-migrated file
that is unchanged.

**Component tests** for `Recent` using the harness added on 2026-08-23:
folders and apps appear, kinds are marked, ordering is by recency.

## Out of scope

- **Filesystem search.** Search still covers only recently-used files. Making
  it find anything on disk needs the Windows Search index or one of our own,
  and belongs in its own spec. `buildResults` already takes its sources as a
  list, so adding one later is additive.
- **`PinnedGrid` and `Alt+1-9`**, unchanged.
- **A second modifier for launching recents from the keyboard.** Considered and
  dropped: `Alt+1-9` is the advertised shortcut and a second set of digit keys
  is a second thing to learn for a list that changes under you.

## Rejected alternatives

Recorded so they are not re-litigated.

- **A hard apps-above-files tier.** What was originally asked for. Cheap, and it
  does nothing: "Crop Images" outranking "Visual Studio Code" for `code` is two
  apps, so a kind tier cannot separate them. It would also undo a deliberate
  earlier fix.
- **Replacing the scorer with `fzf-for-js`**, which the ponytail comment atop
  `fuzzy.ts` names as the upgrade path. Battle-tested, but it re-ranks every
  query at once, so there is no way to tell an intended improvement from a
  regression — and the defect here is specific and measurable.
- **Bucketing by score, then sorting each bucket by kind, frecency and length.**
  Predictable, but it leaves "Crop Images" scoring 28 for `code` and rearranges
  the symptom.
- **A compact recents strip replacing or preceding the recents card.** Either
  duplicates files across two surfaces or shows far fewer recents than the
  current card does.
- **Filter chips on the recents list.** See above; deferred, not refused.

## Risks

- **Result order changes visibly**, including for queries that work today. The
  fixture test bounds this by pinning the cases that matter, but it cannot
  enumerate every query.
- **Scorer constants are tuned against one machine's index.** A corpus of 230
  apps is enough to expose ties; it is not enough to prove general ranking
  quality.
- **The migration rewrites keys it cannot fully verify.** A bare key that was
  never an app key would be rewritten as one. Every bare key in the real file is
  an app, and the alternative — leaving them unreadable — is the bug being fixed.
