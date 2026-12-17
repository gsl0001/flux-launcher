import { useCallback, useEffect, useRef, useState } from "react";
import { disable, enable, isEnabled } from "../../lib/autostart";

import Card from "../Card";
import HotkeyCapture from "../HotkeyCapture";
import Pins from "./Pins";
import Workspaces from "./Workspaces";
import { BUTTON_CLASS, EditableList, Row, Segmented, SwitchRow } from "./controls";
import { resolveLayout } from "../../lib/appearance";
import { formatHotkey } from "../../lib/hotkey";
import { useNotify } from "../../lib/notify";
import {
  getHotkeyStatus,
  isReservedChord,
  namedHotkeyStatus,
  setHotkey,
  setNamedHotkey,
  listAudioDevices,
  listToggles,
  setWidgets,
  syncWidgets,
  HOTKEY_REASON,
  HOTKEY_SLOT,
  type AppEntry,
  type AudioEndpoint,
  type FluxConfig,
  type HotkeySlot,
  type HotkeyStatus,
  type ToggleInfo,
} from "../../lib/commands";
import type { UseConfig } from "../../lib/useConfig";

interface SectionProps {
  config: FluxConfig;
  update: UseConfig["update"];
}

/** General additionally draws the pin and workspace editors (ST-1), which need
 *  the Start Menu index Settings already fetches. */
