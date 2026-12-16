import { useCallback, useEffect, useMemo } from "react";

import AppIcon from "./AppIcon";
import hide from "../lib/hide";
import { useNotify } from "../lib/notify";
import { launchApp, type AppEntry } from "../lib/commands";
import { MAX_PINS } from "../lib/limits";

/** "…\Start Menu\Programs\Foo.lnk" → "Foo"; an AUMID passes through whole. */
const basename = (path: string) => {
  if (!/[\\/]/.test(path)) return path;
  return path.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, "") || path;
};

/**
 * Alt+1-9 launches the pin at the digit's position, from anywhere.
 *
 * A hook rather than PinStrip's own effect, because the workbench swaps its
 * centre between tabs: the strip may be unmounted while the footer still
 * promises the shortcut. The view mounts this once, tab-independent, and the
 * strip stays a pure picture of it. The sheet's PinStrip arms it itself.
 */
export function usePinHotkeys(pins: string[], apps: AppEntry[], indexing: boolean) {
  const notify = useNotify();
  const byPath = useMemo(() => new Map(apps.map((app) => [app.path, app])), [apps]);

  const launch = useCallback(
    async (path: string, name: string) => {
      try {
        await launchApp(path);
      } catch (e) {
        console.error("flux: could not launch pin", path, e);
        notify(`${name} could not be launched.`);
        return;
      }
      hide();
    },
    [notify],
  );

  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      // `code` is the physical key the badge names; `key` is the fallback for
      // input that carries no scan code (remapping tools, automation).
      const digit = /^Digit([1-9])$/.exec(e.code)?.[1] ?? (/^[1-9]$/.test(e.key) ? e.key : null);
      if (!digit) return;

      const path = pins[Number(digit) - 1];
      if (!path) return;
      const app = byPath.get(path) ?? null;
      // Known-gone launches nothing; not-yet-indexed launches by path, so the
      // shortcut works from the first frame of the scan.
      if (app === null && !indexing) return;
      e.preventDefault();
      void launch(path, app?.name ?? basename(path));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pins, byPath, indexing, launch]);

  return { byPath, launch };
}

interface PinStripProps {
  apps: AppEntry[];
  /** True while the app index is still being read — a pin the index has not
   *  reached yet is not missing, the same distinction PinnedGrid draws. */
  indexing: boolean;
  pins: string[];
  /** The workbench passes false and arms `usePinHotkeys` itself, once, above
   *  its tab switch — otherwise the shortcut dies whenever the strip is on a
   *  hidden tab. The sheet keeps the default. */
  armHotkeys?: boolean;
  /** The sheet centres the strip under its search box; inside a titled card
   *  the content lines up with the left-set title instead. */
  align?: "center" | "start";
}

/**
 * The compact picture of Alt+1-9: one row, a digit on each tile.
 *
 * Launch-only on purpose. Managing pins means Settings, or the + on the card
 * that hosts this strip. */
export function PinStrip({
  apps,
  indexing,
  pins,
  armHotkeys = true,
  align = "center",
}: PinStripProps) {
  const armed = usePinHotkeys(armHotkeys ? pins : [], apps, indexing);
  const { byPath, launch } = armed;

  if (pins.length === 0) return null;

  return (
    // One row of up to nine, each up to 64px and narrowing with the column
    // rather than wrapping — a second row cost a short monitor the bottom of
    // the overlay. MAX_PINS is a UI limit, not a config one, so a hand-edited
    // config's extra pins wrap onto further rows of nine instead of squashing.
    <ul
      data-lpart="pin-strip"
      className={`grid gap-1.5 ${align === "center" ? "justify-center" : "justify-start"}`}
      style={{ "--l-pin-columns": `repeat(${Math.min(pins.length, MAX_PINS)}, minmax(0, 64px))` } as React.CSSProperties}
    >
      {pins.map((path, i) => {
        const app = byPath.get(path) ?? null;
        const name = app?.name ?? basename(path);
        const missing = app === null && !indexing;
        const digit = i < 9 ? i + 1 : null;
        return (
          <li key={path}>
            <button
              type="button"
              disabled={missing}
              onClick={() => void launch(path, name)}
              aria-label={digit ? `Launch ${name} (Alt+${digit})` : `Launch ${name}`}
              title={name}
              data-lpart="tile"
              data-kind="pin"
              // A tile: tile fill and a 6px cut under Signal noir; slot number
              // top-left, 24px icon, fog caption (DESIGN.md › Panels › Tiles inside).
              className="flux-tile relative flex h-16 w-full flex-col items-center justify-center gap-1 rounded-lg bg-white/5 px-1 pt-2 transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] disabled:opacity-40"
            >
              <AppIcon name={name} icon={app?.icon ?? null} size={24} />
              <span
                aria-hidden="true"
                style={{ fontSize: "var(--text-badge)" }}
                className="max-w-full truncate leading-tight text-[var(--text-secondary)]"
              >
                {name}
              </span>
              {digit && (
                <span
                  aria-hidden="true"
                  // --text-badge is the scale's floor — "pin digits, status
                  // chips. Nothing smaller." — and this is exactly a pin digit.
                  style={{ fontSize: "var(--text-badge)" }}
                  data-flux-pin-digit=""
                  data-lpart="pin-digit"
                  className="absolute left-1.5 top-1 font-mono leading-none text-[var(--text-tertiary)]"
                >
                  {digit}
                </span>
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export default PinStrip;
