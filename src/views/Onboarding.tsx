import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";

import Card from "../components/Card";
import {
  AppearanceStep,
  ClipboardStep,
  HotkeyStep,
  PinsStep,
  SearchStep,
  Welcome,
  WorkspaceStep,
  type WorkspaceDraft,
} from "../components/onboarding/steps";
import { resolveAccent, resolveMotionName } from "../lib/appearance";
import { buildMotion, resolveMotion } from "../lib/motion";
import { DEFAULT_WORKSPACE_ICON } from "../lib/workspaceIcons";
import { suggestPins } from "../lib/suggestPins";
import {
  clipboardSetCapture,
  indexApps,
  snippetsImport,
  type AppEntry,
  type FluxConfig,
} from "../lib/commands";
import type { UseConfig } from "../lib/useConfig";

/**
 * First run: five steps that end in one write.
 *
 * Everything the wizard collects is held here and committed by Finish in a
 * single `update`, so an abandoned run leaves the config exactly as it was —
 * `onboarded` stays false and setup comes back next time, rather than the user
 * returning to a half-configured Flux. The one exception is the hotkey step: a
 * global shortcut is registered with Windows the moment it is accepted, and
 * `HotkeyCapture` writes the config itself so the file cannot disagree with
 * what is actually bound. Leaving the default alone — the expected path —
 * writes nothing.
 *
 * Esc is left to App, which outside Settings means "hide the window". That is
 * deliberate. The wizard is not modal over anything: there is no overlay behind
 * it to go back to, so "Esc abandons setup" would have no destination, and the
 * controls with a real claim on the key — the search boxes, the name field, an
 * armed HotkeyCapture — take it in the capture phase before App sees it. Hiding
 * does not unmount this component, so a hide/show round trip comes back to the
 * same step with the same selections; only quitting Flux loses them.
 *
 * The app index is a Start Menu scan, so it is fetched once per mount rather
 * than once per showing. A wizard that reshuffled its tiles every time the user
 * tabbed away and back would be worse than one that misses an app installed
 * during setup.
 */

const SLIDE_PX = 28;

/**
 * The steps and the button that leaves each one, in one list.
 *
 * Kept as records rather than two parallel arrays because a fifth step added to
 * a names-only list would leave the button reading `undefined` — the sort of
 * break nothing catches until it is on screen.
 */
export const STEPS = [
  // Sentence case, like every other button in the product. `Get Started` was
  // the one Title-Case label in Flux, on the first button a new user presses.
  { title: "Welcome", next: "Get started" },
  { title: "Appearance", next: "Next" },
  { title: "Shortcut", next: "Next" },
  { title: "Pins", next: "Next" },
  { title: "Workspace", next: "Next" },
  // OB-1's two new steps. Clipboard is its own screen because OB-7 requires the
  // question be asked once, plainly, with nothing else on the page competing
  // for the decision.
  { title: "Clipboard", next: "Next" },
  { title: "Search & speed", next: "Finish" },
] as const;

/** Which step carries the "Launch Flux at startup" checkbox. */
const STARTUP_STEP = 4;

/** Which step picks the pinned apps. */
const PINS_STEP = 3;

/**
 * OB-11's "Set these up": the two steps OB-1 added, as a flow of their own.
 *
 * Indices into `STEPS`, not a second list of screens — the upgrade flow and the
 * first-run wizard have to ask the clipboard question in exactly the same words
 * with exactly the same two equally-weighted buttons (OB-7), and two components
 * drawing that screen is one that can drift from the requirement.
 */
export const WHATS_NEW_STEPS = [5, 6] as const;

/**
 * The pane slides in from the side it is arriving from and leaves towards the
 * side it is going to, and `direction` says which.
 *
 * Variants rather than literal `initial`/`animate`/`exit` objects because
 * AnimatePresence keeps rendering the outgoing pane after the state that
 * produced it has moved on: it holds the element as it last rendered, so a
 * literal `exit` would carry the direction of the *previous* move and Back
 * after Next would push the old pane out the way it came in. As functions of
 * the `custom` value — passed to both AnimatePresence and the pane — the exit
 * is resolved against the direction of the move actually happening.
 */
