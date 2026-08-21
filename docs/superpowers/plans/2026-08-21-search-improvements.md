# Search Improvements Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rank Flux's search results by match quality blended with how often and recently you launch each one, add UWP/Store apps to the index, and fall back to a Google search when nothing matches.

**Architecture:** The three sources (apps, tools, recent files) stop being concatenated in a fixed order and merge into one ranked pool. That needs the fuzzy scorer to expose its scores, a pure frecency module to blend them, and a small Rust usage store beside the config. UWP apps come from enumerating `shell:AppsFolder` and filtering to packaged AppUserModelIDs so Win32 entries do not appear twice.

**Tech Stack:** Tauri 2.11.5, React 19.1, TypeScript (strict), vitest, `windows` crate 0.62 (`Win32_UI_Shell`, `Win32_System_Com`).

**Conventions for every task:** TDD wherever the logic is pure — which here is most of it. Rust commands that do slow or blocking work are `#[tauri::command(async)]`. Frontend hides go through `src/lib/hide.ts`. Show/hide signals come from `useRefresh`/`useVisibility`/`useIsShowing` in `RefreshProvider`, never `onFocusChanged`. Every commit message ends with the trailer `Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>`. Deliberate shortcuts get a `// ponytail:` comment naming the ceiling and the upgrade path.

**Dev environment:** cargo lives at `%USERPROFILE%\.cargo\bin` and is NOT on PATH for non-interactive shells — prepend it or `npm run tauri dev` and `cargo` both fail immediately. There is no HMR into the webview; restart the app after a frontend change. Drive the app with the real hotkeys: `Ctrl+Space` for the launcher, `Ctrl+Alt+M` for Mission Control (`Ctrl+Alt+Space` is held by another app on this machine). Find the Flux window by TITLE "Flux" via `EnumWindows`, not `MainWindowHandle`. The display is ~183% scaling, so declare `SetProcessDpiAwareness(2)` before any `SetCursorPos` or capture, and capture with a DPI-aware screen BitBlt — `PrintWindow` on Flux's own transparent surface returns black.

**The user's live config must be left exactly as found:** `%APPDATA%\com.flux.launcher\flux.config.json` with `hotkey` `Ctrl+Space`, `mission_hotkey` `Ctrl+Alt+M`, accent orange, opacity 0.85, autostart false, onboarded true, one VS Code pin, workspaces `[]`. Back it up before any dev run and diff at the end. Note that Flux is now *installed* at `%LOCALAPPDATA%\Flux` and may be running — stop it before a dev run so the two do not fight over the hotkeys, and leave it stopped for the controller to restart.

---

### Task 1: Expose fuzzy scores

`fuzzy` computes a score per item and then throws it away, returning only sorted items. Frecency has to blend that score with a usage boost, so it must come out.

**Files:**
- Modify: `src/lib/fuzzy.ts`
- Modify: `src/lib/fuzzy.test.ts`

- [ ] **Step 1: Write the failing tests**

Append to `src/lib/fuzzy.test.ts`:

```ts
describe("fuzzyScored", () => {
  const items = ["Visual Studio Code", "Discord", "Paste"];

  it("returns each surviving item with the score that ranked it", () => {
    const scored = fuzzyScored("code", items, (s) => s);
    expect(scored).toHaveLength(1);
    expect(scored[0].item).toBe("Visual Studio Code");
    expect(scored[0].score).toBeGreaterThan(0);
  });

  it("orders by score, best first", () => {
    const scored = fuzzyScored("st", ["Paste", "Visual Studio"], (s) => s);
    expect(scored.map((s) => s.item)).toEqual(["Visual Studio", "Paste"]);
    expect(scored[0].score).toBeGreaterThan(scored[1].score);
  });

  it("passes everything through at score 0 for an empty query", () => {
    // Score 0 rather than a match score: nothing was matched, so a later
    // frecency boost is the only thing that should order these.
    const scored = fuzzyScored("  ", items, (s) => s);
    expect(scored.map((s) => s.item)).toEqual(items);
    expect(scored.every((s) => s.score === 0)).toBe(true);
  });

  it("still backs fuzzy(), which keeps returning bare items", () => {
    expect(fuzzy("code", items, (s) => s)).toEqual(["Visual Studio Code"]);
  });
});
```

