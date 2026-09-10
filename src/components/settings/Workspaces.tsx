import { useEffect, useState, type KeyboardEvent } from "react";
import { AnimatePresence } from "framer-motion";

import AppIcon from "../AppIcon";
import AppPicker from "./AppPicker";
import Card from "../Card";
import ConfirmDialog from "../ConfirmDialog";
import {
  DEFAULT_WORKSPACE_ICON,
  WORKSPACE_ICON_KEYS,
  WorkspaceIcon,
} from "../../lib/workspaceIcons";
import { MAX_WORKSPACE_APPS } from "../../lib/limits";
import type { AppEntry, FluxConfig, Workspace } from "../../lib/commands";
import type { UseConfig } from "../../lib/useConfig";

/**
 * The workspace editor.
 *
 * Names are unique case-insensitively. They are how a workspace is referred to
 * everywhere else — the bar's label, its tooltip, its accessible name — so two
 * called "Dev" are two things the user cannot tell apart, and the one they
 * meant to edit is a coin flip.
 */

/** "…\Code.lnk" → "Code", for apps that are no longer in the index. */
const basename = (path: string) =>
  path.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, "") || path;

const key = (name: string) => name.trim().toLowerCase();

/** Icon keys are lowercase identifiers; screen readers read them as labels. */
const capitalize = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/** The reason `name` cannot be used, or `null` when it can. */
function nameProblem(name: string, workspaces: Workspace[], except: number): string | null {
  if (!name.trim()) return "Give the workspace a name.";
  const taken = workspaces.some((w, i) => i !== except && key(w.name) === key(name));
  return taken ? "There is already a workspace with that name." : null;
}

interface WorkspacesProps {
  config: FluxConfig;
  update: UseConfig["update"];
  apps: AppEntry[];
}

