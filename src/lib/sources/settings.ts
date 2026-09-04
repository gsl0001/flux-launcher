import {
  getSettingsIndex,
  isSettingLaunchError,
  openSetting,
  type SettingEntry,
} from "../commands";
import { copyRowText } from "./shell";
import type { ResultSource, RowFields } from "./types";

/**
 * What a keyword scores against a title (SI-38).
 *
 * Aliases are full alternative titles and match at 1.0, because a user typing
 * `usb selective suspend` means exactly one page and it must win outright.
 * Keywords are single words shared by dozens of pages — `battery` belongs to
 * every power surface there is — so they contribute without ever deciding.
 */
export const KEYWORD_WEIGHT = 0.7;

/** The `set:` namespace from SI-2's table. */
export const settingKey = (id: string) => `set:${id}`;

/**
 * The subtitle: which surface owns the page, then the breadcrumb through it.
 *
 * `Settings · System › Power & sleep` and `Control Panel · Power Options` are
 * the two shapes SI-11 asks for, and the surface name is what tells the two
 * `Region` rows apart at a glance.
 */
export const settingSubtitle = (entry: SettingEntry): string => {
  const surface = entry.type === "ms-settings" ? "Settings" : "Control Panel";
  return `${surface} · ${entry.path.join(" › ")}`;
};

/**
 * Copies the entry's URI or command line.
 *
 * SI-11's one secondary action, and the report's observation that this is the
 * thing power users and support staff actually ask a settings index for. A
 * clipboard that refuses is reported rather than swallowed: silently doing
 * nothing is worse than saying it did not work.
 */
const copy = async (text: string) => {
  await copyRowText(text);
};

/**
 * The sentence behind a failed launch (SI-43).
 *
 * `SearchBar`'s existing `notify` path is what the user sees — it catches a
 * rejected `primary` and says the row could not be opened, once — and this is
 * what it logs alongside it. Rethrowing a plain `Error` rather than the bare
 * bridge object is what makes that log readable: a serialised Rust enum in a
 * console is a puzzle, and the one thing worth knowing is whether the row is
 * coming back.
 */
export const settingLaunchMessage = (entry: SettingEntry, e: unknown): string => {
  if (!isSettingLaunchError(e)) return `${entry.title} could not be opened.`;
  const detail = e.detail ? ` (${e.detail})` : "";
  switch (e.reason) {
    case "unknown-setting":
      return `${entry.title} is no longer in the settings catalogue.`;
    case "rejected":
      return `${entry.title} was refused before launching${detail}.`;
    case "failed":
      return e.retired
        ? `${entry.title} could not be opened${detail}; it will not be offered again this session.`
        : `${entry.title} could not be opened${detail}.`;
  }
};

/**
 * Opens the page, turning the typed failure into an `Error` the overlay's one
 * notify channel can report. Rethrown rather than swallowed: a launcher that
 * silently does nothing is indistinguishable from a key that never registered.
 */
const open = async (entry: SettingEntry) => {
  try {
    await openSetting(entry.id);
  } catch (e) {
    // A retired entry is one the backend has just dropped from the catalogue
    // (SI-41), so the copy this source is holding is stale by exactly that row.
    // Dropping the cache is cheaper and more honest than splicing the entry out
    // of it: the next keystroke re-reads a catalogue that no longer offers it.
    if (isSettingLaunchError(e) && e.retired) cached = null;
    // The typed reason is folded into the message rather than carried as
    // `cause`: the tsconfig targets ES2020, where `Error` takes no options bag,
    // and the message is the part that gets read anyway.
    console.error("flux: open_setting failed", entry.id, e);
    throw new Error(settingLaunchMessage(entry, e));
  }
};

