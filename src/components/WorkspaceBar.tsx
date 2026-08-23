import { useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";

import Card from "./Card";
import hide from "../lib/hide";
import { useMotion } from "../lib/MotionProvider";
import { useNotify } from "../lib/notify";
import { WorkspaceIcon } from "../lib/workspaceIcons";
import { launchApp, type ActiveApp, type AppEntry, type Workspace } from "../lib/commands";

/**
 * Saved app groups, one pill each: press it and everything in the group that is
 * not already running comes up.
 *
 * Editing lives in Settings; the "Manage in Settings ›" pill is a signpost to it
 * rather than a second editor.
 */

/** "…\Code.lnk" → "code.lnk"; kept with its extension so exes compare exactly. */
const filename = (path: string) => path.split(/[\\/]/).pop()?.toLowerCase() ?? "";

/** "…\Code.lnk" → "Code", for naming an app the index no longer knows. */
const basename = (path: string) =>
  path.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, "") || path;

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
  const { hoverLift, hoverTransition, tapPress, tapTransition } = useMotion();
  const notify = useNotify();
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

    // The partial failure is the case this has to say out loud, and saying it
    // means staying up: the overlay used to dismiss as soon as *anything* came
    // up, so a group where three of four apps failed disappeared looking
    // exactly like a success. A message cannot outlive the hide either — the
    // strip is cleared on the next showing — so a failure now holds the
    // overlay open the way a wholly failed launch already did.
    //
    // Named, because "some apps failed" leaves the user to work out which one
    // of their four is missing, in front of a launcher that has gone away.
    if (failed.length > 0) {
      notify(
        failed.length === 1
          ? `${failed[0]} could not be launched.`
          : `${failed.length} of ${missing.length} apps could not be launched: ${failed.join(", ")}.`,
      );
      return;
    }

    // Dismissing on a press that opened nothing would look like it worked, so
    // the overlay only steps aside once everything is on its way up — or when
    // there was nothing to start because the whole group was already running.
    if (missing.length === 0 || launched > 0) hide();
  };

  return (
    <Card title="Workspaces" tone="quiet">
      {/* A list, not a row of chips: the reference stacks workspaces down the
          left of the lower band, one row each, so a long name has somewhere to
          go and the column reads as a menu rather than as a toolbar. */}
      <div className="flex flex-col items-stretch gap-1">
        {workspaces.map((workspace, index) => (
          <motion.button
            // Names are the user's to repeat; the position disambiguates them.
            key={`${index}-${workspace.name}`}
            // No lift while a group is going up: the pill is refusing clicks,
            // and a pill that still answers the pointer would say otherwise.
            whileHover={launching ? undefined : hoverLift}
            whileTap={launching ? undefined : { ...tapPress, transition: tapTransition }}
            transition={hoverTransition}
            type="button"
            aria-label={`Open workspace ${workspace.name}`}
            title={`${workspace.name} — ${workspace.apps.length} app${
              workspace.apps.length === 1 ? "" : "s"
            }`}
            disabled={launching}
            onClick={() => void open(workspace)}
            className={`flex h-10 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[var(--text-secondary)] transition-colors hover:bg-white/5 hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
              launching
                ? "cursor-not-allowed opacity-50"
                : "hover:border-white/20 hover:bg-white/10 hover:text-[var(--text-primary)]"
            }`}
          >
            <WorkspaceIcon name={workspace.icon} />
            <span
              style={{ fontSize: "var(--text-label)" }}
              className="min-w-0 flex-1 truncate"
            >
              {workspace.name}
            </span>
          </motion.button>
        ))}

        {/* Not a dashed plus. This control does not create a workspace here —
            it leaves the overlay for the Settings editor — and it used to be
            indistinguishable from the pin grid's "+ Add", which stays put, and
            from Active Apps' "+ Add app", which only moved the caret. Anything
            that leaves the current surface says so with a chevron, and this one
            names its destination whether or not any workspaces exist. */}
        <button
          type="button"
          aria-label="Manage workspaces in Settings"
          title="Manage workspaces in Settings"
          onClick={onOpenSettings}
          style={{ fontSize: "var(--text-label)" }}
          className="flex h-10 w-full items-center gap-2.5 rounded-lg px-2.5 text-[var(--text-tertiary)] transition hover:bg-white/5 hover:text-[var(--text-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          Manage in Settings
          <span aria-hidden="true">›</span>
        </button>
      </div>
    </Card>
  );
}

export default WorkspaceBar;