Update the import at the top of the file to `import { fuzzy, fuzzyScored } from "./fuzzy";`.

- [ ] **Step 2: Run and watch it fail**

Run: `npm test`
Expected: the file fails to resolve `fuzzyScored`.

- [ ] **Step 3: Implement**

In `src/lib/fuzzy.ts`, replace the exported `fuzzy` with:

```ts
export interface Scored<T> {
  item: T;
  score: number;
}

/**
 * Ranks `items` like `fuzzy`, but hands back the score that did the ranking.
 *
 * Frecency blends a usage boost into these numbers, so they have to survive the
 * call. An empty query scores everything 0 rather than dropping out early —
 * that leaves the original order intact while still letting a caller add a
 * boost on top, which is what ranks a bare search box by what you use most.
 */
export function fuzzyScored<T>(query: string, items: T[], key: (item: T) => string): Scored<T>[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return items.map((item) => ({ item, score: 0 }));

  return items
    .map((item) => ({ item, score: score(needle, key(item)) }))
    .filter((scored): scored is Scored<T> => scored.score !== null)
    .sort((a, b) => b.score - a.score);
}

/**
 * Ranks `items` by how well `key(item)` matches `query`, best first. Items the
 * query is not a subsequence of are dropped; an empty query passes everything
 * through in its original order.
 */
export function fuzzy<T>(query: string, items: T[], key: (item: T) => string): T[] {
  return fuzzyScored(query, items, key).map((scored) => scored.item);
}
```

- [ ] **Step 4: Run and watch it pass**

Run: `npm test` — expect the existing suite plus 4 new, all green. Run `npm run build` too; every existing `fuzzy` caller must still compile untouched.

- [ ] **Step 5: Commit**

```
git add src/lib/fuzzy.ts src/lib/fuzzy.test.ts
git commit -m "feat: expose fuzzy match scores"
```

### Task 2: The frecency module

**Files:**
- Create: `src/lib/frecency.ts`
- Create: `src/lib/frecency.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `src/lib/frecency.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { BOOST_CAP, boost, decay, rankByFrecency } from "./frecency";
import type { Usage } from "./frecency";

const DAY = 86_400_000;
const NOW = 1_700_000_000_000;

describe("decay", () => {
  it("weights by age bucket", () => {
    expect(decay(0)).toBe(1);
    expect(decay(DAY - 1)).toBe(1);
    expect(decay(DAY)).toBe(0.7);
    expect(decay(7 * DAY - 1)).toBe(0.7);
    expect(decay(7 * DAY)).toBe(0.4);
    expect(decay(30 * DAY - 1)).toBe(0.4);
    expect(decay(30 * DAY)).toBe(0.15);
    expect(decay(365 * DAY)).toBe(0.15);
  });
});

describe("boost", () => {
  it("is zero for something never launched", () => {
    expect(boost(undefined, NOW)).toBe(0);
  });

  it("grows with count and shrinks with age", () => {
    const fresh = boost({ count: 3, last_used_ms: NOW }, NOW);
    const stale = boost({ count: 3, last_used_ms: NOW - 60 * DAY }, NOW);
    expect(fresh).toBeGreaterThan(stale);
    expect(stale).toBeGreaterThan(0);
  });

  it("never exceeds the cap, however heavily used", () => {
    expect(boost({ count: 10_000, last_used_ms: NOW }, NOW)).toBe(BOOST_CAP);
  });

  it("treats a clock that ran backwards as brand new rather than ancient", () => {
    // A timestamp in the future would otherwise produce a negative age.
    expect(boost({ count: 1, last_used_ms: NOW + DAY }, NOW)).toBe(decay(0));
  });
});

