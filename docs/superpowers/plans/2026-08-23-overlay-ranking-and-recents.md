# Overlay Ranking and Recents Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the Ctrl+Space overlay rank the app you meant first, and show recent apps and folders alongside recent files.

**Architecture:** Three independent changes behind one spec. The fuzzy scorer gains a gap penalty, a start-of-name bonus and length weighting so it stops producing exact ties; `usage.rs` migrates launch-history keys written under an older bare-path format so frecency can read them; and `recent.rs` stops discarding directories so the recents card can broaden to apps, folders and files. Result kind (app before file before folder) becomes the only tiebreak outside the scorer.

**Tech Stack:** Rust (Tauri 2, serde), TypeScript, React 19, Vitest, jsdom + Testing Library.

**Spec:** `docs/superpowers/specs/2026-08-23-overlay-ranking-and-recents-design.md`

---

## Read this first

**Do not touch `%APPDATA%\com.flux.launcher\flux.config.json` or `usage.json`.** They are the user's real data and a dev build runs against them. Task 1 copies `usage.json` into the repo as a read-only fixture; nothing in this plan writes to the live files.

**Scores are unnormalised integers and frecency is blended into the same units.** Do not normalise scores to 0–1 anywhere — it would silently rescale the usage boost. See `frecency.ts:31`.

**Constants in this plan are starting values, not answers.** `GAP_CAP`, `START_BONUS`, `LENGTH_CAP` and `BOOST_CAP` are tuned by running the Task 1 fixture test until its pinned orderings pass. The plan tells you when to tune and what to tune against.

**Expectations are orderings, never exact scores.** The orderings below were measured on the real index. Hand-derived score arithmetic is not reliable enough to pin.

## File structure

| File | Responsibility | Change |
| --- | --- | --- |
| `src/lib/__fixtures__/apps.json` | Frozen 230-app corpus | Create |
| `src/lib/__fixtures__/usage.json` | Frozen launch history | Create |
| `src/lib/ranking.fixture.test.ts` | End-to-end ranking expectations over the corpus | Create |
| `src/lib/fuzzy.ts` | Match scoring only | Modify |
| `src/lib/buildResults.ts` | Merge sources, apply kind tiebreak | Modify |
| `src/lib/frecency.ts` | Usage boost and key construction | Modify |
| `src-tauri/src/usage.rs` | Launch history storage + key migration | Modify |
| `src-tauri/src/recent.rs` | Recent scan, now including folders | Modify |
| `src/lib/commands.ts` | `RecentFile` type gains `kind` | Modify |
| `src/lib/recentList.ts` | Merge recent apps/folders/files into one list | Create |
| `src/components/RecentFiles.tsx` | Renders the merged list | Modify |
| `src/views/Overlay.tsx` | Passes `usage` and `apps` to the recents card | Modify |

---

## Task 1: Freeze the corpus and write the failing ranking test

This task produces a test that fails. That is the point — every later task is judged against it.

**Files:**
- Create: `src/lib/__fixtures__/apps.json`
- Create: `src/lib/__fixtures__/usage.json`
- Create: `src/lib/ranking.fixture.test.ts`

- [ ] **Step 1: Capture the app corpus**

Run in PowerShell from the repo root:

```powershell
$dir = "src\lib\__fixtures__"
New-Item -ItemType Directory -Force $dir | Out-Null
$all = Get-StartApps | ForEach-Object {
  [pscustomobject]@{ name = $_.Name; path = $_.AppID; kind = if ($_.AppID -match '!') { "packaged" } else { "win32" } }
} | Sort-Object name -Unique
$json = $all | ConvertTo-Json -Depth 3
[System.IO.File]::WriteAllText("$dir\apps.json", $json, (New-Object System.Text.UTF8Encoding($false)))
"apps: $($all.Count)"
```

`UTF8Encoding($false)` is not optional. `Out-File -Encoding utf8` on Windows PowerShell 5.1 writes a BOM, and `JSON.parse` rejects it — the same trap `config.rs` and `usage.rs` both strip on the way in.

- [ ] **Step 2: Sanity-check the capture**

Run:

```bash
node -e "const a=require('./src/lib/__fixtures__/apps.json');const n=a.map(x=>x.name);for(const w of ['Google Chrome','Claude','Visual Studio Code','Character Map'])if(!n.includes(w))throw new Error('missing: '+w);console.log('ok',a.length,'apps')"
```

Expected: `ok 230 apps` (the count may differ on another machine; the four names must all be present, because the pinned expectations below are about them).

The `kind` written by that script must be one of `AppKind` in `commands.ts` —
`win32` or `packaged`, and nothing else. An invented third value type-checks
nowhere and fails three tasks later with a message about the fixture rather than
about the script that wrote it.

- [ ] **Step 3: Copy the launch history**

```powershell
Copy-Item "$env:APPDATA\com.flux.launcher\usage.json" "src\lib\__fixtures__\usage.json"
```

Read-only copy. Never write back to the source.

- [ ] **Step 4: Write the failing test**

Create `src/lib/ranking.fixture.test.ts`:

