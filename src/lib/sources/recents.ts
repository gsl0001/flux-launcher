import type { RecentFile } from "../commands";
import { keyFor } from "../kinds";
import { dirname } from "../paths";
import {
  copyRowText,
  openTerminalAt,
  openWith,
  revealInExplorer,
  shellVerbs,
  type ShellVerbs,
} from "./shell";
import type { Alternates, ResultSource, RowFields } from "./types";

/** SI-84's cheap match fields: a recent is found by its file name, never by
 *  its full path (SI-24). */
const recentFields = (recent: RecentFile): RowFields => ({ searchText: [recent.name] });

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
  verbs: ShellVerbs = shellVerbs,
): ResultSource<RecentFile> {
  return {
    kind: "file",
    // SI-84 has no in-process file row; `sourceBudgetMs` gives this one the
    // 4 ms every other in-process source carries, not the index's 25 ms.
    synchronous: true,
    load: async () => recents,
    fields: recentFields,
    toResult: (recent) => ({
      key: keyFor("file", recent.path),
      kind: "file",
      title: recent.name,
      subtitle: dirname(recent.path),
      // The scan already cached the type icon; dropping it here was why every
      // file in the dropdown wore a letter avatar.
      icon: recent.icon ?? undefined,
      ...recentFields(recent),
      primary: async () => {
        await openPath(recent.path);
      },
      alternates: fileAlternates(recent, verbs),
      meta: {
        tooltip: `${recent.name}\n${recent.path}`,
        glyph: recent.kind === "folder" ? "folder" : undefined,
      },
    }),
  };
}

/**
 * KB-8's two file rows, which are two rows and not one.
 *
 * A file's alternates are "open with…" and "reveal in Explorer" (SI-12); a
 * folder's are "open a terminal there" and "copy the path", because a folder is
 * already open in Explorer when you press Enter on it and revealing it would be
 * the same window twice. Copying is `navigator.clipboard` rather than a shell
 * verb for the same reason the settings row's is.
 */
function fileAlternates(recent: RecentFile, verbs: ShellVerbs): Alternates {
  if (recent.kind === "folder") {
    return {
      shift: {
        label: "Open a terminal here",
        run: async () => {
          await openTerminalAt(verbs, recent.path);
        },
      },
      ctrl: {
        label: "Copy the path",
        run: () => copyRowText(recent.path),
      },
    };
  }
  return {
    shift: {
      label: "Open with…",
      run: async () => {
        await openWith(verbs, recent.path);
      },
    },
    ctrl: {
      label: "Show in Explorer",
      run: async () => {
        await revealInExplorer(verbs, recent.path);
      },
    },
  };
}
