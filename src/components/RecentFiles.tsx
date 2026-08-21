import { useState } from "react";

import AppIcon from "./AppIcon";
import Card from "./Card";
import hide from "../lib/hide";
import { openPath, type RecentFile } from "../lib/commands";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Coarse relative time — "2m ago". Anything under a minute, including the
 * small negative gaps a file's clock skew can produce, reads as "just now".
 */
function timeAgo(ms: number): string {
  const gap = Date.now() - ms;
  if (gap < MINUTE) return "just now";
  if (gap < HOUR) return `${Math.floor(gap / MINUTE)}m ago`;
  if (gap < DAY) return `${Math.floor(gap / HOUR)}h ago`;
  if (gap < 30 * DAY) return `${Math.floor(gap / DAY)}d ago`;
  return `${Math.floor(gap / (30 * DAY))}mo ago`;
}

const COLLAPSED = 5;
const EXPANDED = 20;

export function RecentFiles({ files }: { files: RecentFile[] }) {
  const [expanded, setExpanded] = useState(false);

  const open = async (path: string) => {
    try {
      await openPath(path);
    } catch (e) {
      // The file may have been moved or deleted since the scan; staying open
      // is better than hiding on a launch that did not happen.
      console.error("flux: could not open recent file", path, e);
      return;
    }
    hide();
  };

  const shown = files.slice(0, expanded ? EXPANDED : COLLAPSED);

  return (
    <Card
      title="Recent"
      className="flex min-h-0 flex-1 flex-col"
      action={
        files.length > COLLAPSED && (
          <button
            type="button"
            onClick={() => setExpanded((e) => !e)}
            aria-expanded={expanded}
            className="rounded px-1 text-xs text-white/45 transition hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          >
            {expanded ? "Show less" : "View all"}
          </button>
        )
      }
    >
      {shown.length === 0 ? (
        <p className="text-xs text-white/30">No recent files.</p>
      ) : (
        <ul className="flux-scroll flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
          {shown.map((file) => (
            <li key={file.path}>
              <button
                type="button"
                onClick={() => void open(file.path)}
                className="flex w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left transition hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                <AppIcon name={file.name} icon={null} size={28} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-white/85">{file.name}</span>
                  <span className="block truncate text-xs text-white/30">{file.path}</span>
                </span>
                <span className="shrink-0 text-xs text-white/30">{timeAgo(file.last_used_ms)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export default RecentFiles;