describe("rankByFrecency", () => {
  const usage: Usage = { "app:b": { count: 5, last_used_ms: NOW } };

  it("breaks a tie in favour of what you actually launch", () => {
    const ranked = rankByFrecency(
      [
        { item: "app:a", score: 10 },
        { item: "app:b", score: 10 },
      ],
      (k) => k,
      usage,
      NOW,
    );
    expect(ranked).toEqual(["app:b", "app:a"]);
  });

  it("does not let usage overturn a clearly better match", () => {
    const ranked = rankByFrecency(
      [
        { item: "app:a", score: 40 },
        { item: "app:b", score: 10 },
      ],
      (k) => k,
      usage,
      NOW,
    );
    expect(ranked).toEqual(["app:a", "app:b"]);
  });

  it("is stable for entries with nothing to separate them", () => {
    const ranked = rankByFrecency(
      [
        { item: "app:x", score: 5 },
        { item: "app:y", score: 5 },
      ],
      (k) => k,
      {},
      NOW,
    );
    expect(ranked).toEqual(["app:x", "app:y"]);
  });
});
```

- [ ] **Step 2: Run and watch it fail**

Run: `npm test`
Expected: cannot resolve `./frecency`.

- [ ] **Step 3: Implement**

Create `src/lib/frecency.ts`:

```ts
import type { Scored } from "./fuzzy";

/**
 * How often and how recently each launchable thing was picked from the search
 * bar, keyed by the same string the result list uses (`app:<path>`,
 * `file:<path>`, `tool:<id>`, `web`).
 *
 * Field names are snake_case because they cross from Rust verbatim.
 */
export interface UsageEntry {
  count: number;
  last_used_ms: number;
}

export type Usage = Record<string, UsageEntry>;

const DAY = 86_400_000;

/**
 * The most a usage boost can add, in the same units the fuzzy scorer emits
 * (+8 for a word-boundary start, +4 consecutive, +2 per matched character).
 *
 * A cap is the whole reason this feels smart rather than broken: without one, a
 * heavily-used app wins queries it barely matches, and the search bar starts
 * ignoring what you typed. One word-boundary match is enough to break ties
 * between comparable matches and never enough to overturn a better one.
 */
export const BOOST_CAP = 8;

/** Weight for something last used `ageMs` ago. Bucketed, because the precision
 *  a continuous curve would buy is not precision anyone can perceive. */
export function decay(ageMs: number): number {
  if (ageMs < DAY) return 1;
  if (ageMs < 7 * DAY) return 0.7;
  if (ageMs < 30 * DAY) return 0.4;
  return 0.15;
}

export function boost(entry: UsageEntry | undefined, now: number): number {
  if (!entry) return 0;
  // A future timestamp means the clock moved, not that the entry is ancient.
  const age = Math.max(0, now - entry.last_used_ms);
  return Math.min(BOOST_CAP, entry.count * decay(age));
}

/**
 * Final ordering: match quality plus a capped usage boost, best first.
 *
 * `sort` is stable in every engine this runs on, so entries that tie keep the
 * order their caller gave them.
 */
