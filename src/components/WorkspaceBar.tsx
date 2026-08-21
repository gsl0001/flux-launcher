import { useMemo, useRef, useState } from "react";

import Card from "./Card";
import hide from "../lib/hide";
import { launchApp, type ActiveApp, type AppEntry, type Workspace } from "../lib/commands";

/**
 * Saved app groups, one pill each: press it and everything in the group that is
 * not already running comes up.
 *
 * Editing lives in Settings (Task 13); the "+" pill is a signpost to it rather
 * than a second editor.
 */

/** The icon vocabulary a workspace's `icon` string picks from. */
const ICONS: Record<string, string> = {
  code: "M8.5 8.5 5 12l3.5 3.5M15.5 8.5 19 12l-3.5 3.5M13.5 6l-3 12",
  design: "M12 4 4 19h16zM8.5 13h7",
  web: "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16Zm0 0c-2.2 2-3.2 4.7-3.2 8s1 6 3.2 8m0-16c2.2 2 3.2 4.7 3.2 8s-1 6-3.2 8M4.4 9.5h15.2M4.4 14.5h15.2",
  work: "M4 8h16v11H4zM9 8V6a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2",
  media: "M6 5.5 19 12 6 18.5z",
  chat: "M4 6a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H9l-5 4z",
  game: "M7.5 8h9a4.5 4.5 0 0 1 0 9h-9a4.5 4.5 0 0 1 0-9ZM6 12.5h3M7.5 11v3M15 11.5h.01M17 13.5h.01",
  folder: "M4 6a1 1 0 0 1 1-1h4l2 2h8a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z",
};

/** Anything the config names that this build has no glyph for. */
const FALLBACK_ICON = "M5 5h6v6H5zM13 5h6v6h-6zM5 13h6v6H5zM13 13h6v6h-6z";

/** "…\Code.lnk" → "code.lnk"; kept with its extension so exes compare exactly. */
const filename = (path: string) => path.split(/[\\/]/).pop()?.toLowerCase() ?? "";

interface WorkspaceBarProps {
  workspaces: Workspace[];
  /** The app index, for resolving a pinned `.lnk` to the exe it starts. */
  apps: AppEntry[];
  /** Polled once in Overlay; used here only to skip what is already up. */
  activeApps: ActiveApp[];
  onOpenSettings: () => void;
}

export function WorkspaceBar({
  workspaces,
  apps,
  activeApps,
  onOpenSettings,
}: WorkspaceBarProps) {
  const [launching, setLaunching] = useState(false);
  /**
   * The same flag as `launching`, read synchronously. State lands a render
   * later, and the whole loop below can run inside one impatient double click —
   * two presses would each see an unchanged `running` set and spawn the group
   * twice.
   */
  const inFlight = useRef(false);

  const byPath = useMemo(() => new Map(apps.map((app) => [app.path, app])), [apps]);

  const running = useMemo(
    () => new Set(activeApps.map((app) => filename(app.exe))),
    [activeApps],
  );

  /**
   * "Already running" is decided on the executable's filename: the shortcut in
   * the workspace resolves through the index to its target, and a live window
   * whose exe has the same filename counts as that app.
   *
   * This is deliberately loose for v1. Two different builds of the same program
   * (a portable copy and an installed one) look identical to it, and an app that
   * launches through a stub exe or hosts itself in a shared runtime — an
   * Electron shell, `ApplicationFrameHost` for packaged apps — will not match
   * and gets launched again. Windows mostly answers that by focusing the
   * existing instance, so the failure mode is a re-launch, not a duplicate.
   */
  const open = async (workspace: Workspace) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setLaunching(true);

    const missing = workspace.apps.filter((path) => {
      const target = byPath.get(path)?.target ?? path;
      return !running.has(filename(target));
    });

    // Sequential, not Promise.all: a burst of ShellExecute calls has the later
    // windows fighting the earlier ones for the foreground.
    let launched = 0;
    for (const path of missing) {
      try {
        await launchApp(path);
        launched += 1;
      } catch (e) {
        console.error("flux: workspace launch failed", path, e);
      }
    }

    inFlight.current = false;
    setLaunching(false);

    // Dismissing on a press that opened nothing would look like it worked, so
    // the overlay only steps aside once something is on its way up — or when
    // there was nothing to start because the whole group was already running.
    if (missing.length === 0 || launched > 0) hide();
  };

  return (
    <Card title="Workspaces">
      <div className="flex flex-wrap items-center gap-2">
        {workspaces.map((workspace, index) => (
          <button
            // Names are the user's to repeat; the position disambiguates them.
            key={`${index}-${workspace.name}`}
            type="button"
            aria-label={`Open workspace ${workspace.name}`}
            title={`${workspace.name} — ${workspace.apps.length} app${
              workspace.apps.length === 1 ? "" : "s"
            }`}
            disabled={launching}
            onClick={() => void open(workspace)}
            className={`flex h-10 items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3 text-white/70 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
              launching
                ? "cursor-not-allowed opacity-50"
                : "hover:border-white/20 hover:bg-white/10 hover:text-white"
            }`}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="h-[18px] w-[18px] shrink-0"
            >
              <path d={ICONS[workspace.icon] ?? FALLBACK_ICON} />
            </svg>
            <span className="max-w-[9rem] truncate text-xs">{workspace.name}</span>
          </button>
        ))}

        <button
          type="button"
          aria-label="Manage workspaces in Settings"
          title="Manage in Settings"
          onClick={onOpenSettings}
          className="flex h-10 items-center gap-1 rounded-xl border border-dashed border-white/15 px-3 text-xs text-white/35 transition hover:border-white/30 hover:text-white/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          <span className="text-lg leading-none">+</span>
          {workspaces.length === 0 && <span>Add a workspace</span>}
        </button>
      </div>
    </Card>
  );
}

export default WorkspaceBar;
