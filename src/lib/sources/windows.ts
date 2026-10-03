/**
 * The `window` kind's source: every open top-level window as a ranked row.
 *
 * Spec 02 SI-5–SI-10 and SI-20–SI-34, spec 03 WS-3 and WS-5. This is the
 * report's top recommendation made mechanical — *switch, don't launch* — so the
 * rules that matter live here rather than being spread through the pool:
 * what a window row matches on (SI-23), what it is worth (SI-10), when several
 * windows of one app collapse to one row (SI-25–SI-27) and what pressing Enter
 * does (WS-5).
 *
 * The pool still owns ranking, the +2 kind prior, the quota and the freeze
 * machine. What is here is only what is true of windows.
 */

import {
  launchApp as launchAppCommand,
  switchToWindow,
  type AppEntry,
  type WindowInfo,
  type WindowSwitchOutcome,
} from "../commands";
import { score as matchScore } from "../fuzzy";
import { appKey } from "../frecency";
import { keyFor } from "../kinds";
import type { ResultRowSpec, ResultSource, RowFields, ScoredRow } from "./types";

/** SI-10: a window inherits its owning app's history, damped. */
export const WINDOW_INHERIT = 0.85;

/** SI-10: the frontmost window scores +4, the second +3, the fifth nothing. */
export const windowMruBonus = (z: number) => Math.max(0, 4 - z);

// SI-20's `SWITCH_MARGIN` is not here. It was, as a second `= 6` that nothing
// imported: the suppression it governs is the pool's, because SI-20 compares a
// window against an *app* row and this module only ever sees windows. One
// definition, in `buildResults.ts`, beside the `suppressLaunchable` that reads
// it.

/** SI-26: one word-boundary bonus, which is what `fuzzy.ts` pays for a match
 *  that starts a word — so a promotion means the title genuinely says
 *  something the collapsed row does not. */
export const TITLE_PROMOTE_MARGIN = 8;

/** SI-27: *"If I write teams, I want to get a single result."* */
export const MAX_PROMOTED_WINDOWS = 3;

/** SI-23's weights. Title first, then the app name, then the executable's base
 *  name — the best of the three, never their sum. */
export const FIELD_WEIGHTS = [1, 0.95, 0.85];

/**
 * SI-7's `win:` namespace: the executable, lowercased, and the handle.
 *
 * Valid only for the lifetime of one snapshot generation, which is why nothing
 * is ever *recorded* under it — a launch from a window row is recorded under
 * the owning app's key instead (SI-10).
 */
export const windowKey = (w: WindowInfo) =>
  keyFor("window", `${w.exe.toLowerCase()}#0x${w.hwnd.toString(16)}`);

/**
 * The app index, indexed by what a window can be joined on (SI-5's `app_key`).
 *
 * Built once per epoch rather than scanned per window: a linear `apps.find` per
 * window per field is four scans of a 230-entry index for every one of a
 * hundred windows on every keystroke, which is the kind of arithmetic that only
 * shows up on someone else's machine. One `Map` over the lowercased target —
 * the shortcut's exe for a win32 app, the AUMID for a packaged one — answers
 * every lookup this module makes.
 */
export interface AppLookup {
  byTarget: Map<string, AppEntry>;
}

/**
 * Kept per index array, because the source is rebuilt on every render and the
 * index is not.
 *
 * A five-thousand-entry `Map` built per keystroke is a hundred kilobytes of
 * garbage per keystroke, and the collection that eventually takes it lands in
 * whichever source happens to be scoring at the time — which is how a budget
 * gets blamed on the wrong row (SI-84, SI-85). The index arrives from Rust as a
 * new array whenever it changes, so array identity is what makes this sound.
 */
const lookups = new WeakMap<readonly AppEntry[], AppLookup>();

