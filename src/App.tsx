import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { animate, type Transition } from "framer-motion";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";

import Card from "./components/Card";
import NoirBackdrop from "./components/NoirBackdrop";
import ThemeBackdrop from "./components/ThemeBackdrop";
import LiquidBackdrop from "./components/LiquidBackdrop";
import { themePaint } from "./lib/themePaint";
import { clearDisabledTheme, disableTheme, setSafeMode, themeHash, useThemeStatus } from "./lib/themeStatus";
import { searchUsable, settled } from "./lib/themeCheck";
import { useThemeWatchdog } from "./lib/themeWatchdog";
import { useUserTheme } from "./lib/useUserTheme";
import {
  applyHighContrast,
  resolveAccent,
  resolveOpacity,
  resolveSurface,
} from "./lib/appearance";
import { MotionProvider, useMotion } from "./lib/MotionProvider";
import Onboarding, { WHATS_NEW_STEPS } from "./views/Onboarding";
import WhatsNew, {
  markWhatsNewSeen,
  shouldShowWhatsNew,
} from "./components/onboarding/WhatsNew";
import Overlay from "./views/Overlay";
import Settings from "./views/Settings";
import hide from "./lib/hide";
import { hideIfLeft } from "./lib/hideOnBlur";
import { overlayInFront } from "./lib/commands";
import {
  rememberView,
  resolveViewRequest,
  stageIsConsumed,
  stageSnippet,
  useOpenView,
  type FluxBranch,
  type FluxView,
} from "./lib/openView";
import { NotifyProvider, NotifyStrip } from "./lib/notify";
import { CLIPBOARD_PREFIX } from "./lib/customCommands";
import {
  useIsShowing,
  useRecheckVisibility,
  useRefresh,
  useVisibility,
} from "./lib/RefreshProvider";
import { useConfig } from "./lib/useConfig";
import useShotSweep from "./lib/useShotSweep";

/**
 * Esc and losing focus dismiss the overlay. Clicking the dimmed background is
 * handled separately in `App`: the overlay covers the whole screen, so a click
 * on "the desktop" lands on the transparent webview and never blurs the window
 * — only Alt-Tab and friends get here.
 *
 * ponytail: hide-on-blur, make configurable if it annoys.
 *
 * Hide-on-blur is skipped in dev because opening devtools blurs the window, so
 * with it on the overlay would vanish the moment you tried to inspect it.
 *
 * Esc is not always a dismissal. Settings is a view swap inside this same
 * window, so from there Esc means "back to the overlay" — hiding outright would
 * make the way out of Settings also the way out of Flux, and there would be no
 * way to see the overlay reflect a setting you just changed. Anything with a
 * stronger claim on the key — the hotkey capture while armed, ConfirmDialog, a
 * text field with something in it — takes it in the capture phase, so it never
 * reaches this bubble-phase listener at all.
 */
/** Rust's request to hide the overlay; the name matches `DISMISS_EVENT` in `lib.rs`. */
const DISMISS_EVENT = "flux:dismiss";

function useDismiss(onEscape: () => void) {
  const escape = useRef(onEscape);
  escape.current = onEscape;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") escape.current();
    };
    window.addEventListener("keydown", onKeyDown);

    let unlisten: (() => void) | undefined;
    let live = true;
    if (!import.meta.env.DEV) {
      getCurrentWindow()
        .onFocusChanged(({ payload: focused }) => {
          if (!focused) void hideIfLeft(overlayInFront, hide);
        })
        .then((fn) => {
          if (live) unlisten = fn;
          else fn();
        })
        .catch((e) => console.error("flux: blur listener failed", e));
    }

    // Alt+F4 arrives as a close request, which Rust refuses and turns into
    // this (see `lib.rs`): the window is hidden, never closed.
    let undismiss: (() => void) | undefined;
    listen(DISMISS_EVENT, () => hide())
      .then((fn) => {
        if (live) undismiss = fn;
        else fn();
      })
      .catch((e) => console.error("flux: dismiss listener failed", e));

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      live = false;
      unlisten?.();
      undismiss?.();
    };
  }, []);
}

