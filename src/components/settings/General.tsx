import { useCallback, useEffect, useRef, useState } from "react";
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";

import Card from "../Card";
import HotkeyCapture from "../HotkeyCapture";
import { useNotify } from "../../lib/notify";
import {
  getHotkeyStatus,
  setWidgets,
  syncWidgets,
  type FluxConfig,
  type HotkeyStatus,
} from "../../lib/commands";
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

      <Card title="Desktop">
        <DesktopWidgets config={config} update={update} />
      </Card>
    </div>
  );
}

/** Every card the widget panel can draw, with the words Settings uses for it.
 *  The panel owns the order on screen; this is only the menu. */
const WIDGET_CARDS: Array<{ id: string; label: string; hint: string }> = [
  { id: "clock", label: "Clock", hint: "Time and the date." },
  { id: "weather", label: "Weather", hint: "Now, and today's high and low." },
  { id: "system", label: "System monitor", hint: "CPU, memory, disk and Wi-Fi." },
  { id: "launch", label: "Launch strip", hint: "Your pinned apps, one click away." },
  { id: "recent", label: "Recent files", hint: "The last four things you opened." },
  { id: "audio", label: "Sound", hint: "What is playing, and how loud." },
  { id: "tasks", label: "To-do", hint: "Reminders, to-dos and a note." },
  { id: "workspace", label: "Workspaces", hint: "Your app groups, one press each." },
  { id: "tools", label: "Tools", hint: "Lock, clipboard, snip and the terminal." },
];

/** The switch itself, which three different rows in this file now draw. */
function Switch({
  checked,
  label,
  disabled = false,
  onToggle,
}: {
  checked: boolean;
  label: string;
  disabled?: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={onToggle}
      className={`relative h-6 w-11 shrink-0 rounded-full border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
        checked ? "border-[var(--accent)] bg-[var(--accent-soft)]" : "border-white/15 bg-white/5"
      } ${disabled ? "opacity-50" : ""}`}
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
  );
}

/**
 * The desktop widget layer: whether it is up, and what is on it.
 *
 * Unlike autostart, Flux owns this outright — the config is the truth and the
 * window follows it — so the order is: move the window, and write the config
 * only if the window agreed. A setting that saved while the panel refused to
 * open would tell the user it was on and show them nothing.
 *
 * The card list and the location write straight through: the panel is watching
 * the same config and redraws itself, so there is nothing to keep in step here.
 */
function DesktopWidgets({ config, update }: SectionProps) {
  const notify = useNotify();
  const [busy, setBusy] = useState(false);

  const toggleLayer = async () => {
    if (busy) return;
    setBusy(true);
    const next = !config.widgets;
    try {
      await setWidgets(next);
      // `update` reports a failed save by resolving `false` rather than by
      // throwing, so the result has to be read: without this the windows moved,
      // the config write failed, and the switch sat there looking settled while
      // the next launch was going to disagree with it.
      if (!(await update({ widgets: next }))) {
        notify("The desktop widgets moved, but the setting could not be saved.");
      }
    } catch (e) {
      console.error("flux: widget toggle failed", e);
      notify(next ? "The desktop widgets could not open." : "The desktop widgets could not close.");
    } finally {
      setBusy(false);
    }
  };

  const toggleCard = async (id: string) => {
    const on = config.widget_cards.includes(id);
    await update({
      widget_cards: on
        ? config.widget_cards.filter((card) => card !== id)
        : [...config.widget_cards, id],
    });
    // The config is the truth and the windows follow it, so the write comes
    // first and this puts the desktop in step with it — without it a card
    // switched on would not appear until the next launch.
    if (config.widgets) {
      syncWidgets().catch((e) => console.error("flux: widget sync failed", e));
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-sm text-[var(--text-primary)]">Desktop widgets</p>
          <p className="text-xs text-[var(--text-secondary)]">
            A panel parked on the desktop, under your windows. Drag it by the bar at its top; it
            stays where you leave it.
          </p>
        </div>
        <Switch
          checked={config.widgets}
          label="Desktop widgets"
          disabled={busy}
          onToggle={() => void toggleLayer()}
        />
      </div>

      {/* The card list stays visible while the layer is off — picking what you
          want before you switch it on is the natural order, and a list that
          appears only after the switch hides the reason to use the switch. */}
      <div className="flex flex-col gap-3 border-t border-white/10 pt-4">
        {WIDGET_CARDS.map((card) => (
          <div key={card.id} className="flex items-center justify-between gap-4">
            <div>
              <p className="text-sm text-[var(--text-primary)]">{card.label}</p>
              <p className="text-xs text-[var(--text-secondary)]">{card.hint}</p>
            </div>
            <Switch
              checked={config.widget_cards.includes(card.id)}
              label={card.label}
              onToggle={() => void toggleCard(card.id)}
            />
          </div>
        ))}
      </div>

      {config.widget_cards.includes("weather") && (
        <label className="flex flex-col gap-1.5 border-t border-white/10 pt-4">
          <span className="text-sm text-[var(--text-primary)]">Weather location</span>
          {/* A place name rather than coordinates, and nothing is guessed from
              an IP address: a location lookup the user did not ask for is a
              network call about them rather than for them. */}
          <input
            type="text"
            value={config.weather_place}
            placeholder="Vancouver"
            onChange={(e) => void update({ weather_place: e.target.value })}
            className="h-10 rounded-lg border border-white/10 bg-black/25 px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus-visible:border-white/25 focus-visible:outline-none"
          />
          <span className="text-xs text-[var(--text-secondary)]">
            A town or city. Forecast from Open-Meteo, which needs no account.
          </span>
        </label>
      )}
    </div>
  );
}

export default General;