export function appLookup(apps: AppEntry[]): AppLookup {
  const cached = lookups.get(apps);
  if (cached) return cached;
  const byTarget = new Map<string, AppEntry>();
  for (const app of apps) {
    // First writer wins: two shortcuts to one exe are one app, and the index is
    // already ordered the way the pool ranks it.
    const key = app.target.toLowerCase();
    if (key && !byTarget.has(key)) byTarget.set(key, app);
  }
  const lookup = { byTarget };
  lookups.set(apps, lookup);
  return lookup;
}

/** The index entry a window belongs to, or `undefined`. */
export function resolveApp(w: WindowInfo, lookup: AppLookup): AppEntry | undefined {
  const aumid = w.aumid?.toLowerCase();
  if (aumid) {
    const packaged = lookup.byTarget.get(aumid);
    if (packaged) return packaged;
  }
  return w.exe ? lookup.byTarget.get(w.exe.toLowerCase()) : undefined;
}

/**
 * Which app a window belongs to (SI-5's `app_key`).
 *
 * `null` for a portable exe, an app with no Start Menu shortcut, or an elevated
 * process whose path could not be read — SI-22 is explicit that a window must
 * never depend on the index to appear.
 */
export function resolveAppKey(w: WindowInfo, lookup: AppLookup): string | null {
  const app = resolveApp(w, lookup);
  return app ? appKey(app.path) : null;
}

/** The app's display name, or the executable's base name when it is not in the
 *  index (SI-22). Empty for a restricted window, whose exe could not be read. */
export function appNameFor(w: WindowInfo, lookup: AppLookup): string {
  return resolveApp(w, lookup)?.name ?? w.exe_name;
}

/**
 * SI-8: `Foo — Google Chrome` renders as `Foo`.
 *
 * Only when the suffix duplicates the app name the subtitle already carries;
 * a title that merely contains a dash keeps every character of it, because the
 * dash in `report-3 - final` is not a separator.
 */
export function displayTitle(title: string, appName: string): string {
  const trimmed = title.trim();
  if (!appName) return trimmed;
  for (const dash of [" — ", " - ", " – ", " | "]) {
    const suffix = `${dash}${appName}`;
    if (trimmed.toLowerCase().endsWith(suffix.toLowerCase())) {
      const head = trimmed.slice(0, -suffix.length).trim();
      // A window titled exactly the app name has nothing left to say.
      if (head) return head;
    }
  }
  return trimmed;
}

/** The state tokens a row's subtitle carries after the app name (SI-8, SI-30,
 *  SI-32, SI-34, WS-11). Order is fixed so two rows read the same way. */
export function badges(w: WindowInfo, { monitors = 1 }: { monitors?: number } = {}): string[] {
  const out: string[] = [];
  if (w.minimized) out.push("Minimized");
  // SI-34: enumerated, ranked, badged — and refused with a reason when the
  // switch is attempted, never hidden and never silently failed.
  if (w.restricted) out.push("Elevated");
  // WS-11: `on_current_desktop` is the whole of what Flux knows. Desktops are
  // not numbered because `GetWindowDesktopId` is an opaque GUID and numbering
  // them would mean the undocumented interface this spec permanently refuses.
  if (w.on_current_desktop === false) out.push("Another desktop");
  // SI-32: only when there is more than one screen, because "Display 1" on a
  // laptop is noise.
  if (monitors > 1 && w.monitor[2] > 0) out.push(`Display ${monitorLabel(w)}`);
  if (w.off_screen) out.push("Off-screen");
  // No `N windows` here: SI-27's count belongs to the collapsed *group*, not to
  // a window, and `withCount` is what appends it once `refine` knows the group
  // size. This function was carrying a second, never-passed way to produce the
  // same string.
  return out;
}

/** `\\.\DISPLAY2` → `2`, and anything else falls back to the device name. */
export function monitorLabel(w: WindowInfo): string {
  const digits = /DISPLAY(\d+)/i.exec(w.monitor_id);
  return digits ? digits[1] : w.monitor_id;
}

/** The group several windows of one app collapse into (SI-27): the resolved
 *  app key, falling back to the lowercased exe path — never the pid, because
 *  Chromium runs one process per site-instance. */
