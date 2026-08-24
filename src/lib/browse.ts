import { fuzzy } from "./fuzzy";
import type { AppEntry, RecentFile } from "./commands";

/**
 * The pure halves of the All Apps and Files tabs, kept out of the components
 * so the grouping and filtering rules have tests.
 */

export interface LetterGroup {
  letter: string;
  apps: AppEntry[];
}

/**
 * The full index as A–Z groups, or one ranked flat group while filtering.
 *
 * A digit or symbol opens the "#" group, which sorts first — that is where
 * Explorer and the Start Menu both put them, and surprising muscle memory
 * here buys nothing.
 */
export function groupApps(apps: AppEntry[], filter: string): LetterGroup[] {
  const needle = filter.trim();
  if (needle) {
    const matched = fuzzy(needle, apps, (a) => a.name);
    return matched.length > 0 ? [{ letter: "", apps: matched }] : [];
  }

  const groups = new Map<string, AppEntry[]>();
  for (const app of [...apps].sort((a, b) => a.name.localeCompare(b.name))) {
    const first = app.name.trim().charAt(0).toUpperCase();
    const letter = /[A-Z]/.test(first) ? first : "#";
    const group = groups.get(letter);
    if (group) group.push(app);
    else groups.set(letter, [app]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([letter, grouped]) => ({ letter, apps: grouped }));
}

export type RecentFilter = "all" | "documents" | "media" | "folders";

const MEDIA = new Set([
  "mp4", "mov", "mkv", "webm", "avi",
  "mp3", "wav", "flac", "m4a", "ogg",
  "jpg", "jpeg", "png", "gif", "webp", "avif", "bmp", "svg",
]);

const extension = (name: string) => name.split(".").pop()?.toLowerCase() ?? "";

/** Which chip a recent entry answers to. A file is a document unless its
 *  extension says media — "documents" is the everything-else bucket, so a
 *  file with no extension still has a home. */
export function filterRecents(recents: RecentFile[], filter: RecentFilter): RecentFile[] {
  switch (filter) {
    case "all":
      return recents;
    case "folders":
      return recents.filter((r) => r.kind === "folder");
    case "media":
      return recents.filter((r) => r.kind === "file" && MEDIA.has(extension(r.name)));
    case "documents":
      return recents.filter((r) => r.kind === "file" && !MEDIA.has(extension(r.name)));
  }
}
