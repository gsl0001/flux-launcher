import {
  getSettingsIndex,
  launchSetting,
  type SettingEntry,
} from "../commands";
import type { ResultSource } from "./types";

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
  await navigator.clipboard.writeText(text);
};

/**
 * Windows Settings pages and Control Panel applets, as one source in the pool.
 *
 * The catalogue arrives already gated to this machine — `get_settings_index`
 * applies the build range, the capability predicates and the `.cpl` probe
 * (SI-41) — so `load` has no filtering of its own to do and `toResult` can
 * assume every row it is handed is openable.
 */
export const settingsSource: ResultSource<SettingEntry> = {
  kind: "setting",

  load: () => getSettingsIndex(),

  toResult: (entry) => ({
    key: settingKey(entry.id),
    kind: "setting",
    title: entry.title,
    subtitle: settingSubtitle(entry),
    icon: entry.glyph,
    searchText: [entry.title, ...entry.aliases, ...entry.keywords],
    weights: [
      1,
      ...entry.aliases.map(() => 1),
      ...entry.keywords.map(() => KEYWORD_WEIGHT),
    ],
    primary: () => launchSetting(entry.id),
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
