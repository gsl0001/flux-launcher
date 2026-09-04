import { LIMITS, bestFieldScore, rowFromSpec, type Result } from "../buildResults";
import { keyFor, type ClipGlyph } from "../kinds";
import type { ClipRow } from "../commands";
import type { ResultRowSpec, ResultSource, RowFields, ScoredRow } from "./types";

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
  // Counted and cut in code points, not UTF-16 units: `slice` on a string that
  // happens to have an emoji at the cap leaves half a surrogate pair behind,
  // and half a surrogate pair renders as the replacement character.
  const points = [...flat];
  return points.length > cap ? `${points.slice(0, cap - 1).join("")}…` : flat;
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
  // CL-14 / §2.5: the row *reads* "content unavailable". Nothing that survived
  // describes what was copied, and a title drawn from a payload that will not
  // decrypt would be a promise the row cannot keep.
  if (row.unavailable) return "content unavailable";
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
  /** SI-14: the cached icon of the app a clip was copied from, by exe base
   *  name. `null` for an exe Flux has no icon for, which is the glyph case. */
  appIcon?: (exe: string | null) => string | null;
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
  // Two states, two sentences (CL-11 and CL-14 are different failures): the
  // payload is gone, or a cap kept only part of it. The truncation wording is
  // the store's own, `clipboard.rs`'s, so the refusal the row raises and the
  // one `clipboard_write` would raise are the same sentence.
  if (row.unavailable) return "That clipboard item's content is no longer available.";
  if (row.truncated_by_cap) {
    return "this clipboard entry was too large to keep in full";
  }
  return null;
}

/**
 * SI-14's icon fallback: the type glyph, when the source app's icon is unknown.
 *
 * A clip has no icon of its own — SI-14 gives it the *source app's* cached
 * icon, and the type glyph is what a copy from an app Flux never indexed (or a
 * copy whose source was never captured) draws instead.
 */
export function clipGlyph(row: ClipRow): ClipGlyph {
  if (row.files && row.files.length > 0) return "clip-files";
  if (row.kinds.includes("text") || row.kinds.includes("rich")) {
    return isUrl(row.preview) ? "clip-link" : "clip-text";
  }
  if (row.kinds.includes("image")) return "clip-image";
  return "clip-text";
}

/** A copied link: the whole payload is one `http(s)` URL. */
const isUrl = (preview: string) => /^https?:\/\/\S+$/iu.test(preview.trim());

/**
 * SI-84's cheap match fields for a clip, cached per row.
 *
 * Module-level and closed over nothing but the row, which is the contract
 * `ResultSource.fields` states; the cache is here rather than in the pool
 * because `clipTitle` collapses whitespace and counts code points, and it is
 * the same answer for the same row on every keystroke of a 2,000-entry
 * history.
 */
const clipFieldCache = new WeakMap<ClipRow, RowFields>();

function clipFields(row: ClipRow): RowFields {
  let fields = clipFieldCache.get(row);
  if (fields === undefined) {
    // The preview and the file paths both, at equal weight: a file item is most
    // often found by typing part of its name.
    fields = { searchText: [clipTitle(row), ...(row.files ?? [])] };
    clipFieldCache.set(row, fields);
  }
  return fields;
}

export function clipSource(query: string, effects: ClipEffects): ResultSource<ClipRow> & {
  /** The rows this source last loaded, by key — what `refine` orders on. */
  facts: Map<string, ClipRow>;
} {
  const facts = new Map<string, ClipRow>();

  return {
    kind: "clip",
    synchronous: true,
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

    fields: clipFields,

    toResult(row): ResultRowSpec {
      const blocked = refusal(row);
      const hasText = row.kinds.includes("text") || (row.files?.length ?? 0) > 0;
      const fields = clipFields(row);
      const title = fields.searchText[0];
      return {
        key: keyFor("clip", row.id),
        kind: "clip",
        title,
        subtitle: clipSubtitle(row, effects.now),
        // SI-14: the source app's cached icon — the same PNG the app row for
        // Code or Word draws, so a history reads as "where this came from" at a
        // glance. The thumbnail is not the icon: it is the same picture at
        // 32 px for every screenshot, which tells two of them apart less well
        // than the dimensions already on the line below. Quick Look shows it
        // full size instead (CL-17), which is where it is worth the space.
        icon: effects.appIcon?.(row.source_exe) ?? undefined,
        searchText: fields.searchText,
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
          // SI-14's fallback, drawn only when the icon above is absent.
          glyph: clipGlyph(row),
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
            // Two badges, not one (CL-11's "two badges, not one"): a truncated
            // item is here and damaged, an unavailable one is gone. Both refuse
            // to paste, and they refuse with different sentences.
            unavailable: row.unavailable,
            truncated: row.truncated_by_cap,
            partial: row.truncated_by_deadline,
            hasText,
            thumb: row.thumb,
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
    // Matched from the cheap fields and shaped into a row only if it survived,
    // for the pool's reason (SI-84): the resting list is 2,000 entries and
    // shows eight of them.
    const hit = bestFieldScore(needle, clipFields(item));
    if (hit === null) continue;
    scored.push({ row: rowFromSpec(source.toResult(item)), score: hit.score });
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
    // SI-7's rule, for a key that is not a thing: `clip-search` names a mode,
    // not something that can be launched, and every time this row was taken it
    // wrote a `clip-search` entry into `usage.json` and then boosted itself
    // with it. A null frecency key means nothing is inherited and — because
    // `usageKeyOf` is what `record_launch` is given — nothing is written.
    frecency: { key: null },
    run: () => enter(),
  };
}
