# Search Improvements — Design Spec

Date: 2026-08-21
Status: approved
Repo: C:\spy\contol-hud (Flux v0.1.0)

## What this is

The first of four sub-projects adding features to Flux. It changes one thing —
the search result pipeline — in three ways:

1. **Frecency ranking.** Results are ordered by how well they match *and* how
   often and recently you have launched them.
2. **UWP/Store apps** appear in search alongside Start Menu apps.
3. **A web-search fallback** appears when nothing else matched.

The other three sub-projects — custom commands, window snapping, clipboard
history — are separate specs and are out of scope here.

## The ranking change

Today `SearchBar.tsx` builds three lists independently — apps fuzzy-ranked
among apps, tools among tools, recent files among files — slices each to a
per-kind limit, and concatenates them in that fixed order. Nothing is ranked
against anything of a different kind, so a recent file that matches perfectly
always loses to an app that barely matches.

That ordering is an artifact of the three sources being built separately rather
than a deliberate ranking decision, and frecency cannot pay off underneath it:
"the thing I always launch comes first" has to hold across kinds to mean
anything.

**All candidates now merge into one pool and are ranked together.** Result order
will visibly change. The per-kind limits go away; one total limit remains.

Rejected alternatives, recorded so they are not re-litigated:

- *Frecency within each kind, grouping kept.* Smallest change and preserves the
  current feel, but leaves the cross-kind ordering flaw untouched and makes the
  headline feature mostly cosmetic.
- *Merge, but with a fixed bias toward apps.* Hedges both ways and means tuning
  two knobs — the boost weight and the bias — where their effects overlap.

## Usage store

A new `usage.json` in the Tauri app-data directory, beside `flux.config.json`
and the icon cache. Not part of the config, for two reasons: a launch counter
written on every launch would churn a file the user is invited to hand-edit,
and a corrupt usage file must never cost the user their pins and workspaces.

```rust
/// One entry per launchable thing, keyed by the same string the frontend uses
/// as a result key (`app:<path>`, `file:<path>`, `tool:<id>`).
struct UsageEntry {
    count: u32,
    last_used_ms: u64,
}

struct Usage {
    entries: HashMap<String, UsageEntry>,
}
```

Two commands: `get_usage() -> Usage` read once per showing, and
`record_launch(key: String)` which increments the count, stamps the time, and
saves. Saving reuses `config.rs`'s existing write-to-temp-then-rename so a
partial write cannot corrupt it; a corrupt or unreadable usage file logs and
returns empty rather than failing, because losing ranking history is a
cosmetic loss and must never block a launch.

Entries are pruned on save: keep the most recent 500 by `last_used_ms`. The
store otherwise grows forever with every one-off file opened.

## Scoring

One pure TypeScript function, unit-tested, in `src/lib/frecency.ts`:

```
score = fuzzyScore + min(BOOST_CAP, count * decay(ageMs))
```

`decay` steps by age bucket rather than a continuous curve, because buckets are
trivial to test and the precision buys nothing here:

| Age of last use | Weight |
| --- | --- |
| under 1 day | 1.0 |
| under 1 week | 0.7 |
| under 30 days | 0.4 |
| older | 0.15 |

`BOOST_CAP` exists so a heavily-used entry cannot win a query it barely
matches — the failure mode that makes frecency feel broken rather than smart.
The cap is expressed in the same units the fuzzy scorer emits (+8 for a
word-boundary start, +4 consecutive, +2 per matched character), so a cap of
roughly one word-boundary match keeps ties broken by usage while never
overriding a clearly better match.

`record_launch` is called on every successful launch **from the search bar**,
including tools and the web fallback, so ranking reflects everything the bar
can do rather than apps only.

Launches from anywhere else — a pinned tile, `Alt+1`–`Alt+9`, a workspace, a
Mission Control window switch — deliberately do **not** record. Those are not
search results and have their own deliberate ordering, so feeding them into a
ranking they never consult would only inflate counters invisibly. If pinned
launches later turn out to belong in the ranking, adding them is a one-line
change; guessing now is not.

`Usage` is fetched in `Overlay` alongside the app index and recent files, once
per showing, and passed down to `SearchBar` as a prop — the same shape as the
existing lifted fetches, and the reason there is exactly one `useConfig` and one
poll per source in this app.

## UWP / Store apps

`shell:AppsFolder` is the shell's "all applications" list. Enumerating it via
COM (`IShellFolder` over the AppsFolder known folder) yields display names and
AppUserModelIDs.

That folder also contains every Win32 app, so entries must be filtered to
packaged apps only — otherwise every Start Menu shortcut appears twice, once
from the existing `.lnk` scan and once from here. A packaged app's AUMID has
the form `PackageFamilyName!AppId` and contains `!`; a Win32 entry's does not.
That test is a pure function and is unit-tested.

Launching is `explorer.exe shell:AppsFolder\<AUMID>`, which the existing safe
launcher path handles.

Icons are deferred. `systemicons` resolves icons from file paths, and a UWP app
has no exe path to hand it; extracting the logo from the package manifest is a
meaningful piece of work on its own. v1 renders the existing letter avatar for
these entries, marked `ponytail:` with manifest extraction named as the upgrade
path.

`AppEntry` gains a `kind` field distinguishing `win32` from `packaged`, so the
frontend can label them and the launcher knows which path to use.

## Web-search fallback

One result, shown **only when every other source returned nothing**, opening
`https://www.google.com/search?q=<encoded query>` through the existing opener.
Shown-only-when-empty is what keeps it from being permanent clutter at the
bottom of every result list.

The query is URL-encoded. The engine is not configurable in v1.

## Error handling

| Failure | Behaviour |
| --- | --- |
| `usage.json` missing | Treated as empty; every score is its fuzzy score alone. |
| `usage.json` corrupt | Logged, treated as empty, overwritten on next save. |
| `record_launch` fails | Logged; the launch itself still happens. Ranking is never worth failing a launch for. |
| AppsFolder enumeration fails | Logged; search falls back to Start Menu apps only. |
| A UWP launch fails | Surfaced the way other launch failures already are. |

## Testing

TypeScript (pure, vitest):

- `decay` at each bucket boundary, including exactly-1-day and exactly-7-days.
- The boost cap: a high count cannot overtake a clearly better match.
- Merged ordering: a well-matching file outranks a poorly-matching app, which
  is the behaviour change this project is for.
- The web fallback appears only when the other sources are empty.

Rust:

- The packaged-app AUMID filter: accepts `Family_hash!App`, rejects a Win32
  path-shaped entry.
- Usage round-trip through save/load, and that a corrupt file loads as empty.
- Pruning keeps the 500 most recent.
- An `#[ignore]` live test asserting the real AppsFolder yields at least one
  packaged app.

## Deliberate simplifications (marked `ponytail:` in code)

- UWP icons fall back to the letter avatar; manifest extraction is the upgrade.
- The search engine is a constant rather than a config field.
- Decay is bucketed rather than continuous.
- Usage is pruned by recency alone, not by a score.
