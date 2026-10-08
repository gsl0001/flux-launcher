import KEY_PREFIXES from "./keyPrefixes.json";

/**
 * Every kind of row that can sit in the one ranked pool (SI-1).
 *
 * They are kinds, not tiers: nothing renders in a fixed positional block, and
 * the only two places kind is allowed to touch ordering are the +2 window prior
 * (SI-66) and the tiebreak that fires only on a genuine tie (SI-67).
 */
export type ResultKind =
  | "app" // installed application (win32 or packaged)
  | "window" // an open top-level window
  | "setting" // ms-settings: page or Control Panel applet
  | "file" // recent file/folder, or indexed file
  | "clip" // clipboard history entry — clipboard mode only, CL-16
  | "snippet" // text snippet / expansion
  | "action" // parameterised system action
  | "tool" // built-in tool, /command, web fallback
  | "semantic"; // Horizon 3

/**
 * The identity namespace each kind writes its keys under (SI-2).
 *
 * The prefix is what keeps an app and a file of the same path apart, and it is
 * load-bearing on both sides of the bridge: `usage.rs::migrate` rewrites any key
 * whose prefix it does not recognise as an app key, so a namespace that exists
 * here and not in `keyPrefixes.json` silently loses its launch history.
 */
export const KEY_PREFIX = {
  app: "app:",
  window: "win:",
  setting: "set:",
  file: "file:",
  clip: "clip:",
  snippet: "snip:",
  action: "act:",
  tool: "tool:",
  semantic: "sem:",
} as const satisfies Record<ResultKind, string>;

/** `keyFor("setting", "ms-settings.powersleep")` → `set:ms-settings.powersleep`. */
export const keyFor = (kind: ResultKind, id: string) => `${KEY_PREFIX[kind]}${id}`;

/**
 * A `/command` row's key. Its own builder rather than `keyFor("tool", id)`
 * because a user's command and a built-in tool of the same name are different
 * things with different histories (SI-2).
 *
 * `cmd:` and `web` belong to no single kind — both rows are `kind: "tool"` —
 * which is why they are builders here rather than entries in `KEY_PREFIX`.
 */
export const commandKey = (id: string) => `cmd:${id}`;

/** The web-search fallback: the one key with no namespace at all. */
export const WEB_KEY = "web";

/**
 * The canonical namespace list, shared with Rust.
 *
 * It lives in JSON rather than in this file because `usage.rs` reads the same
 * bytes through `include_str!` — one list, checked from both languages, so
 * adding a kind without adding its namespace fails the build (SI-3).
 */
export const KNOWN_PREFIXES: readonly string[] = KEY_PREFIXES;

/**
 * The category glyphs a `setting` row can draw (SI-11: a per-category glyph
 * from a fixed set of fourteen, not an extracted shell icon).
 *
 * These names are produced by Rust: `GROUPS` in `src-tauri/src/catalogue.rs`
 * maps each of the fourteen groups to exactly one of them, and every catalogue
 * entry carries the result. They are literals here rather than a JSON import
 * because the union is what stops `AppIcon` being handed a name it has no path
 * for; `every_glyph_is_one_the_frontend_can_draw` in `settings_index.rs` is the
 * check that the two lists still agree.
 */
export const SETTING_GLYPHS = [
  "account",
  "apps",
  "devices",
  "accessibility",
  "gaming",
  "network",
  "personalization",
  "privacy",
  "search",
  "sound",
  "system",
  "time",
  "update",
  "controlpanel",
] as const;

export type SettingGlyph = (typeof SETTING_GLYPHS)[number];

/**
 * Every drawn stand-in a row can ask for instead of an icon image.
 *
 * `folder` and `command` predate the settings catalogue and are unchanged; the
 * fourteen category glyphs join them rather than sitting in a parallel field,
 * because `AppIcon` already answers exactly one question — "there is no PNG,
 * so what should I draw?" — and two fields asking it would let a row set both.
 */
