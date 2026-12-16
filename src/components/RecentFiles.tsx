import { useState } from "react";

import AppIcon from "./AppIcon";
import Card from "./Card";
import hide from "../lib/hide";
import { dirname } from "../lib/buildResults";
import { useNotify } from "../lib/notify";
import { mergeRecents, type RecentItem } from "../lib/recentList";
import { openPath, launchApp, type AppEntry, type RecentFile } from "../lib/commands";
import type { Usage } from "../lib/frecency";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Coarse relative time — "2m ago". Anything under a minute, including the
 * small negative gaps a file's clock skew can produce, reads as "just now".
 */
export function timeAgo(ms: number): string {
  const gap = Date.now() - ms;
  if (gap < MINUTE) return "just now";
  if (gap < HOUR) return `${Math.floor(gap / MINUTE)}m ago`;
  if (gap < DAY) return `${Math.floor(gap / HOUR)}h ago`;
  if (gap < 30 * DAY) return `${Math.floor(gap / DAY)}d ago`;
  return `${Math.floor(gap / (30 * DAY))}mo ago`;
}

const COLLAPSED = 5;
const EXPANDED = 20;

/**
 * The card while the scan is in flight.
 *
 * Rows rather than nothing at all: the card's
 * height is fixed by the layout either way, so an empty one is a hole that the
 * files then drop into, while these are already the right shape and say
 * "coming". Decorative — the list they stand in for is announced when it lands.
 */
function Skeleton() {
  return (
    <ul aria-hidden="true" className="flex flex-col gap-1">
      {Array.from({ length: COLLAPSED }, (_, i) => (
        // The real row's height: 24px icon + 4px padding each side. A taller
        // skeleton makes the list visibly jump when the files land.
        <li key={i} className="h-[34px] animate-pulse rounded-lg bg-white/5" />
      ))}
    </ul>
  );
}

interface RecentFilesProps {
  files: RecentFile[];
  /** The app index, for turning launch history into rows. Joined here rather
   *  than fetched: `Overlay` already holds both. */
  apps: AppEntry[];
  usage: Usage;
  /** Whether the scan has come back at all, as opposed to having come back
   *  empty. Without it "Nothing recent." is on screen for the length of every
   *  scan, on every showing. */
  loaded: boolean;
}

export function RecentFiles({ files, apps, usage, loaded }: RecentFilesProps) {
  const [expanded, setExpanded] = useState(false);
  const notify = useNotify();

  const open = async (item: RecentItem) => {
    try {
      // A folder and a file both go through the shell; an app is launched, so
      // that its launch is recorded and it keeps its place in this list.
      await (item.kind === "app" ? launchApp(item.path) : openPath(item.path));
    } catch (e) {
      // It may have been moved or deleted since the scan; staying open is
      // better than hiding on a launch that did not happen. The message says
      // the likely cause rather than the exception, because this list is a
      // snapshot and "it moved" is what almost always happened.
      console.error("flux: could not open recent item", item.path, e);
      notify(`${item.name} could not be opened — it may have been moved or deleted.`);
      return;
    }
    hide();
  };

  const items = mergeRecents({ apps, usage, recents: files });
  const shown = items.slice(0, expanded ? EXPANDED : COLLAPSED);

  return (
    <Card
      title="Recent"
      padding="roomy"
      className="flex min-h-0 flex-1 flex-col"
      action={
        items.length > COLLAPSED && (
          <button
            type="button"
            onClick={() => setExpanded((e) => !e)}
            aria-expanded={expanded}
            style={{ fontSize: "var(--text-label)" }}
            // `min-h-6` and the flex centring are AX-9's 24 px floor: the label
            // alone measured 17.7 px tall against the running app, so the box
            // is set rather than left to the line height.
            className="inline-flex min-h-6 items-center rounded px-1 text-[var(--text-secondary)] transition hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
          >
            {expanded ? "Show less" : "View all"}
          </button>
        )
      }
    >
      {shown.length === 0 ? (
        // Secondary, not tertiary: an empty state is the card's whole content
        // and the only answer to "where are my files", so it is not ambient.
        loaded ? (
          <p
            style={{ fontSize: "var(--text-label)" }}
            className="text-[var(--text-secondary)]"
          >
            Nothing recent.
          </p>
        ) : (
          <Skeleton />
        )
      ) : (
        <ul className="flux-scroll flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
          {shown.map((item) => (
            <li key={item.key}>
              <button
                type="button"
                onClick={() => void open(item)}
                aria-label={
                  item.kind === "app"
                    ? `Launch ${item.name}`
                    : `Open ${item.kind} ${item.name}`
                }
                // Both lines truncate, and the full path is the only thing that
                // tells two entries with the same name in different trees apart.
                title={`${item.name}\n${item.path}`}
                className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1 text-left transition hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
              >
                <AppIcon name={item.name} icon={item.icon} size={24} glyph={item.kind === "folder" ? "folder" : undefined} />
                <span className="min-w-0 flex-1">
                  {/* A filename is a long title, so it keeps Inter: these are
                      the user's own strings, arbitrary and often near the
                      truncation edge, and readability outranks flavour. */}
                  <span
                    style={{ fontSize: "var(--text-body)" }}
                    data-lpart="item-title" className="flux-title block truncate text-[var(--text-primary)]"
                  >
                    {item.name}
                  </span>
                  {/* The folder, not the path: the path ends in the name on the
                      line above, so it was mostly a longer copy of it — and the
                      truncation hid the part that was not.

                      Mono, because it is a path — the one thing on this row the
                      machine wrote rather than a person. */}
                  <span
                    style={{ fontSize: "var(--text-label)" }}
                    className="block truncate font-mono text-[var(--text-tertiary)]"
                  >
                    {dirname(item.path)}
                  </span>
                </span>
                {/* "2m ago" is a reading off a clock, so it takes the data face
                    and `tabular-nums` keeps the column from twitching as the
                    numbers change. */}
                <span
                  style={{ fontSize: "var(--text-label)" }}
                  className="shrink-0 font-mono tabular-nums text-[var(--text-tertiary)]"
                >
                  {timeAgo(item.last_used_ms)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export default RecentFiles;