```ts
import { describe, expect, it } from "vitest";

import { buildResults } from "./buildResults";
import type { AppEntry, RecentFile } from "./commands";
import type { Usage } from "./frecency";
import appsFixture from "./__fixtures__/apps.json";
import usageFixture from "./__fixtures__/usage.json";

/**
 * A frozen snapshot of one real machine: 230 apps and its launch history.
 *
 * It will drift from that machine and that is intended. Its value is as a fixed
 * corpus that makes two scoring changes comparable, not as a description of any
 * current install.
 */
const apps: AppEntry[] = (appsFixture as Array<{ name: string; path: string; kind: string }>).map(
  (a) => ({
    name: a.name,
    path: a.path,
    target: a.path,
    icon: null,
    kind: a.kind as AppEntry["kind"],
  }),
);

const usage = usageFixture as unknown as Usage;
const NOW = 1_787_600_000_000;

const top = (query: string, recents: RecentFile[] = []) =>
  buildResults({
    query,
    apps,
    recents,
    tools: [],
    usage,
    addMode: false,
    indexing: false,
    now: NOW,
    launchApp: () => {},
    openPath: () => {},
  });

const names = (query: string) => top(query).map((r) => r.name);

describe("ranking, against the real corpus", () => {
  /** Measured failure: "Crop Images: Adobe Express Photos" tied Visual Studio
   *  Code exactly, and won on alphabetical index order. */
  it("puts Visual Studio Code first for 'code'", () => {
    expect(names("code")[0]).toBe("Visual Studio Code");
  });

  /** Measured failure: a three-way exact tie between Character Map, Chartlog
   *  and Google Chrome. */
  it("puts Google Chrome first for 'chr'", () => {
    expect(names("chr")[0]).toBe("Google Chrome");
  });

  it("puts Claude first for 'cla'", () => {
    expect(names("cla")[0]).toBe("Claude");
  });

  it("puts Visual Studio Code first for 'vs'", () => {
    expect(names("vs")[0]).toBe("Visual Studio Code");
  });

  /** A tight match must beat a sprawling one even with no launch history on
   *  either side. This is the scorer alone, with frecency taken out of it. */
  it("prefers a compact match over a scattered one", () => {
    const ranked = names("code");
    expect(ranked.indexOf("Visual Studio Code")).toBeLessThan(
      ranked.indexOf("Crop Images: Adobe Express Photos"),
    );
  });
});
```

- [ ] **Step 5: Run it and confirm it fails**

Run: `npx vitest run src/lib/ranking.fixture.test.ts`

Expected: FAIL. At least `'code'` and `'chr'` fail — those are the two measured ties. If every test passes, the fixture did not capture the real corpus; go back to Step 2.

- [ ] **Step 6: Commit**

```bash
git add src/lib/__fixtures__ src/lib/ranking.fixture.test.ts
git commit -m "test: pin what the overlay should return, against the real index"
```

---

## Task 2: Penalise gaps between matched characters

**Files:**
- Modify: `src/lib/fuzzy.ts:14-31`
- Test: `src/lib/fuzzy.test.ts`

- [ ] **Step 1: Write the failing test**

Append inside the existing `describe("fuzzy", ...)` block in `src/lib/fuzzy.test.ts`:

```ts
  it("ranks a compact match above one spread across a long name", () => {
    // Neither starts a word for "cd", so only how far apart the two matched
    // characters sit can separate them.
    expect(fuzzy("cd", ["Cloud Sync Daemon", "Cdx"], self)).toEqual([
      "Cdx",
      "Cloud Sync Daemon",
    ]);
  });
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run src/lib/fuzzy.test.ts -t "compact match"`

Expected: FAIL — the two currently score close enough that input order decides.

- [ ] **Step 3: Add the gap penalty**

In `src/lib/fuzzy.ts`, replace the whole `walk` function (lines 14-31) with:

```ts
/** The most a single gap may cost.
 *
 *  Uncapped, one enormous jump would sink a match that is otherwise perfect —
 *  a query whose last character only appears at the end of a long name is still
 *  a match, just a worse one. */
const GAP_CAP = 6;

/** One greedy pass; `preferBoundary` skips ahead to a word start when there is one. */
function walk(query: string, hay: string, preferBoundary: boolean): number | null {
  let total = 0;
  let at = 0;
  let previous = -1;

  for (const char of query) {
    const boundary = preferBoundary ? boundaryIndexOf(hay, char, at) : -1;
    const found = boundary === -1 ? hay.indexOf(char, at) : boundary;
    if (found === -1) return null;
    total += 2;
    if (isBoundary(hay, found)) total += 8;
    if (found === previous + 1) total += 4;
    // Distance costs. Without this, a query scattered across a long name scores
    // exactly what a tight one scores — which is how "Crop Images: Adobe
    // Express Photos" tied "Visual Studio Code" for "code".
    else if (previous >= 0) total -= Math.min(GAP_CAP, found - previous - 1);
    previous = found;
    at = found + 1;
  }
  return total;
}
```

- [ ] **Step 4: Run the fuzzy tests**

Run: `npx vitest run src/lib/fuzzy.test.ts`

Expected: PASS, all of them. The pre-existing tests must still pass — particularly `"still matches when skipping to a word boundary would break the match"` and `"keeps the input order between equally scored items"`. If either broke, the penalty is too aggressive; lower `GAP_CAP` and re-run.

- [ ] **Step 5: Check the corpus test moved**

Run: `npx vitest run src/lib/ranking.fixture.test.ts`

Expected: still FAIL overall, but `'code'` and `"prefers a compact match"` should now pass. Record which are still failing — Tasks 3 and 4 target the rest.

- [ ] **Step 6: Commit**

```bash
git add src/lib/fuzzy.ts src/lib/fuzzy.test.ts
git commit -m "fix: a scattered match no longer scores what a tight one scores"
```

---

## Task 3: Reward a match at the start of the name

**Files:**
- Modify: `src/lib/fuzzy.ts` (the `walk` function and `score`)
- Test: `src/lib/fuzzy.test.ts`

