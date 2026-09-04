import { motion } from "framer-motion";

import Card from "./Card";
import { useMotion } from "../lib/MotionProvider";
import { useWorkspaceLaunch } from "../lib/useWorkspaceLaunch";
import { WorkspaceIcon } from "../lib/workspaceIcons";
import type { AppEntry, WindowInfo, Workspace } from "../lib/commands";

/**
 * Saved app groups, one pill each: press it and everything in the group that is
 * not already running comes up.
 *
 * Editing lives in Settings; the "Manage in Settings ›" pill is a signpost to it
 * rather than a second editor. The launch semantics live in
 * `useWorkspaceLaunch`, shared with the Workspaces tab.
 */

interface WorkspaceBarProps {
  workspaces: Workspace[];
  /** The app index, for resolving a pinned `.lnk` to the exe it starts. */
  apps: AppEntry[];
  /** Polled once in Overlay; used here only to skip what is already up. */
  activeApps: WindowInfo[];
  onOpenSettings: () => void;
}

export function WorkspaceBar({
  workspaces,
  apps,
  activeApps,
  onOpenSettings,
}: WorkspaceBarProps) {
  const { hoverLift, hoverTransition, tapPress, tapTransition } = useMotion();
  const { open, launching } = useWorkspaceLaunch(apps, activeApps);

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
            className={`flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[var(--text-secondary)] transition-colors hover:bg-white/5 hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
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
          className="flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-[var(--text-tertiary)] transition hover:bg-white/5 hover:text-[var(--text-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          Manage in Settings
          <span aria-hidden="true">›</span>
        </button>
      </div>
    </Card>
  );
}

export default WorkspaceBar;