/**
 * A save that did not land, reported without taking the window away.
 *
 * `useConfig` uses one `error` for both directions, but the two are not the
 * same event: a failed *load* means there is no config to draw anything from,
 * while a failed *save* leaves a perfectly good config on screen with one
 * rejected change rolled back. Answering the second with the full-screen card
 * below would throw away the user's work — a disk-full at the end of
 * onboarding would eat the whole wizard — so it gets a strip instead.
 *
 * Dismissible because the failure is already reflected in the UI (the change
 * reverted), so once it has been read it is only in the way.
 *
 * Positioning lives on the `Alerts` stack below rather than here, so this and
 * the action-failure strip from `notify` sit one under the other instead of on
 * top of each other when both have something to say.
 */
function SaveError({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  return (
    <div
      data-flux-surface=""
      data-lpart="notice"
      data-kind="failure"
      role="alert"
      // The failure notice (DESIGN.md › Notices): ember wash, ember edge, the
      // warning triangle, and a plain sentence.
      className="flux-notice-failure pointer-events-auto flex items-start gap-3 px-4 py-2"
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        fill="none"
        stroke="var(--warning)"
        strokeWidth="1.5"
        className="mt-0.5 h-4 w-4 shrink-0"
      >
        <path d="M12 3 21 19H3z" />
        <path d="M12 10v4M12 17v.5" />
      </svg>
      <p className="min-w-0 flex-1 text-xs text-[var(--text-primary)]">
        <span className="font-semibold">That change was not saved. </span>
        {message}
      </p>
      <button
        type="button"
        aria-label="Dismiss the save error"
        onClick={onDismiss}
        className="flux-btn shrink-0 rounded-md px-2 py-0.5 text-xs text-[var(--danger-text)] transition hover:bg-white/10 hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
      >
        Dismiss
      </button>
    </div>
  );
}

/**
 * Everything the app says out loud, in one column at the top of the overlay.
 *
 * Both members are `role="alert"` strips that mean "this failed and Flux is
 * staying put so you can see it", and they are independent — a disk-full save
 * and a refused power action can land in the same showing — so they stack
 * rather than compete for `top-0`.
 */
function Alerts({ children }: { children: ReactNode }) {
  return (
    <div className="pointer-events-none absolute inset-x-0 top-0 z-40 flex flex-col">
      {children}
    </div>
  );
}

function ConfigError({ message }: { message: string }) {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <Card title="Config unavailable" className="w-[520px]">
        <p className="text-sm text-[var(--text-secondary)]">
          Flux could not read its settings file, so it is not starting with
          defaults — that would overwrite whatever is on disk.
        </p>
        <pre className="mt-3 overflow-x-auto rounded-lg border border-white/10 bg-black/40 p-3 text-xs text-[var(--text-secondary)]">
          {message}
        </pre>
        <p className="mt-3 text-xs text-[var(--text-tertiary)]">
          Close whatever has the file open, then press Esc and reopen Flux.
        </p>
      </Card>
    </div>
  );
}

/**
 * The element carrying the showing's entrance, split out so it can read the
 * vocabulary through the hook.
 *
 * `App` renders the provider, so a `useMotion()` call in `App` itself would
 * read the default vocabulary above it rather than the user's preset — the
 * shell would keep animating on `subtle` whatever was chosen. A child sees the
 * provider it is rendered inside.
 *
 * Each showing runs Motion's `animate()` on the shell and on every
 * `[data-flux-beat]` section inside it, delayed by its beat. `animate()` puts
 * opacity and transform on the compositor, so the entrance keeps moving while
 * the showing's renders land; the variant cascade this replaced ran on the main
 * thread and stalled with them (see `EntranceSpec`). A section mounted after
 * the showing began simply appears — it was never mid-entrance.
 *
 * `shown` false drops the shell to opacity 0 at once. The webview keeps
 * drawing while its window is hidden (measured), so that blank is the frame
 * the window shows when it next comes up, rather than the last showing's
 * overlay flashing before the entrance starts.
 */