- [ ] **Step 1: Write the failing test**

Append inside `describe("fuzzy", ...)`:

```ts
  it("ranks a name starting with the query above one matching mid-name", () => {
    // Both have "ex" at a word boundary; only one of them opens with it.
    expect(fuzzy("ex", ["Media Explorer", "Explorer"], self)).toEqual([
      "Explorer",
      "Media Explorer",
    ]);
  });
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run src/lib/fuzzy.test.ts -t "starting with the query"`

Expected: FAIL — the word-boundary bonus fires for both, so nothing separates them.

- [ ] **Step 3: Add the start bonus**

In `src/lib/fuzzy.ts`, add the constant beside `GAP_CAP`:

```ts
/** For a match that opens the name.
 *
 *  Distinct from the word-boundary bonus, which fires for a match starting any
 *  word. Typing "ex" almost always means the thing called Explorer rather than
 *  the thing whose second word is Explorer. */
const START_BONUS = 6;
```

Then in `walk`, track where the match began and award it at the end. Replace the loop's opening and the `return`:

```ts
function walk(query: string, hay: string, preferBoundary: boolean): number | null {
  let total = 0;
  let at = 0;
  let previous = -1;
  let first = -1;

  for (const char of query) {
    const boundary = preferBoundary ? boundaryIndexOf(hay, char, at) : -1;
    const found = boundary === -1 ? hay.indexOf(char, at) : boundary;
    if (found === -1) return null;
    if (first === -1) first = found;
    total += 2;
    if (isBoundary(hay, found)) total += 8;
    if (found === previous + 1) total += 4;
    else if (previous >= 0) total -= Math.min(GAP_CAP, found - previous - 1);
    previous = found;
    at = found + 1;
  }
  return first === 0 ? total + START_BONUS : total;
}
```

- [ ] **Step 4: Run the fuzzy tests**

Run: `npx vitest run src/lib/fuzzy.test.ts`

Expected: PASS, all of them.

- [ ] **Step 5: Commit**

```bash
git add src/lib/fuzzy.ts src/lib/fuzzy.test.ts
git commit -m "fix: a name that opens with the query outranks one that merely contains it"
```

---

## Task 4: Weight by name length

**Files:**
- Modify: `src/lib/fuzzy.ts` (the `score` function, lines 33-48)
- Test: `src/lib/fuzzy.test.ts`

- [ ] **Step 1: Write the failing test**

Append inside `describe("fuzzy", ...)`:

```ts
  it("prefers the shorter of two otherwise identical matches", () => {
    // Same match, same position, same boundaries — only length differs.
    expect(fuzzy("note", ["Notepad", "Notepad Configuration Utility"], self)).toEqual([
      "Notepad",
      "Notepad Configuration Utility",
    ]);
  });
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run src/lib/fuzzy.test.ts -t "shorter of two"`

Expected: FAIL or pass-by-accident. If it passes, it is passing on stable input order rather than on score — reverse the two array entries and confirm it then fails. Put the array back before continuing.

- [ ] **Step 3: Fold length into the score**

Replace `score` in `src/lib/fuzzy.ts` (lines 33-48) with:

```ts
/** The most that length alone may cost a match. */
const LENGTH_CAP = 5;

/**
 * Score of `query` against `haystack`, or `null` when it is not a subsequence.
 *
 * Both passes run because neither dominates: plain greedy misses word starts
 * (for "st" it takes the `s` inside "Visual" over the "St" in "Studio"), while
 * the boundary-preferring pass can skip past the only characters that complete
 * the match. Whichever succeeds wins; when both do, the better score wins.
 *
 * Length is folded in here rather than applied as a sort-time comparator, so
 * the whole of match quality is one number the fixture test can inspect — and
 * so exactly one tiebreak (kind, in `buildResults`) lives outside this file.
 * Ordering must never fall through to input position again: that is what let
 * an alphabetical index decide which of three tied apps won.
 */
function score(query: string, haystack: string): number | null {
  const hay = haystack.toLowerCase();
  const preferred = walk(query, hay, true);
  const greedy = walk(query, hay, false);
  if (preferred === null && greedy === null) return null;
  const best = Math.max(preferred ?? -Infinity, greedy ?? -Infinity);
  return best - Math.min(LENGTH_CAP, Math.floor(hay.length / 8));
}
```

Note the rewritten null handling: the original returned the surviving pass directly, which cannot carry the length adjustment. This form is equivalent for the both-null and one-null cases and applies length once, at the end.

- [ ] **Step 4: Run the fuzzy tests**

Run: `npx vitest run src/lib/fuzzy.test.ts`

Expected: PASS, all of them.

- [ ] **Step 5: Run the corpus test and tune**

Run: `npx vitest run src/lib/ranking.fixture.test.ts`

`'chr'` and `'cla'` may still fail — those depend on frecency, which Tasks 6 and 7 fix. `'code'`, `'vs'` and `"prefers a compact match"` must pass now. If they do not, tune in this order and re-run after each: raise `GAP_CAP` to 8, then `LENGTH_CAP` to 8, then `START_BONUS` to 10. Change one constant at a time so you can tell which moved what.

- [ ] **Step 6: Commit**

```bash
git add src/lib/fuzzy.ts src/lib/fuzzy.test.ts
git commit -m "fix: length is part of match quality, not a coin toss"
```

---

## Task 5: Kind as the last tiebreak

**Files:**
- Modify: `src/lib/buildResults.ts:122-124` (the `rank` helper)
- Test: `src/lib/buildResults.test.ts`