export function rankByFrecency<T>(
  scored: Scored<T>[],
  keyOf: (item: T) => string,
  usage: Usage,
  now: number,
): T[] {
  return scored
    .map((entry) => ({
      item: entry.item,
      total: entry.score + boost(usage[keyOf(entry.item)], now),
    }))
    .sort((a, b) => b.total - a.total)
    .map((entry) => entry.item);
}
```

- [ ] **Step 4: Run and watch it pass**

Run: `npm test` — expect the previous total plus 8 new, all green.

- [ ] **Step 5: Commit**

```
git add src/lib/frecency.ts src/lib/frecency.test.ts
git commit -m "feat: add frecency scoring"
```

### Task 3: The Rust usage store

**Files:**
- Create: `src-tauri/src/usage.rs`
- Modify: `src-tauri/src/config.rs` (extract the atomic write so both callers share it)
- Modify: `src-tauri/src/lib.rs` (`mod usage;` + register two commands)

- [ ] **Step 1: Extract the atomic write from `config.rs`**

`config.rs::save` writes to a temp file and renames it into place. Pull that out so the usage store cannot drift from it:

```rust
/// Writes `bytes` to `path` without ever leaving a half-written file there.
///
/// The write lands on a temp file first and is renamed into place, because a
/// process that dies mid-write would otherwise truncate the real one — and the
/// next read would treat that as corruption and move it aside.
pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("could not create {parent:?}: {e}"))?;
    }
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, bytes).map_err(|e| format!("could not write {tmp:?}: {e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("could not replace {path:?}: {e}"))
}
```

Rewrite `config::save` to call it. The existing config tests must still pass unchanged — run `cargo test config` before moving on.

- [ ] **Step 2: Write the failing tests**

Create `src-tauri/src/usage.rs` with the functions stubbed as `unimplemented!()` plus:

```rust
#[cfg(test)]
mod tests {
    use super::*;

    fn temp(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("flux-usage-{tag}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("usage.json")
    }

    #[test]
    fn missing_file_is_an_empty_history() {
        let path = temp("missing");
        std::fs::remove_file(&path).ok();
        assert!(load(&path).is_empty());
    }

    #[test]
    fn a_launch_round_trips() {
        let path = temp("roundtrip");
        let mut usage = Usage::new();
        record(&mut usage, "app:C:\\a.lnk", 1_700_000_000_000);
        save(&path, &usage).unwrap();

        let back = load(&path);
        let entry = back.get("app:C:\\a.lnk").expect("entry survived");
        assert_eq!(entry.count, 1);
        assert_eq!(entry.last_used_ms, 1_700_000_000_000);
        std::fs::remove_dir_all(path.parent().unwrap()).ok();
    }

    #[test]
    fn recording_again_counts_up_and_restamps() {
        let mut usage = Usage::new();
        record(&mut usage, "app:x", 1_000);
        record(&mut usage, "app:x", 2_000);
        let entry = usage.get("app:x").unwrap();
        assert_eq!(entry.count, 2);
        assert_eq!(entry.last_used_ms, 2_000);
    }

    #[test]
    fn a_corrupt_file_reads_as_empty_rather_than_failing_a_launch() {
        let path = temp("corrupt");
        std::fs::write(&path, b"{ not json").unwrap();
        assert!(load(&path).is_empty());
        std::fs::remove_dir_all(path.parent().unwrap()).ok();
    }

    #[test]
    fn pruning_keeps_the_most_recent() {
        let mut usage = Usage::new();
        for i in 0..(MAX_ENTRIES + 50) {
            record(&mut usage, &format!("app:{i}"), i as u64);
        }
        prune(&mut usage);
        assert_eq!(usage.len(), MAX_ENTRIES);
        // The oldest went; the newest stayed.
        assert!(!usage.contains_key("app:0"));
        assert!(usage.contains_key(&format!("app:{}", MAX_ENTRIES + 49)));
    }
}
```

- [ ] **Step 3: Run and watch it fail**

Run in `src-tauri`: `cargo test usage`
Expected: failures from `unimplemented!()`, not compile errors.

- [ ] **Step 4: Implement**

```rust
use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

/// One entry per launchable thing, keyed by the string the result list uses.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct UsageEntry {
    pub count: u32,
    pub last_used_ms: u64,
}

pub type Usage = HashMap<String, UsageEntry>;

const USAGE_FILE: &str = "usage.json";

/// Kept separate from the config on purpose: this file is rewritten on every
/// launch, and churning a file the user is invited to hand-edit — and risking
/// their pins to a corrupt counter — is a bad trade for a ranking hint.
fn usage_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("no app data dir: {e}"))?;
    Ok(dir.join(USAGE_FILE))
}

/// Ranking history is a nicety, so every failure here reads as "no history"
/// rather than propagating. Losing the ordering hint is invisible; failing a
/// launch because a counter file went bad would not be.
pub fn load(path: &Path) -> Usage {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Usage::new(),
        Err(e) => {
            eprintln!("flux: could not read {path:?} ({e}); starting with no history");
            return Usage::new();
        }
    };
    // Strip a BOM: an editor that saved this file would otherwise make it
    // unparseable, the same trap the config hit.
    let text = String::from_utf8_lossy(&bytes);
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    serde_json::from_str(text).unwrap_or_else(|e| {
        eprintln!("flux: {path:?} is not valid usage history ({e}); starting fresh");
        Usage::new()
    })
}

pub fn save(path: &Path, usage: &Usage) -> Result<(), String> {
    let json = serde_json::to_vec_pretty(usage).map_err(|e| e.to_string())?;
    crate::config::write_atomic(path, &json)
}

pub fn record(usage: &mut Usage, key: &str, now_ms: u64) {
    let entry = usage.entry(key.to_string()).or_default();
    entry.count += 1;
    entry.last_used_ms = now_ms;
}

/// The store would otherwise grow forever, one entry per one-off file opened.
const MAX_ENTRIES: usize = 500;