function Entrance({ showKey, shown, children }: { showKey: string; shown: boolean; children: ReactNode }) {
  // Read through a ref, so the entrance plays on a showing and nothing else:
  // the vocabulary is rebuilt when the OS reduced-motion setting flips, and as
  // a dependency that replayed the whole entrance under a user mid-task.
  const { entrance: current } = useMotion();
  const spec = useRef(current);
  spec.current = current;
  const shell = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const root = shell.current;
    const entrance = spec.current;
    // Never while hidden: a branch settling at startup would otherwise play
    // the entrance unseen and leave the first showing to open on a drawn
    // overlay.
    if (!root || !shown) return;
    if (!entrance.shell) {
      // A section can carry an earlier entrance's inline state — parked on
      // its first keyframe, or stopped mid-fade by a hide — and the instant
      // preset animates nothing that would overwrite it; left alone, it
      // stayed invisible.
      root.style.opacity = "1";
      for (const el of root.querySelectorAll<HTMLElement>("[data-flux-beat]")) {
        el.style.removeProperty("opacity");
        el.style.removeProperty("transform");
      }
      return;
    }
    const running = [animate(root, entrance.shell.keyframes, entrance.shell.transition)];
    const section = entrance.section;
    if (section) {
      for (const el of root.querySelectorAll<HTMLElement>("[data-flux-beat]")) {
        const delay = Number(el.dataset.fluxBeat) * entrance.stagger;
        // Parked on the first keyframe before the animation is created. A
        // native animation does not hold its first keyframe through its delay,
        // so a later beat — the right column, the rail, the footer — showed at
        // full opacity until its turn came, then blinked out and faded in.
        for (const [prop, frames] of Object.entries(section.keyframes)) {
          el.style.setProperty(prop, String(frames[0]));
        }
        const { opacity, ...rest } = section.transition as Transition & { opacity?: Transition };
        running.push(animate(el, section.keyframes, { ...rest, delay, opacity: { ...opacity, delay } }));
      }
    }
    return () => running.forEach((a) => a.stop());
  }, [showKey, shown]);

  useLayoutEffect(() => {
    if (!shown && shell.current) shell.current.style.opacity = "0";
  }, [shown]);

  return (
    <div ref={shell} className="relative h-full">
      {children}
    </div>
  );
}