- [ ] **Step 1: Write the failing test**

Append to `src/lib/buildResults.test.ts` inside its top-level describe:

```ts
  it("puts an app above a file when nothing else separates them", () => {
    const rows = buildResults({
      query: "report",
      apps: [{ name: "report", path: "C:\\r.exe", target: "C:\\r.exe", icon: null, kind: "win32" }],
      // No `kind` field here: `RecentFile` does not gain one until Task 9, and
      // an excess property on an object literal is a type error.
      recents: [{ name: "report", path: "C:\\docs\\report", icon: null, last_used_ms: 1 }],
      tools: [],
      usage: {},
      addMode: false,
      indexing: false,
      now: 1_000,
      launchApp: () => {},
      openPath: () => {},
    });

    expect(rows.map((r) => r.kind)).toEqual(["app", "file"]);
  });
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run src/lib/buildResults.test.ts -t "app above a file"`

Expected: FAIL — identical names score identically and input order decides.

- [ ] **Step 3: Add the tiebreak**

Two files change, and `frecency.ts` first because `buildResults.ts` calls into it.

In `src/lib/frecency.ts`, replace `rankByFrecency` so it accepts a tiebreak:

```ts
export function rankByFrecency<T>(
  scored: Scored<T>[],
  keyOf: (item: T) => string,
  usage: Usage,
  now: number,
  /** Applied only when total scores are level. Lower sorts first. */
  tiebreak: (item: T) => number = () => 0,
): T[] {
  return scored
    .map((entry) => ({
      item: entry.item,
      total: entry.score + boost(usage[keyOf(entry.item)], now),
    }))
    .sort((a, b) => b.total - a.total || tiebreak(a.item) - tiebreak(b.item))
    .map((entry) => entry.item);
}
```

Then in `src/lib/buildResults.ts`, replace the `rank` helper with the ordering
and the constant it needs:

```ts
  /** Kind is the only tiebreak outside the scorer, and deliberately the weakest
   *  signal in the stack.
   *
   *  The single-pool merge here replaced an apps-then-tools-then-files order
   *  that was an artifact of three sources being built separately. A hard tier
   *  would put that back. Applying kind only when score and boost are level
   *  gives apps-first without letting a barely-matching app beat a file the
   *  user plainly meant. */
  const KIND_ORDER: Record<Result["kind"], number> = { app: 0, tool: 1, file: 2 };

  const rank = (rows: Scored<Result>[]) =>
    rankByFrecency(
      rows,
      (result) => result.key,
      usage,
      now,
      (result) => KIND_ORDER[result.kind],
    ).slice(0, LIMITS.total);
```

`KIND_ORDER` has no `folder` entry because `Result["kind"]` has no folder member — a recent folder is carried as `kind: "file"` in the result list and distinguished only in the recents card. If a `folder` result kind is ever added, add it here at 3.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run src/lib/buildResults.test.ts src/lib/frecency.test.ts`

Expected: PASS. The default parameter keeps every existing `rankByFrecency` caller working unchanged.

- [ ] **Step 5: Commit**

```bash
git add src/lib/buildResults.ts src/lib/frecency.ts src/lib/buildResults.test.ts
git commit -m "feat: an app wins a genuine tie against a file"
```

---

## Task 6: Migrate the orphaned launch-history keys

**Files:**
- Modify: `src-tauri/src/usage.rs:36-52` (`load`)
- Test: `src-tauri/src/usage.rs` (its `mod tests`)

`frecency.ts:18-25` already documents this hazard: *"anything that records a launch under a bare path writes a key nothing else ever reads."* `appKey()` was added to stop it happening again; the data written before that was never migrated.

- [ ] **Step 1: Write the failing tests**

Add to `mod tests` in `src-tauri/src/usage.rs`:

```rust
    /// A bare key from a build that predates `appKey()` is an app key.
    #[test]
    fn a_bare_key_becomes_an_app_key() {
        let mut usage = Usage::new();
        usage.insert(
            "Claude_pzs8sxrjxfjjc!Claude".into(),
            UsageEntry { count: 4, last_used_ms: 100 },
        );

        let migrated = migrate(usage);

        assert_eq!(migrated.len(), 1);
        let entry = migrated.get("app:Claude_pzs8sxrjxfjjc!Claude").expect("rewritten");
        assert_eq!(entry.count, 4);
    }

    /// Where both forms exist the history is split across them and must add up.
    #[test]
    fn a_bare_key_merges_into_its_prefixed_twin() {
        let mut usage = Usage::new();
        usage.insert("X!App".into(), UsageEntry { count: 6, last_used_ms: 100 });
        usage.insert("app:X!App".into(), UsageEntry { count: 2, last_used_ms: 900 });

        let migrated = migrate(usage);

        assert_eq!(migrated.len(), 1);
        let entry = migrated.get("app:X!App").expect("merged");
        assert_eq!(entry.count, 8, "both halves of the history count");
        assert_eq!(entry.last_used_ms, 900, "the newer timestamp wins");
    }

    #[test]
    fn known_prefixes_and_web_are_left_alone() {
        let mut usage = Usage::new();
        for key in ["app:a", "file:b", "tool:c", "web"] {
            usage.insert(key.into(), UsageEntry { count: 1, last_used_ms: 1 });
        }

        let migrated = migrate(usage.clone());

        assert_eq!(migrated, usage, "an already-migrated file is unchanged");
    }

    /// Running it twice must equal running it once — `load` calls it every time.
    #[test]
    fn migrating_twice_changes_nothing_more() {
        let mut usage = Usage::new();
        usage.insert("bare".into(), UsageEntry { count: 1, last_used_ms: 1 });

        let once = migrate(usage);
        let twice = migrate(once.clone());

        assert_eq!(once, twice);
    }