export const groupKeyFor = (w: WindowInfo, lookup: AppLookup) =>
  resolveAppKey(w, lookup) ?? w.exe.toLowerCase();

export interface WindowSourceDeps {
  /** The app index, for the SI-5 join. Windows appear with or without it. */
  apps: AppEntry[];
  /** How many monitors are attached, which decides the SI-32 badge. */
  monitors?: number;
  /** SI-25: group keys the user has expanded with `→`. */
  expandedGroups?: ReadonlySet<string>;
  /** Injected so the source is testable without a Tauri bridge. */
  switchTo?: (hwnd: number, identityKey: string) => Promise<WindowSwitchOutcome>;
  launchApp?: (path: string) => void | Promise<void>;
  runProgram?: (path: string) => void | Promise<void>;
}

/**
 * The sentence behind a refused switch (WS-52).
 *
 * Every `Refused` outcome reaches the red strip. A `Result::Ok` that did not
 * change the desktop is a bug, not a degraded success, so the source throws
 * rather than resolving — `SearchBar`'s one notify path is what the user sees.
 */
export function switchMessage(title: string, outcome: WindowSwitchOutcome): string | null {
  switch (outcome.outcome) {
    case "focused":
      return null;
    case "timedOut":
      return `${title} did not come to the front in time.`;
    case "refused":
      switch (outcome.reason) {
        case "elevated":
          // WS-9's wording: the reason is Windows', not Flux's, and saying so
          // is what stops this reading as a bug in the launcher.
          return `Windows will not let Flux switch to ${title} — it runs with administrator rights.`;
        case "notResponding":
          return `${title} is not responding.`;
        case "unknown":
          return `${title} would not come to the front; it is flashing in the taskbar.`;
      }
  }
}

/**
 * SI-25–SI-27, as a pure function over this source's scored rows.
 *
 * An app with two or more matching windows becomes one row for its
 * most-recently-focused window, subtitled `N windows`, plus at most three
 * *title-distinct* promotions — a window whose own title beats the collapsed
 * row by a word-boundary bonus is a different answer, not another copy of the
 * same one. `→` on the row puts every window back.
 */
export function collapseWindowGroups(
  scored: ScoredRow[],
  expanded: ReadonlySet<string> = new Set(),
): ScoredRow[] {
  const groups = new Map<string, ScoredRow[]>();
  const out: ScoredRow[] = [];
  for (const entry of scored) {
    const key = entry.row.window?.group;
    if (!key) {
      out.push(entry);
      continue;
    }
    const bucket = groups.get(key);
    if (bucket) bucket.push(entry);
    else groups.set(key, [entry]);
  }

  for (const [key, bucket] of groups) {
    if (bucket.length === 1) {
      out.push(bucket[0]);
      continue;
    }
    // Lowest z first: that is the most-recently-focused window, and it is what
    // the collapsed row represents and what its Enter focuses.
    const byZ = [...bucket].sort((a, b) => (a.row.window?.z ?? 0) - (b.row.window?.z ?? 0));
    if (expanded.has(key)) {
      out.push(
        ...byZ.map((entry) => ({
          ...entry,
          row: { ...entry.row, window: { ...entry.row.window!, indented: true } },
        })),
      );
      continue;
    }
    const [head, ...rest] = byZ;
    out.push({
      ...head,
      row: {
        ...head.row,
        detail: withCount(head.row.detail, bucket.length),
        window: { ...head.row.window!, groupSize: bucket.length },
      },
    });
    // SI-26 measures the *title* alone, on both sides of the comparison: a
    // promotion has to be earned by the window's own identity, not by the app
    // name every sibling shares. Against `head.score` it was measuring a title
    // against a whole row — frecency, kind prior and all — so a group whose
    // head ranked highly for reasons that had nothing to do with its title
    // could never promote a sibling, and one whose head ranked poorly promoted
    // three.
    const headTitle = head.row.leadFieldScore ?? 0;
    const promoted = rest
      .filter((entry) => (entry.row.leadFieldScore ?? 0) >= headTitle + TITLE_PROMOTE_MARGIN)
      .sort((a, b) => (b.row.leadFieldScore ?? 0) - (a.row.leadFieldScore ?? 0))
      .slice(0, MAX_PROMOTED_WINDOWS);
    out.push(...promoted);
  }
  return out;
}