function App() {
  const { config, error, update } = useConfig();
  const [view, setViewState] = useState<FluxView>("overlay");

  /**
   * PA-49: every in-app navigation tells Rust where the user is.
   *
   * The only way `view` is written, deliberately — Rust's record of the current
   * view exists so a webview crash comes back to the page that was open, and a
   * setter that could be called directly would be a navigation Rust never
   * heard about and a recovery onto the wrong page.
   */
  const setView = useCallback((next: FluxView) => {
    setViewState(next);
    rememberView(next);
  }, []);
  const refreshKey = useRefresh();
  const isShowing = useIsShowing();
  const recheckVisibility = useRecheckVisibility();

  // Which branch to draw is decided from a snapshot taken when the window is
  // shown, not from `config.onboarded` live. "Re-run onboarding" lives inside
  // Settings, and reading the flag live would swap Settings out for the
  // onboarding view under the pointer that just clicked the button — a view
  // with no way back, so the only way out would be editing the config by hand.
  // Latching means the flip takes effect the next time Flux is opened, which is
  // what the button says it does. `null` means "not decided yet": nothing is
  // drawn rather than one frame of the wrong branch.
  const [onboarded, setOnboarded] = useState<boolean | null>(null);
  const latest = useRef(config);
  latest.current = config;

  // The message the user has already read and closed. Cleared whenever the
  // config goes healthy again, so a later failure with the same text — the same
  // disk still full — is reported rather than swallowed as "already dismissed".
  const [dismissed, setDismissed] = useState<string | null>(null);
  useEffect(() => {
    if (!error) setDismissed(null);
  }, [error]);

  /**
   * The content's entrance, replayed on every showing.
   *
   * Rust shows the window itself instantly, so what animates is what is inside
   * it: a fade up from 0.98. Animation controls rather than an `AnimatePresence`
   * keyed on `useVisibility()`, because unmounting on hide would mean rebuilding
   * the whole overlay — app index, recent files, stats — from nothing on every
   * Ctrl+Space, which is the opposite of feeling instant. It would also render
   * nothing at all in a plain `npm run dev` browser, where there is no window to
   * report itself visible.
   *
   * A *layout* effect, so the reset to `hidden` lands in the commit the showing
   * caused rather than a painted frame after it. That is also what settles the
   * reopen flash: `view` goes back to "overlay" from a passive effect, one
   * commit after the window is already up, so the frame that used to show the
   * previous Settings pane is now a frame the content is still transparent for.
   *
   * Replayed on a branch change as well as on a showing, and that is not a
   * flourish — it is what keeps the overlay from coming back empty. The panels
   * that carry the entrance are variant children of this element, and a child
   * that mounts *after* its parent has already started `show` takes the
   * parent's `initial` and never hears the cue: it sits at zero opacity for
   * good. Reopening from Settings did exactly that, because the reset to the
   * overlay lands a commit after the showing, so every overlay section was
   * mounting into an animation that had already been given its orders. The
   * restart re-issues them. The visible side effect is that swapping views
   * within a showing fades too, which reads as the same thing arriving.
   */
  const branch: FluxBranch =
    !config || onboarded === null ? "loading" : onboarded ? view : "onboarding";
  // The entrance replays on a showing and on a branch change (see `Entrance`);
  // the key is both.
  const entranceKey = `${refreshKey}:${branch}`;
  const visible = useVisibility();

  // What is actually drawn, for the view request handler below — which needs the
  // branch and not `view`, because during onboarding and the first-load blank
  // the two disagree and only the branch is on screen.
  //
  // Written from an effect rather than during render: React 19 disallows
  // render-phase ref writes, and post-commit is the semantics wanted here
  // anyway. "What is currently drawn" is only true once it has been drawn.
  const branchRef = useRef(branch);
  useEffect(() => {
    branchRef.current = branch;
  }, [branch]);

  // While Flux idles in the tray, keep photographing the desktop so minimized
  // windows always have a last picture to show.
  useShotSweep();

  const openSettings = useCallback(() => setView("settings"), [setView]);
  const back = useCallback(() => setView("overlay"), [setView]);

  // The one place the latch is deliberately re-taken mid-showing. Onboarding
  // calls this after its setup is on disk: the flag it just wrote would
  // otherwise stay latched until the next Ctrl+Space, leaving the user looking
  // at a finished wizard. Re-snapshotting hands straight over to the overlay,
  // which is safe here and not in Settings because setup has actually ended —
  // there is no view being pulled out from under a pointer.
  //
  // The view is reset alongside it as a second latch. `resolveViewRequest`
  // already refuses to stage a view while the wizard is up, so this should be
  // redundant; it costs one call to guarantee that finishing setup hands over to
  // the launcher and not to whatever the view state happens to hold.
  const finishOnboarding = useCallback(() => {
    setOnboarded(true);
    setView("overlay");
    // A run that just finished has seen every new step, so the upgrade sheet
    // would be a summary of what the user was reading a second ago.
    markWhatsNewSeen();
  }, []);

  /**
   * OB-11: whether the upgrade sheet is still owed.
   *
   * Latched once, the moment the config first arrives, rather than read live —
   * `shouldShowWhatsNew` reads `localStorage`, and marking it seen has to make
   * the sheet go away on the same commit rather than on the next config change.
   */
  const [whatsNew, setWhatsNew] = useState(false);
  const whatsNewChecked = useRef(false);
  /**
   * OB-11's "Set these up": the two new onboarding steps as a standalone flow.
   *
   * A third branch rather than `setView("settings")`, which is what it used to
   * do and what the requirement explicitly does not say. Settings is a page of
   * controls; OB-7 requires the clipboard question be asked once, plainly, on
   * its own screen with two equally-weighted buttons, and sending an upgrader
   * to a switch on a settings page is not that question.
   */
  const [catchUp, setCatchUp] = useState(false);

  /**
   * ST-17's "Re-run onboarding" row.
   *
   * Writes `onboarded: false` and returns to the overlay. It does *not* flip
   * the branch here: `onboarded` is latched at show time precisely so that this
   * button cannot swap the view out from under the pointer that pressed it, and
   * the row's own copy says setup opens next time Flux does.
   */
  const rerunOnboarding = useCallback(() => {
    void update({ onboarded: false }).then((saved) => {
      if (saved) setView("overlay");
    });
  }, [update, setView]);
  useEffect(() => {
    if (whatsNewChecked.current || !config) return;
    whatsNewChecked.current = true;
    setWhatsNew(shouldShowWhatsNew(config));
  }, [config]);

  // Esc puts Flux away everywhere except Settings, which is genuinely a sub-view
  // of the launcher — reached from inside it, and with a "Back" of its own — so
  // there Esc means "back to the overlay" instead.
  useDismiss(view === "settings" ? back : hide);

  // What the next showing should draw. Rust emits the requested view *before* it
  // shows the window, so this is already set by the time the visibility bump
  // below arrives; it falls back to the launcher so a showing Rust never named
  // still lands where Ctrl+Space has always landed.
  const pendingView = useRef<FluxView>("overlay");

  useOpenView((requested, stage) => {
    // `isShowing()` rather than the `visible` state: a request can arrive in the
    // gap between a dismissal and the re-render that reports it, and acting on a
    // render-old answer would hide a window already on its way down, eating the
    // keypress. The decision itself is `resolveViewRequest`, which is tested.
    const action = resolveViewRequest(requested, branchRef.current, isShowing());
    // SN-10 step 2, and only for an action that actually leads to a showing.
    // `hide` and `ignore` consume nothing, so a stage written on one of those
    // would wait in the module cell and surface at the next unrelated
    // Ctrl+Space as a question nobody just asked.
    if (stage?.snippet && stageIsConsumed(action)) stageSnippet(stage.snippet);
    switch (action.kind) {
      case "pending":
        // Only stored when there is a showing coming to consume it. Writing it
        // unconditionally would leave the ref pointing at a view no showing
        // asked for, waiting to surface at the next one.
        pendingView.current = action.view;
        // Both of these branches mean "this press changed nothing visible", and
        // that is also exactly what a lost `flux:visibility` looks like: the app
        // believes it is hidden, Rust sees a visible window and will not show
        // it, and the hotkey has no way out. Asking the window directly heals
        // the divergence on the next press — and when there is no divergence it
        // is a single cheap call that resolves to what is already true.
        recheckVisibility();
        break;
      case "switch":
        setView(action.view);
        break;
      case "hide":
        hide();
        break;
      case "ignore":
        recheckVisibility();
        break;
    }
  });

  // Showing the overlay is a fresh invocation, not a resumed session: reopening
  // on whatever view was up when it was dismissed surprises people who expect
  // Ctrl+Space to land on the launcher. `refreshKey` is the show signal.
  useEffect(() => {
    setView(pendingView.current);
    pendingView.current = "overlay";
    setOnboarded(latest.current?.onboarded ?? null);
  }, [refreshKey]);

  // First load: the config arrives after mount, so the show above had nothing
  // to snapshot. Take the first value it carries and then leave it alone —
  // later writes are latched until the next show.
  useEffect(() => {
    setOnboarded((prev) => (prev === null && config ? config.onboarded : prev));
  }, [config]);

  /**
   * Click-away. Unlike hide-on-blur this stays on in dev — it only fires on a
   * click the user aimed at the dim, which is never how you reach devtools.
   * Every panel marks itself `data-flux-surface`, so anything not inside one
   * is background.
   */
  const onBackgroundMouseDown = useCallback((e: MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("[data-flux-surface]")) return;
    hide();
  }, []);

  // Accent and surface live on <html> so the token cascade reaches every view,
  // including the error card rendered when there is no config at all. Resolved
  // here rather than written raw, so a hand-edited nonsense value — or an old
  // config still saying "orange" — still paints.
  // "Launcher matches widget theme": the widget theme's tokens resolve on
  // <html> and launcher-themes.css reads the launcher's own from them. Noir keeps its
  // whole component layer; every other theme sits on the neutral `solid`
  // treatment, whose tokens the bridge then overrides.
  const followsWidgets = !!config?.launcher_follows_widgets;
  const themeFile = useUserTheme(config?.widget_theme, followsWidgets);
  const themeStatus = useThemeStatus();
  const paint = themePaint(config?.widget_theme, themeFile, config?.high_contrast, themeStatus);
  // Only while the launcher wears the theme: otherwise its jank is not the theme's,
  // and the widget windows watch their own.
  useThemeWatchdog(paint, visible && followsWidgets);
  // Once per theme apply or reload, and only once the launcher wears it: a check
  // while it does not would mark the theme checked with its rules never applied.
  // A theme that hides the search field is turned off.
  const checkedTheme = useRef<string | null>(null);
  useEffect(() => {
    if (!visible || !followsWidgets || paint.css === null || !paint.user?.id) return;
    const id = paint.user.id;
    const hash = themeHash(paint.css);
    const key = `${id}:${hash}`;
    if (checkedTheme.current === key) return;
    checkedTheme.current = key;
    let live = true;
    let checked = false;
    void settled().then(() => {
      if (!live) return;
      const input = document.querySelector<HTMLElement>('[data-region="search"] input[role="combobox"]');
      // No search field on screen (Settings is showing): not checked yet, so the
      // next view that has one runs it.
      if (!input) {
        if (checkedTheme.current === key) checkedTheme.current = null;
        return;
      }
      checked = true;
      if (!searchUsable(input)) {
        void disableTheme({ id, hash, reason: "search-hidden" })
          .then(() => setSafeMode(true))
          .catch(() => {});
      }
    });
    return () => {
      live = false;
      if (!checked && checkedTheme.current === key) checkedTheme.current = null;
    };
  }, [visible, view, followsWidgets, paint.css, paint.user?.id]);
  // Picking another theme forgets the one turned off, so it gets a fresh check
  // if it is picked again.
  const pickedTheme = config?.widget_theme;
  const lastPick = useRef(pickedTheme);
  const hasDisabled = themeStatus.disabled !== null;
  useEffect(() => {
    const previous = lastPick.current;
    if (previous === pickedTheme) return;
    lastPick.current = pickedTheme;
    if (previous !== undefined && hasDisabled) void clearDisabledTheme().catch(() => {});
  }, [pickedTheme, hasDisabled]);
  // Safe mode lasts until the launcher is next put away.
  const wasVisible = useRef(visible);
  const inSafeMode = themeStatus.safe_mode;
  useEffect(() => {
    if (wasVisible.current && !visible && inSafeMode) void setSafeMode(false).catch(() => {});
    wasVisible.current = visible;
  }, [visible, inSafeMode]);
  const widgetBase = paint.base;
  // Noir and Liquid have their own launcher materials.
  const launcherSurface = followsWidgets
    ? widgetBase === "noir" || widgetBase === "liquid"
      ? widgetBase
      : "solid"
    : resolveSurface(config?.surface);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.accent = resolveAccent(config?.accent);
    root.dataset.surface = launcherSurface;
    // Under the built-in Noir the launcher already is the Noir surface, which
    // the Noir widget theme was drawn from; bridging it again would only swap
    // Geist Mono for the widgets' Tektur readouts in the paths and tags. A
    // theme *file* built on Noir is different: its own token block targets
    // `[data-widget-theme]` and has to reach the launcher through the bridge.
    if (followsWidgets && (widgetBase !== "noir" || paint.user !== null)) {
      root.dataset.launcherTheme = "widgets";
      root.dataset.widgetTheme = widgetBase;
    } else {
      delete root.dataset.launcherTheme;
      delete root.dataset.widgetTheme;
    }
    // ST-14 / AX-6. Only `always` writes an attribute: `auto` is the
    // stylesheet's `@media (forced-colors: active)` doing the work, which needs
    // nothing from here and cannot lag a change by a frame.
    applyHighContrast(root, config?.high_contrast);
  }, [config?.accent, launcherSurface, config?.high_contrast, followsWidgets, widgetBase, paint.user]);

  // Dim strength is the user's overlay opacity; until the config loads, the
  // stylesheet default holds. Resolved rather than read raw, because ST-13's
  // per-surface floor is a read-side clamp: the stored value is left alone and
  // what gets painted is the one that clears AA on that treatment.
  useEffect(() => {
    if (config?.opacity === undefined) return;
    const dim = resolveOpacity(config.opacity, launcherSurface === "liquid" ? launcherSurface : config.surface);
    document.documentElement.style.setProperty("--dim", String(dim));
  }, [config?.opacity, config?.surface, launcherSurface]);

  // The motion preset, for the CSS-only ambient animations: `instant` stills them.
  useEffect(() => {
    document.documentElement.dataset.motion = config?.motion ?? "subtle";
  }, [config?.motion]);

  // Whether the overlay is up. A hidden overlay pauses every CSS animation it
  // holds (theme.css), so its loops never run behind the desktop all day.
  useEffect(() => {
    document.documentElement.dataset.fluxShown = String(visible);
  }, [visible]);

  return (
    // An absent or unknown preset falls back to `subtle` inside the provider,
    // which is exactly the behaviour before presets existed.
    <MotionProvider name={config?.motion ?? "subtle"}>
      {/* Above every view, so any of them can report a failed action, and inside
          MotionProvider so the strip animates on the user's preset. */}
      <NotifyProvider>
        <div className="relative h-full" onMouseDown={onBackgroundMouseDown}>
          {launcherSurface === "liquid" && config?.high_contrast !== "always" && <LiquidBackdrop shown={visible} />}
          <div
            data-flux-dim=""
            data-lpart="dim"
            className="pointer-events-none absolute inset-0"
            style={{ backgroundColor: "rgb(var(--dim-rgb) / var(--dim))" }}
          />
          <NoirBackdrop />
          <ThemeBackdrop />
          {/* A theme file's token block targets `[data-widget-theme]`, which
              <html> carries while the launcher follows the widgets; its card
              rules match nothing here. A refused file, or high contrast
              "always", injects nothing. */}
          {followsWidgets && paint.css !== null && <style>{paint.css}</style>}
          <Entrance showKey={entranceKey} shown={visible}>
            {!config ? (
              // No config at all: either still loading, or a load that failed
              // and must not be papered over with defaults.
              error ? (
                <ConfigError message={error} />
              ) : null
            ) : onboarded === null ? null : (
              <>
                <Alerts>
                  {error !== null && error !== dismissed && (
                    <SaveError message={error} onDismiss={() => setDismissed(error)} />
                  )}
                  <NotifyStrip />
                </Alerts>
                {!onboarded ? (
                  <Onboarding config={config} onUpdate={update} onFinished={finishOnboarding} />
                ) : whatsNew ? (
                  // OB-11. In front of the overlay rather than beside it,
                  // because it is a one-screen sheet an upgraded install sees
                  // exactly once and then never again — and behind the
                  // `onboarded` branch, so a fresh install never meets it.
                  <WhatsNew
                    config={config}
                    onSetUp={() => {
                      markWhatsNewSeen();
                      setWhatsNew(false);
                      setCatchUp(true);
                    }}
                    onDismiss={() => {
                      markWhatsNewSeen();
                      setWhatsNew(false);
                    }}
                  />
                ) : catchUp ? (
                  // The same wizard, running only OB-1's two new steps. It
                  // writes `onboarded: true` again on the way out, which it
                  // already was, and hands over to the overlay.
                  <Onboarding
                    config={config}
                    onUpdate={update}
                    onFinished={() => setCatchUp(false)}
                    steps={WHATS_NEW_STEPS}
                  />
                ) : view === "settings" ? (
                  <Settings
                    config={config}
                    onUpdate={update}
                    onBack={back}
                    onRerunOnboarding={rerunOnboarding}
                  />
                ) : (
                  // CL-15: `Ctrl+Alt+V` is the launcher, opened straight into
                  // clipboard mode. It is a view of its own only so that a
                  // second press toggles the overlay away rather than
                  // re-opening it (see `openView.ts`); what it draws is the
                  // launcher with its query seeded, because the whole point of
                  // the mode is that it is "the same field, the same list, the
                  // same keys" (05's wireframe (f)).
                  <Overlay
                    config={config}
                    onUpdate={update}
                    onOpenSettings={openSettings}
                    initialQuery={view === "clipboard" ? CLIPBOARD_PREFIX : ""}
                    themeCss={followsWidgets ? (paint.css ?? undefined) : undefined}
                  />
                )}
              </>
            )}
          </Entrance>
        </div>
      </NotifyProvider>
    </MotionProvider>
  );
}

export default App;