```

If `UsageEntry` does not already derive `PartialEq`, `Clone` and `Debug`, add them to its `derive` list — the assertions above need all three.

- [ ] **Step 2: Run them and watch them fail**

Run:

```bash
cd src-tauri && cargo test usage
```

Expected: FAIL to compile — `cannot find function 'migrate' in this scope`.

- [ ] **Step 3: Write `migrate`**

Add to `src-tauri/src/usage.rs`, directly above `load`:

```rust
/// The namespaces a key may already carry.
///
/// This list is the one fact the migration below depends on. A namespace added
/// later must be added here too, or its keys will be rewritten as app keys.
const KNOWN_PREFIXES: [&str; 3] = ["app:", "file:", "tool:"];

/// Brings keys written by an older build into the form `appKey()` produces.
///
/// Early builds recorded a launch under the bare path. `appKey()` was added to
/// stop that — see the note on it in `frecency.ts` — but nothing migrated what
/// was already on disk, so that history became unreadable: four entries in a
/// real file, one of them an app with four launches and a boost of zero.
///
/// Idempotent, so `load` can run it every time rather than needing a one-shot
/// path and a flag to remember it happened.
fn migrate(usage: Usage) -> Usage {
    let mut out = Usage::new();
    for (key, entry) in usage {
        let known = key == "web" || KNOWN_PREFIXES.iter().any(|p| key.starts_with(p));
        let key = if known { key } else { format!("app:{key}") };

        out.entry(key)
            .and_modify(|existing: &mut UsageEntry| {
                // Both halves of a split history count, and the newer of the two
                // timestamps is the one that decides how much the boost decays.
                existing.count += entry.count;
                existing.last_used_ms = existing.last_used_ms.max(entry.last_used_ms);
            })
            .or_insert(entry);
    }
    out
}
```

- [ ] **Step 4: Call it from `load`**

In `src-tauri/src/usage.rs`, change the tail of `load` from:

```rust
    serde_json::from_str(text).unwrap_or_else(|e| {
        eprintln!("flux: {path:?} is not valid usage history ({e}); starting fresh");
        Usage::new()
    })
```

to:

```rust
    // Migrated on every read rather than once: `load` is called inside
    // `record_at`'s read-modify-write, so the repaired map is written back the
    // next time anything is launched, with no separate write path to get wrong.
    serde_json::from_str(text)
        .map(migrate)
        .unwrap_or_else(|e| {
            eprintln!("flux: {path:?} is not valid usage history ({e}); starting fresh");
            Usage::new()
        })
```

- [ ] **Step 5: Run the tests**

Run:

```bash
cd src-tauri && cargo test usage
```

Expected: PASS, all four new tests plus the existing ones.

- [ ] **Step 6: Commit**

```bash
git add src-tauri/src/usage.rs
git commit -m "fix: launch history written before appKey() was unreadable"
```

---

## Task 7: Make the boost big enough to matter

**Files:**
- Modify: `src/lib/frecency.ts:39` (`BOOST_CAP`) and `boost`
- Test: `src/lib/frecency.test.ts`, `src/lib/ranking.fixture.test.ts`

Repairing the keys is necessary but not sufficient: with real counts of 1–9 the boost lands at 1–3 against scores in the twenties, so it cannot break a tie it is meant to break.

- [ ] **Step 1: Write the failing test**

Append to `src/lib/frecency.test.ts`:

```ts
  it("lets a well-used entry beat a slightly better match", () => {
    const scored = [
      { item: "unused", score: 24 },
      { item: "daily", score: 20 },
    ];
    const usage = { daily: { count: 8, last_used_ms: 1_000 } };

    expect(rankByFrecency(scored, (s) => s, usage, 1_000)).toEqual(["daily", "unused"]);
  });
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run src/lib/frecency.test.ts -t "well-used entry"`

Expected: FAIL — a count of 8 at full decay yields exactly 8, which ties rather than wins, and the tiebreak then keeps input order.

- [ ] **Step 3: Grow the boost**

In `src/lib/frecency.ts`, replace `BOOST_CAP` and `boost`:

```ts
/**
 * The most a usage boost can add, in the same units the fuzzy scorer emits
 * (+8 for a word-boundary start, +4 consecutive, +2 per matched character).
 *
 * A cap is the whole reason this feels smart rather than broken: without one, a
 * heavily-used entry would win every query it matched at all, however badly.
 *
 * Raised from 8 once the orphaned keys were migrated. At 8 the boost could not
 * break the ties it exists to break — real counts of 1 to 9 produced boosts of
 * 1 to 3 against scores in the twenties.
 */
export const BOOST_CAP = 14;