const slide = {
  enter: ({ direction, dx }: Slide) => ({ opacity: 0, x: direction * dx }),
  center: { opacity: 1, x: 0 },
  exit: ({ direction, dx }: Slide) => ({ opacity: 0, x: direction * -dx }),
};

interface Slide {
  direction: number;
  /** Zero under reduced motion: the cross-fade stays, the travel goes. */
  dx: number;
}

const key = (name: string) => name.trim().toLowerCase();

/**
 * Asks Windows for `wanted`, then reports what Windows says afterwards.
 *
 * The registry run key is the truth and `config.autostart` is a mirror of it —
 * the rule Settings works by — so the value written to the config is the one
 * read back at the end, never the checkbox. A request a policy silently ignores
 * therefore leaves the config saying "off", which is what the machine will do.
 */
async function reconcileAutostart(wanted: boolean, fallback: boolean): Promise<boolean> {
  let current: boolean | null = null;
  try {
    current = await isEnabled();
  } catch (e) {
    console.error("flux: could not read autostart state", e);
  }

  // Only touched when it disagrees: disabling something never enabled is a
  // registry delete of a value that is not there.
  if (current !== wanted) {
    try {
      await (wanted ? enable() : disable());
    } catch (e) {
      // Deliberately only logged, and the one user-initiated failure in the app
      // that is not routed through `notify`: the value read back below is what
      // Finish saves, so a refused request lands as `autostart !== wanted` and
      // the wizard holds itself open on the worded note at the bottom of the
      // card. That note names which way it went and says the rest was saved —
      // a transient strip repeating it would be a second voice on one event.
      console.error("flux: autostart request failed", e);
    }
  }

  try {
    return await isEnabled();
  } catch (e) {
    console.error("flux: could not re-read autostart state", e);
    return current ?? fallback;
  }
}

interface OnboardingProps {
  config: FluxConfig;
  /** `useConfig().update`; owned by App so there is one write queue. */
  onUpdate: UseConfig["update"];
  /**
   * Called once the setup is on disk. App latches `onboarded` at show time, so
   * without this the finished wizard would sit there until the next Ctrl+Space;
   * re-snapshotting hands over to the overlay in place.
   */
  onFinished: () => void;
  /**
   * Which of `STEPS` to run, in order. Omitted, it is the whole wizard.
   *
   * OB-11's "Set these up" passes `WHATS_NEW_STEPS`, which is how an upgraded
   * install is offered the two new screens without being walked through the
   * four it already answered years ago — and without Settings, which is a page
   * of controls rather than the question OB-7 requires be asked once, plainly.
   */
  steps?: readonly number[];
}