export type RowGlyph = "folder" | "command" | "snippet" | ClipGlyph | SettingGlyph;

/**
 * SI-14's type glyphs: what a clipboard row draws when the app it was copied
 * from has no cached icon — an exe Flux has never indexed, or a copy whose
 * source was never captured at all.
 */
export type ClipGlyph = "clip-text" | "clip-link" | "clip-image" | "clip-files";

/** True for a glyph name `AppIcon` has geometry for. Narrows the `string` that
 *  crosses the bridge on `SettingEntry.glyph` before it reaches a row. */
export const isClipGlyph = (value: string): value is ClipGlyph =>
  value === "clip-text" || value === "clip-link" || value === "clip-image" || value === "clip-files";

/** True for a glyph name `AppIcon` has geometry for. Narrows the `string` that
 *  crosses the bridge on `SettingEntry.glyph` before it reaches a row. */
export const isSettingGlyph = (value: string): value is SettingGlyph =>
  (SETTING_GLYPHS as readonly string[]).includes(value);

/**
 * The tiebreak, and the only ordering kind is allowed outside SI-66's prior
 * (SI-67). Lower sorts first. It replaces `KIND_ORDER` and keeps its documented
 * property: kind is the weakest signal in the stack, applied to genuine ties and
 * never as a tier.
 *
 * `clip` and `semantic` are absent from the spec's list — clipboard rows never
 * reach the general pool (CL-16) and semantic rows never compete on this scale
 * (SI-82) — so they sort last rather than being given a place they cannot use.
 */
export const KIND_TIEBREAK: Record<ResultKind, number> = {
  window: 0,
  app: 1,
  setting: 2,
  action: 3,
  tool: 4,
  snippet: 5,
  file: 6,
  clip: 7,
  semantic: 8,
};

/**
 * Added to the score before ranking (SI-66). Exactly two arms are non-zero, and
 * a test asserts that, because a second prior is a second knob tuning the same
 * thing the frecency boost already tunes.
 *
 * `window` is +2 on the report's top recommendation: a window that matches is
 * nearly always the better answer, because the user already decided that thing
 * mattered enough to have it open. Small enough that it cannot beat a materially
 * better match.
 */
export const KIND_PRIOR: Record<ResultKind, number> = {
  window: 2,
  semantic: -Infinity,
  app: 0,
  setting: 0,
  file: 0,
  clip: 0,
  snippet: 0,
  action: 0,
  tool: 0,
};

export const kindPrior = (kind: ResultKind) => KIND_PRIOR[kind] ?? 0;

/** The kind tag a result row carries in its first column (DESIGN.md › Result
 *  rows). Short, because it is set in tracked mono caps in an 84px cell. */
export const KIND_TAG: Record<ResultKind, string> = {
  app: "App",
  window: "Window",
  setting: "Setting",
  file: "File",
  clip: "Clip",
  snippet: "Snippet",
  action: "Action",
  tool: "Tool",
  semantic: "Found",
};

/** What Enter does, as the one word the field's ENTER tag shows. The long
 *  form is `RowActions`' menu label; this is the same verb, clipped. */
export const ENTER_VERB: Record<ResultKind, string> = {
  app: "Launch",
  window: "Switch",
  setting: "Open",
  file: "Open",
  clip: "Paste",
  snippet: "Insert",
  action: "Run",
  tool: "Run",
  semantic: "Open",
};

/**
 * The diversity quota (SI-68), applied after ranking by dropping the
 * lowest-ranked surplus. It caps composition; it does not order.
 *
 * Only files are capped, and only because only a million-file index can produce
 * thousands of equally-good matches. A user with five matching apps installed
 * wants to see five, so apps — and everything else — stay uncapped. Windows are
 * bounded per app by the collapse rule instead (SI-27).
 */
export const MAX_PER_KIND: Partial<Record<ResultKind, number>> = { file: 3 };
