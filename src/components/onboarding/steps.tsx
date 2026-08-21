import { type KeyboardEvent, type ReactNode } from "react";

import AppGrid from "./AppGrid";
import HotkeyCapture from "../HotkeyCapture";
import { formatHotkey } from "../../lib/hotkey";
import { WORKSPACE_ICON_KEYS, WorkspaceIcon } from "../../lib/workspaceIcons";
import type { AppEntry } from "../../lib/commands";

/**
 * The four panes of the first-run wizard.
 *
 * Every one of them is a pure view of state `Onboarding` owns: nothing here
 * writes to the config except the hotkey control, which has to (see
 * `Onboarding`), so a user who walks back and forth between steps finds them
 * exactly as they left them and an abandoned run costs nothing.
 */

/** How many apps the overlay grid shows, and so how many pins are useful. */
export const MAX_PINS = 9;

/** A workspace launches everything in it at once; past a dozen that is a fork bomb with a name. */
export const MAX_WORKSPACE_APPS = 12;

/** The workspace the last step is building, before it is real. */
export interface WorkspaceDraft {
  name: string;
  icon: string;
  apps: string[];
}

/** Icon keys are lowercase identifiers; screen readers read them as labels. */
const capitalize = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

export function Welcome() {
  return (
    <div className="flex flex-col items-center justify-center gap-4 py-14 text-center">
      <div
        aria-hidden="true"
        className="flex h-20 w-20 items-center justify-center rounded-[1.25rem] text-4xl font-semibold text-white"
        style={{
          background: "linear-gradient(135deg, var(--accent), var(--accent-strong))",
          boxShadow: "0 0 40px var(--accent-glow)",
        }}
      >
        F
      </div>
      {/* h2, not h1: the wizard is a card inside the overlay window, not a
          document, so it starts the heading tree below the top level. */}
      <h2 className="text-2xl font-semibold tracking-tight text-white/90">
        Launch. Switch. Control.
      </h2>
      <p className="max-w-[26rem] text-sm text-white/50">
        Flux is one overlay for the apps you open, the workspaces you work in and the
        switches you keep hunting for. Three questions and it is yours.
      </p>
    </div>
  );
}

function Step({ title, lead, children }: { title: string; lead: string; children: ReactNode }) {
  return (
    <div className="py-2">
      <h2 className="text-xl font-semibold tracking-tight text-white/90">{title}</h2>
      <p className="mb-5 mt-1 text-sm text-white/50">{lead}</p>
      {children}
    </div>
  );
}

export function HotkeyStep({
  hotkey,
  onCommit,
}: {
  hotkey: string;
  onCommit: (hotkey: string) => Promise<boolean>;
}) {
  return (
    <Step
      title="One shortcut, everywhere"
      lead={`${formatHotkey(hotkey)} opens Flux over whatever you are doing, and closes it again.`}
    >
      {/*
        No separate "Change" button in front of this: HotkeyCapture is already a
        button labelled with the current combo that arms when you click it, so a
        reveal would be one click that shows the control it was hiding.
      */}
      <HotkeyCapture hotkey={hotkey} onCommit={onCommit} />
      <p className="mt-4 text-xs text-white/35">
        Keep the default or press it and pick your own — and either way you can change
        it later in Settings.
      </p>
    </Step>
  );
}

export function PinsStep({
  apps,
  pins,
  onChange,
}: {
  apps: AppEntry[];
  pins: string[];
  onChange: (next: string[]) => void;
}) {
  return (
    <Step
      title="Pin what you open most"
      lead="These land on the overlay grid, ready for Alt+1 to Alt+9. Click in the order you want them."
    >
      <AppGrid
        apps={apps}
        selected={pins}
        onChange={onChange}
        max={MAX_PINS}
        label="Search your apps to pin"
        noun="pinned"
      />
    </Step>
  );
}

export function WorkspaceStep({
  apps,
  draft,
  onDraft,
  startup,
  onStartup,
}: {
  apps: AppEntry[];
  draft: WorkspaceDraft;
  onDraft: (patch: Partial<WorkspaceDraft>) => void;
  startup: boolean;
  onStartup: (on: boolean) => void;
}) {
  return (
    <Step
      title="Group apps into a workspace"
      lead="A workspace opens its apps in one press. Optional — skip it and add one whenever you like."
    >
      <div className="flex flex-wrap items-center gap-3">
        <input
          type="text"
          aria-label="Workspace name"
          autoComplete="off"
          spellCheck={false}
          placeholder="Name…"
          value={draft.name}
          onChange={(e) => onDraft({ name: e.target.value })}
          onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
            // Clear the field rather than letting Esc reach App and hide the
            // window mid-sentence.
            if (e.key === "Escape" && draft.name) {
              e.stopPropagation();
              onDraft({ name: "" });
            }
          }}
          className="h-9 w-48 rounded-lg border border-white/10 bg-black/25 px-3 text-sm text-white placeholder:text-white/30 focus-visible:border-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        />

        {/* Toggle buttons rather than a radio group, matching Settings' picker. */}
        <div role="group" aria-label="Workspace icon" className="flex flex-wrap items-center gap-1">
          {WORKSPACE_ICON_KEYS.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={draft.icon === option}
              aria-label={capitalize(option)}
              title={capitalize(option)}
              onClick={() => onDraft({ icon: option })}
              className={`flex h-8 w-8 items-center justify-center rounded-lg border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                draft.icon === option
                  ? "border-[var(--accent)] bg-[var(--accent-soft)] text-white/85"
                  : "border-white/10 text-white/40 hover:border-white/25 hover:text-white/70"
              }`}
            >
              <WorkspaceIcon name={option} />
            </button>
          ))}
        </div>
      </div>

      <div className="mt-4">
        <AppGrid
          apps={apps}
          selected={draft.apps}
          onChange={(next) => onDraft({ apps: next })}
          max={MAX_WORKSPACE_APPS}
          label="Search your apps to add to the workspace"
          noun="in the workspace"
        />
      </div>

      <label className="mt-5 flex flex-wrap items-center gap-3 text-sm text-white/80">
        <input
          type="checkbox"
          checked={startup}
          onChange={(e) => onStartup(e.target.checked)}
          className="h-4 w-4 accent-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        />
        Launch Flux at startup
        <span className="text-xs text-white/35">
          It waits in the tray, so the shortcut works straight after you log in.
        </span>
      </label>
    </Step>
  );
}
