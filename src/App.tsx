import { useCallback, useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

import Card from "./components/Card";
import Overlay from "./views/Overlay";
import { RefreshProvider } from "./lib/RefreshProvider";
import { useConfig } from "./lib/useConfig";

const hide = () => {
  getCurrentWindow()
    .hide()
    .catch((e) => console.error("flux: hide failed", e));
};

/**
 * Esc and click-away both dismiss the overlay.
 *
 * ponytail: hide-on-blur, make configurable if it annoys.
 *
 * Hide-on-blur is skipped in dev because opening devtools blurs the window, so
 * with it on the overlay would vanish the moment you tried to inspect it.
 */
function useDismiss() {
  useEffect(() => {
    // ponytail: Task 12's ConfirmDialog will need to swallow Esc before this
    // sees it (capture-phase listener or a "modal open" flag).
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") hide();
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

/** Placeholders owned by Tasks 13 and 14; inline so those tasks create the real files. */
function SettingsStub({ onBack }: { onBack: () => void }) {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <Card title="Settings" className="w-[420px] text-sm text-white/60">
        <p>Settings — Task 13.</p>
        <button
          type="button"
          onClick={onBack}
          className="mt-4 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-white/70 transition hover:bg-white/10"
        >
          Back
        </button>
      </Card>
    </div>
  );
}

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
  const { config, error } = useConfig();
  const [view, setView] = useState<"overlay" | "settings">("overlay");

  useDismiss();

  const openSettings = useCallback(() => setView("settings"), []);
  const back = useCallback(() => setView("overlay"), []);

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
    <RefreshProvider>
      <div className="relative h-full">
        <div
          className="pointer-events-none absolute inset-0"
          style={{ background: "rgb(6 6 8 / var(--dim))" }}
        />
        <div className="relative h-full">
          {error ? (
            <ConfigError message={error} />
          ) : !config ? null : !config.onboarded ? (
            <OnboardingStub />
          ) : view === "settings" ? (
            <SettingsStub onBack={back} />
          ) : (
            <Overlay onOpenSettings={openSettings} />
          )}
        </div>
      </div>
    </RefreshProvider>
  );
}

export default App;