export function boost(entry: UsageEntry | undefined, now: number): number {
  if (!entry) return 0;
  // A future timestamp means the clock moved, not that the entry is ancient.
  const age = Math.max(0, now - entry.last_used_ms);
  // Logarithmic in the count: the step from never-opened to opened-twice should
  // say more than the step from forty times to fifty, and a linear count with a
  // cap spends its whole range in the first few launches.
  const weight = 5 * Math.log2(entry.count + 1);
  return Math.min(BOOST_CAP, weight * decay(age));
}
```

- [ ] **Step 4: Run the frecency tests**

Run: `npx vitest run src/lib/frecency.test.ts`

Expected: PASS. Existing tests that assert exact boost values will need their expectations updated to the new curve — update the expected numbers, not the curve, and only where the test's stated intent still holds.

- [ ] **Step 5: Run the corpus test — this is the gate**

Run: `npx vitest run src/lib/ranking.fixture.test.ts`

Expected: PASS, all five. This is the task where `'chr'` and `'cla'` are supposed to come good.

If `'chr'` still fails, raise `BOOST_CAP` to 18 and re-run. If it then passes but `"prefers a compact match"` breaks, the boost has grown past the scorer — back off to 16 and re-run both. Do not exceed 20: past that a frequently-used app wins queries it barely matches, which is the failure the cap exists to prevent.

- [ ] **Step 6: Run everything**

Run: `npx vitest run && npx tsc --noEmit`

Expected: all suites pass, `tsc` exit 0.

- [ ] **Step 7: Commit**

```bash
git add src/lib/frecency.ts src/lib/frecency.test.ts
git commit -m "fix: a boost too small to break the ties it exists to break"
```

---

## Task 8: Stop discarding recent folders

**Files:**
- Modify: `src-tauri/src/recent.rs:8` (`LIMIT`), `:16-26` (`RecentFile`), `:74-97` (`parse_recent`)
- Test: `src-tauri/src/recent.rs` (its `mod tests`)

- [ ] **Step 1: Rewrite the test that pins the old behaviour**

`recent.rs` has a test named `skips_folder_targets_and_orders_newest_first`. It asserts the behaviour being removed. Replace it with:

```rust
    #[test]
    fn keeps_folder_targets_and_orders_newest_first() {
        let dir = temp("folders");
        let folder = dir.join("a folder");
        std::fs::create_dir_all(&folder).unwrap();
        make_lnk(&dir.join("a folder.lnk"), &folder);

        let file = dir.join("a file.txt");
        std::fs::write(&file, b"x").unwrap();
        make_lnk(&dir.join("a file.lnk"), &file);

        let found = recent_from_dir(&dir, 10, None);

        assert_eq!(found.len(), 2, "the folder is kept, not skipped");
        let folder_row = found.iter().find(|r| r.name == "a folder").expect("folder present");
        assert_eq!(folder_row.kind, RecentKind::Folder);
        let file_row = found.iter().find(|r| r.name == "a file.txt").expect("file present");
        assert_eq!(file_row.kind, RecentKind::File);
    }
```

Keep whatever ordering assertion the original test carried; only the folder-skipping half changes. Read the original before replacing it so nothing else is lost.

- [ ] **Step 2: Run it and watch it fail**

Run: `cd src-tauri && cargo test recent`

Expected: FAIL to compile — `RecentKind` does not exist yet.

- [ ] **Step 3: Add the kind**

In `src-tauri/src/recent.rs`, add above `RecentFile`:

```rust
/// What a recent entry points at. Serialised lowercase, like every other enum
/// crossing this bridge, so the frontend reads `"file"` and `"folder"`.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RecentKind {
    File,
    Folder,
}
```

Add the field to `RecentFile`:

```rust
    /// Whether this is a file or a folder. Explorer's Recent holds both, and
    /// the launcher used to discard every folder — more than a third of the
    /// list on a machine in daily use.
    pub kind: RecentKind,
```

- [ ] **Step 4: Keep folders in `parse_recent`**

Replace the directory check and the struct literal:

```rust
fn parse_recent(lnk_path: &Path, last_used_ms: u64, icon_cache: Option<&Path>) -> Option<RecentFile> {
    let target = apps::resolve_lnk_target(lnk_path)?;

    // A deleted file leaves its `.lnk` behind, so a target that will not stat is
    // still dropped. A folder is not: Explorer's Recent holds both, and a folder
    // you opened this morning belongs in a list of what you opened.
    let kind = if std::fs::metadata(&target).ok()?.is_dir() {
        RecentKind::Folder
    } else {
        RecentKind::File
    };

    // The shell resolves a *file* the same way it resolves a program: by its
    // path. So the type icon — the .json, the .mp4 — comes from the same cache
    // the Start Menu index fills, and a file type already seen costs nothing.
    let icon = icon_cache.and_then(|cache| apps::cache_icon(&target, cache));

    Some(RecentFile {
        name: Path::new(&target)
            .file_name()?
            .to_string_lossy()
            .into_owned(),
        path: target,
        icon,
        last_used_ms,
        kind,
    })
}
```

- [ ] **Step 5: Raise the limit**

Change `src-tauri/src/recent.rs:8`:

```rust
/// Explorer keeps far more than this; the launcher only ever shows a short list.
///
/// Raised from 20 when folders stopped being discarded. On the machine this was
/// measured on, keeping them took the survivors of a 40-entry scan from 18 to
/// 33 — an 83% larger list — so the old cap would have covered a much shorter
/// span of history than it used to.
const LIMIT: usize = 30;
```

- [ ] **Step 6: Run the Rust tests**

Run: `cd src-tauri && cargo test`

Expected: PASS. Any other test constructing a `RecentFile` literal now needs `kind`; add `kind: RecentKind::File` to each.

- [ ] **Step 7: Commit**

```bash
git add src-tauri/src/recent.rs
git commit -m "feat: a folder you opened this morning is something you opened"
```

---

## Task 9: Merge recent apps, folders and files into one list

**Files:**
- Modify: `src/lib/commands.ts:71-77` (`RecentFile`)
- Create: `src/lib/recentList.ts`
- Create: `src/lib/recentList.test.ts`

- [ ] **Step 1: Add the kind to the TypeScript type**

In `src/lib/commands.ts`, replace the `RecentFile` interface:

```ts
/** What a recent entry points at; `kind` crosses from `RecentKind` in Rust. */
export type RecentKind = "file" | "folder";

