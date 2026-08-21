import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
} from "react";
import { motion, useAnimationControls } from "framer-motion";
import { getCurrentWindow } from "@tauri-apps/api/window";

import Card from "./components/Card";
import { shell } from "./lib/motion";
import Onboarding from "./views/Onboarding";
import Overlay from "./views/Overlay";
import Settings from "./views/Settings";
import hide from "./lib/hide";
import { useOpenView, type FluxView } from "./lib/openView";
import { useRefresh, useVisibility } from "./lib/RefreshProvider";
import { useConfig } from "./lib/useConfig";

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
          if (!focused) hide();
        })
        .then((fn) => {
          if (live) unlisten = fn;
          else fn();
        })
        .catch((e) => console.error("flux: blur listener failed", e));
    }

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      live = false;
      unlisten?.();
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
 */
function SaveError({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  return (
    <div
      data-flux-surface=""
      role="alert"
      className="pointer-events-auto absolute inset-x-0 top-0 z-40 flex items-start gap-3 border-b border-red-400/30 bg-red-950/80 px-4 py-2 backdrop-blur-xl"
    >
      <p className="min-w-0 flex-1 text-xs text-red-200">
        <span className="font-semibold">That change was not saved. </span>
        {message}
      </p>
      <button
        type="button"
        aria-label="Dismiss the save error"
        onClick={onDismiss}
        className="shrink-0 rounded-md px-2 py-0.5 text-xs text-red-200/70 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
      >
        Dismiss
      </button>
    </div>
  );
}

function ConfigError({ message }: { message: string }) {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <Card title="Config unavailable" className="w-[520px]">
        <p className="text-sm text-white/70">
          Flux could not read its settings file, so it is not starting with
          defaults — that would overwrite whatever is on disk.
        </p>
        <pre className="mt-3 overflow-x-auto rounded-lg border border-white/10 bg-black/40 p-3 text-xs text-red-300">
          {message}
        </pre>
        <p className="mt-3 text-xs text-white/40">
          Close whatever has the file open, then press Esc and reopen Flux.
        </p>
      </Card>
    </div>
  );
}

function App() {
  const { config, error, update } = useConfig();
  const [view, setView] = useState<FluxView>("overlay");
  const refreshKey = useRefresh();
  const visible = useVisibility();

  // The view on screen right now, for the request handler below to compare
  // against. Read through a ref rather than closing over `view`: the handler is
  // a plain callback and the comparison has to be against what is drawn at the
  // moment the request arrives, not what was drawn when it was written.
  const viewRef = useRef(view);
  viewRef.current = view;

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
  const entrance = useAnimationControls();
  const branch = !config || onboarded === null ? "loading" : onboarded ? view : "onboarding";
  useLayoutEffect(() => {
    entrance.set("hidden");
    void entrance.start("show");
  }, [refreshKey, branch, entrance]);

  const openSettings = useCallback(() => setView("settings"), []);
  const back = useCallback(() => setView("overlay"), []);

  // The one place the latch is deliberately re-taken mid-showing. Onboarding
  // calls this after its setup is on disk: the flag it just wrote would
  // otherwise stay latched until the next Ctrl+Space, leaving the user looking
  // at a finished wizard. Re-snapshotting hands straight over to the overlay,
  // which is safe here and not in Settings because setup has actually ended —
  // there is no view being pulled out from under a pointer.
  const finishOnboarding = useCallback(() => setOnboarded(true), []);

  useDismiss(view === "settings" ? back : hide);

  // What the next showing should draw. Rust emits the requested view *before* it
  // shows the window, so this is already set by the time the visibility bump
  // below arrives; it falls back to the launcher so a showing Rust never named
  // still lands where Ctrl+Space has always landed.
  const pendingView = useRef<FluxView>("overlay");

  useOpenView((requested) => {
    pendingView.current = requested;
    if (!visible) return;
    // Already on screen, so this is not a showing — it is the other half of the
    // toggle. Asking for the view being drawn means "put it away"; asking for a
    // different one swaps without hiding. Rust cannot tell those apart, because
    // the current view lives here.
    if (requested === viewRef.current) hide();
    else setView(requested);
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

  // Accent lives on <html> so the token cascade reaches every view, including
  // the error card rendered when there is no config at all.
  useEffect(() => {
    document.documentElement.dataset.accent =
      config?.accent === "purple" ? "purple" : "orange";
  }, [config?.accent]);

  // Dim strength is the user's overlay opacity; until the config loads, the
  // stylesheet default holds.
  useEffect(() => {
    const opacity = config?.opacity;
    if (opacity === undefined) return;
    document.documentElement.style.setProperty("--dim", String(opacity));
  }, [config?.opacity]);

  return (
    <div className="relative h-full" onMouseDown={onBackgroundMouseDown}>
      <div
        className="pointer-events-none absolute inset-0"
        style={{ background: "rgb(var(--dim-rgb) / var(--dim))" }}
      />
      <motion.div
        className="relative h-full"
        variants={shell}
        initial="hidden"
        animate={entrance}
      >
        {!config ? (
          // No config at all: either still loading, or a load that failed and
          // must not be papered over with defaults.
          error ? (
            <ConfigError message={error} />
          ) : null
        ) : onboarded === null ? null : (
          <>
            {error !== null && error !== dismissed && (
              <SaveError message={error} onDismiss={() => setDismissed(error)} />
            )}
            {!onboarded ? (
              <Onboarding config={config} onUpdate={update} onFinished={finishOnboarding} />
            ) : view === "settings" ? (
              <Settings config={config} onUpdate={update} onBack={back} />
            ) : view === "mission" ? (
              // Placeholder, so the whole hotkey path is verifiable before the
              // grid exists. Replaced by the real view in Task 5.
              <div className="flex h-full items-center justify-center p-6">
                <Card title="Mission Control" className="w-[520px]">
                  <p className="text-sm text-white/50">Window grid — Task 5.</p>
                </Card>
              </div>
            ) : (
              <Overlay config={config} onUpdate={update} onOpenSettings={openSettings} />
            )}
          </>
        )}
      </motion.div>
    </div>
  );
}

export default App;