export function Onboarding({ config, onUpdate, onFinished, steps }: OnboardingProps) {
  /**
   * `cursor` indexes `order`; `step` indexes `STEPS`.
   *
   * Two numbers rather than one because a subset flow has to count "step 1 of
   * 2" against what it is showing while still rendering — and titling, and
   * labelling Back with — the real screen. Collapsing them would make a subset
   * flow either mis-count or render the wrong pane.
   */
  const order = useMemo(
    () => steps ?? STEPS.map((_, i) => i),
    [steps],
  );
  const [cursor, setCursor] = useState(0);
  const step = order[cursor] ?? 0;
  // Which way the next pane travels. -1 after Back, so the slide reads as
  // going back rather than as another page forward.
  const [direction, setDirection] = useState(1);
  const [apps, setApps] = useState<AppEntry[]>([]);
  // Seeded from the config so the wizard opens on what the app is already
  // painting — the defaults, on a genuine first run.
  const [accent, setAccent] = useState(() => resolveAccent(config.accent));
  // `motionName`, not `motion`: framer-motion's `motion` is imported above.
  const [motionName, setMotionName] = useState(() => resolveMotionName(config.motion));
  /**
   * Seeded from what is already pinned, so a flow that never shows the Pins
   * step — OB-11's "Set these up" — carries the user's own strip through the
   * finish write instead of an empty list.
   */
  const [pins, setPins] = useState<string[]>(() => config.pins ?? []);
  const [draft, setDraft] = useState<WorkspaceDraft>({
    name: "",
    icon: DEFAULT_WORKSPACE_ICON,
    apps: [],
  });
  const [startup, setStartup] = useState(true);
  /**
   * OB-7's answer. `null` until the user presses one of the two buttons, and it
   * stays `null` through a run that never reaches the step — which is how
   * "abandoned before this step leaves capture off" is expressed: the field is
   * only written when the answer is not null, so an unanswered run does not
   * write `false` over anything either.
   */
  const [clipboard, setClipboard] = useState<boolean | null>(null);
  /** What the snippet import on the last step reported, if one happened. */
  const [importReport, setImportReport] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Set when Windows disagreed with the startup checkbox. The setup is saved by
  // then, so this holds the wizard open on one last note rather than handing
  // over to the overlay with the disagreement unmentioned.
  const [startupRefused, setStartupRefused] = useState(false);
  const reduceMotion = useReducedMotion();

  // Where focus goes when the control that had it leaves with the step.
  const nextRef = useRef<HTMLButtonElement>(null);

  // Stable, so an armed capture's window listener is not torn down and
  // reinstalled on every render of the wizard around it.
  const commitHotkey = useCallback((hotkey: string) => onUpdate({ hotkey }), [onUpdate]);

  /**
   * The pending accent, painted onto the root element so the wizard's own
   * chrome — its buttons, focus rings and the Welcome mark — recolours the
   * moment a swatch is clicked.
   *
   * A DOM attribute, not a config write: the wizard's contract is that nothing
   * reaches disk until Finish, and `data-accent` is only how the token cascade
   * is selected. App writes the same attribute from `config.accent` and its
   * effect only runs when that value changes, so there is nothing to fight over
   * while the wizard is up; Finish then writes the same accent and App arrives
   * at the value already on screen. The cleanup puts the config's accent back,
   * so a run that ends without saving leaves no trace of what was tried.
   */
  const savedAccent = useRef(config.accent);
  savedAccent.current = config.accent;
  useEffect(() => {
    document.documentElement.dataset.accent = accent;
    return () => {
      document.documentElement.dataset.accent = resolveAccent(savedAccent.current);
    };
  }, [accent]);

  const patchDraft = useCallback((patch: Partial<WorkspaceDraft>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
    setProblem(null);
  }, []);

  useEffect(() => {
    let live = true;
    indexApps().then(
      (list) => {
        if (!live) return;
        setApps(list);
        // Seeded from the index in the tick it arrives. The pins step cannot
        // have been touched yet, so there is no user choice to overwrite and no
        // second effect that could clobber one later. A flow without that step
        // keeps what is already pinned.
        if (order.includes(PINS_STEP)) setPins(suggestPins(list));
      },
      (e) => console.error("flux: app index failed", e),
    );
    return () => {
      live = false;
    };
  }, [order]);

  /**
   * Catches focus when the step change took the focused control with it.
   *
   * Everything inside the pane unmounts on a step change, and so does Skip when
   * the startup note takes the footer over; a browser answers that by dropping focus to
   * `<body>`, where the next Tab starts from the top of the window and nothing
   * is announced. Only the dropped case is handled — if focus is still on a
   * control that survived (Next and Back both do), it is left where the user
   * put it.
   */
  const catchFocus = useCallback(() => {
    const active = document.activeElement;
    if (active && active !== document.body) return;
    nextRef.current?.focus();
  }, []);

  // Two moments, because the footer and the pane go at different times: the
  // footer re-renders with the state change, while the outgoing pane is held on
  // screen by AnimatePresence until its exit finishes.
  // `startupRefused` is a dep because flipping it unmounts Skip with no step
  // change and no pane exit — the one focus drop the other two hooks miss.
  useEffect(catchFocus, [step, startupRefused, catchFocus]);

  /** Moves by position in `order`, so a subset flow skips what it left out. */
  const go = (to: number) => {
    if (to < 0 || to >= order.length) return;
    setDirection(to > cursor ? 1 : -1);
    setProblem(null);
    setCursor(to);
  };

  /**
   * OB-9: snippet import, and only snippet import.
   *
   * It writes to the snippet store immediately rather than waiting for Finish,
   * unlike everything else the wizard collects. The store is not the config —
   * an abandoned run leaves `onboarded` false and the config untouched, which
   * is the promise the single-write rule actually makes — and holding a file's
   * worth of snippets in React state so they could be written twenty seconds
   * later would risk losing them to a step that never finished.
   */
  const importFile = async (chosen: File) => {
    let text: string;
    try {
      text = await chosen.text();
    } catch (e) {
      console.error("flux: could not read the import file", e);
      setImportReport("That file could not be read.");
      return;
    }
    try {
      const report = await snippetsImport(text);
      setImportReport(
        `Added ${report.imported}${report.skipped ? `, skipped ${report.skipped} that collided` : ""}.`,
      );
    } catch (e) {
      // Reported here rather than through the strip: the wizard is the whole
      // window, and Rust's reason names the actual problem with the file.
      console.error("flux: snippet import failed", e);
      setImportReport(
        typeof e === "string" ? e : "That is not an Espanso or Flux snippet export.",
      );
    }
  };

  const finish = async (withWorkspace: boolean) => {
    if (saving) return;

    const name = draft.name.trim();
    let workspaces = config.workspaces;

    // Skip and an untouched last step come to the same thing: nothing to make.
    if (withWorkspace && (name || draft.apps.length > 0)) {
      if (!name) {
        setProblem("Give the workspace a name, or skip this step.");
        return;
      }
      // Names are how a workspace is referred to everywhere else, so the same
      // uniqueness rule as the Settings editor applies to the first one too.
      if (config.workspaces.some((w) => key(w.name) === key(name))) {
        setProblem("There is already a workspace with that name.");
        return;
      }
      workspaces = [...config.workspaces, { name, icon: draft.icon, apps: draft.apps }];
    }

    setSaving(true);
    setProblem(null);
    // The startup checkbox lives on the last step, so skipping out before it
    // asks Windows for whatever the config already says rather than for the
    // checkbox's default: a user who left at step 2 never saw the question, and
    // answering it for them is how a launcher ends up in the run key uninvited.
    // Against "has this user seen the checkbox", not "is this the last step":
    // the startup question lives on the Workspace step, which stopped being the
    // last one when OB-1 added two after it. Skipping out at step 2 must still
    // ask Windows for what the config already says.
    // "Has this user seen the checkbox", not "is this the last step" — and in
    // a subset flow that never includes the Workspace step, they have not.
    const sawStartup =
      order.includes(STARTUP_STEP) && order.indexOf(STARTUP_STEP) <= cursor;
    const wanted = sawStartup ? startup : config.autostart;
    const autostart = await reconcileAutostart(wanted, config.autostart);

    // One write for the whole wizard: a failure here leaves `onboarded` false,
    // so the user comes back to setup rather than to a half-built Flux.
    //
    // OB-7: `clipboard_enabled` is included only when the question was actually
    // answered. A run that skipped out before the clipboard step writes nothing
    // for it, so capture stays off — which is what the config already said, and
    // what an unanswered question has to mean.
    // Same shape as `sawStartup`: a flow that never showed the Pins step has
    // no answer for it, and writing one would replace the strip the user built
    // with whatever the suggester happened to like.
    const sawPins = order.includes(PINS_STEP);

    const saved = await onUpdate({
      onboarded: true,
      ...(sawPins ? { pins } : {}),
      workspaces,
      autostart,
      accent,
      motion: motionName,
      ...(clipboard === null ? {} : { clipboard_enabled: clipboard }),
    });

    // The capture listener is installed or torn down by Rust, not by the config
    // write: CL-9 requires the change to take effect within one event-loop turn,
    // and the config is only the record of it. Ordered after the save so a
    // failed write does not leave a listener running that nothing remembers.
    if (saved && clipboard !== null) {
      try {
        await clipboardSetCapture(clipboard, false);
      } catch (e) {
        // Logged rather than held on: the setting is saved and correct, and
        // Settings → Clipboard is where a listener that would not start is
        // visible and fixable.
        console.error("flux: could not apply the clipboard choice", e);
      }
    }
    setSaving(false);
    if (!saved) {
      setProblem("Your setup could not be saved — the reason is at the top of the window.");
      return;
    }

    // A startup request Windows refused — a policy, or another tool holding the
    // run key — used to pass in silence, leaving the checkbox saying one thing
    // and the machine doing another. The config already records what Windows
    // reports, so the only thing missing was telling the user.
    // Against `wanted`, not the checkbox: a skip that asked for nothing cannot
    // be refused, and comparing to the unseen checkbox would hold the wizard
    // open on a note about a request it never made.
    if (autostart !== wanted) {
      setStartupRefused(true);
      return;
    }
    onFinished();
  };

  const dx = reduceMotion ? 0 : SLIDE_PX;
  const last = cursor === order.length - 1;
  /**
   * The pane slide, taken from the vocabulary and built from the *pending*
   * preset rather than from `config.motion`.
   *
   * Built here rather than read from `useMotion()` for the same reason the
   * preview has its own provider: nothing is written until Finish, so the app's
   * vocabulary is still the old preset all the way through the wizard. Pick
   * `cinematic`, watch the preview demonstrate it, press Next — and the pane
   * used to slide at the hardcoded 220ms whatever was chosen, on the very
   * screen where the choice is made.
   */
  const { paneSlide } = useMemo(() => buildMotion(resolveMotion(motionName)), [motionName]);
  const custom: Slide = { direction, dx };

  return (
    <div className="flex h-full items-center justify-center p-6">
      {/* Wider than the old fixed 680px, and elastic. The motion presets are
          laid out four across, which at 680px left each tile a ~90px column and
          broke "No animation" and "Fuller movement" across two lines with
          ragged tile heights; a fixed width also left a five-step first-run
          wizard occupying under a third of a 4K display. The clamp keeps the
          old width as the floor on a small screen. */}
      <Card className="flex w-[clamp(680px,52vw,860px)] flex-col">
        <div role="group" aria-label="Set up Flux" className="overflow-hidden">
          <AnimatePresence mode="wait" initial={false} custom={custom} onExitComplete={catchFocus}>
            <motion.div
              key={step}
              custom={custom}
              variants={slide}
              initial="enter"
              animate="center"
              exit="exit"
              // The duration survives reduced motion; `dx` is what goes to
              // zero. A cross-fade still reads as one pane replacing another,
              // where an instant swap reads as the card glitching. `instant` is
              // the exception, and deliberately: that preset is the user asking
              // for no animation, not the OS asking for less.
              transition={paneSlide}
              // A floor and a ceiling, so the card neither snaps to a new height
              // between steps nor grows past the screen on the two long ones.
              className="flux-scroll max-h-[60vh] min-h-[320px] overflow-y-auto px-1 py-1"
              // The config is already written during the refusal hold; letting
              // the pane accept edits would silently discard them.
              inert={startupRefused || undefined}
            >
              {step === 0 && <Welcome />}
              {step === 1 && (
                <AppearanceStep
                  accent={accent}
                  onAccent={setAccent}
                  motion={motionName}
                  onMotion={setMotionName}
                />
              )}
              {step === 2 && <HotkeyStep hotkey={config.hotkey} onCommit={commitHotkey} />}
              {step === 3 && <PinsStep apps={apps} pins={pins} onChange={setPins} />}
              {step === 4 && (
                <WorkspaceStep
                  apps={apps}
                  draft={draft}
                  onDraft={patchDraft}
                  startup={startup}
                  onStartup={setStartup}
                />
              )}
              {step === 5 && <ClipboardStep answer={clipboard} onAnswer={setClipboard} />}
              {step === 6 && (
                <SearchStep importReport={importReport} onPickFile={(file) => void importFile(file)} />
              )}
            </motion.div>
          </AnimatePresence>
        </div>

        {problem && (
          <p role="alert" className="mt-3 text-xs text-red-300">
            {problem}
          </p>
        )}

        {startupRefused && (
          <p role="status" className="mt-3 text-xs text-amber-300/85">
            {/* Worded from the saved value rather than from the checkbox,
                because a skip asks for what the config already said rather than
                for what the (unseen) checkbox holds. The saved value is what
                Windows reports, and the hold only happens when that is the
                opposite of what was asked, so it says which way it went either
                way round. */}
            {config.autostart
              ? "Windows kept Flux in startup, so it will still launch when you sign in."
              : "Windows declined the startup request, so Flux will not launch when you sign in."}{" "}
            Everything else is saved; you can try again from Settings.
          </p>
        )}

        <footer className="mt-5 flex items-center gap-3 border-t border-white/10 pt-4">
          <div aria-hidden="true" className="flex items-center gap-1.5">
            {order.map((index, i) => (
              <span
                key={STEPS[index].title}
                className={`h-1.5 rounded-full transition-all ${
                  i === cursor ? "w-5 bg-[var(--accent)]" : "w-1.5 bg-white/20"
                }`}
              />
            ))}
          </div>
          {/*
            The dots are decoration; this is the same thing in words — and,
            being polite-live, the announcement that the step changed at all.
            The pane's own heading is never focused, so without this a keyboard
            user moving between steps hears nothing about where they landed.
          */}
          <span aria-live="polite" className="text-xs text-[var(--text-tertiary)]">
            Step {cursor + 1} of {order.length} — {STEPS[step].title}
          </span>

          <div className="ml-auto flex items-center gap-2">
            {/*
              Disabled at the first step rather than unmounted. A button that
              vanishes under the pointer moves everything beside it, and if it
              had focus — the ordinary way to arrive back here is pressing it —
              focus falls to <body> and the next Tab restarts from the top of
              the window. Disabled, it stays put and stays explained.
            */}
            <button
              type="button"
              aria-label={cursor > 0 ? `Back to ${STEPS[order[cursor - 1]].title}` : "Back"}
              disabled={saving || cursor === 0 || startupRefused}
              onClick={() => go(cursor - 1)}
              className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-[var(--text-secondary)] transition hover:bg-white/10 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
            >
              Back
            </button>
            {/*
              On every step, not only the last. Skip used to be gated on `last`,
              so steps 1–4 offered Back and Next and nothing else, and Esc —
              which belongs to App and means "hide the window" — brought the
              user back to the same step. A first-run wizard is exactly where
              someone wants a way out, and it took four screens to offer one.

              It is the same `finish` the last step's Skip calls, so there is
              still one write and one exit: whatever has been chosen so far is
              saved, the suggested pins included, and `onboarded` goes true so
              setup does not reappear. Nothing else changes about it.
            */}
            {!startupRefused && (
              <button
                type="button"
                aria-label={last ? "Skip and finish" : "Skip the rest of setup"}
                disabled={saving}
                // A workspace built on an earlier step is kept, as the comment
                // above promises — but only a valid one, so Skip never stops on
                // a "give it a name" problem.
                onClick={() => {
                  const name = draft.name.trim();
                  const workspaceStep = order.indexOf(STEPS.findIndex((s) => s.title === "Workspace"));
                  const keep =
                    workspaceStep !== -1 &&
                    workspaceStep < cursor &&
                    name !== "" &&
                    !config.workspaces.some((w) => key(w.name) === key(name));
                  void finish(keep);
                }}
                className="rounded-lg px-3 py-1.5 text-xs text-[var(--text-tertiary)] transition hover:text-[var(--text-primary)] disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
              >
                {last ? "Skip" : "Skip setup"}
              </button>
            )}
            <button
              ref={nextRef}
              type="button"
              aria-label={
                startupRefused
                  ? "Close setup"
                  : last
                    ? "Finish setup"
                    : `Continue to ${STEPS[order[cursor + 1]].title}`
              }
              disabled={saving}
              onClick={() =>
                startupRefused ? onFinished() : last ? void finish(true) : go(cursor + 1)
              }
              className="flux-btn flux-btn-primary rounded-lg border border-[var(--accent)] bg-[var(--accent-soft)] px-4 py-1.5 text-xs text-[var(--text-primary)] transition hover:bg-[var(--accent-glow)] disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
            >
              {saving ? "Saving…" : startupRefused ? "Done" : STEPS[step].next}
            </button>
          </div>
        </footer>
      </Card>
    </div>
  );
}

export default Onboarding;
