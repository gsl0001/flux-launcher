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

      {/* `min-h-[24px]` is AX-9's floor, the same one the Settings checkbox
          rows carry: the box the pointer hits is the label, and without it the
          row measured 20 px tall against the running app. */}
      <label className="mt-5 flex min-h-[24px] flex-wrap items-center gap-3 text-sm text-[var(--text-primary)]">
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

/**
 * OB-7: the clipboard question, asked once, on its own step.
 *
 * Two equally weighted buttons and neither styled as the default action. Focus
 * starts on "Turn on clipboard history" because that is the feature's value
 * proposition and the user is reading the explanation beside it — but the
 * *styling* does not pick a side, which is the part that matters: a launcher
 * that begins recording everything you copy the moment it is installed is,
 * behaviourally, the thing this product's whole positioning says it is not.
 *
 * `answer` is `null` until the user presses one of them. Abandoning the wizard
 * before this step therefore leaves capture off, because off is what the config
 * already says and this step is the only thing that could change it.
 */
export function ClipboardStep({
  answer,
  onAnswer,
}: {
  answer: boolean | null;
  onAnswer: (on: boolean) => void;
}) {
  return (
    <Step
      title="Should Flux keep your clipboard?"
      lead="Your call, asked once. Whatever you pick, it is one switch away in Settings."
    >
      <ul className="mb-5 flex list-disc flex-col gap-1.5 pl-4 text-sm text-[var(--text-secondary)]">
        <li>What you copy is stored on this machine, encrypted for your account.</li>
        <li>It never leaves the machine — there is no account and no server.</li>
        <li>
          Password managers mark copied passwords as “don't record this”, and Flux honours that
          marker: those never reach the store at all.
        </li>
        <li>You can turn it off and wipe everything from Settings → Privacy, in one click.</li>
      </ul>

      {/* Same size, same weight, same border. The difference between them is
          the words, which is what "equally weighted" has to mean for a question
          this consequential. */}
      <div role="group" aria-label="Clipboard history" className="flex flex-wrap gap-2">
        <button
          type="button"
          autoFocus
          aria-pressed={answer === true}
          onClick={() => onAnswer(true)}
          className={`h-10 rounded-xl border px-4 text-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
            answer === true
              ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
              : "border-white/15 bg-white/5 text-[var(--text-secondary)] hover:bg-white/10"
          }`}
        >
          Turn on clipboard history
        </button>
        <button
          type="button"
          aria-pressed={answer === false}
          onClick={() => onAnswer(false)}
          className={`h-10 rounded-xl border px-4 text-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
            answer === false
              ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
              : "border-white/15 bg-white/5 text-[var(--text-secondary)] hover:bg-white/10"
          }`}
        >
          Not now
        </button>
      </div>

      <p role="status" className="mt-4 text-xs text-[var(--text-tertiary)] empty:hidden">
        {answer === true
          ? "Flux will start keeping your clipboard when setup finishes."
          : answer === false
            ? "Flux will not record anything you copy."
            : ""}
      </p>
    </Step>
  );
}

/**
 * OB-9 and OB-3: the last step — import snippets, and the file-index promise.
 *
 * The elevated helper is **not** requested here (OB-3). The card says what the
 * fast file index would do and that Flux will ask when the user first turns it
 * on; nothing is installed and no UAC prompt is raised from this screen.
 */
export function SearchStep({
  importReport,
  onPickFile,
}: {
  /** What the last import said, or null before one has happened. */
  importReport: string | null;
  onPickFile: (file: File) => void;
}) {
  return (
    <Step title="Search, and speed" lead="Two things worth knowing before you start typing.">
      <div className="flex flex-col gap-4">
        <div className="rounded-xl border border-white/10 bg-black/20 p-4">
          <h3 className="mb-1.5 text-sm text-[var(--text-primary)]">Bring your snippets</h3>
          <p className="mb-3 text-xs text-[var(--text-secondary)]">
            Already have snippets in Espanso, or a Flux export from another machine? Pick the file
            and Flux will add them. Nothing is overwritten — a trigger that collides is skipped and
            reported.
          </p>
          <label className="inline-flex h-9 cursor-pointer items-center rounded-lg border border-white/10 bg-white/5 px-3 text-xs text-[var(--text-secondary)] transition hover:bg-white/10 focus-within:ring-2 focus-within:ring-[var(--accent)]">
            Choose a file…
            <input
              type="file"
              accept=".yml,.yaml,.json"
              aria-label="Import snippets from a file"
              className="sr-only"
              onChange={(e) => {
                const chosen = e.target.files?.[0];
                e.target.value = "";
                if (chosen) onPickFile(chosen);
              }}
            />
          </label>
          <p role="status" className="mt-2 text-xs text-[var(--text-secondary)] empty:hidden">
            {importReport ?? ""}
          </p>
        </div>

        <div className="rounded-xl border border-white/10 bg-black/20 p-4">
          <h3 className="mb-1.5 text-sm text-[var(--text-primary)]">Make file search instant</h3>
          <p className="text-xs text-[var(--text-secondary)]">
            Flux can build its own file index by reading the drive's master file table, which is the
            difference between file search that answers as you type and file search that waits for
            Windows. It needs administrator rights once, because the master file table cannot be
            read otherwise — it indexes names, makes no network call, and nothing about your files
            leaves this machine. Flux will ask when you turn it on in Settings → Search, not now,
            and file search works through the Windows index until you do.
          </p>
        </div>
      </div>
    </Step>
  );
}
