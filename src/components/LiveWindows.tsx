import { useCallback, useEffect, useRef } from "react";

import AppIcon from "./AppIcon";
import Card from "./Card";
import hide from "../lib/hide";
import { useNotify } from "../lib/notify";
import {
  clearWindowPreviews,
  focusWindow,
  setWindowPreviews,
  type ActiveApp,
  type PreviewRect,
} from "../lib/commands";

/** The entrance animation is still travelling when the strip first mounts, so
 *  the first measurement is retaken once the longest preset has settled. */
const SETTLE_MS = 700;

interface LiveWindowsProps {
  windows: ActiveApp[];
  /** True while something draws over the strip's region — the search dropdown,
   *  add-mode. DWM paints thumbnails over everything in our window, dropdown
   *  included, so the previews step aside rather than bleed through it. */
  suspended: boolean;
  /** Re-reads the list; used when a handle turns out to be stale. */
  onRefresh: () => void;
}

/**
 * The open windows as a strip of genuinely live previews.
 *
 * DWM thumbnails, not captures: the compositor draws each source window into
 * a rectangle of ours — the taskbar-hover machinery — so the previews move,
 * play video, and cost nothing per frame. The frontend's whole job is telling
 * Rust where the rectangles are: measured from the tiles, in physical pixels,
 * re-sent on scroll, resize, list changes and after the entrance settles.
 * Minimized windows have nothing composited to mirror, so they keep the icon.
 */
export function LiveWindows({ windows, suspended, onRefresh }: LiveWindowsProps) {
  const notify = useNotify();
  const slots = useRef(new Map<number, HTMLElement>());
  const frame = useRef(0);

  const measure = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const scale = window.devicePixelRatio;
      const rects: PreviewRect[] = [];
      for (const target of windows) {
        if (target.minimized) continue;
        const el = slots.current.get(target.hwnd);
        if (!el) continue;
        const box = el.getBoundingClientRect();
        if (box.width === 0) continue;
        rects.push({
          source: target.hwnd,
          x: Math.round(box.left * scale),
          y: Math.round(box.top * scale),
          w: Math.round(box.width * scale),
          h: Math.round(box.height * scale),
        });
      }
      setWindowPreviews(rects).catch((e) =>
        console.error("flux: could not place window previews", e),
      );
    });
  }, [windows]);

  useEffect(() => {
    if (suspended) {
      clearWindowPreviews().catch((e) =>
        console.error("flux: could not clear window previews", e),
      );
      return;
    }
    measure();
    const settle = setTimeout(measure, SETTLE_MS);
    window.addEventListener("resize", measure);
    return () => {
      clearTimeout(settle);
      window.removeEventListener("resize", measure);
    };
  }, [measure, suspended]);

  // The registrations must not outlive the strip: a thumbnail pointing at a
  // closed window is a leaked handle with no owner.
  useEffect(
    () => () => {
      clearWindowPreviews().catch((e) =>
        console.error("flux: could not clear window previews", e),
      );
    },
    [],
  );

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
        <ul className="flux-scroll flex gap-3 overflow-x-auto pb-1" onScroll={measure}>
          {windows.map((w) => (
            <li key={w.hwnd} className="shrink-0">
              <button
                type="button"
                onClick={() => void focus(w)}
                aria-label={`Focus ${w.title}`}
                title={w.title}
                className="flex w-[180px] flex-col gap-2 rounded-xl border border-white/10 bg-white/[0.03] p-2 text-left transition hover:border-white/20 hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                <span
                  ref={(el) => {
                    if (el) slots.current.set(w.hwnd, el);
                    else slots.current.delete(w.hwnd);
                  }}
                  // The icon underneath is the settled fallback: DWM draws the
                  // live window over this box once the rect is registered, and
                  // for a minimized window nothing ever does.
                  className="flex h-[100px] w-full items-center justify-center overflow-hidden rounded-lg bg-black/40"
                >
                  <AppIcon name={w.title} icon={w.icon} size={32} />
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
          ))}
        </ul>
      )}
    </Card>
  );
}

export default LiveWindows;