pub fn prune(usage: &mut Usage) {
    if usage.len() <= MAX_ENTRIES {
        return;
    }
    let mut by_recency: Vec<(String, u64)> =
        usage.iter().map(|(k, v)| (k.clone(), v.last_used_ms)).collect();
    by_recency.sort_by(|a, b| b.1.cmp(&a.1));
    let keep: std::collections::HashSet<String> =
        by_recency.into_iter().take(MAX_ENTRIES).map(|(k, _)| k).collect();
    usage.retain(|k, _| keep.contains(k));
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[tauri::command(async)]
pub fn get_usage(app: AppHandle) -> Result<Usage, String> {
    Ok(load(&usage_path(&app)?))
}

#[tauri::command(async)]
pub fn record_launch(app: AppHandle, key: String) -> Result<(), String> {
    let path = usage_path(&app)?;
    let mut usage = load(&path);
    record(&mut usage, &key, now_ms());
    prune(&mut usage);
    save(&path, &usage)
}
```

- [ ] **Step 5: Run and watch it pass**

Run: `cargo test` (all green), then `cargo clippy --all-targets -- -D warnings`.

- [ ] **Step 6: Register and commit**

Add `mod usage;` to `lib.rs` and `usage::get_usage, usage::record_launch` to the `generate_handler!` list.

```
git add src-tauri
git commit -m "feat: record which search results get launched"
```

### Task 4: UWP / Store apps in the index

**Files:**
- Create: `src-tauri/src/packaged.rs`
- Modify: `src-tauri/src/apps.rs` (add `kind` to `AppEntry`, merge packaged entries, launch them)
- Modify: `src-tauri/src/lib.rs` (`mod packaged;`)

- [ ] **Step 1: Write the failing test for the filter**

Create `src-tauri/src/packaged.rs` with `is_packaged_aumid` stubbed as `unimplemented!()` plus:

```rust
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packaged_ids_are_the_ones_with_an_app_part() {
        // shell:AppsFolder lists Win32 programs too, and without this filter
        // every Start Menu shortcut would appear twice — once from the .lnk
        // scan and once from here.
        assert!(is_packaged_aumid("Microsoft.WindowsCalculator_8wekyb3d8bbwe!App"));
        assert!(is_packaged_aumid("Microsoft.WindowsTerminal_8wekyb3d8bbwe!App"));

        assert!(!is_packaged_aumid("C:\\Program Files\\App\\app.exe"));
        assert!(!is_packaged_aumid("{7C5A40EF-A0FB-4BFC-874A-C0F2E0B9FA8E}\\App\\app.exe"));
        assert!(!is_packaged_aumid("Some.Thing_hash"));
        assert!(!is_packaged_aumid(""));
    }
}
```

- [ ] **Step 2: Run and watch it fail**

Run in `src-tauri`: `cargo test packaged`
Expected: a panic from `unimplemented!()`.

- [ ] **Step 3: Implement the filter**

```rust
/// True for a packaged (Store/UWP) app's AppUserModelID.
///
/// A packaged AUMID is `PackageFamilyName!ApplicationId` — the `!` is what
/// separates it from a Win32 entry, which `shell:AppsFolder` gives as a file
/// system path or a shell GUID path. Path separators rule out the shapes that
/// happen to contain a `!` in a folder name.
pub fn is_packaged_aumid(id: &str) -> bool {
    match id.split_once('!') {
        Some((family, app)) => {
            !family.is_empty()
                && !app.is_empty()
                && !id.contains('\\')
                && !id.contains('/')
        }
        None => false,
    }
}
```

- [ ] **Step 4: Run and watch it pass**

Run: `cargo test packaged` — green.

- [ ] **Step 5: Implement the enumeration**

Append to `packaged.rs`. The exact `windows` 0.62 signatures may differ from this sketch — adjust to what compiles, checking docs.rs or the context7 MCP rather than guessing.

```rust
use windows::core::{Interface, HSTRING, PCWSTR};
use windows::Win32::System::Com::{CoTaskMemFree, CLSCTX_ALL};
use windows::Win32::UI::Shell::{
    IEnumShellItems, IShellItem, SHCreateItemFromParsingName, BHID_EnumItems,
    SIGDN_NORMALDISPLAY, SIGDN_PARENTRELATIVEPARSING,
};

