import { type KeyboardEvent, type ReactNode } from "react";

import AppGrid from "./AppGrid";
import HotkeyCapture from "../HotkeyCapture";
import { AccentSwatches, MotionPicker } from "../AppearancePickers";
import MotionPreview from "../settings/MotionPreview";
import { MotionProvider } from "../../lib/MotionProvider";
import { formatHotkey } from "../../lib/hotkey";
import { WORKSPACE_ICON_KEYS, WorkspaceIcon } from "../../lib/workspaceIcons";
import { MAX_PINS, MAX_WORKSPACE_APPS } from "../../lib/limits";
import type { Accent } from "../../lib/appearance";
import type { MotionName } from "../../lib/motion";
import type { AppEntry } from "../../lib/commands";

/**
 * The five panes of the first-run wizard.
 *
 * Every one of them is a pure view of state `Onboarding` owns: nothing here
 * writes to the config except the hotkey control, which has to (see
 * `Onboarding`), so a user who walks back and forth between steps finds them
 * exactly as they left them and an abandoned run costs nothing.
 */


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
      <h2 className="text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
        Launch. Switch. Control.
      </h2>
      {/* No count in the copy. It used to promise "Four questions" directly
          above a footer reading "Step 1 of 5", so the first thing the wizard
          did was contradict itself; the progress line is already the place that
          says how far there is to go, and it cannot fall out of step with
          `STEPS`. */}
      <p className="max-w-[26rem] text-sm text-[var(--text-secondary)]">
        Flux is one overlay for the apps you open, the workspaces you work in and the
        switches you keep hunting for. A few quick questions and it is yours.
      </p>
    </div>
  );
}

function Step({ title, lead, children }: { title: string; lead: string; children: ReactNode }) {
  return (
    <div className="py-2">
      <h2 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">{title}</h2>
      <p className="mb-5 mt-1 text-sm text-[var(--text-secondary)]">{lead}</p>
      {children}
    </div>
  );
}

/**
 * Accent and motion, picked before anything functional is set up.
 *
 * Surface is deliberately absent: three panel treatments is one decision too
 * many at first run, and it is a click away in Settings afterwards.
 *
 * The preview is wrapped in its own `MotionProvider` fed by the pending choice
 * rather than by the config. The app's provider reads `config.motion`, which is
 * still the old value all the way through the wizard — nothing is written until
 * Finish — so without a nested provider every preset would demonstrate itself
 * as `subtle`. A nested provider is how the vocabulary was built to be
 * overridden, and it keeps the preview honest without giving `MotionPreview` a
 * second way to be told which preset to use.
 *
 * The accent has no equivalent problem: `Onboarding` paints the pending accent
 * onto the root element, which is a DOM attribute rather than a config write,
 * so the whole wizard recolours as the swatch is clicked.
 */
export function AppearanceStep({
  accent,
  onAccent,
  motion,
  onMotion,
}: {
  accent: Accent;
  onAccent: (accent: Accent) => void;
  motion: MotionName;
  onMotion: (motion: MotionName) => void;
}) {
  return (
    <Step
      title="Make it yours"
      lead="An accent colour and how much Flux moves. Both are in Settings later, along with a few more."
    >
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,15rem)] lg:items-start">
        <div className="flex min-w-0 flex-col gap-5">
          <div>
            <h3 className="flux-eyebrow mb-2">Accent</h3>
            <AccentSwatches value={accent} onChange={onAccent} />
          </div>
          <div>
            <h3 className="flux-eyebrow mb-2">Motion</h3>
            {/* ponytail: the four preset tiles are laid out by `MotionPicker` in
                `AppearancePickers.tsx` with `sm:grid-cols-4` — a *viewport*
                breakpoint, which is always true inside this fixed-width card,
                so the tiles were 4-up in a ~370px column and every multi-word
                label wrapped. Widening the card buys the room, but the column
                count should be container-relative (`@container`, or 2-up by
                default with the 4-up reserved for Settings' wider pane) and
                that file belongs to someone else this round. */}
            <MotionPicker value={motion} onChange={onMotion} />
          </div>
        </div>

        <MotionProvider name={motion}>
          <MotionPreview replay={motion} />
        </MotionProvider>
      </div>
    </Step>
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
      <HotkeyCapture
        slot="launcher"
        label="launcher shortcut"
        hint="Opens and closes the overlay"
        hotkey={hotkey}
        onCommit={onCommit}
      />
      <p className="mt-4 text-xs text-[var(--text-tertiary)]">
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
          className="h-9 w-48 rounded-lg border border-white/10 bg-black/25 px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus-visible:border-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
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
                  ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                  : "border-white/10 text-[var(--text-tertiary)] hover:border-white/25 hover:text-[var(--text-primary)]"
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

      <label className="mt-5 flex flex-wrap items-center gap-3 text-sm text-[var(--text-primary)]">
        <input
          type="checkbox"
          checked={startup}
          onChange={(e) => onStartup(e.target.checked)}
          className="h-4 w-4 accent-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        />
        Launch Flux at startup
        <span className="text-xs text-[var(--text-tertiary)]">
          It waits in the tray, so the shortcut works straight after you log in.
        </span>
      </label>
    </Step>
  );
}
