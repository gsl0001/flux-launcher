import { useMemo, useRef, useState } from "react";

import hide from "./hide";
import { useNotify } from "./notify";
import { launchApp, type AppEntry, type WindowInfo, type Workspace } from "./commands";

/** "…\Code.lnk" → "code.lnk"; kept with its extension so exes compare exactly. */
const filename = (path: string) => path.split(/[\\/]/).pop()?.toLowerCase() ?? "";

/** "…\Code.lnk" → "Code", for naming an app the index no longer knows. */
export const basename = (path: string) =>
  path.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, "") || path;

/**
 * Opening a workspace: everything in the group that is not already running
 * comes up, sequentially, with partial failure said out loud.
 *
 * Extracted from WorkspaceBar unchanged when the Workspaces tab arrived —
 * two surfaces launch groups now, and this logic's guards (the synchronous
 * in-flight flag, the stay-open-on-failure rule) must not fork.
 *
 * "Already running" is decided on the executable's filename: deliberately
 * loose for v1 — a stub exe or shared runtime will not match and gets
 * launched again, which Windows mostly answers by focusing the instance.
 */
export function useWorkspaceLaunch(apps: AppEntry[], activeApps: WindowInfo[]) {
  const notify = useNotify();
  const [launching, setLaunching] = useState(false);
  // The same flag as `launching`, read synchronously: state lands a render
  // later, and the whole loop can run inside one impatient double click.
  const inFlight = useRef(false);

  const byPath = useMemo(() => new Map(apps.map((app) => [app.path, app])), [apps]);
  const running = useMemo(
    () => new Set(activeApps.map((app) => filename(app.exe))),
    [activeApps],
  );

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
    const failed: string[] = [];
    for (const path of missing) {
      try {
        await launchApp(path);
        launched += 1;
      } catch (e) {
        console.error("flux: workspace launch failed", path, e);
        failed.push(byPath.get(path)?.name ?? basename(path));
      }
    }

    inFlight.current = false;
    setLaunching(false);

    // A partial failure holds the overlay open and names what is missing —
    // dismissing on it would look exactly like a success.
    if (failed.length > 0) {
      notify(
        failed.length === 1
          ? `${failed[0]} could not be launched.`
          : `${failed.length} of ${missing.length} apps could not be launched: ${failed.join(", ")}.`,
      );
      return;
    }

    // Only step aside once everything is on its way up — or when there was
    // nothing to start because the whole group was already running.
    if (missing.length === 0 || launched > 0) hide();
  };

  return { open, launching, byPath };
}