/// A Store app as the shell describes it.
pub struct PackagedApp {
    pub name: String,
    /// The AppUserModelID, which is also how it is launched.
    pub aumid: String,
}

/// Every packaged app the shell knows about.
///
/// `shell:AppsFolder` is the "all applications" list, so it includes Win32
/// programs as well; those are dropped here because the Start Menu `.lnk` scan
/// already found them, with real icons and real target paths.
///
/// Errors are swallowed into an empty list by the caller: a shell that will not
/// enumerate should cost the user their Store apps, not their search.
pub fn list() -> Result<Vec<PackagedApp>, String> {
    unsafe {
        let folder: IShellItem =
            SHCreateItemFromParsingName(&HSTRING::from("shell:AppsFolder"), None)
                .map_err(|e| format!("could not open the apps folder: {e}"))?;
        let items: IEnumShellItems = folder
            .BindToHandler(None, &BHID_EnumItems)
            .map_err(|e| format!("could not enumerate the apps folder: {e}"))?;

        let mut out = Vec::new();
        loop {
            let mut fetched = [None; 1];
            let mut count = 0u32;
            if items.Next(&mut fetched, Some(&mut count)).is_err() || count == 0 {
                break;
            }
            let Some(item) = fetched[0].take() else { break };

            let aumid = display_name(&item, SIGDN_PARENTRELATIVEPARSING);
            let Some(aumid) = aumid else { continue };
            if !is_packaged_aumid(&aumid) {
                continue;
            }
            let Some(name) = display_name(&item, SIGDN_NORMALDISPLAY) else {
                continue;
            };
            out.push(PackagedApp { name, aumid });
        }
        Ok(out)
    }
}

unsafe fn display_name(item: &IShellItem, kind: windows::Win32::UI::Shell::SIGDN) -> Option<String> {
    let raw: PWSTR = item.GetDisplayName(kind).ok()?;
    let text = raw.to_string().ok();
    CoTaskMemFree(Some(raw.0 as *const _));
    text
}
```

Import `PWSTR` from `windows::core`. COM must be initialised on the calling thread — `apps::index_apps` is where this is called from, so initialise there with the same `ComGuard` pattern `actions.rs` already uses (or reuse that guard if it is reachable; if it is private, mirror it rather than making it public for one caller).

Add an opt-in live test:

```rust
    #[test]
    #[ignore]
    fn the_real_apps_folder_has_packaged_apps() {
        let apps = list().expect("enumeration failed");
        println!("found {} packaged apps", apps.len());
        assert!(!apps.is_empty(), "no Store apps found — is this a stripped Windows?");
        assert!(apps.iter().all(|a| is_packaged_aumid(&a.aumid)));
    }
```

- [ ] **Step 6: Merge into the app index**

In `apps.rs`, add the kind to the entry:

```rust
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum AppKind {
    /// Found as a Start Menu `.lnk`; `path` is the shortcut, `target` the exe.
    Win32,
    /// Found in shell:AppsFolder; `path` is the AppUserModelID and there is no
    /// target — a packaged app has no exe to point at.
    Packaged,
}

pub struct AppEntry {
    pub name: String,
    pub path: String,
    pub target: String,
    pub icon: Option<String>,
    pub kind: AppKind,
}
```

Existing `.lnk` entries get `kind: AppKind::Win32`. After the Start Menu scan, append the packaged ones:

```rust
    // ponytail: packaged apps get the letter avatar — `systemicons` resolves
    // icons from file paths and an AUMID has none. Upgrade path is reading the
    // logo out of the package manifest.
    match packaged::list() {
        Ok(found) => entries.extend(found.into_iter().map(|app| AppEntry {
            name: app.name,
            path: app.aumid.clone(),
            target: app.aumid,
            icon: None,
            kind: AppKind::Packaged,
        })),
        Err(e) => eprintln!("flux: could not list Store apps ({e}); Start Menu apps only"),
    }
```

Sort by name after the merge so the two sources interleave rather than appearing as two blocks.

- [ ] **Step 7: Launch packaged apps**

`launch_app` currently starts a path. A packaged app is started through the shell instead. Route on the shape rather than adding a parameter, so the frontend does not have to care:

```rust
    // A packaged app has no path to start; the shell launches it by AUMID.
    if packaged::is_packaged_aumid(&path) {
        return start(&format!("shell:AppsFolder\\{path}"));
    }
