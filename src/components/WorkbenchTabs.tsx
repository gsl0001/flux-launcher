import { useState } from "react";

import AppIcon from "./AppIcon";
import Card from "./Card";
import hide from "../lib/hide";
import { timeAgo } from "./RecentFiles";
import { useNotify } from "../lib/notify";
import { dirname } from "../lib/buildResults";
import { groupApps, filterRecents, type RecentFilter } from "../lib/browse";
import { useWorkspaceLaunch, basename } from "../lib/useWorkspaceLaunch";
import { WorkspaceIcon } from "../lib/workspaceIcons";
import {
  launchApp,
  openPath,
  type WindowInfo,
  type AppEntry,
  type RecentFile,
  type Workspace,
} from "../lib/commands";

/**
 * The workbench's tab views: All Apps, Workspaces, Files.
 *
 * One file, because they are three answers to the same rail and share their
 * anatomy — a filter row, a scrolling body, launch-and-hide semantics. The
 * search tab is the workbench itself and lives in Overlay.
 */

/** The chip row the tabs share. */
function Chips<T extends string>({
  options,
  value,
  onChange,
}: {
  options: Array<{ id: T; label: string }>;
  value: T;
  onChange: (next: T) => void;
}) {
  return (
    <div className="flex gap-1.5">
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          aria-pressed={value === option.id}
          onClick={() => onChange(option.id)}
          style={{ fontSize: "var(--text-label)" }}
          className={`rounded-lg px-2.5 py-1 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] ${
            value === option.id
              ? "bg-[var(--seam)] text-[var(--text-primary)]"
              : "bg-white/5 text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]"
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

const field =
  "w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-[var(--text-primary)] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]";

// ---------------------------------------------------------------- All Apps

interface AllAppsViewProps {
  apps: AppEntry[];
  indexing: boolean;
}

export function AllAppsView({ apps, indexing }: AllAppsViewProps) {
  const notify = useNotify();
  const [filter, setFilter] = useState("");
  const groups = groupApps(apps, filter);

  const launch = async (app: AppEntry) => {
    try {
      await launchApp(app.path);
    } catch (e) {
      console.error("flux: could not launch app", app.path, e);
      notify(`${app.name} could not be launched.`);
      return;
    }
    hide();
  };

  return (
    <Card
      title="All Apps"
      padding="roomy"
      className="flex min-h-0 flex-1 flex-col"
      action={
        <span
          style={{ fontSize: "var(--text-label)" }}
          className="font-mono tabular-nums text-[var(--text-tertiary)]"
        >
          {indexing ? "indexing…" : apps.length}
        </span>
      }
    >
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        <input
          type="text"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter all apps..."
          spellCheck={false}
          className={field}
        />
        <div className="flux-scroll flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
          {groups.length === 0 && (
            <p style={{ fontSize: "var(--text-label)" }} className="text-[var(--text-secondary)]">
              {indexing ? "Reading the Start Menu…" : "Nothing matches."}
            </p>
          )}
          {groups.map((group) => (
            <div key={group.letter || "filtered"} className="flex flex-col gap-1.5">
              {group.letter && (
                <span
                  style={{ fontSize: "var(--text-eyebrow)" }}
                  className="font-semibold tracking-widest text-[var(--text-tertiary)]"
                >
                  {group.letter}
                </span>
              )}
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-1.5">
                {group.apps.map((app) => (
                  <li key={app.path}>
                    <button
                      type="button"
                      onClick={() => void launch(app)}
                      aria-label={`Launch ${app.name}`}
                      title={app.name}
                      className="flex w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left transition hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
                    >
                      <AppIcon name={app.name} icon={app.icon} size={26} />
                      <span
                        style={{ fontSize: "var(--text-body)" }}
                        className="min-w-0 truncate text-[var(--text-primary)]"
                      >
                        {app.name}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </Card>
  );
}

// -------------------------------------------------------------- Workspaces

interface WorkspacesViewProps {
  workspaces: Workspace[];
  apps: AppEntry[];
  activeApps: WindowInfo[];
  onOpenSettings: () => void;
}

export function WorkspacesView({
  workspaces,
  apps,
  activeApps,
  onOpenSettings,
}: WorkspacesViewProps) {
  const { open, launching, byPath } = useWorkspaceLaunch(apps, activeApps);

  return (
    <Card title="Workspaces" padding="roomy" className="flex min-h-0 flex-1 flex-col">
      <div className="flux-scroll grid min-h-0 flex-1 auto-rows-min grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-4 overflow-y-auto">
        {workspaces.map((workspace, index) => (
          <div
            key={`${index}-${workspace.name}`}
            className="flex flex-col gap-3 rounded-xl border border-white/10 bg-white/[0.03] p-4"
          >
            <div className="flex items-center gap-2.5">
              <WorkspaceIcon name={workspace.icon} />
              <span
                style={{ fontSize: "var(--text-body)" }}
                className="min-w-0 flex-1 truncate font-semibold text-[var(--text-primary)]"
              >
                {workspace.name}
              </span>
              <span
                style={{ fontSize: "var(--text-label)" }}
                className="font-mono tabular-nums text-[var(--text-tertiary)]"
              >
                {workspace.apps.length}
              </span>
            </div>
            <ul className="flex flex-col gap-1">
              {workspace.apps.map((path) => {
                const app = byPath.get(path);
                const name = app?.name ?? basename(path);
                return (
                  <li
                    key={path}
                    className="flex items-center gap-2.5 rounded-lg bg-white/[0.03] px-2 py-1.5"
                  >
                    <AppIcon name={name} icon={app?.icon ?? null} size={20} />
                    <span
                      style={{ fontSize: "var(--text-label)" }}
                      className="min-w-0 truncate text-[var(--text-secondary)]"
                    >
                      {name}
                    </span>
                  </li>
                );
              })}
            </ul>
            <div className="mt-auto flex gap-2">
              <button
                type="button"
                disabled={launching}
                onClick={() => void open(workspace)}
                style={{ fontSize: "var(--text-label)" }}
                className="flux-btn flux-btn-primary flex-1 rounded-lg border border-[var(--accent)] px-3 py-2 text-[var(--text-primary)] transition hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                Launch all
              </button>
              <button
                type="button"
                onClick={onOpenSettings}
                style={{ fontSize: "var(--text-label)" }}
                className="rounded-lg border border-white/10 px-3 py-2 text-[var(--text-secondary)] transition hover:border-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
              >
                Edit
              </button>
            </div>
          </div>
        ))}

        <button
          type="button"
          onClick={onOpenSettings}
          aria-label="New workspace, in Settings"
          className="flex min-h-[180px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-white/15 p-4 text-[var(--text-tertiary)] transition hover:border-white/25 hover:text-[var(--text-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
        >
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/5 text-xl">+</span>
          <span style={{ fontSize: "var(--text-label)" }}>New workspace</span>
          <span style={{ fontSize: "var(--text-label)" }} className="text-center">
            Pick apps, name it, launch the set with one press.
          </span>
        </button>
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------- Files

interface FilesViewProps {
  recents: RecentFile[];
  loaded: boolean;
}

export function FilesView({ recents, loaded }: FilesViewProps) {
  const notify = useNotify();
  const [filter, setFilter] = useState<RecentFilter>("all");
  const shown = filterRecents(recents, filter);

  const open = async (item: RecentFile) => {
    try {
      await openPath(item.path);
    } catch (e) {
      console.error("flux: could not open recent item", item.path, e);
      notify(`${item.name} could not be opened — it may have been moved or deleted.`);
      return;
    }
    hide();
  };

  return (
    <Card
      title="Files"
      padding="roomy"
      className="flex min-h-0 flex-1 flex-col"
      action={
        <Chips
          options={[
            { id: "all", label: "All" },
            { id: "documents", label: "Documents" },
            { id: "media", label: "Media" },
            { id: "folders", label: "Folders" },
          ]}
          value={filter}
          onChange={setFilter}
        />
      }
    >
      {shown.length === 0 ? (
        <p style={{ fontSize: "var(--text-label)" }} className="text-[var(--text-secondary)]">
          {loaded ? "Nothing recent here." : "Reading Explorer's Recent…"}
        </p>
      ) : (
        <ul className="flux-scroll flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
          {shown.map((item) => (
            <li key={`${item.kind}:${item.path}`}>
              <button
                type="button"
                onClick={() => void open(item)}
                aria-label={`Open ${item.kind} ${item.name}`}
                title={`${item.name}\n${item.path}`}
                className="flex w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left transition hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
              >
                <AppIcon
                  name={item.name}
                  icon={item.icon}
                  size={28}
                  glyph={item.kind === "folder" ? "folder" : undefined}
                />
                <span className="min-w-0 flex-1">
                  <span
                    style={{ fontSize: "var(--text-body)" }}
                    data-lpart="item-title" className="flux-title block truncate text-[var(--text-primary)]"
                  >
                    {item.name}
                  </span>
                  <span
                    style={{ fontSize: "var(--text-label)" }}
                    className="block truncate font-mono text-[var(--text-tertiary)]"
                  >
                    {dirname(item.path)}
                  </span>
                </span>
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
