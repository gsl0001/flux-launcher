import { LIMITS, bestFieldScore, rowFromSpec, type Result } from "../buildResults";
import { keyFor } from "../kinds";
import type { ClipRow } from "../commands";
import type { ResultRowSpec, ResultSource, ScoredRow } from "./types";

export type { ClipRowFacts } from "./types";

/**
 * The clipboard source (SI-13 – SI-15, CL-16 – CL-19).
 *
 * **Not in `defaultSources`, and that is the whole design.** CL-16 keeps
 * clipboard entries out of the general pool — a history of every string the
 * user has copied is the single largest source of pool dilution available, and
 * it matches on substrings of ordinary words — so this source is asked only
 * inside clipboard mode, reached by `//` or by `Ctrl+Alt+V`. What the general
 * pool gets instead is `clipFallbackRow`: one row, shown only when every other
 * source returned nothing.
 *
 * It is a `ResultSource` all the same, so the row shape, the KB-8 alternates
 * and the scoring are the pool's rather than a second implementation. What it
 * cannot share is the *driver*: `buildResults` returns `[]` for an empty query,
 * and an empty clipboard query is the mode's most common state — it lists the
 * history by recency. `buildClipResults` below is that driver.
 */

/**
 * Below this many characters a non-empty clipboard query returns nothing
 * (SI-15).
 *
 * One or two characters match almost everything in a 2,000-entry history, which
 * is strictly worse than the recency list the empty query already shows — so
 * the mode shows the recency list until the query can actually narrow, and says
 * so with the keep-typing hint. There is no such floor for any other kind.
 */
export const CLIP_MIN_QUERY = 3;

/** SI-14: the title is capped here, so one pasted paragraph is still one row. */
const TITLE_CAP = 120;

/** What the general pool's one clipboard row is keyed on (CL-16). It is a
 *  `tool`, not a `clip` — nothing about it is a clipboard entry. */
export const CLIP_FALLBACK_KEY = "clip-search";

/** Text, whitespace-collapsed to one line and capped — SI-14's row title. */
export function oneLine(text: string, cap = TITLE_CAP): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length > cap ? `${flat.slice(0, cap - 1)}…` : flat;
}

/**
 * SI-14's title: the first line of the text, an image's dimensions, or the
 * file name.
 *
 * The order matters. An item copied from Word carries text, rich text *and* an
 * image class, and the text is what the user recognises it by; a pure image has
 * no text to show and its size is the only thing that tells two screenshots
 * apart.
 */
export function clipTitle(row: ClipRow): string {
  const text = oneLine(row.preview);
  if (text) return text;
  if (row.files && row.files.length > 0) {
    return row.files.length === 1 ? basename(row.files[0]) : `${row.files.length} files`;
  }
  if (row.kinds.includes("image")) {
    return row.width && row.height ? `Image ${row.width}×${row.height}` : "Image";
  }
  return "Empty";
}

/** Rounded to the largest unit that is still ≥ 1 — the subtitle has one line. */
export function ago(ms: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - ms) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

/** SI-14: `Copied 4m ago · from Visual Studio Code`. */
export function clipSubtitle(row: ClipRow, now: number): string {
  const when = `Copied ${ago(row.last_used_ms || row.created_ms, now)}`;
  return row.source_exe ? `${when} · from ${row.source_exe}` : when;
}

/**
 * Everything the source needs from the app, injected so a test hands it an
 * array and two spies rather than a Tauri bridge.
 */
export interface ClipEffects {
  /** The list itself. The query goes down to the store, not applied here. */
  load: (query: string, limit?: number) => Promise<ClipRow[]>;
  /** CL-18: write every class back, return focus, Ctrl+V. */
  paste: (row: ClipRow, plain: boolean) => Promise<void>;
  /** CL-17's `Shift+Enter`: put it on the clipboard and close, no paste. */
  copy: (row: ClipRow) => Promise<void>;
  /** The clock the "4m ago" subtitle is measured against. */
  now: number;
}

/** The last path segment of a Windows or POSIX path. */
const basename = (path: string) => path.split(/[\\/]/u).filter(Boolean).pop() ?? path;

/**
 * Why a row refuses to paste, or `null` when it will.
 *
 * A refusal is raised from the row's own verb rather than filtered out of the
 * list: the entry is real, the user copied it, and a row that silently vanished
 * would read as a lost clip. `SearchBar.pick` turns the thrown message into the
 * red strip.
 */
export function refusal(row: ClipRow): string | null {
  if (row.unavailable) return "That clipboard item's content is no longer available.";
  if (row.truncated_by_cap) {
    return "Flux only kept part of that item, so it will not paste it.";
  }
  return null;
}