```

at the top of the launch command, before the existing behaviour.

- [ ] **Step 8: Verify**

Run: `cargo test` (all green), `cargo test packaged -- --ignored` (report the count printed), `cargo clippy --all-targets -- -D warnings`.

- [ ] **Step 9: Commit**

```
git add src-tauri
git commit -m "feat: index Store apps alongside Start Menu apps"
```

### Task 5: Wire it into the search bar

**Files:**
- Modify: `src/lib/commands.ts`
- Modify: `src/views/Overlay.tsx`
- Modify: `src/components/SearchBar.tsx`

- [ ] **Step 1: Extend the bridge**

In `src/lib/commands.ts`:

```ts
export type AppKind = "win32" | "packaged";

/** A packaged app's `path` is its AppUserModelID and `icon` is always null —
 *  see the launcher, which routes on that shape. */
export interface AppEntry {
  name: string;
  path: string;
  target: string;
  icon: string | null;
  kind: AppKind;
}

export function getUsage(): Promise<Usage> {
  return invoke("get_usage");
}

/** Fire-and-forget: ranking history is never worth failing a launch for. */
export function recordLaunch(key: string): Promise<void> {
  return invoke("record_launch", { key });
}
```

Import `Usage` from `./frecency` and re-export it, or import it in the consumers directly — pick one and be consistent.

- [ ] **Step 2: Fetch usage per showing**

In `src/views/Overlay.tsx`, alongside the existing app-index and recent-files fetches (which already run on the `refreshKey` bump), add `getUsage()` into the same effect, hold it in state defaulting to `{}`, and pass it to `SearchBar` as a `usage` prop. A failed read logs and leaves `{}` — every score is then its match score alone, which is exactly the old behaviour.

- [ ] **Step 3: Merge the ranking**

In `SearchBar.tsx`, replace the `results` memo. The three sources become one pool, and per-kind limits go away in favour of one total:

```tsx
  const results = useMemo<Result[]>(() => {
    if (!query.trim()) return [];

    const appRows = fuzzyScored(query, apps, (a) => a.name).map((scored) => ({
      score: scored.score,
      result: {
        key: `app:${scored.item.path}`,
        kind: "app" as const,
        name: scored.item.name,
        detail: scored.item.kind === "packaged" ? "Store app" : scored.item.target,
        icon: scored.item.icon,
        pinPath: scored.item.path,
        run: () => launchApp(scored.item.path),
      },
    }));

    // Add-mode can only pin apps, so the other kinds would be dead rows.
    if (addMode) {
      return rankByFrecency(
        appRows.map((r) => ({ item: r.result, score: r.score })),
        (result) => result.key,
        usage,
        Date.now(),
      ).slice(0, LIMITS.total);
    }

    const toolRows = fuzzyScored(query, tools, (t) => t.name).map((scored) => ({
      item: scored.item,
      score: scored.score,
    }));

    const fileRows = fuzzyScored(query, recents, (f) => f.name).map((scored) => ({
      score: scored.score,
      item: {
        key: `file:${scored.item.path}`,
        kind: "file" as const,
        name: scored.item.name,
        detail: scored.item.path,
        icon: null,
        run: () => openPath(scored.item.path),
      } as Result,
    }));

    const merged = rankByFrecency(
      [...appRows.map((r) => ({ item: r.result, score: r.score })), ...toolRows, ...fileRows],
      (result) => result.key,
      usage,
      Date.now(),
    ).slice(0, LIMITS.total);

    // Only when nothing else matched: a permanent row at the bottom of every
    // result list would be clutter, and this is a fallback, not a feature.
    if (merged.length === 0) return [webSearch(query)];
    return merged;
  }, [query, apps, recents, tools, addMode, usage]);
