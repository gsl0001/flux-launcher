import type { RecentFile } from "../commands";
import { keyFor } from "../kinds";
import { dirname } from "../paths";
import type { ResultSource } from "./types";

/**
 * The recents ledger as a `ResultSource` (SI-4, SI-12).
 *
 * Precedence 1 of the three file sources; the Flux file index and the Windows
 * Search fallback are separate sources that merge into the same `file:` key
 * namespace, so a path present in more than one still produces one row.
 */
export function recentSource(
  recents: RecentFile[],
  openPath: (path: string) => void | Promise<void>,
): ResultSource<RecentFile> {
  return {
    kind: "file",
    load: async () => recents,
    toResult: (recent) => ({
      key: keyFor("file", recent.path),
      kind: "file",
      title: recent.name,
      subtitle: dirname(recent.path),
      // The scan already cached the type icon; dropping it here was why every
      // file in the dropdown wore a letter avatar.
      icon: recent.icon ?? undefined,
      searchText: [recent.name],
      primary: async () => {
        await openPath(recent.path);
      },
      meta: {
        tooltip: `${recent.name}\n${recent.path}`,
        glyph: recent.kind === "folder" ? "folder" : undefined,
      },
    }),
  };
}