export interface RecentFile {
  name: string;
  path: string;
  /** Cached PNG of the file type's icon, or null for the letter avatar. */
  icon: string | null;
  last_used_ms: number;
  kind: RecentKind;
}
```

- [ ] **Step 2: Write the failing test**

Create `src/lib/recentList.test.ts`:

```ts
import { describe, expect, it } from "vitest";

import { mergeRecents } from "./recentList";
import type { AppEntry, RecentFile } from "./commands";

const app = (name: string, path: string): AppEntry => ({
  name,
  path,
  target: path,
  icon: null,
  kind: "win32",
});

const file = (name: string, at: number, kind: RecentFile["kind"] = "file"): RecentFile => ({
  name,
  path: `C:\\${name}`,
  icon: null,
  last_used_ms: at,
  kind,
});

describe("mergeRecents", () => {
  it("orders every kind together by recency", () => {
    const merged = mergeRecents({
      apps: [app("Claude", "C:\\claude.exe")],
      usage: { "app:C:\\claude.exe": { count: 4, last_used_ms: 200 } },
      recents: [file("notes.txt", 300), file("Downloads", 100, "folder")],
    });

    expect(merged.map((r) => r.name)).toEqual(["notes.txt", "Claude", "Downloads"]);
    expect(merged.map((r) => r.kind)).toEqual(["file", "app", "folder"]);
  });

  it("ignores usage entries with no app in the index", () => {
    const merged = mergeRecents({
      apps: [],
      usage: { "app:C:\\gone.exe": { count: 9, last_used_ms: 500 } },
      recents: [file("notes.txt", 100)],
    });

    expect(merged.map((r) => r.name)).toEqual(["notes.txt"]);
  });

  it("ignores non-app usage keys", () => {
    const merged = mergeRecents({
      apps: [],
      usage: { web: { count: 9, last_used_ms: 500 }, "tool:Settings": { count: 3, last_used_ms: 400 } },
      recents: [],
    });

    expect(merged).toEqual([]);
  });
});
```

- [ ] **Step 3: Run it and watch it fail**

Run: `npx vitest run src/lib/recentList.test.ts`

Expected: FAIL — `Failed to resolve import "./recentList"`.

- [ ] **Step 4: Write the module**

Create `src/lib/recentList.ts`:

```ts
import { appKey, type Usage } from "./frecency";
import type { AppEntry, RecentFile, RecentKind } from "./commands";

/** One row of the recents card, whatever it points at. */
export interface RecentItem {
  key: string;
  kind: RecentKind | "app";
  name: string;
  path: string;
  icon: string | null;
  last_used_ms: number;
}

export interface MergeRecentsInput {
  apps: AppEntry[];
  /** Launch history. Only `app:` keys contribute; a tool or the web fallback is
   *  not a thing you can be shown again in a list of what you opened. */
  usage: Usage;
  recents: RecentFile[];
}

/**
 * Recent apps, folders and files as one list, newest first.
 *
 * Apps come from the launch history joined against the app index rather than
 * from any new backend call: the overlay already fetches both, and a usage
 * entry whose app is no longer installed must not become a row that cannot be
 * launched.
 */
export function mergeRecents({ apps, usage, recents }: MergeRecentsInput): RecentItem[] {
  const byKey = new Map(apps.map((a) => [appKey(a.path), a]));

  const launched: RecentItem[] = Object.entries(usage).flatMap(([key, entry]) => {
    const app = byKey.get(key);
    if (!app) return [];
    return [
      {
        key,
        kind: "app" as const,
        name: app.name,
        path: app.path,
        icon: app.icon,
        last_used_ms: entry.last_used_ms,
      },
    ];
  });

  const opened: RecentItem[] = recents.map((r) => ({
    key: `${r.kind}:${r.path}`,
    kind: r.kind,
    name: r.name,
    path: r.path,
    icon: r.icon,
    last_used_ms: r.last_used_ms,
  }));

  return [...launched, ...opened].sort((a, b) => b.last_used_ms - a.last_used_ms);
}
```

- [ ] **Step 5: Run the tests**

Run: `npx vitest run src/lib/recentList.test.ts && npx tsc --noEmit`

Expected: PASS, `tsc` exit 0.

- [ ] **Step 6: Commit**

```bash
git add src/lib/recentList.ts src/lib/recentList.test.ts src/lib/commands.ts
git commit -m "feat: recent apps, folders and files as one list"
```

---

## Task 10: Draw the merged list

**Files:**
- Modify: `src/components/RecentFiles.tsx`
- Modify: `src/views/Overlay.tsx:495-548` (the section wrapper around `RecentFiles`)
- Create: `src/components/RecentFiles.test.tsx`

- [ ] **Step 1: Write the failing component test**

Create `src/components/RecentFiles.test.tsx`:

```tsx
// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import RecentFiles from "./RecentFiles";
import type { AppEntry, RecentFile } from "../lib/commands";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));

afterEach(cleanup);

const apps: AppEntry[] = [
  { name: "Claude", path: "C:\\claude.exe", target: "C:\\claude.exe", icon: null, kind: "win32" },
];
const files: RecentFile[] = [
  { name: "notes.txt", path: "C:\\notes.txt", icon: null, last_used_ms: 300, kind: "file" },
  { name: "Downloads", path: "C:\\Downloads", icon: null, last_used_ms: 100, kind: "folder" },
];
const usage = { "app:C:\\claude.exe": { count: 4, last_used_ms: 200 } };