```

with, above the component:

```tsx
/** ponytail: Google, hardcoded. A config field is the upgrade if it ever matters. */
const webSearch = (query: string): Result => ({
  key: "web",
  kind: "tool",
  name: `Search the web for "${query.trim()}"`,
  detail: "google.com",
  icon: null,
  run: () => openPath(`https://www.google.com/search?q=${encodeURIComponent(query.trim())}`),
});
```

Delete the now-unused `LIMITS.app`, `LIMITS.tool` and `LIMITS.file`, keeping `LIMITS.total`.

- [ ] **Step 4: Record launches**

In `pick`, after a successful run and before hiding, fire `void recordLaunch(result.key)`. Do not await it and do not let a rejection block the launch — catch and log. Add-mode pins must NOT record: pinning is not launching.

- [ ] **Step 5: Verify**

`npm run build` and `npm test` clean. Then stop the installed Flux (`Stop-Process -Name flux`) and run `npm run tauri dev`, checking and reporting each:
1. Search still finds and launches Start Menu apps.
2. A Store app appears — search for "Calculator" or "Photos" — with a letter avatar and the "Store app" detail line, and launching it works.
3. Launch the same app three or four times, then type a two-character prefix it shares with something else; it should now come first. This is the whole feature — confirm it actually reorders.
4. A recent file that matches well now outranks an app that matches poorly. This is the behaviour change; confirm it happened.
5. Type nonsense (`zzzqqq`) — exactly one result, the web search, and Enter opens Google.
6. `%APPDATA%\com.flux.launcher\usage.json` exists and its counts match what you launched.

Kill everything you started, restore the config, and leave the installed Flux stopped.

- [ ] **Step 6: Commit**

```
git add -A
git commit -m "feat: rank search results by match quality and use"
```

### Task 6: Documentation and final pass

**Files:**
- Modify: `README.md`
- Modify: `HANDOVER.md`

- [ ] **Step 1: README**

Update the fuzzy-search feature bullet to say results are ranked by match quality *and* how often you launch them; mention Store apps now appear; add the web fallback. Under Configuration, document `usage.json` beside `flux.config.json` — what it holds, that deleting it only resets ranking, and that it is capped at 500 entries. Remove the "Win32 apps only" known issue if Store apps now appear (verify first), or narrow it to MSI advertised shortcuts, which are still missed. Add a known issue that Store apps show a letter instead of their real icon.

- [ ] **Step 2: HANDOVER**

Add a section recording: the merge from kind-grouped to single-pool ranking and why (the old grouping was an artifact, not a decision); that `fuzzy` now delegates to `fuzzyScored`; the `BOOST_CAP` rationale — usage breaks ties, never overturns a better match; that usage lives outside the config deliberately; and that packaged apps are keyed by AUMID with no icon, with manifest extraction as the upgrade path.

- [ ] **Step 3: Full test pass**

Run and paste all four: `cargo test`, `cargo clippy --all-targets -- -D warnings` (in `src-tauri`), `npm test`, `npm run build` (repo root).

- [ ] **Step 4: Commit**

```
git add -A
git commit -m "docs: document search ranking and Store apps"
```

---

## Self-review notes

- **Spec coverage.** Ranking merge → Tasks 1, 2, 5. Usage store, pruning, atomic save reuse, corrupt-reads-empty → Task 3. UWP enumeration, AUMID filter, launching, deferred icons, `kind` field → Task 4. Web fallback → Task 5. Fetch-per-showing and pass-down → Task 5 Step 2. What records usage (search bar only, not pins or Mission Control) → Task 5 Step 4. Testing requirements sit in the tasks that create the code they cover.
- **Type consistency.** `UsageEntry { count, last_used_ms }` is snake_case in Rust (Task 3) and in the TS interface (Task 2), which is correct because it crosses verbatim — there is no `rename_all` on the Rust struct. `Usage` is `HashMap<String, UsageEntry>` / `Record<string, UsageEntry>`. `Scored<T> { item, score }` from Task 1 is what `rankByFrecency` consumes in Task 2 and what Task 5 builds. `AppKind` serialises lowercase (`win32` | `packaged`) matching the TS union. Result keys are `app:<path>`, `file:<path>`, `tool:<id>`, `web` in both the frecency doc comment and Task 5's construction.
- **Known risk.** The `windows` 0.62 shell-enumeration API in Task 4 Step 5 is the least certain code here; it is explicitly flagged as a sketch to adapt, and the AUMID filter it depends on is tested independently of it.
- **Deliberate ordering.** Task 1 must land before Task 2 (which imports `Scored`), and Task 3 before Task 5 (which calls the commands). Tasks 3 and 4 are independent of each other.
