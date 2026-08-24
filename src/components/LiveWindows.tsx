import { useEffect, useRef, useState } from "react";

import AppIcon from "./AppIcon";
import Card from "./Card";
import hide from "../lib/hide";
import { useNotify } from "../lib/notify";
import { captureWindow, focusWindow, type ActiveApp } from "../lib/commands";

/** Wide enough to recognise a window by its content, small enough that a
 *  full strip of captures costs less than one Mission Control opening. */
const THUMB_WIDTH = 320;

/** Mission Control runs 4; this strip shares an opening with the rest of the
 *  overlay, so it takes one worker fewer. */
const CONCURRENCY = 3;

interface LiveWindowsProps {
  windows: ActiveApp[];
  /** Re-reads the list; used when a handle turns out to be stale. */
  onRefresh: () => void;
}

/**
 * The open windows as a strip of live previews — Mission Control's capture
 * path at a glance, without leaving the overlay.
 *
 * Snapshots, not streams: one capture per window per showing, exactly like
 * Mission Control. A minimized or protected window has no picture to take, so
 * its tile keeps the icon — that is a settled state, not a failure.
 */
export function LiveWindows({ windows, onRefresh }: LiveWindowsProps) {
  const notify = useNotify();
  const [shots, setShots] = useState<Map<number, string>>(new Map());
  // A window already captured this showing is not re-captured when the poll
  // reorders the list; the ref survives renders without re-arming the effect.
  const taken = useRef(new Set<number>());

  useEffect(() => {
    let live = true;
    const queue = windows
      .filter((w) => !w.minimized && !taken.current.has(w.hwnd))
      .map((w) => w.hwnd);
    queue.forEach((hwnd) => taken.current.add(hwnd));

    const worker = async () => {
      for (let hwnd = queue.shift(); hwnd !== undefined; hwnd = queue.shift()) {
        try {
          const shot = await captureWindow(hwnd, THUMB_WIDTH);
          if (live && shot) setShots((prev) => new Map(prev).set(hwnd, shot));
        } catch (e) {
          // A closed window mid-capture is ordinary; the icon tile stands.
          console.error("flux: window capture failed", hwnd, e);
        }
      }
    };
    void Promise.all(Array.from({ length: CONCURRENCY }, worker));
    return () => {
      live = false;
    };
  }, [windows]);

  const focus = async (target: ActiveApp) => {
    try {
      await focusWindow(target.hwnd);
    } catch (e) {
      console.error("flux: could not focus window", target.title, e);
      notify(`${target.title} could not be brought to the front — that window has closed.`);
      onRefresh();
      return;
    }
    hide();
  };

  return (
    <Card
      title="Active Apps"
      tone="quiet"
      action={
        windows.length > 0 && (
          <span
            style={{ fontSize: "var(--text-label)" }}
            className="font-mono tabular-nums text-[var(--text-tertiary)]"
          >
            {windows.length}
          </span>
        )
      }
    >
      {windows.length === 0 ? (
        <p style={{ fontSize: "var(--text-label)" }} className="text-[var(--text-secondary)]">
          Nothing is open.
        </p>
      ) : (
        <ul className="flux-scroll flex gap-3 overflow-x-auto pb-1">
          {windows.map((w) => {
            const shot = shots.get(w.hwnd) ?? null;
            return (
              <li key={w.hwnd} className="shrink-0">
                <button
                  type="button"
                  onClick={() => void focus(w)}
                  aria-label={`Focus ${w.title}`}
                  title={w.title}
                  className="flex w-[180px] flex-col gap-2 rounded-xl border border-white/10 bg-white/[0.03] p-2 text-left transition hover:border-white/20 hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                >
                  <span className="flex h-[100px] w-full items-center justify-center overflow-hidden rounded-lg bg-black/40">
                    {shot ? (
                      <img src={shot} alt="" className="h-full w-full object-cover" draggable={false} />
                    ) : (
                      <AppIcon name={w.title} icon={w.icon} size={32} />
                    )}
                  </span>
                  <span className="flex w-full min-w-0 items-center gap-2">
                    <AppIcon name={w.title} icon={w.icon} size={16} />
                    <span
                      style={{ fontSize: "var(--text-label)" }}
                      className="min-w-0 truncate text-[var(--text-primary)]"
                    >
                      {w.title}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

export default LiveWindows;