describe("the recents card", () => {
  it("shows apps, folders and files, newest first", () => {
    render(<RecentFiles files={files} apps={apps} usage={usage} loaded />);

    const rows = screen.getAllByRole("listitem");
    expect(rows.map((r) => within(r).getByRole("button").textContent)).toEqual([
      expect.stringContaining("notes.txt"),
      expect.stringContaining("Claude"),
      expect.stringContaining("Downloads"),
    ]);
  });

  it("says which rows are folders", () => {
    render(<RecentFiles files={files} apps={apps} usage={usage} loaded />);

    expect(screen.getByLabelText("Open folder Downloads")).toBeTruthy();
    expect(screen.getByLabelText("Open file notes.txt")).toBeTruthy();
    expect(screen.getByLabelText("Launch Claude")).toBeTruthy();
  });
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run src/components/RecentFiles.test.tsx`

Expected: FAIL — `RecentFiles` does not accept `apps` or `usage`.

- [ ] **Step 3: Take the new props and merge**

In `src/components/RecentFiles.tsx`, replace the props interface and the two lines that derive what is shown:

```tsx
interface RecentFilesProps {
  files: RecentFile[];
  /** The app index, for turning launch history into rows. Joined here rather
   *  than fetched: `Overlay` already holds both. */
  apps: AppEntry[];
  usage: Usage;
  /** Whether the scan has come back at all, as opposed to having come back
   *  empty. Without it "Nothing recent." is on screen for the length of every
   *  scan, on every showing — the same trap MissionControl's `loaded` avoids. */
  loaded: boolean;
}

export function RecentFiles({ files, apps, usage, loaded }: RecentFilesProps) {
```

and:

```tsx
  const items = mergeRecents({ apps, usage, recents: files });
  const shown = items.slice(0, expanded ? EXPANDED : COLLAPSED);
```

Update the imports at the top of the file:

```tsx
import { mergeRecents, type RecentItem } from "../lib/recentList";
import { openPath, launchApp, type AppEntry, type RecentFile } from "../lib/commands";
import type { Usage } from "../lib/frecency";
```

- [ ] **Step 4: Open the right thing per kind**

Replace the `open` handler:

```tsx
  const open = async (item: RecentItem) => {
    try {
      // A folder and a file both go through the shell; an app is launched, so
      // that its launch is recorded and it keeps its place in this list.
      await (item.kind === "app" ? launchApp(item.path) : openPath(item.path));
    } catch (e) {
      // It may have been moved or deleted since the scan; staying open is
      // better than hiding on a launch that did not happen. The message says
      // the likely cause rather than the exception, because this list is a
      // snapshot and "it moved" is what almost always happened.
      console.error("flux: could not open recent item", item.path, e);
      notify(`${item.name} could not be opened — it may have been moved or deleted.`);
      return;
    }
    hide();
  };
```

- [ ] **Step 5: Label each row by kind**

Replace the `<li>` body's key, handler and button label:

```tsx
            <li key={item.key}>
              <button
                type="button"
                onClick={() => void open(item)}
                aria-label={
                  item.kind === "app"
                    ? `Launch ${item.name}`
                    : `Open ${item.kind} ${item.name}`
                }
                // Both lines truncate, and the full path is the only thing that
                // tells two entries with the same name in different trees apart.
                title={`${item.name}\n${item.path}`}
```

and change every remaining `file.` in the row body to `item.`. The empty-state string changes from `No recent files.` to `Nothing recent.`, since the list is no longer only files.

- [ ] **Step 6: Run the component test**

Run: `npx vitest run src/components/RecentFiles.test.tsx`

Expected: PASS.

- [ ] **Step 7: Pass the new props from the overlay**

In `src/views/Overlay.tsx`, find `<RecentFiles files={recents} loaded={recentsLoaded} />` and replace it with:

```tsx
              <RecentFiles
                files={recents}
                apps={apps}
                usage={usage}
                loaded={recentsLoaded}
              />
```

`apps` and `usage` are already in scope — `Overlay` fetches both for the search bar.

- [ ] **Step 8: Run everything**

Run:

```bash
npx vitest run && npx tsc --noEmit && npm run build
```

Then:

```bash
cd src-tauri && cargo test && cargo clippy --all-targets
```

Expected: every suite passes, `tsc` exit 0, build succeeds, `cargo test` passes, clippy reports no new warnings. Two `chunks_exact` warnings in `packaged.rs` predate this work and are expected.

- [ ] **Step 9: Verify against the running app**

Run `npm run tauri dev`, press the overlay hotkey, and check:

- typing `code` puts Visual Studio Code first
- typing `chr` puts Google Chrome first
- the recents card shows folders and recently-launched apps, not only files
- clicking a folder opens it in Explorer
- `Alt+1-9` still launches pins

- [ ] **Step 10: Commit**

```bash
git add src/components/RecentFiles.tsx src/components/RecentFiles.test.tsx src/views/Overlay.tsx
git commit -m "feat: the recents card shows what you opened, not just which files"
```

---

## Done when

- `npx vitest run` passes, including all five expectations in `ranking.fixture.test.ts`
- `cd src-tauri && cargo test` passes
- `npx tsc --noEmit` exits 0 and `npm run build` succeeds
- The live checks in Task 10 Step 9 all hold