interface GeneralProps extends SectionProps {
  apps: AppEntry[];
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
        className={`relative h-6 w-11 shrink-0 rounded-full border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] ${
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
 * Says so when a shortcut in the config owns no key (ST-3).
 *
 * Three states, told apart: bound says nothing, a shortcut the user switched
 * off says it is off, and one Flux could not register carries PA-35's reason
 * for which of the three failures it was. Lumping the last two together would
 * report a deliberately cleared field as a shortcut somebody stole.
 *
 * Always mounted, and never hidden while silent. The live region has to exist
 * before it has anything to say — a `role="status"` inserted together with its
 * text is the announcement screen readers are most likely to miss — and
 * `display: none` would undo that, because a hidden subtree is out of the
 * accessibility tree and re-appearing from there is the same absent-to-present
 * flip by another route. An empty paragraph draws no line box on its own, so
 * only the margin has to go.
 *
 * The text names its own shortcut: a live-region announcement arrives with none
 * of the page around it.
 */
export function RegistrationNote({
  label,
  status,
}: {
  label: string;
  status: HotkeyStatus | undefined;
}) {
  return (
    <p role="status" className="mt-2 text-xs text-amber-200/75 empty:mt-0">
      {registrationNote(label, status)}
    </p>
  );
}

/** Refuses to compile against a state nobody wrote a sentence for. */
function assertNever(state: never): never {
  throw new Error(`unhandled registration state: ${String(state)}`);
}

/**
 * The sentence for one state, or the empty string where there is nothing to
 * say.
 *
 * A `switch` rather than nested conditionals so a sixth `HotkeyState` is a
 * type error here instead of a row silently described as unregistered. The
 * reason is appended only when there is one: a state that arrives without its
 * message used to end the sentence on a dash and nothing.
 */
function registrationNote(label: string, status: HotkeyStatus | undefined): string {
  if (status === undefined) return "";
  switch (status.state) {
    case "registered":
      return "";
    case "unbound":
      return `The ${label} is switched off — no keys open it.`;
    case "invalid":
    case "taken":
    case "reserved":
      return status.reason
        ? `The ${label} is not registered — ${status.reason}`
        : `The ${label} is not registered.`;
    default:
      return assertNever(status.state);
  }
}

/**
 * KB-1's registry, as the rows Settings draws.
 *
 * Exactly the shortcuts this build actually registers. KB-1's table also lists
 * Quick Look, selection actions, OCR and the placement chords; those are not
 * here because their registrations are not built yet, and KB-2's acceptance is
 * that a shortcut is never shown in a state it is not in. A row appears when
 * its registration does.
 */
export const SHORTCUT_ROWS = [
  {
    slot: undefined,
    field: "hotkey",
    /** Used mid-sentence — in the button's name, the verdict and the note — so
     *  it carries no capital. */
    label: "launcher shortcut",
    hint: "Opens and closes the overlay",
    /** KB-1's "Fallback offered" column, for KB-3's one-click alternative. */
    fallback: "Alt+Space",
  },
  {
    slot: HOTKEY_SLOT.clipboard,
    field: "clipboard_hotkey",
    label: "clipboard shortcut",
    hint: "Opens the clipboard history",
    fallback: "Ctrl+Shift+V",
  },
  {
    slot: HOTKEY_SLOT.audioCycle,
    field: "audio_cycle_hotkey",
    label: "audio-cycle shortcut",
    hint: "Moves sound to the next output device",
    fallback: "Ctrl+Shift+O",
  },
  {
    slot: HOTKEY_SLOT.safeMode,
    field: "safe_mode_hotkey",
    label: "safe-mode shortcut",
    hint: "Opens Flux with the theme turned off",
    fallback: "",
  },
] as const satisfies ReadonlyArray<{
  slot: HotkeySlot | undefined;
  field: keyof FluxConfig;
  label: string;
  hint: string;
  fallback: string;
}>;

/**
 * One shortcut row: the capture, its state, and KB-3's fallback offer.
 *
 * `registered` is `undefined` while the read is in flight and after one fails,
 * because a note only appears on a definite `false` — an unknown state must
 * never accuse a working shortcut of being taken.
 */
export function ShortcutRow({
  label,
  hint,
  hotkey,
  slot,
  fallback,
  status,
  onCommit,
  onSettled,
}: {
  label: string;
  hint: string;
  hotkey: string;
  slot?: HotkeySlot;
  fallback: string;
  status: HotkeyStatus | undefined;
  onCommit: (hotkey: string) => Promise<boolean>;
  onSettled: () => void;
}) {
  const [busy, setBusy] = useState(false);
  /** Why the fallback did not land, shown beside the button that offered it. */
  const [refusal, setRefusal] = useState<string | null>(null);
  /** Nothing to offer an alternative to while the row is bound, and nothing to
   *  repair on a row the user switched off themselves. */
  const failed =
    fallback !== "" &&
    status !== undefined &&
    status.state !== "registered" &&
    status.state !== "unbound";

  /**
   * KB-3's one-click alternative: rebinds live, with no restart.
   *
   * Through the same guard the capture field uses, and reporting the same way.
   * A fallback is a chord from a table rather than one the user pressed, but
   * PA-37 is about the registration and not about who chose it — and a button
   * that swallowed the refusal left the row saying the shortcut was lost while
   * the click that was meant to repair it did nothing anybody could see.
   */
  const useFallback = async () => {
    const reserved = reservedGuard(fallback);
    if (reserved) {
      setRefusal(`${formatHotkey(fallback)} — ${reserved}`);
      return;
    }
    setBusy(true);
    setRefusal(null);
    try {
      await (slot ? setNamedHotkey(slot, fallback) : setHotkey(fallback));
      await onCommit(fallback);
    } catch (e) {
      setRefusal(
        `${formatHotkey(fallback)} is not available — ${typeof e === "string" ? e : String(e)}`,
      );
    } finally {
      setBusy(false);
      onSettled();
    }
  };

  return (
    <div>
      <HotkeyCapture
        label={label}
        hint={hint}
        hotkey={hotkey}
        slot={slot}
        guard={reservedGuard}
        onCommit={onCommit}
        onSettled={onSettled}
      />
      <RegistrationNote label={label} status={status} />
      {failed && (
        <button type="button" disabled={busy} onClick={() => void useFallback()} className={BUTTON_CLASS}>
          Use {formatHotkey(fallback)} instead
        </button>
      )}
      {refusal && (
        // `alert` for the reason HotkeyCapture uses one: this is the only
        // report the click gets, and it has to interrupt.
        <p
          role="alert"
          className="mt-2 rounded-lg border border-red-400/30 bg-red-500/10 px-3 py-1.5 text-xs text-red-200"
        >
          {refusal}
        </p>
      )}
    </div>
  );
}

/**
 * PA-37: the field refuses a reserved combination before anything is committed.
 *
 * On the field rather than after the save, which is the requirement's own
 * emphasis — `Win+Space` looks healthy right up until Windows declines to hand
 * it over, and a warning that arrives after the previous shortcut has been
 * released is a warning about a fait accompli. Rust refuses it too
 * (`classify`); this is the half that happens in time to be useful.
 */
export function reservedGuard(chord: string): string | null {
  return isReservedChord(chord) ? HOTKEY_REASON.reserved : null;
}

/** Enough of an `IMMDevice` id to tell two of them apart, and no more. */
const shortId = (id: string) => (id.length > 14 ? `${id.slice(0, 14)}…` : id);

/**
 * AU-5's `audio_favourites`: which output devices the cycle shortcut steps
 * through, in the order it steps through them.
 *
 * The devices come from `list_audio_devices` and are chosen from a `select`
 * rather than typed, because a favourite is stored as an `IMMDevice` id: a
 * free-text field would let a user save a string that is not a device on this
 * machine, and the shortcut would then step over a favourite that can never
 * resolve. Output devices only — a microphone is not something sound moves to.
 *
 * An empty list is not an empty feature: AU-5 cycles every output device when
 * nothing is chosen, which is what the note says.
 *
 * The order is a setting, not the order they happened to be added in: AU-5
 * cycles them top to bottom, so each row carries Up and Down.
 */
function AudioFavourites({ config, update }: SectionProps) {
  const [endpoints, setEndpoints] = useState<AudioEndpoint[] | null>(null);

  useEffect(() => {
    let live = true;
    listAudioDevices().then(
      (devices) => {
        if (live) setEndpoints(devices.endpoints.filter((e) => e.direction === "render"));
      },
      (e) => {
        console.error("flux: could not read the audio devices", e);
        if (live) setEndpoints([]);
      },
    );
    return () => {
      live = false;
    };
  }, []);

  const chosen = config.audio_favourites;
  const name = (id: string) => endpoints?.find((e) => e.id === id)?.name ?? id;

  // A favourite is kept when its device is unplugged, so the read can come back
  // without it. There is no name to draw then, and the id is a GUID pair that
  // says nothing to the eye, so the row says what happened and keeps enough of
  // the id to tell two absent devices apart.
  const describe = (id: string) => {
    if (!endpoints) return id;
    const found = endpoints.find((e) => e.id === id);
    return found ? found.name : `Not connected (${shortId(id)})`;
  };

  return (
    <EditableList
      label="Audio favourites"
      placeholder={endpoints === null ? "Reading the devices…" : "Choose a device"}
      emptyNote="No favourites, so the shortcut cycles every output device."
      optionsEmptyNote={
        endpoints === null
          ? undefined
          : endpoints.length === 0
            ? "No output device answered."
            : "Every output device is already a favourite."
      }
      items={chosen}
      options={(endpoints ?? [])
        .filter((e) => !chosen.includes(e.id))
        .map((e) => ({ value: e.id, label: e.adapter ? `${e.name} (${e.adapter})` : e.name }))}
      describe={describe}
      reorderable
      normalise={(raw, existing) => {
        if (!endpoints?.some((e) => e.id === raw)) {
          return { error: "That is not an output device on this machine." };
        }
        if (existing.includes(raw)) return { error: `${name(raw)} is already a favourite.` };
        return { value: raw };
      }}
      onChange={(audio_favourites) => void update({ audio_favourites })}
    />
  );
}

/**
 * QT-1's `quick_toggles`: the order toggles appear in search, and in the
 * overlay's right column until the user arranges it.
 *
 * Order and nothing else, deliberately. `quick_toggles` cannot express "off":
 * `in_draw_order` in `toggles.rs` sorts and drops nothing, so a toggle the list
 * does not name still draws, after the ones it does. That rule is what stops a
 * config written by an older build from hiding a toggle a newer one added, and
 * a picker that offered an on/off switch here would have to break it.
 *
 * Move up and move down are buttons rather than a drag, because AX-8 asks that
 * every control be operable from the keyboard and a drag handle is the one
 * interaction that is not.
 */
function QuickToggleOrder({ config, update }: SectionProps) {
  const [rows, setRows] = useState<ToggleInfo[] | null>(null);

  useEffect(() => {
    let live = true;
    listToggles().then(
      (next) => {
        if (live) setRows(next);
      },
      (e) => {
        console.error("flux: could not read the quick toggles", e);
        if (live) setRows([]);
      },
    );
    return () => {
      live = false;
    };
  }, []);

  // The saved order first, then whatever this build produces that it does not
  // name: the same rule the card itself draws by, so what is listed here is
  // what the user will see.
  const order = rows
    ? [
        ...config.quick_toggles.filter((id) => rows.some((row) => row.id === id)),
        ...rows.map((row) => row.id).filter((id) => !config.quick_toggles.includes(id)),
      ]
    : config.quick_toggles;
  const label = (id: string) => rows?.find((row) => row.id === id)?.label ?? id;

  const offered = (id: string) => !rows || rows.some((row) => row.id === id);

  // What is saved can name a toggle this build does not offer, written by a
  // build that had one or by a later one. That id has no row to draw, so it is
  // not in `order`, and a write of `order` alone would drop it silently. Each
  // saved slot keeps whatever it held: the offered ones are refilled from the
  // moved order, an unoffered one stays at its own index, and anything `order`
  // adds that was never saved lands after them all.
  const merge = (moved: string[]) => {
    const rest = [...moved];
    const kept = config.quick_toggles.map((id) => (offered(id) ? rest.shift()! : id));
    return [...kept, ...rest];
  };

  const move = (from: number, to: number) => {
    if (to < 0 || to >= order.length) return;
    const next = [...order];
    const [row] = next.splice(from, 1);
    next.splice(to, 0, row);
    void update({ quick_toggles: merge(next) });
  };

  if (order.length === 0) {
    return <p className="text-xs text-[var(--text-tertiary)]">This machine offers no toggles.</p>;
  }

  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-[var(--text-secondary)]">
        The order toggles appear in search, and in the overlay's right column until you arrange
        it yourself (hover the column and press Edit). Every toggle this build offers is here;
        the list sets where each one sits, not whether it appears.
      </p>
      <ul aria-label="Quick toggles" className="flex flex-col gap-1">
        {order.map((id, index) => (
          <li
            key={id}
            className="flex items-center justify-between gap-3 rounded-lg border border-white/10 bg-black/20 px-3 py-1.5"
          >
            <span className="min-w-0 truncate text-xs text-[var(--text-secondary)]">
              {label(id)}
            </span>
            <span className="flex shrink-0 gap-1">
              <button
                type="button"
                aria-label={`Move ${label(id)} up`}
                disabled={index === 0}
                onClick={() => move(index, index - 1)}
                className={BUTTON_CLASS}
              >
                Up
              </button>
              <button
                type="button"
                aria-label={`Move ${label(id)} down`}
                disabled={index === order.length - 1}
                onClick={() => move(index, index + 1)}
                className={BUTTON_CLASS}
              >
                Down
              </button>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function General({ config, update, apps }: GeneralProps) {
  // `null` until the first read answers — and after a failed one, and while
  // Rust has not attempted the registration yet (PA-32 waits for the app
  // index). A note only appears on a definite state, so an unknown one never
  // accuses a working shortcut of being taken.
  const [status, setStatus] = useState<HotkeyStatus | null>(null);
  /** What state each named slot is in; `null` until the first read. */
  const [namedStatus, setNamedStatus] = useState<Record<string, HotkeyStatus> | null>(null);

  // Nothing orders the answers: the read from mount can land after a rebind's
  // and reinstate what the rebind just changed.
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
        console.error("flux: could not read whether the shortcut is registered", e);
      },
    );
    // Read alongside the launcher's and sequenced by the same counter: a rebind
    // of any row can change what any other row holds — `set_named_hotkey`
    // refuses a collision, and a failed registration can leave a slot empty —
    // so all of KB-1's rows are re-read after any of them settles.
    namedHotkeyStatus().then(
      (slots) => {
        if (seq === reads.current) setNamedStatus(slots);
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

  return (
    <div className="flex flex-col gap-4">
      {/* ST-1: exactly the shortcuts this build registers, each showing one of
          KB-3's three states, and the unbound ones offering their fallback. */}
      <Card title="Shortcuts">
        <div className="flex flex-col gap-5">
          {SHORTCUT_ROWS.map((row) => (
            <ShortcutRow
              key={row.field}
              label={row.label}
              hint={row.hint}
              hotkey={String(config[row.field] ?? "")}
              slot={row.slot}
              fallback={row.fallback}
              status={
                row.slot === undefined
                  ? (status ?? undefined)
                  : (namedStatus?.[row.slot] ?? undefined)
              }
              onCommit={(hotkey) => update({ [row.field]: hotkey } as Partial<FluxConfig>)}
              onSettled={refreshStatus}
            />
          ))}

          {/* AU-3 and AU-5, beside the shortcut they are about: both settings
              are what the audio-cycle chord does when it is pressed, and
              neither had a control anywhere before. */}
          <SwitchRow
            title="Keep the communications device"
            description="A switch normally moves everything to the new device. Turn this on to leave calls where they are and move only playback."
            checked={config.audio_keep_comms_device}
            onToggle={() =>
              void update({ audio_keep_comms_device: !config.audio_keep_comms_device })
            }
          />
          <Row
            title="Audio favourites"
            description="The output devices the audio-cycle shortcut steps through, in this order."
            control={() => null}
          >
            <AudioFavourites config={config} update={update} />
          </Row>
        </div>
      </Card>

      {/* ST-1's "Overlay layout" row. It used to sit on Appearance, which §4.6
          keeps unchanged — accents, surfaces, motion, dim and the preview — and
          the layout is not one of those: it is how much of itself the overlay
          shows, which is a General question. */}
      <Card title="Overlay">
        <Row
          title="Overlay layout"
          description="Workbench shows the panels around the search field. Command sheet is the field alone."
          control={() => (
            <Segmented
              legend="Overlay layout"
              value={resolveLayout(config.layout)}
              choices={[
                { value: "workbench", label: "Workbench" },
                { value: "sheet", label: "Command sheet" },
              ]}
              onChange={(layout) => void update({ layout })}
            />
          )}
        />
        {/* PA-38. The guard is on by default because opening over an
            exclusive-fullscreen D3D app forces a display-mode switch that can
            minimise the game; this is for the user who wants it anyway. */}
        <SwitchRow
          title="Show over full-screen games"
          description="Flux normally stays hidden while an exclusive full-screen game or a presentation is running, because opening over one can change your display mode and drop you out of it. Turn this on to open anyway. Games in borderless-window mode are unaffected either way."
          checked={config.show_over_fullscreen}
          onToggle={() => void update({ show_over_fullscreen: !config.show_over_fullscreen })}
        />
      </Card>

      <Card title="Startup">
        <Autostart config={config} update={update} />
      </Card>

      {/* QT-1 and QT-2's two settings. They live on General because the toggles
          themselves live in the overlay's right column rather than on a page
          of their own, and nine rail entries is the ceiling. */}
      <Card title="Quick toggles">
        <div className="flex flex-col gap-5">
          <SwitchRow
            title="Only change apps, not the taskbar"
            description="Dark mode writes the app setting and leaves the taskbar and Start light."
            checked={config.dark_mode_apps_only}
            onToggle={() => void update({ dark_mode_apps_only: !config.dark_mode_apps_only })}
          />
          <SwitchRow
            title="Experimental toggles"
            // QT-2's label, close to verbatim: the user is agreeing to a
            // control that reads an undocumented registry blob, and the honest
            // version of that sentence is the one that says so.
            description="Adds Night light and Focus assist. These depend on undocumented Windows internals and may stop working after an update; Flux checks the layout before it writes, and refuses rather than guesses when it does not recognise it."
            checked={config.quick_toggles_experimental}
            onToggle={() =>
              void update({ quick_toggles_experimental: !config.quick_toggles_experimental })
            }
          />
          {/* QT-1's `quick_toggles`, on the card it names rather than on the
              Overlay card: its two siblings are here, and this is where a user
              looking for the toggles' order goes. */}
          <Row title="Order" description={undefined} control={() => null}>
            <QuickToggleOrder config={config} update={update} />
          </Row>
        </div>
      </Card>

      {/* ST-1 folds Pins and Workspaces in here rather than giving them
          top-level rows: nine pages is the ceiling for a rail that has to fit a
          768 px-tall laptop, and these two are lists rather than pages. */}
      <Pins config={config} update={update} apps={apps} />
      <Workspaces config={config} update={update} apps={apps} />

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

/**
 * PA-29's owner ruling: how many cards may be on at once.
 *
 * The widget layer costs about 11.4 MB resident per card, so the whole menu
 * switched on reads around 240 MB against PA-29's 200 MB hard fail. Six is
 * about 183 MB, which is inside it with room for the rest of the tree.
 *
 * `sanitize` in `src-tauri/src/config.rs` holds the same number, because this
 * picker is not the only way into the file.
 */
export const MAX_WIDGET_CARDS = 6;

/** What a refused switch says, in the words a person reads. */
const CARD_CAP_REASON = "Six cards at once keeps Flux under its memory budget";

/** The id `aria-describedby` points at, so the reason is announced once. */
const CARD_CAP_REASON_ID = "flux-widget-card-cap";

/** The switch itself, which three different rows in this file now draw. */
function Switch({
  checked,
  label,
  disabled = false,
  blocked = false,
  describedBy,
  onToggle,
}: {
  checked: boolean;
  label: string;
  disabled?: boolean;
  /**
   * On, but for a reason the user can act on rather than a busy moment.
   *
   * `aria-disabled` rather than the `disabled` attribute: a disabled button is
   * out of the tab order, and a control nobody can reach is a control whose
   * `aria-describedby` is never read — which is the whole point of the state.
   */
  blocked?: boolean;
  describedBy?: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      aria-disabled={blocked || undefined}
      aria-describedby={describedBy}
      onClick={() => {
        if (blocked) return;
        onToggle();
      }}
      className={`relative h-6 w-11 shrink-0 rounded-full border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] ${
        checked ? "border-[var(--accent)] bg-[var(--accent-soft)]" : "border-white/15 bg-white/5"
      } ${disabled || blocked ? "opacity-50" : ""}`}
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
 * How long the field waits after the last keystroke before it saves.
 *
 * The write is what the weather card watches, and the card turns a place name
 * into a geocoding request. Saving on every keystroke meant "Vancouver" was
 * nine requests about the user's location, eight of them for names they were
 * only passing through. Long enough to cover ordinary typing, short enough that
 * nobody closes Settings before it lands.
 */
const PLACE_SAVE_MS = 500;

/**
 * PR-8's weather location: a controlled field that saves once the typing stops.
 *
 * Local state is the field's truth while it is being edited and the config is
 * the truth otherwise, so a place changed anywhere else still lands here.
 */
function WeatherPlace({ config, update }: SectionProps) {
  const saved = config.weather_place;
  const [place, setPlace] = useState(saved);
  // `update`'s identity changes with the config it closes over, including
  // because of the write below; keeping it out of the deps stops a save from
  // re-arming its own timer.
  const write = useRef(update);
  write.current = update;
  // What the timer still owes the config, or null once it has been written.
  const pending = useRef<string | null>(null);

  const flush = useCallback(() => {
    const value = pending.current;
    if (value === null) return;
    pending.current = null;
    void write.current({ weather_place: value });
  }, []);

  useEffect(() => setPlace(saved), [saved]);

  useEffect(() => {
    if (place === saved) {
      pending.current = null;
      return;
    }
    pending.current = place;
    const id = setTimeout(flush, PLACE_SAVE_MS);
    return () => clearTimeout(id);
  }, [place, saved, flush]);

  // `Settings` unmounts the page on a section change, which clears the timer
  // above; without this the last keystroke's edit would go down with it.
  useEffect(() => () => flush(), [flush]);

  return (
    <label className="flex flex-col gap-1.5 border-t border-white/10 pt-4">
      <span className="text-sm text-[var(--text-primary)]">Weather location</span>
      {/* A place name rather than coordinates, and nothing is guessed from
          an IP address: a location lookup the user did not ask for is a
          network call about them rather than for them. */}
      <input
        type="text"
        value={place}
        placeholder="Vancouver"
        onChange={(e) => setPlace(e.target.value)}
        onBlur={flush}
        className="h-10 rounded-lg border border-white/10 bg-black/25 px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus-visible:border-white/25 focus-visible:outline-none"
      />
      {/* PR-8's owner ruling of 2026-09-05: the card's empty state carries
          this sentence, and it is not enough on its own: it is on screen
          only while the widget layer is, and it goes the moment a place is
          set, which happens here rather than on the card. So the hint at
          the field names both halves of the request and how to stop it, in
          the privacy statement's own words. */}
      <span className="text-xs text-[var(--text-secondary)]">
        A town or city. Flux asks Open-Meteo where that place is and what the weather there is;
        clearing this box stops both.
      </span>
      {/* The card asks before its first request; this is where that answer is
          seen and taken back. A button rather than a switch to turn it on: the
          question belongs on the card, next to what it is about. */}
      <span className="flex items-center gap-3 text-xs text-[var(--text-secondary)]">
        {config.weather_connect ? (
          <>
            <span>Connected to Open-Meteo.</span>
            <button
              type="button"
              onClick={() => void update({ weather_connect: false })}
              className="rounded-md border border-white/10 px-2 py-1 text-[var(--text-primary)] hover:bg-white/5 focus-visible:border-white/25 focus-visible:outline-none"
            >
              Disconnect
            </button>
          </>
        ) : (
          <span>Not connected. The weather card asks before it goes online.</span>
        )}
      </span>
    </label>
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
 * The card list writes straight through: the panel is watching the same config
 * and redraws itself, so there is nothing to keep in step here. The location is
 * the one field that waits, and `WeatherPlace` says why.
 */
function DesktopWidgets({ config, update }: SectionProps) {
  const notify = useNotify();
  const [busy, setBusy] = useState(false);
  const atCap = config.widget_cards.length >= MAX_WIDGET_CARDS;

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
    // The switch is already refused at the cap; this is the same rule stated
    // where the write happens, so a caller that arrives another way cannot
    // walk past it.
    if (!on && config.widget_cards.length >= MAX_WIDGET_CARDS) return;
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
        {WIDGET_CARDS.map((card) => {
          const on = config.widget_cards.includes(card.id);
          // Only the cards that are off are refused: the cap is on turning one
          // more on, never on changing your mind about the six you have.
          const blocked = !on && atCap;
          return (
            <div key={card.id} className="flex items-center justify-between gap-4">
              <div>
                <p className="text-sm text-[var(--text-primary)]">{card.label}</p>
                <p className="text-xs text-[var(--text-secondary)]">{card.hint}</p>
              </div>
              <Switch
                checked={on}
                label={card.label}
                blocked={blocked}
                describedBy={blocked ? CARD_CAP_REASON_ID : undefined}
                onToggle={() => void toggleCard(card.id)}
              />
            </div>
          );
        })}
        {/* PA-29's cap, said once for every switch it refuses: nine of these
            cards read about 240 MB against a 200 MB hard fail, and a switch
            that simply does not move teaches the user their mouse is broken. */}
        {atCap && (
          <p id={CARD_CAP_REASON_ID} className="text-xs text-amber-200/85">
            {CARD_CAP_REASON}. Switch one off to make room for another.
          </p>
        )}
      </div>

      {config.widget_cards.includes("weather") && (
        <WeatherPlace config={config} update={update} />
      )}
    </div>
  );
}

export default General;
