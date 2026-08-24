import { appKey, type Usage } from "./frecency";
import type { AppEntry, RecentFile, RecentKind } from "./commands";

/** One row of the recents card, whatever it points at. */
export interface RecentItem {
  key: string;
  kind: RecentKind | "app";
  name: string;
  path: string;
  icon: string | null;
  last_used_ms: number;
}

export interface MergeRecentsInput {
  apps: AppEntry[];
  /** Launch history. Only `app:` keys contribute; a tool or the web fallback is
   *  not a thing you can be shown again in a list of what you opened. */
  usage: Usage;
  recents: RecentFile[];
}

/**
 * Recent apps, folders and files as one list, newest first.
 *
 * Apps come from the launch history joined against the app index rather than
 * from any new backend call: the overlay already fetches both, and a usage
 * entry whose app is no longer installed must not become a row that cannot be
 * launched.
 */
export function mergeRecents({ apps, usage, recents }: MergeRecentsInput): RecentItem[] {
  const byKey = new Map(apps.map((a) => [appKey(a.path), a]));

  const launched: RecentItem[] = Object.entries(usage).flatMap(([key, entry]) => {
    const app = byKey.get(key);
    if (!app) return [];
    return [
      {
        key,
        kind: "app" as const,
        name: app.name,
        path: app.path,
        icon: app.icon,
        last_used_ms: entry.last_used_ms,
      },
    ];
  });

  const opened: RecentItem[] = recents.map((r) => ({
    key: `${r.kind}:${r.path}`,
    kind: r.kind,
    name: r.name,
    path: r.path,
    icon: r.icon,
    last_used_ms: r.last_used_ms,
  }));

  return [...launched, ...opened].sort((a, b) => b.last_used_ms - a.last_used_ms);
}
