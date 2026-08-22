import { useCallback, useEffect, useRef, useState } from "react";
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";

import Card from "../Card";
import HotkeyCapture from "../HotkeyCapture";
import { useNotify } from "../../lib/notify";
import { getHotkeyStatus, type FluxConfig, type HotkeyStatus } from "../../lib/commands";
import type { UseConfig } from "../../lib/useConfig";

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
  const notify = useNotify();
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
      // The strip rather than the line below, because these are two different
      // kinds of failure: the line reports the state of a setting Flux only
      // mirrors, while this is the answer to a switch the user just pressed —
      // and a switch that springs back with a sentence appearing under it is
      // easy to miss on the way back to the overlay.
      console.error("flux: autostart toggle failed", e);
      notify(
        on
          ? "Flux could not be removed from Windows startup."
          : "Flux could not be added to Windows startup.",
      );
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
        <p className="text-sm text-[var(--text-primary)]">Start Flux with Windows</p>
        {/* Secondary rather than the quietest tier: this line carries the error
            when the registry read fails, and a failure the user has to act on
            cannot be the faintest thing in the panel. */}
        <p className="text-xs text-[var(--text-secondary)]">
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
 * Always mounted, and never hidden while silent. The live region has to exist
 * before it has anything to say — a `role="status"` inserted together with its
 * text is the announcement screen readers are most likely to miss — and
 * `display: none` would undo that, because a hidden subtree is out of the
 * accessibility tree and re-appearing from there is the same absent-to-present
 * flip by another route. An empty paragraph draws no line box on its own, so
 * only the margin has to go.
 *
 * The text names its own shortcut. A live-region announcement arrives with none
 * of the page around it, both rows word this identically, and both can be
 * saying it at once.
 */
function RegistrationNote({
  label,
  registered,
}: {
  label: string;
  registered: boolean | undefined;
}) {
  return (
    <p role="status" className="mt-2 text-xs text-amber-200/75 empty:mt-0">
      {registered === false
        ? `The ${label} is not registered — Windows gave that combination to another app. Pick a different one.`
        : ""}
    </p>
  );
}

export function General({ config, update }: SectionProps) {
  // `null` until the first read answers — and after a failed one. A note only
  // appears on a definite false, so an unknown state never accuses a working
  // shortcut of being taken.
  const [status, setStatus] = useState<HotkeyStatus | null>(null);

  // Both rows share this one read, and nothing orders the answers: the read from
  // mount can land after a rebind's and reinstate what the rebind just changed.
  // Nothing polls, so that stale answer would then stand for the life of the
  // section. Each read claims a number and applies only while it is still the
  // newest; the cleanup claims one too, which is how an unmount discards a read
  // still in flight — the same job the `live` flag does for the autostart read
  // above, done by the counter already here.
  const reads = useRef(0);

  const refreshStatus = useCallback(() => {
    const seq = (reads.current += 1);
    getHotkeyStatus().then(
      (next) => {
        if (seq === reads.current) setStatus(next);
      },
      (e) => {
        console.error("flux: could not read which shortcuts are registered", e);
      },
    );
  }, []);

  useEffect(() => {
    refreshStatus();
    return () => {
      reads.current += 1;
    };
  }, [refreshStatus]);

  const commitLauncher = useCallback(
    (hotkey: string) => update({ hotkey }),
    [update],
  );

  const commitMission = useCallback(
    (hotkey: string) => update({ mission_hotkey: hotkey }),
    [update],
  );

  // Described in one place so the two cannot drift into reading like two
  // different controls. `label` is used mid-sentence — in the button's
  // accessible name, in the verdict, and in the note — so it carries a capital
  // only where the name itself does.
  const rows = [
    {
      slot: "launcher" as const,
      label: "launcher shortcut",
      hint: "Opens and closes the overlay",
      hotkey: config.hotkey,
      commit: commitLauncher,
      registered: status?.launcher,
    },
    {
      slot: "mission" as const,
      label: "Mission Control shortcut",
      hint: "Opens the grid of open windows",
      hotkey: config.mission_hotkey,
      commit: commitMission,
      registered: status?.mission,
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      <Card title="Shortcuts">
        <div className="flex flex-col gap-4">
          {rows.map(({ slot, label, hint, hotkey, commit, registered }) => (
            <div key={slot}>
              <HotkeyCapture
                slot={slot}
                label={label}
                hint={hint}
                hotkey={hotkey}
                onCommit={commit}
                onSettled={refreshStatus}
              />
              <RegistrationNote label={label} registered={registered} />
            </div>
          ))}
        </div>
      </Card>

      <Card title="Startup">
        <Autostart config={config} update={update} />
      </Card>
    </div>
  );
}

export default General;
