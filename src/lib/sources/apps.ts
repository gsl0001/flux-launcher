import type { AppEntry } from "../commands";
import { appKey } from "../frecency";
import { dirname } from "../paths";
import type { ResultSource } from "./types";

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
): ResultSource<AppEntry> {
  return {
    kind: "app",
    load: async () => apps,
    toResult: (app) => ({
      key: appKey(app.path),
      kind: "app",
      title: app.name,
      // A packaged app's target is just its AUMID again, so it says nothing.
      subtitle: app.kind === "packaged" ? "Store app" : dirname(app.target),
      icon: app.icon ?? undefined,
      searchText: [app.name],
      primary: async () => {
        await launchApp(app.path);
      },
      meta: {
        tooltip: app.kind === "packaged" ? app.name : `${app.name}\n${app.target}`,
        pinPath: app.path,
      },
    }),
  };
}
