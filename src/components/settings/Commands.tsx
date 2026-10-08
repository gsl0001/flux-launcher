import { useState } from "react";
import { AnimatePresence } from "framer-motion";

import Card from "../Card";
import ConfirmDialog from "../ConfirmDialog";
import {
  BUILTIN_COMMANDS,
  PLACEHOLDER,
  commandProblem,
  expand,
  type CommandKind,
  type CustomCommand,
} from "../../lib/customCommands";
import type { FluxConfig } from "../../lib/commands";
import type { UseConfig } from "../../lib/useConfig";

/**
 * The command editor.
 *
 * Names are unique case-insensitively, because the name is what you type after
 * the slash and two spelled the same are two things you cannot choose between.
 * The rules live in `commandProblem` rather than here: they are facts about what
 * a command is, and every one of them exists to stop a command that looks saved
 * and never fires.
 *
 * The built-in catalogue is not editable and is not listed here. It needs no
 * storage, it cannot be got wrong, and a settings page whose first screen is
 * eighteen rows you did not write is a settings page nobody reads. `/` shows
 * them; this page is for yours.
 */

const KINDS: Array<{ id: CommandKind; label: string; hint: string; placeholder: string }> = [
  {
    id: "url",
    label: "Website",
    hint: `Opens an address. Put ${PLACEHOLDER} where your words should go.`,
    placeholder: `https://github.com/search?q=${PLACEHOLDER}`,
  },
  {
    id: "app",
    label: "Program",
    hint: "Runs a program. Arguments are passed straight to it, never through a shell.",
    placeholder: "C:\\Program Files\\App\\app.exe",
  },
  {
    id: "path",
    label: "File or folder",
    hint: "Opens a path the way Explorer would.",
    placeholder: "D:\\projects\\client-work",
  },
  {
    id: "action",
    label: "Built-in action",
    hint: "One of the things Flux can already do, under a name you choose.",
    placeholder: "",
  },
];

const field =
  "w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-[var(--text-primary)] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]";

/** A fresh draft. `crypto.randomUUID` is available in the webview and in jsdom. */
const blank = (): CustomCommand => ({
  id: crypto.randomUUID(),
  name: "",
  kind: "url",
  target: "",
});

interface CommandsProps {
  config: FluxConfig;
  update: UseConfig["update"];
}