/** Appends `N windows` to a subtitle that already names the app. */
const withCount = (detail: string, count: number) =>
  detail ? `${detail} · ${count} windows` : `${count} windows`;

/**
 * SI-23's match fields, one closure per app index rather than per source.
 *
 * The pool keys its prepared-fields caches on the identity of this function, so
 * a new one means every window is re-prepared. `appLookup` is already kept per
 * index array, so this is kept per lookup: the closure changes exactly when
 * what it reads does, which is the invalidation the pool asks for.
 */
const windowFieldsFor = new WeakMap<AppLookup, (w: WindowInfo) => RowFields>();

function windowFields(lookup: AppLookup): (w: WindowInfo) => RowFields {
  let fields = windowFieldsFor.get(lookup);
  if (fields === undefined) {
    fields = (w) => ({
      searchText: [w.title, appNameFor(w, lookup), w.exe_name],
      weights: FIELD_WEIGHTS,
    });
    windowFieldsFor.set(lookup, fields);
  }
  return fields;
}

/**
 * The source itself.
 *
 * `load` answers from the array the overlay already holds — the window store
 * keeps it warm through `flux:windows-changed` (SI-6), so a keystroke never
 * pays for an enumeration.
 */
export function windowSource(
  windows: WindowInfo[],
  deps: WindowSourceDeps,
): ResultSource<WindowInfo> {
  // SI-5: one lookup map per source, not four scans per window (see
  // `appLookup`). A source is rebuilt when its deps change, which is the epoch.
  const lookup = appLookup(deps.apps);
  const monitors = deps.monitors ?? 1;
  const switchTo = deps.switchTo ?? ((hwnd, key) => switchToWindow(hwnd, key));
  const launch = deps.launchApp ?? launchAppCommand;

  return {
    kind: "window",
    synchronous: true,

    load: async () => windows,

    // SI-84's cheap match fields. Unlike every other source's, this closure
    // reads something outside its item — the app index, for SI-23's second
    // field, so it cannot live at module level, and the pool re-derives from
    // it whenever the index changes underneath. Memoised on the lookup so that
    // "whenever the index changes" is what happens, rather than every epoch:
    // the source object is rebuilt per render and a fresh closure each time
    // invalidated the pool's per-item and per-corpus caches on every keystroke.
    fields: windowFields(lookup),

    toResult: (w) => {
      const appName = appNameFor(w, lookup);
      const key = resolveAppKey(w, lookup);
      const title = displayTitle(w.title, appName);
      const subtitle = [appName, ...badges(w, { monitors })].filter(Boolean).join(" · ");

      const spec: ResultRowSpec = {
        key: windowKey(w),
        kind: "window",
        title,
        subtitle,
        icon: w.icon ?? undefined,
        // SI-23: title, then the app name, then the executable's base name —
        // and never the full path, so `local` must not find Slack (SI-24).
        searchText: [w.title, appName, w.exe_name],
        weights: FIELD_WEIGHTS,
        primary: async () => {
          // WS-5, WS-7: the overlay is still up, which is what makes step 4 of
          // the chain work; `SearchBar` hides only after this resolves.
          const outcome = await switchTo(w.hwnd, w.identity_key);
          const message = switchMessage(title, outcome);
          if (message) throw new Error(message);
        },
        // KB-8: `Shift+Enter` launches a new instance (SI-28). `Ctrl+Enter` is
        // the placement menu (WS-29), which is Horizon 2 and therefore absent
        // rather than offered as something that would do nothing.
        alternates: newInstance(w, lookup, launch, deps.runProgram),
        meta: {
          tooltip: w.exe ? `${w.title}\n${w.exe}` : w.title,
          // SI-7 and SI-10: a window has no history of its own and never
          // accrues one. It inherits 0.85× its app's, plus the z-order bonus,
          // and a launch from this row is recorded under the app's key.
          frecency: {
            key,
            scale: WINDOW_INHERIT,
            bonus: windowMruBonus(w.z_order),
          },
          window: {
            hwnd: w.hwnd,
            z: w.z_order,
            group: groupKeyFor(w, lookup),
            identityKey: w.identity_key,
            minimized: w.minimized,
            // AX-7's two remaining state suffixes. Carried on the row rather
            // than re-read from `WindowInfo` at announce time, because by then
            // the accessible name is built from the `Result` and the window it
            // came from is out of scope — which is why these were missing.
            restricted: w.restricted,
            offScreen: w.off_screen,
          },
        },
      };
      return spec;
    },

    /** SI-25–SI-27 need the whole scored set, which `toResult` never sees. */
    refine: (scored) => collapseWindowGroups(scored, deps.expandedGroups),
  };
}

