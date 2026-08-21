import { useCallback, useEffect, useState } from "react";
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";

import Card from "../Card";
import HotkeyCapture from "../HotkeyCapture";
import { getHotkeyStatus, type FluxConfig, type HotkeyStatus } from "../../lib/commands";
import type { UseConfig } from "../../lib/useConfig";

/** The two palettes `theme.css` defines, with a swatch each. */
const ACCENTS = [
  { id: "orange", label: "Orange", swatch: "#f59e0b" },
  { id: "purple", label: "Purple", swatch: "#8b5cf6" },
];

const OPACITY = { min: 0.5, max: 1, step: 0.05 };

interface SectionProps {
  config: FluxConfig;
  update: UseConfig["update"];
}

/**
 * Autostart is the one setting Flux does not own: the registry run key is the
 * truth, and `config.autostart` is a mirror of it that can go stale (the user
 * can clear the entry from Task Manager, or a reinstall can drop it). So the
 * switch shows what `isEnabled()` reports and the config is written to agree
 * with it, never the other way round.
 */
function Autostart({ config, update }: SectionProps) {
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reconcile = useCallback(
    (truth: boolean) => {
      setOn(truth);
      if (truth !== config.autostart) void update({ autostart: truth });
    },
    [config.autostart, update],
  );

  useEffect(() => {
    let live = true;
    isEnabled().then(
      (truth) => live && reconcile(truth),
      (e) => {
        if (!live) return;
        console.error("flux: could not read autostart state", e);
        setError("Could not read the startup setting.");
      },
    );
    return () => {
      live = false;
    };
    // Deliberately once, on mount. `reconcile` changes identity whenever the
    // config does — including because of the write it just made — so keeping it
    // in the deps would re-read the registry in a loop.

  }, []);

  const toggle = async () => {
    if (on === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      await (on ? disable() : enable());
    } catch (e) {
      console.error("flux: autostart toggle failed", e);
      setError(on ? "Could not turn startup off." : "Could not turn startup on.");
    }
    // Re-read rather than assume: the call can report success and still leave
    // the key untouched under a policy that blocks it.
    try {
      reconcile(await isEnabled());
    } catch (e) {
      console.error("flux: could not re-read autostart state", e);
    }
    setBusy(false);
  };

  const checked = on ?? false;

  return (
    <div className="flex items-center justify-between gap-4">
      <div>
        <p className="text-sm text-white/85">Start Flux with Windows</p>
        <p className="text-xs text-white/35">
          {on === null ? "Checking…" : error ?? "Runs in the tray, ready for the shortcut."}
        </p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label="Start Flux with Windows"
        disabled={on === null || busy}
        onClick={() => void toggle()}
        className={`relative h-6 w-11 shrink-0 rounded-full border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
          checked
            ? "border-[var(--accent)] bg-[var(--accent-soft)]"
            : "border-white/15 bg-white/5"
        } ${on === null || busy ? "opacity-50" : ""}`}
      >
        <span
          aria-hidden="true"
          className="absolute top-1/2 h-4 w-4 -translate-y-1/2 rounded-full transition-all"
          style={{
            left: checked ? "calc(100% - 1.25rem)" : "0.25rem",
            background: checked ? "var(--accent)" : "rgb(255 255 255 / 0.4)",
          }}
        />
      </button>
    </div>
  );
}

/**
 * Says so when a shortcut in the config owns no key.
 *
 * The element is always rendered so the live region exists before it has
 * something to say; a `role="status"` inserted at the same moment as its text is
 * the announcement screen readers are most likely to miss. `empty:hidden` keeps
 * the silent case from reserving a line.
 */
function RegistrationNote({ live }: { live: boolean | undefined }) {
  return (
    <p role="status" className="mt-2 text-xs text-amber-200/75 empty:hidden">
      {live === false
        ? "Windows gave this shortcut to another app. Pick a different one."
        : ""}
    </p>
  );
}

export function General({ config, update }: SectionProps) {
  // `null` until the first read answers — and after a failed one. The note only
  // appears on a definite false, so an unknown state never accuses a working
  // shortcut of being taken.
  const [live, setLive] = useState<HotkeyStatus | null>(null);

  const refreshLive = useCallback(() => {
    getHotkeyStatus().then(setLive, (e) => {
      console.error("flux: could not read which shortcuts are registered", e);
    });
  }, []);

  useEffect(refreshLive, [refreshLive]);

  const commitHotkey = useCallback(
    (hotkey: string) => update({ hotkey }),
    [update],
  );

  const commitMissionHotkey = useCallback(
    (hotkey: string) => update({ mission_hotkey: hotkey }),
    [update],
  );

  return (
    <div className="flex flex-col gap-4">
      <Card title="Shortcuts">
        <div className="flex flex-col gap-4">
          <div>
            <HotkeyCapture
              slot="launcher"
              label="launcher shortcut"
              hint="Opens and closes the overlay"
              hotkey={config.hotkey}
              onCommit={commitHotkey}
              onRegistered={refreshLive}
            />
            <RegistrationNote live={live?.launcher} />
          </div>

          <div>
            <HotkeyCapture
              slot="mission"
              label="Mission Control shortcut"
              hint="Opens the grid of open windows"
              hotkey={config.mission_hotkey}
              onCommit={commitMissionHotkey}
              onRegistered={refreshLive}
            />
            <RegistrationNote live={live?.mission} />
          </div>
        </div>
      </Card>

      <Card title="Startup">
        <Autostart config={config} update={update} />
      </Card>

      <Card title="Accent">
        <div className="flex items-center gap-3">
          {ACCENTS.map(({ id, label, swatch }) => {
            const active = config.accent === id;
            return (
              <button
                key={id}
                type="button"
                aria-label={`${label} accent`}
                aria-pressed={active}
                onClick={() => void update({ accent: id })}
                className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                  active
                    ? "border-[var(--accent)] bg-[var(--accent-soft)] text-white/85"
                    : "border-white/10 bg-white/5 text-white/50 hover:border-white/25 hover:text-white/75"
                }`}
              >
                <span
                  aria-hidden="true"
                  className="h-4 w-4 rounded-full"
                  style={{ background: swatch }}
                />
                {label}
              </button>
            );
          })}
        </div>
      </Card>

      <Card title="Background dim">
        <div className="flex items-center gap-4">
          <input
            type="range"
            aria-label="Background dim"
            min={OPACITY.min}
            max={OPACITY.max}
            step={OPACITY.step}
            value={config.opacity}
            // Every step writes. The write queue serialises them and the last
            // one wins, so a drag costs a handful of small saves and the dim
            // follows the thumb — which is the whole point of the control.
            onChange={(e) => void update({ opacity: Number(e.target.value) })}
            className="h-1.5 flex-1 cursor-pointer appearance-none rounded-full bg-white/10 accent-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          />
          <span className="w-10 shrink-0 text-right font-mono text-xs text-white/50">
            {Math.round(config.opacity * 100)}%
          </span>
        </div>
        <p className="mt-2 text-xs text-white/35">
          How much of the desktop the overlay hides behind it.
        </p>
      </Card>
    </div>
  );
}

export default General;