/**
 * The catalogue, fetched once per session rather than once per keystroke.
 *
 * ~325 entries crossing the Tauri bridge on every character typed is a cost the
 * user pays for nothing: the catalogue changes only when the backend retires an
 * entry, which is what clears this. The promise is cached rather than its
 * result, so eight keystrokes in flight share one `invoke` instead of racing
 * eight.
 *
 * A rejected fetch is not cached — the field is cleared on failure — so a
 * backend that was not ready on the first keystroke is asked again on the next
 * rather than being written off for the session.
 */
let cached: Promise<SettingEntry[]> | null = null;

/** Exported for tests, which need a session boundary they can draw themselves. */
export const forgetCatalogue = () => {
  cached = null;
};

const loadCatalogue = (signal?: AbortSignal): Promise<SettingEntry[]> => {
  cached ??= getSettingsIndex().catch((e) => {
    cached = null;
    throw e;
  });
  const inFlight = cached;
  // Honour the abort (PA-33, SI-76): a superseded epoch stops waiting. The
  // underlying `invoke` is left to finish and populate the cache — it is one
  // in-flight call for the session, not one per keystroke, so cancelling it
  // would throw away the very work the next epoch is about to ask for.
  if (!signal) return inFlight;
  return new Promise<SettingEntry[]>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason ?? new Error("aborted"));
    const onAbort = () => reject(signal.reason ?? new Error("aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
    inFlight.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
};

/**
 * Windows Settings pages and Control Panel applets, as one source in the pool.
 *
 * The catalogue arrives already gated to this machine — `get_settings_index`
 * applies the build range, the capability predicates and the `.cpl` probe
 * (SI-41) — so `load` has no filtering of its own to do and `toResult` can
 * assume every row it is handed is openable.
 */
/**
 * SI-84's cheap match fields, cached per catalogue entry.
 *
 * A settings row carries its title, its aliases and its keywords, so this is up
 * to a dozen fields and two spread arrays per row. The catalogue is fetched
 * once per session and asked on every keystroke, so it is built once per entry
 * instead.
 */
const settingFieldCache = new WeakMap<SettingEntry, RowFields>();

function settingFields(entry: SettingEntry): RowFields {
  let fields = settingFieldCache.get(entry);
  if (fields === undefined) {
    fields = {
      searchText: [entry.title, ...entry.aliases, ...entry.keywords],
      // SI-38: a query token must be a prefix of a whole word of the field. The
      // catalogue is ~325 rows of short, generic English sharing a pool with a
      // 230-app corpus, and under ordinary subsequence matching `chr` reached
      // `change my resolution` and `code` reached `Connected devices`.
      match: "word-anchored",
      weights: [
        1,
        ...entry.aliases.map(() => 1),
        ...entry.keywords.map(() => KEYWORD_WEIGHT),
      ],
    };
    settingFieldCache.set(entry, fields);
  }
  return fields;
}

export const settingsSource: ResultSource<SettingEntry> = {
  kind: "setting",
  synchronous: true,

  load: (signal) => loadCatalogue(signal),

  fields: settingFields,

  toResult: (entry) => ({
    key: settingKey(entry.id),
    kind: "setting",
    title: entry.title,
    subtitle: settingSubtitle(entry),
    ...settingFields(entry),
    primary: () => open(entry),
    // SI-11: a category glyph, drawn by `AppIcon`, not an image path. It goes
    // in `meta.glyph` and not in `icon`, which is a PNG path or data URL that
    // `convertFileSrc` would turn into an asset-protocol request for a file
    // that does not exist.
    // KB-6: `Ctrl+C` copies the same string `Ctrl+Enter` does. The catalogue id
    // in the key is Flux's own name for the page and is worth nothing outside
    // this process, so the URI travels on the row.
    meta: { glyph: entry.glyph, copyText: entry.command },
    // KB-8: a setting has a Ctrl+Enter verb and no Shift+Enter verb.
    alternates: {
      ctrl: {
        label: entry.type === "ms-settings" ? "Copy URI" : "Copy command",
        run: () => copy(entry.command),
      },
    },
  }),
};

export default settingsSource;