/**
 * SI-28: `Shift+Enter` starts a new instance of the owning app.
 *
 * When the app is not in the index the window's own executable is re-run; when
 * even that is unavailable — an elevated process whose path could not be read —
 * the modifier is absent rather than offered as something that fails.
 */
function newInstance(
  w: WindowInfo,
  lookup: AppLookup,
  launch: (path: string) => void | Promise<void>,
  runProgram?: (path: string) => void | Promise<void>,
) {
  const app = resolveApp(w, lookup);
  if (app) {
    return {
      shift: {
        label: `Launch a new ${app.name} window`,
        run: async () => {
          await launch(app.path);
        },
      },
    };
  }
  if (w.exe && runProgram) {
    return {
      shift: {
        label: `Run ${w.exe_name}`,
        run: async () => {
          await runProgram(w.exe);
        },
      },
    };
  }
  return undefined;
}

/**
 * Everything this source reads off a window, as one string (SI-74).
 *
 * The store emits `flux:windows-changed` ten times a second while a window is
 * being dragged, and `useWindowList` hands back a fresh array each time. That
 * array's *identity* was what `SearchBar` memoised its source list on, so a drag
 * — or a tab that renames itself on a timer — restarted the search epoch ten
 * times a second: every out-of-process source aborted mid-flight, and the 250 ms
 * settle timer cleared before it could ever fire, so the list never froze and
 * kept re-sorting under the cursor.
 *
 * A rect is not something this source reads. Neither is `last_focused_at`, which
 * the pool takes from `frecency` instead, nor `window_rect`, `monitor`,
 * `maximized`, `cloaked`, `desktop_id` or `pid`. What is left is the fields
 * below — the ones that can actually change a row's text, its badges, its icon
 * or its rank — and comparing those is what lets a drag reach `ActiveApps` and
 * `LiveWindows`, which draw rects, without touching the ranker at all.
 *
 * `icon` is a presence bit rather than the data URL: what matters is that a row
 * has gone from a letter placeholder to a picture, and the URLs are kilobytes.
 */
export const windowRankSignature = (windows: readonly WindowInfo[]): string =>
  windows
    .map((w) =>
      [
        w.hwnd,
        w.title,
        w.z_order,
        w.minimized ? 1 : 0,
        w.restricted ? 1 : 0,
        w.on_current_desktop,
        w.monitor_id,
        w.icon ? 1 : 0,
        // `badges()` reads it, so a window dragged off screen and back has to
        // change the signature or its "Off-screen" badge goes stale.
        w.off_screen ? 1 : 0,
      ].join("|"),
    )
    .join("\n");

/** The title-only score SI-26 promotes on, exported so the pool can stamp it
 *  onto a row before `refine` sees it. */
export const titleScore = (needle: string, w: WindowInfo) => matchScore(needle, w.title) ?? 0;

export default windowSource;