export function clipSource(query: string, effects: ClipEffects): ResultSource<ClipRow> & {
  /** The rows this source last loaded, by key — what `refine` orders on. */
  facts: Map<string, ClipRow>;
} {
  const facts = new Map<string, ClipRow>();

  return {
    kind: "clip",
    facts,
    // SI-15's floor. `buildClipResults` checks it too, so the hint can be shown
    // instead of an empty list, but it belongs here as well: a future caller
    // that drives this source through `buildResults` gets the floor for free.
    minQueryLength: query ? CLIP_MIN_QUERY : 0,

    async load(_signal, limit) {
      // The query goes down to the backend rather than being applied here: the
      // store holds up to 10,000 entries and SI-14 exposes 2,000 of them, so
      // filtering in the webview would mean marshalling every one of them
      // across the bridge on every keystroke.
      const rows = await effects.load(query, limit);
      facts.clear();
      for (const row of rows) facts.set(keyFor("clip", row.id), row);
      return rows;
    },

    toResult(row): ResultRowSpec {
      const blocked = refusal(row);
      const hasText = row.kinds.includes("text") || (row.files?.length ?? 0) > 0;
      const title = clipTitle(row);
      return {
        key: keyFor("clip", row.id),
        kind: "clip",
        title,
        subtitle: clipSubtitle(row, effects.now),
        // The stored thumbnail, when there is one — an image row that drew a
        // letter avatar of its own dimensions would be telling the user
        // nothing they could not read on the line below.
        icon: row.thumb ?? undefined,
        // The preview and the file paths both, at equal weight: a file item is
        // most often found by typing part of its name.
        searchText: [title, ...(row.files ?? [])],
        primary: async () => {
          if (blocked) throw new Error(blocked);
          await effects.paste(row, false);
        },
        alternates: {
          // KB-8's `clip` row: copy without pasting, and paste as plain text.
          shift: { label: "Copy", run: () => effects.copy(row) },
          // CL-19: an item with no text class has no plain-text form, so the
          // cell is a "—" rather than a second way of doing what Enter does.
          ...(hasText
            ? {
                ctrl: {
                  label: "Paste as plain text",
                  run: async () => {
                    if (blocked) throw new Error(blocked);
                    await effects.paste(row, true);
                  },
                },
              }
            : {}),
        },
        meta: {
          // Both verbs put the overlay away themselves — the paste has to hide
          // *before* it takes the foreground back (FR-2), and the copy hides
          // after its write lands. So the pool must not hide a second time on
          // their behalf, which would announce a visibility change for a window
          // that is already down.
          keepOpen: true,
          // SI-14: the count is incremented on *paste*, not on capture, and the
          // store owns that — capture is not a choice the user made about the
          // entry, so no `clip:` key ever reaches `record_launch`.
          frecency: { key: null },
          clip: {
            pinned: row.pinned,
            unavailable: row.unavailable || row.truncated_by_cap,
            partial: row.truncated_by_deadline,
            hasText,
          },
        },
      };
    },

    /**
     * SI-15 / CL-17's ordering: recency, with pinned above unpinned.
     *
     * Only for the empty query. Once the user has typed, match quality is the
     * question they asked and re-sorting by age would answer a different one —
     * the pinned flag still shows on the row, it just stops deciding.
     */
    refine(scored: ScoredRow[]): ScoredRow[] {
      if (query) return scored;
      const recency = (entry: ScoredRow) => {
        const row = facts.get(entry.row.key);
        return row ? row.last_used_ms || row.created_ms : 0;
      };
      const pinned = (entry: ScoredRow) => (facts.get(entry.row.key)?.pinned ? 1 : 0);
      return [...scored].sort(
        (a, b) => pinned(b) - pinned(a) || recency(b) - recency(a),
      );
    },
  } as ResultSource<ClipRow> & { facts: Map<string, ClipRow> };
}

export interface BuildClipResultsInput {
  /** The clipboard query — everything after `//`, already stripped. */
  query: string;
  effects: ClipEffects;
  signal?: AbortSignal;
}

/**
 * The clipboard mode's own driver (CL-17, SI-15).
 *
 * `buildResults` cannot be it: it returns `[]` for an empty query, and an empty
 * clipboard query is the mode's resting state. Everything else is shared — the
 * source's `toResult`, `bestFieldScore`, `refine`, and the same eight-row cap
 * the pool uses — so a clipboard row is scored and shaped exactly like every
 * other row and only its ordering is the mode's.
 *
 * An empty array is a real answer here and the caller distinguishes three of
 * them: no history at all, a query that matched nothing, and a query too short
 * to ask (SI-15) — which is why the floor is checked by the caller rather than
 * silently returning nothing.
 */
export async function buildClipResults({
  query,
  effects,
  signal,
}: BuildClipResultsInput): Promise<Result[]> {
  const needle = query.trim().toLowerCase();
  // SI-15's floor, enforced before the store is asked rather than after: one
  // or two characters match almost everything in a 2,000-entry history, so the
  // round trip is wasted as well as the rows. The caller shows the keep-typing
  // hint in the list's place.
  if (needle.length > 0 && needle.length < CLIP_MIN_QUERY) return [];

  const source = clipSource(query, effects);
  const items = await source.load(signal, LIMITS.total * 4);

  let scored: ScoredRow[] = [];
  for (const item of items) {
    const spec = source.toResult(item);
    const score = bestFieldScore(needle, spec);
    if (score === null) continue;
    scored.push({ row: rowFromSpec(spec), score });
  }
  // Score first, then the mode's own ordering — `refine` is a no-op for a
  // non-empty query, so this is "best match first" there and "most recent
  // first" for the resting list.
  scored.sort((a, b) => b.score - a.score);
  if (source.refine) scored = source.refine(scored);
  return scored.slice(0, LIMITS.total).map((entry) => entry.row);
}

/**
 * The general pool's single clipboard row (CL-16).
 *
 * "Search clipboard history for 'x' — 3 matches", shown only when every other
 * source returned nothing, on the same rule the web fallback already follows.
 * `keepOpen`, because taking it enters clipboard mode rather than launching
 * anything — the overlay stays exactly where it is and the query grows a `//`.
 */
export function clipFallbackRow(query: string, matches: number, enter: () => void): Result {
  return {
    key: CLIP_FALLBACK_KEY,
    kind: "tool",
    name: `Search clipboard history for "${query.trim()}" — ${matches} match${
      matches === 1 ? "" : "es"
    }`,
    detail: "Clipboard",
    icon: null,
    keepOpen: true,
    run: () => enter(),
  };
}
