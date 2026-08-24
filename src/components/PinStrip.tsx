import { useMemo } from "react";

import AppIcon from "./AppIcon";
import hide from "../lib/hide";
import { useNotify } from "../lib/notify";
import { launchApp, type AppEntry } from "../lib/commands";

/** "…\Start Menu\Programs\Foo.lnk" → "Foo"; an AUMID passes through whole. */
const basename = (path: string) => {
  if (!/[\\/]/.test(path)) return path;
  return path.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, "") || path;
};

interface PinStripProps {
  apps: AppEntry[];
  /** True while the app index is still being read — a pin the index has not
   *  reached yet is not missing, the same distinction PinnedGrid draws. */
  indexing: boolean;
  pins: string[];
}

/**
 * The sheet's picture of Alt+1-9: one compact row, a digit on each tile.
 *
 * Launch-only on purpose. The workbench's PinnedGrid owns add-mode, reordering
 * and the unpin menu; the sheet is the minimal layout, so its strip only shows
 * what the digits do. Managing pins means the workbench or Settings.
 */
export function PinStrip({ apps, indexing, pins }: PinStripProps) {
  const notify = useNotify();
  const byPath = useMemo(() => new Map(apps.map((app) => [app.path, app])), [apps]);

  if (pins.length === 0) return null;

  const launch = async (path: string, name: string) => {
    try {
      await launchApp(path);
    } catch (e) {
      console.error("flux: could not launch pin", path, e);
      notify(`${name} could not be launched.`);
      return;
    }
    hide();
  };

  return (
    <ul className="flex flex-wrap gap-1.5">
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
              className="relative flex h-10 w-10 items-center justify-center rounded-lg bg-white/5 transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:opacity-40"
            >
              <AppIcon name={name} icon={app?.icon ?? null} size={22} />
              {digit && (
                <span
                  aria-hidden="true"
                  style={{ fontSize: "10px" }}
                  className="absolute right-0.5 top-0.5 font-mono leading-none text-[var(--text-tertiary)]"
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