export function Workspaces({ config, update, apps }: WorkspacesProps) {
  const workspaces = config.workspaces;
  const [deleting, setDeleting] = useState<number | null>(null);
  const [name, setName] = useState("");
  const [icon, setIcon] = useState(DEFAULT_WORKSPACE_ICON);
  const [error, setError] = useState<string | null>(null);

  const write = (next: Workspace[]) => void update({ workspaces: next });

  const patch = (index: number, changes: Partial<Workspace>) => {
    write(workspaces.map((w, i) => (i === index ? { ...w, ...changes } : w)));
  };

  const create = () => {
    const problem = nameProblem(name, workspaces, -1);
    setError(problem);
    if (problem) return;
    write([...workspaces, { name: name.trim(), icon, apps: [] }]);
    setName("");
    setIcon(DEFAULT_WORKSPACE_ICON);
  };

  // The one open dialog is this component's, and it closes before anything else
  // can open one — the "one ConfirmDialog at a time" rule the component states.
  const confirmDelete = () => {
    if (deleting === null) return;
    write(workspaces.filter((_, i) => i !== deleting));
    setDeleting(null);
  };

  return (
    <div className="flex flex-col gap-4">
      {workspaces.length === 0 && (
        <Card title="Workspaces">
          {/* Secondary, not tertiary. An empty state is the only thing on
              screen and the reason the user is looking at this pane, so it is
              the last text that should be dimmed — at /40 it was failing AA
              while doing the pane's whole job. The wording is untouched. */}
          <p className="text-sm text-[var(--text-secondary)]">
            No workspaces yet. A workspace is a group of apps the overlay opens in
            one press.
          </p>
        </Card>
      )}

      {workspaces.map((workspace, index) => (
        <WorkspaceCard
          // Position, not name: keying on the name would remount the card the
          // moment a rename committed, taking focus out of the field the user
          // is still typing in.
          key={index}
          workspace={workspace}
          apps={apps}
          onRename={(next) => {
            const problem = nameProblem(next, workspaces, index);
            if (problem) return problem;
            patch(index, { name: next.trim() });
            return null;
          }}
          onIcon={(next) => patch(index, { icon: next })}
          onAddApp={(path) => {
            if (workspace.apps.includes(path)) return;
            patch(index, { apps: [...workspace.apps, path] });
          }}
          onRemoveApp={(path) => {
            patch(index, { apps: workspace.apps.filter((p) => p !== path) });
          }}
          onDelete={() => setDeleting(index)}
        />
      ))}

      <Card title="New workspace">
        <div className="flex flex-wrap items-center gap-3">
          <input
            type="text"
            aria-label="New workspace name"
            autoComplete="off"
            spellCheck={false}
            placeholder="Name…"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                create();
              } else if (e.key === "Escape" && name) {
                e.stopPropagation();
                setName("");
                setError(null);
              }
            }}
            className="h-9 w-48 rounded-lg border border-white/10 bg-black/25 px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus-visible:border-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          />

          <IconPicker value={icon} onChange={setIcon} label="Icon for the new workspace" />

          <button
            type="button"
            onClick={create}
            className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-[var(--text-secondary)] transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          >
            Create
          </button>
        </div>

        {error && (
          <p role="alert" className="mt-2 text-xs text-red-300">
            {error}
          </p>
        )}
      </Card>

      {/* `AnimatePresence`, like the other call site: the dialog grows in over
          its own transition, and without this it would then vanish between two
          frames — for a modal guarding a delete, a hard cut reads as a crash
          rather than as the answer being taken. */}
      <AnimatePresence>
        {deleting !== null && (
          <ConfirmDialog
            message={`Delete the workspace "${workspaces[deleting]?.name ?? ""}"? The apps in it stay installed.`}
            confirmLabel="Delete"
            onConfirm={confirmDelete}
            onCancel={() => setDeleting(null)}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

function IconPicker({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (icon: string) => void;
  label: string;
}) {
  return (
    // Toggle buttons rather than a radio group: a real radiogroup owes the user
    // roving-tabindex arrow navigation, and these are the same "one of a row is
    // lit" control as the accent swatches, which announce with `aria-pressed`.
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-1">
      {WORKSPACE_ICON_KEYS.map((name) => (
        <button
          key={name}
          type="button"
          aria-pressed={value === name}
          aria-label={capitalize(name)}
          title={capitalize(name)}
          onClick={() => onChange(name)}
          className={`flex h-8 w-8 items-center justify-center rounded-lg border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
            value === name
              ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
              : "border-white/10 text-[var(--text-tertiary)] hover:border-white/25 hover:text-[var(--text-primary)]"
          }`}
        >
          <WorkspaceIcon name={name} />
        </button>
      ))}
    </div>
  );
}

function WorkspaceCard({
  workspace,
  apps,
  onRename,
  onIcon,
  onAddApp,
  onRemoveApp,
  onDelete,
}: {
  workspace: Workspace;
  apps: AppEntry[];
  /** Returns the reason the rename was refused, or `null` when it took. */
  onRename: (name: string) => string | null;
  onIcon: (icon: string) => void;
  onAddApp: (path: string) => void;
  onRemoveApp: (path: string) => void;
  onDelete: () => void;
}) {
  const [draft, setDraft] = useState(workspace.name);
  const [problem, setProblem] = useState<string | null>(null);

  // Follow the committed name: a rejected save rolls the config back, and the
  // field must not keep showing a name that never landed.
  useEffect(() => {
    setDraft(workspace.name);
    setProblem(null);
  }, [workspace.name]);

  const commit = () => {
    if (draft.trim() === workspace.name) {
      setDraft(workspace.name);
      setProblem(null);
      return;
    }
    setProblem(onRename(draft));
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commit();
      return;
    }
    if (e.key === "Escape") {
      // Only an edit in progress is worth an Esc. On an untouched field there
      // is nothing to abandon, so the key belongs to Settings and its "back to
      // the overlay" — swallowing it there would make Esc do nothing at all
      // wherever this field happened to hold focus.
      if (draft === workspace.name && !problem) return;
      // Abandon the edit rather than walking out of Settings. Focus stays in
      // the field: blurring here would run `commit` against the draft this
      // render still closes over — the rejected name — and put the error
      // straight back under a field that has already been reverted.
      e.stopPropagation();
      setDraft(workspace.name);
      setProblem(null);
    }
  };

  const byPath = new Map(apps.map((app) => [app.path, app]));

  return (
    <Card
      title={workspace.name || "Untitled"}
      action={
        <button
          type="button"
          aria-label={`Delete workspace ${workspace.name}`}
          onClick={onDelete}
          className="rounded-md px-2 py-1 text-xs text-[var(--text-secondary)] transition hover:bg-red-500/20 hover:text-red-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          Delete
        </button>
      }
    >
      <div className="flex flex-wrap items-center gap-3">
        <input
          type="text"
          aria-label={`Rename workspace ${workspace.name}`}
          autoComplete="off"
          spellCheck={false}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            setProblem(null);
          }}
          onBlur={commit}
          onKeyDown={onKeyDown}
          className="h-9 w-48 rounded-lg border border-white/10 bg-black/25 px-3 text-sm text-[var(--text-primary)] focus-visible:border-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        />
        <IconPicker
          value={workspace.icon}
          onChange={onIcon}
          label={`Icon for ${workspace.name}`}
        />
      </div>

      {problem && (
        <p role="alert" className="mt-2 text-xs text-red-300">
          {problem}
        </p>
      )}

      <ul className="mt-3 flex flex-col gap-2">
        {workspace.apps.length === 0 && (
          <li className="text-xs text-[var(--text-secondary)]">No apps in this workspace yet.</li>
        )}
        {workspace.apps.map((path) => {
          const app = byPath.get(path) ?? null;
          const name = app?.name ?? basename(path);
          return (
            <li
              key={path}
              className={`flex items-center gap-3 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 ${
                app ? "" : "opacity-45"
              }`}
            >
              <AppIcon name={name} icon={app?.icon ?? null} size={20} />
              <span className="flux-title min-w-0 flex-1 truncate text-sm text-[var(--text-primary)]">
                {name}
                {!app && <span className="ml-2 uppercase text-[var(--danger-text)]" style={{ fontSize: "var(--text-badge)" }}>missing</span>}
              </span>
              <button
                type="button"
                aria-label={`Remove ${name} from ${workspace.name}`}
                onClick={() => onRemoveApp(path)}
                // `min-h-6` is AX-9's floor: `py-0.5` on a 12 px line drew a
                // 20 px box against the running app.
                className="inline-flex min-h-6 items-center rounded-md px-2 py-0.5 text-xs text-[var(--text-secondary)] transition hover:bg-red-500/20 hover:text-red-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                Remove
              </button>
            </li>
          );
        })}
      </ul>

      <div className="mt-3">
        <AppPicker
          apps={apps}
          chosen={workspace.apps}
          label={`Search for an app to add to ${workspace.name}`}
          placeholder="Add an app…"
          full={
            workspace.apps.length >= MAX_WORKSPACE_APPS
              ? `A workspace holds ${MAX_WORKSPACE_APPS} apps — remove one to add another.`
              : undefined
          }
          onAdd={onAddApp}
        />
      </div>
    </Card>
  );
}

export default Workspaces;
