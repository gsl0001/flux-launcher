import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

import Card from "./components/Card";
import Overlay from "./views/Overlay";
import Settings from "./views/Settings";
import hide from "./lib/hide";
import { useRefresh } from "./lib/RefreshProvider";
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

/** Placeholder owned by Task 14; inline so that task creates the real file. */
function OnboardingStub() {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <Card title="Welcome to Flux" className="w-[420px] text-sm text-white/60">
        <p>Onboarding — Task 14.</p>
      </Card>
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
  const [view, setView] = useState<"overlay" | "settings">("overlay");
  const refreshKey = useRefresh();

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

  const openSettings = useCallback(() => setView("settings"), []);
  const back = useCallback(() => setView("overlay"), []);

  useDismiss(view === "settings" ? back : hide);

  // Showing the overlay is a fresh invocation, not a resumed session: reopening
  // on whatever view was up when it was dismissed surprises people who expect
  // Ctrl+Space to land on the launcher. `refreshKey` is the show signal.
  useEffect(() => {
    setView("overlay");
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
      <div className="relative h-full">
        {error ? (
          <ConfigError message={error} />
        ) : !config || onboarded === null ? null : !onboarded ? (
          <OnboardingStub />
        ) : view === "settings" ? (
          <Settings config={config} onUpdate={update} onBack={back} />
        ) : (
          <Overlay config={config} onUpdate={update} onOpenSettings={openSettings} />
        )}
      </div>
    </div>
  );
}

export default App;