export function Commands({ config, update }: CommandsProps) {
  const commands = config.commands ?? [];
  const [draft, setDraft] = useState<CustomCommand>(blank);
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<CustomCommand | null>(null);

  const write = (next: CustomCommand[]) => void update({ commands: next });

  const save = () => {
    const problem = commandProblem(draft, commands, editing ?? undefined);
    setError(problem);
    if (problem) return;

    const clean: CustomCommand = {
      ...draft,
      name: draft.name.trim(),
      target: draft.target.trim(),
      // Empty strings are absent, not values — they would otherwise round-trip
      // through the config as `""` and read as "there is an argument, and it is
      // nothing" in every consumer.
      args: draft.kind === "app" && draft.args?.trim() ? draft.args.trim() : undefined,
      description: draft.description?.trim() || undefined,
    };

    write(editing ? commands.map((c) => (c.id === editing ? clean : c)) : [...commands, clean]);
    setDraft(blank());
    setEditing(null);
  };

  const startEdit = (command: CustomCommand) => {
    setDraft(command);
    setEditing(command.id);
    setError(null);
  };

  const cancel = () => {
    setDraft(blank());
    setEditing(null);
    setError(null);
  };

  const kind = KINDS.find((k) => k.id === draft.kind) ?? KINDS[0];

  /**
   * What the draft will actually do, spelled out as you type.
   *
   * The form used to answer that question only after Save, through
   * `commandProblem` — a preview is the friendlier order. "your words" stands
   * in for the arguments so the placeholder's effect is visible, not described.
   */
  const previewName = draft.name.trim() || "name";
  const previewTarget = draft.target.trim();
  const takesArgs = draft.kind !== "action" && `${draft.target}${draft.args ?? ""}`.includes(PLACEHOLDER);
  const preview = !previewTarget
    ? null
    : draft.kind === "action"
      ? `Type /${previewName} → ${BUILTIN_COMMANDS.find((b) => b.target === previewTarget)?.description?.toLowerCase() ?? previewTarget}`
      : takesArgs
        ? `Type /${previewName} your words → opens ${expand(previewTarget, "your words", { encode: draft.kind === "url" })}`
        : `Type /${previewName} → opens ${previewTarget}`;

  return (
    <div className="flex flex-col gap-4">
      <Card title="Your commands">
        {commands.length === 0 ? (
          <p style={{ fontSize: "var(--text-label)" }} className="text-[var(--text-secondary)]">
            None yet. Anything you add here answers to a slash in the search bar —
            type <span className="font-mono">/</span> to see it alongside the ones Flux ships with.
          </p>
        ) : (
          <ul className="flex flex-col gap-1">
            {commands.map((command) => (
              <li
                key={command.id}
                className="flex items-center gap-3 rounded-lg px-2 py-1.5 transition hover:bg-white/5"
              >
                <span className="min-w-0 flex-1">
                  <span
                    style={{ fontSize: "var(--text-body)" }}
                    className="block truncate font-mono text-[var(--text-primary)]"
                  >
                    /{command.name}
                  </span>
                  <span
                    style={{ fontSize: "var(--text-label)" }}
                    className="block truncate text-[var(--text-tertiary)]"
                  >
                    {command.description || command.target}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => startEdit(command)}
                  style={{ fontSize: "var(--text-label)" }}
                  className="shrink-0 rounded px-2 py-1 text-[var(--text-secondary)] transition hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
                >
                  Edit
                </button>
                <button
                  type="button"
                  onClick={() => setDeleting(command)}
                  style={{ fontSize: "var(--text-label)" }}
                  className="shrink-0 rounded px-2 py-1 text-[var(--text-secondary)] transition hover:text-[var(--text-danger,#ff6b6b)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title={editing ? "Edit command" : "New command"}>
        <div className="flex flex-col gap-3">
          <div
            role="group"
            aria-label="What the command does"
            className="grid grid-cols-2 gap-2 sm:grid-cols-4"
          >
            {KINDS.map((option) => (
              <button
                key={option.id}
                type="button"
                aria-pressed={draft.kind === option.id}
                onClick={() => setDraft((d) => ({ ...d, kind: option.id, target: "" }))}
                style={{ fontSize: "var(--text-label)" }}
                className={`rounded-lg border px-3 py-2 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] ${
                  draft.kind === option.id
                    ? "border-[var(--accent)] text-[var(--text-primary)]"
                    : "border-white/10 text-[var(--text-secondary)] hover:border-white/20"
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>

          <p style={{ fontSize: "var(--text-label)" }} className="text-[var(--text-tertiary)]">
            {kind.hint}
          </p>

          <label className="flex flex-col gap-1">
            <span style={{ fontSize: "var(--text-label)" }} className="text-[var(--text-secondary)]">
              Name
            </span>
            <span className="flex items-center gap-2">
              <span className="font-mono text-[var(--text-tertiary)]">/</span>
              <input
                type="text"
                value={draft.name}
                onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                placeholder="gh"
                spellCheck={false}
                className={field}
              />
            </span>
          </label>

          <label className="flex flex-col gap-1">
            <span style={{ fontSize: "var(--text-label)" }} className="text-[var(--text-secondary)]">
              {draft.kind === "action" ? "Action" : "Opens"}
            </span>
            {draft.kind === "action" ? (
              // The app's own tile picker rather than a native <select>: the
              // closed control themed fine, but the popup list is drawn by the
              // OS in its own light chrome and nothing here can restyle it.
              <div role="group" aria-label="Action" className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {BUILTIN_COMMANDS.map((builtin) => (
                  <button
                    key={builtin.target}
                    type="button"
                    aria-pressed={draft.target === builtin.target}
                    onClick={() => setDraft((d) => ({ ...d, target: builtin.target }))}
                    style={{ fontSize: "var(--text-label)" }}
                    className={`rounded-lg border px-3 py-2 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] ${
                      draft.target === builtin.target
                        ? "border-[var(--accent)] text-[var(--text-primary)]"
                        : "border-white/10 text-[var(--text-secondary)] hover:border-white/20"
                    }`}
                  >
                    {builtin.description ?? builtin.target}
                  </button>
                ))}
              </div>
            ) : (
              <input
                type="text"
                value={draft.target}
                onChange={(e) => setDraft((d) => ({ ...d, target: e.target.value }))}
                placeholder={kind.placeholder}
                spellCheck={false}
                className={field}
              />
            )}
          </label>

          {draft.kind === "app" && (
            <label className="flex flex-col gap-1">
              <span
                style={{ fontSize: "var(--text-label)" }}
                className="text-[var(--text-secondary)]"
              >
                Arguments <span className="text-[var(--text-tertiary)]">(optional)</span>
              </span>
              <input
                type="text"
                value={draft.args ?? ""}
                onChange={(e) => setDraft((d) => ({ ...d, args: e.target.value }))}
                placeholder={`--folder ${PLACEHOLDER}`}
                spellCheck={false}
                className={field}
              />
            </label>
          )}

          {draft.kind !== "action" && previewTarget && !takesArgs && (
            <p style={{ fontSize: "var(--text-label)" }} className="text-[var(--text-tertiary)]">
              Tip: put <span className="font-mono">{PLACEHOLDER}</span> where your words should go —
              without it the command takes no arguments.
            </p>
          )}

          <label className="flex flex-col gap-1">
            <span style={{ fontSize: "var(--text-label)" }} className="text-[var(--text-secondary)]">
              Description <span className="text-[var(--text-tertiary)]">(optional)</span>
            </span>
            <input
              type="text"
              value={draft.description ?? ""}
              onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
              placeholder="Search GitHub"
              className={field}
            />
          </label>

          {preview && (
            <p
              style={{ fontSize: "var(--text-label)" }}
              className="rounded-lg bg-white/5 px-3 py-2 font-mono text-[var(--text-secondary)]"
            >
              {preview}
            </p>
          )}

          {error && (
            <p
              role="alert"
              style={{ fontSize: "var(--text-label)" }}
              className="text-[var(--text-danger,#ff6b6b)]"
            >
              {error}
            </p>
          )}

          <div className="flex gap-2">
            <button
              type="button"
              onClick={save}
              className="flux-btn flux-btn-primary rounded-lg border border-[var(--accent)] px-4 py-2 text-[var(--text-primary)] transition hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
            >
              {editing ? "Save" : "Add command"}
            </button>
            {editing && (
              <button
                type="button"
                onClick={cancel}
                className="rounded-lg border border-white/10 px-4 py-2 text-[var(--text-secondary)] transition hover:border-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
              >
                Cancel
              </button>
            )}
          </div>
        </div>
      </Card>

      <AnimatePresence>
        {deleting && (
          <ConfirmDialog
            message={`Delete /${deleting.name}? Nothing it opened is affected.`}
            confirmLabel="Delete"
            onConfirm={() => {
              write(commands.filter((c) => c.id !== deleting.id));
              if (editing === deleting.id) cancel();
              setDeleting(null);
            }}
            onCancel={() => setDeleting(null)}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

export default Commands;
