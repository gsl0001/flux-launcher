import type { AppEntry } from "../commands";
import { appKey } from "../frecency";
import { dirname } from "../paths";
import {
  launchAsAdministrator,
  openInstallFolder,
  shellVerbs,
  type ShellVerbs,
} from "./shell";
import type { ResultSource, RowFields } from "./types";

/**
 * SI-84's cheap match fields for an app: its name, and nothing else.
 *
 * Module-level and closed over nothing but the entry, which is what lets the
 * pool cache what it derives from one and narrow a growing query against the
 * previous keystroke's survivors.
 */
const appFields = (app: AppEntry): RowFields => ({ searchText: [app.name] });

/**
 * The Start Menu / packaged app index as a `ResultSource` (SI-4).
 *
 * The rows it emits are byte-for-byte the ones `buildResults` built inline
 * before the interface existed — one search field at weight 1, so the score is
 * the same number the ranking fixtures pinned.
 */
export function appSource(
  apps: AppEntry[],
  launchApp: (path: string) => void | Promise<void>,
  verbs: ShellVerbs = shellVerbs,
): ResultSource<AppEntry> {
  return {
    kind: "app",
    synchronous: true,
    load: async () => apps,
    fields: appFields,
    toResult: (app) => ({
      key: appKey(app.path),
      kind: "app",
      title: app.name,
      // A packaged app's target is just its AUMID again, so it says nothing.
      subtitle: app.kind === "packaged" ? "Store app" : dirname(app.target),
      icon: app.icon ?? undefined,
      ...appFields(app),
      primary: async () => {
        await launchApp(app.path);
      },
      // KB-8: `Shift+Enter` on an app row that is not running launches it
      // elevated, and `Ctrl+Enter` opens the folder it was installed into.
      //
      // This row *is* the not-running row. SI-20 suppresses an app whose window
      // is within six points of it and offers the window instead, and the
      // window row carries SI-28's "launch a new instance" — so an app row that
      // survives to be pressed is the one with nothing to switch to, and the
      // table's other app cell is reached through the window.
      //
      // A packaged app has neither a folder nor a target that is a path, so it
      // keeps SI-28's verb on `Shift+Enter` and has no `Ctrl+Enter` at all:
      // `runas` on an AUMID is not a thing the shell can do, and a Store app
      // has no elevated mode to launch into.
      alternates: {
        shift:
          app.kind === "packaged"
            ? {
                label: `Launch a new ${app.name} window`,
                run: async () => {
                  await launchApp(app.path);
                },
              }
            : {
                label: `Run ${app.name} as administrator`,
                run: async () => {
                  await launchAsAdministrator(verbs, app.target);
                },
              },
        ...(app.kind === "packaged"
          ? {}
          : {
              ctrl: {
                label: "Open the install folder",
                run: async () => {
                  await openInstallFolder(verbs, app.target);
                },
              },
            }),
      },
      meta: {
        tooltip: app.kind === "packaged" ? app.name : `${app.name}\n${app.target}`,
        pinPath: app.path,
      },
    }),
  };
}
