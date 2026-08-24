import { useCallback, useRef, useState } from "react";

import AppIcon from "./AppIcon";
import Card from "./Card";
import hide from "../lib/hide";
import { useNotify } from "../lib/notify";
import useVisiblePoll from "../lib/useVisiblePoll";
import { captureWindow, focusWindow, type ActiveApp } from "../lib/commands";
import { recall as recallShot, remember as rememberShot } from "../lib/shotCache";

/** Wide enough to recognise a window by its content, small enough that a
 *  full strip of captures costs less than one Mission Control opening. */
const THUMB_WIDTH = 280;

/** Mission Control runs 4; this strip shares an opening with the rest of the
 *  overlay, so it takes one worker fewer. */
const CONCURRENCY = 3;

/** How often every tile is re-captured while the overlay is on screen.
 *
 *  The genuinely live answer — DWM thumbnails — cannot draw here: the overlay
 *  is a transparent (layered) window, and the compositor refuses to render
 *  thumbnails into those. So the strip refreshes its snapshots instead: a
 *  second-old picture of a moving window still reads as live at 150px, and
 *  the poll stops with the overlay hidden, so the idle cost is zero. */
const REFRESH_MS = 1000;

interface LiveWindowsProps {
  windows: ActiveApp[];
  /** Re-reads the list; used when a handle turns out to be stale. */
  onRefresh: () => void;
}

/**
 * The open windows as a strip of refreshing previews — Mission Control's
 * capture path, re-taken once a second while the overlay is up.
 *
 * A minimized or protected window has no picture to take, so its tile keeps
 * the icon — that is a settled state, not a failure. A stale shot is kept on
 * screen until its replacement lands, so the strip never flickers back to
 * icons between passes.
 */
export function LiveWindows({ windows, onRefresh }: LiveWindowsProps) {
  const notify = useNotify();
  const [shots, setShots] = useState<Map<number, string>>(new Map());
  // One pass at a time: a slow capture must queue behind itself, not overlap.
  const capturing = useRef(false);

  const capturePass = useCallback(async () => {
    if (capturing.current) return;
    capturing.current = true;
    try {
      const queue = windows.filter((w) => !w.minimized).map((w) => w.hwnd);
      const worker = async () => {
        for (let hwnd = queue.shift(); hwnd !== undefined; hwnd = queue.shift()) {
          try {
            const shot = await captureWindow(hwnd, THUMB_WIDTH);
            if (shot) {
              rememberShot(hwnd, shot);
              setShots((prev) => new Map(prev).set(hwnd, shot));
            }
          } catch (e) {
            // A closed window mid-capture is ordinary; the icon tile stands.
            console.error("flux: window capture failed", hwnd, e);
          }
        }
      };
      await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    } finally {
      capturing.current = false;
    }
  }, [windows]);

  useVisiblePoll(capturePass, REFRESH_MS);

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
        <ul className="flux-scroll flex gap-2 overflow-x-auto pb-1">
          {windows.map((w) => {
            // A minimized window cannot be photographed now; its last capture
            // from the session cache still says which window it is.
            const shot = shots.get(w.hwnd) ?? (w.minimized ? recallShot(w.hwnd) : null);
            return (
              <li key={w.hwnd} className="shrink-0">
                <button
                  type="button"
                  onClick={() => void focus(w)}
                  aria-label={`Focus ${w.title}`}
                  title={w.title}
                  className="flex w-[148px] flex-col gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] p-1.5 text-left transition hover:border-white/20 hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                >
                  <span className="relative flex h-[82px] w-full items-center justify-center overflow-hidden rounded-lg bg-black/40">
                    {w.minimized && shot && (
                      <span
                        style={{ fontSize: "var(--text-badge)" }}
                        className="absolute right-1 top-1 z-10 rounded bg-black/70 px-1 py-0.5 text-[var(--text-secondary)]"
                      >
                        Minimized
                      </span>
                    )}
                    {shot ? (
                      /* object-contain, the call Mission Control's review
                         already made: cover crops the window's edges, and a
                         preview that hides part of a window misidentifies it. */
                      <img src={shot} alt="" className="h-full w-full object-contain" draggable={false} />
                    ) : (
                      <AppIcon name={w.title} icon={w.icon} size={26} />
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
