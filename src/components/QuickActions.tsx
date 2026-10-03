import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence } from "framer-motion";

import Card from "./Card";
import ConfirmDialog from "./ConfirmDialog";
import hide from "../lib/hide";
import { useNotify } from "../lib/notify";
import useVisiblePoll from "../lib/useVisiblePoll";
import { useRefresh } from "../lib/RefreshProvider";
import {
  ActionTile,
  MIC_D,
  ToggleTile,
  VOLUME_D,
  VolumePopover,
  WRITE_SETTLE_MS,
} from "./sidebar/tiles";
import {
  getAudioState,
  listToggles,
  runAction,
  setToggle,
  setVolume as setSystemVolume,
  toggleMicMute,
  type ActionId,
  type AudioState,
  type ToggleInfo,
  type ToggleOutcome,
} from "../lib/commands";

/**
 * The icon row of machine-level actions: power, capture, and audio.
 *
 * No Wi-Fi indicator, deliberately. `get_stats` is what knows the SSID and
 * SystemRings already polls it and already shows it two panels away; a second
 * reader here would mean two `netsh` shell-outs per tick to draw the same fact
 * twice. If a Wi-Fi glyph is ever wanted down here, lift SystemRings' sample
 * into a context first rather than adding a poll.
 */

const AUDIO_POLL_MS = 2000;

/**
 * QT-1's read cadence: the tiles reflect an external change within 500 ms of
 * the poll that finds it, and 2 s is the interval the audio poll above already
 * established for "cheap enough to run while the overlay is up, and never once
 * while it is down".
 */
const TOGGLE_POLL_MS = 2000;

/**
 * Sorts the toggles into the order the card draws them (QT-1).
 *
 * `quick_toggles` in the config is the draw order. A toggle that list does not
 * name still draws, after the ones it does — a config from a build that had
 * fewer toggles must not make a new one invisible — and an id in the list that
 * no toggle answers to finds no tile rather than being an error.
 *
 * Exported because the ordering rule is the whole of QT-1's "order is draw
 * order" and it has two halves worth pinning: the named ones come first, in the
 * order the config names them, and everything else keeps its backend order
 * after them.
 */
export function orderToggles(toggles: ToggleInfo[], wanted: string[]): ToggleInfo[] {
  const rank = new Map(wanted.map((id, i) => [id, i]));
  const named = toggles
    .filter((t) => rank.has(t.id))
    .sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0));
  return [...named, ...toggles.filter((t) => !rank.has(t.id))];
}

interface QuickAction {
  key: ActionId;
  /** The full name: the accessible label, the confirm button, the failure line. */
  label: string;
  /** The visible caption, where the full name is too long for a tile. */
  short?: string;
  d: string;
  /** The question asked before it runs; `null` for the reversible ones. */
  confirm: string | null;
}

/**
 * Four groups of two rather than eight equal buttons.
 *
 * The row used to be eight bare 40px glyphs whose only labelling was a `title`
 * attribute, sitting directly under a Tools panel that captions every tile —
 * and four of the eight (lock, sleep, shut down, restart) were similar small
 * circles-and-lines. "Sleep" correctly has no confirmation, which put a
 * one-pixel miss between "back in a minute" and a dialog asking to shut the
 * machine down. So: captions like the panel above, the reversible pair split
 * from the destructive one by a rule, and the destructive pair carrying
 * `danger-action` — which is a fill and a border, not only a hue, so it still
 * separates under the rose accent.
 *
 * Power is the second row, not the first: the everyday actions get the reading
 * position and shutdown sits furthest from where the eye lands.
 */
const CAPTURE: QuickAction[] = [
  {
    key: "clipboard",
    label: "Clipboard history",
    short: "Clipboard",
    d: "M9 4h6v3H9zM7 5H6a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-1M9 12h6M9 16h4",
    confirm: null,
  },
  {
    key: "screenshot",
    label: "Screenshot",
    d: "M4 8h3l1.5-2h7L17 8h3v11H4zM12 16.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z",
    confirm: null,
  },
];

/** Reversible: a locked or sleeping machine is one keypress from coming back. */
const POWER_SAFE: QuickAction[] = [
  { key: "lock", label: "Lock", d: "M7 11V8a5 5 0 0 1 10 0v3M5.5 11h13v9.5h-13z", confirm: null },
  { key: "sleep", label: "Sleep", d: "M20 14.7A8 8 0 0 1 9.3 4 8 8 0 1 0 20 14.7Z", confirm: null },
];

/** Not reversible, and drawn so. Both ask first. */
const POWER_DESTRUCTIVE: QuickAction[] = [
  {
    key: "shutdown",
    label: "Shut down",
    d: "M12 3.5v8M7.8 6.4a7.5 7.5 0 1 0 8.4 0",
    confirm: "Shut down the computer?",
  },
  {
    key: "restart",
    label: "Restart",
    d: "M20 12a8 8 0 1 1-2.4-5.7M20.5 3.5v4.2h-4.2",
    confirm: "Restart the computer?",
  },
];

interface QuickActionsProps {
  /**
   * The draw order (QT-1). Optional so the card still renders standalone — in a
   * test, or before the config has landed — with whatever order the backend
   * gives, which is the same order the backend was seeded with.
   */
  quickToggles?: string[];
  /** CL-21: the Clipboard tile swaps the view instead of sending Win+V.
   *  Optional on the same terms — a standalone card has no view to swap. */
  onOpenClipboard?: () => void;
}

export function QuickActions({ quickToggles, onOpenClipboard }: QuickActionsProps = {}) {
  const [audio, setAudio] = useState<AudioState | null>(null);
  /** Percent, and the value the slider actually shows; null until first read. */
  const [level, setLevel] = useState<number | null>(null);
  const [micUnavailable, setMicUnavailable] = useState(false);
  const [volumeOpen, setVolumeOpen] = useState(false);
  const [confirming, setConfirming] = useState<QuickAction | null>(null);
  /** `null` until the first read answers; `[]` after one fails. */
  const [toggles, setToggles] = useState<ToggleInfo[] | null>(null);
  /** Toggles whose write owns their state for the settle window (QT-1). */
  const toggleWrites = useRef(new Map<string, { on: boolean; at: number }>());
  const notify = useNotify();
  const volumeWrite = useRef(0);
  const micWrite = useRef(0);
  const volumeButton = useRef<HTMLButtonElement>(null);
  const refreshKey = useRefresh();

  const poll = useCallback(async () => {
    let state: AudioState;
    try {
      state = await getAudioState();
    } catch (e) {
      // Not routed to `notify`: this is a background poll, so a strip here
      // would be a complaint the user did not ask for, repeated every two
      // seconds. The failure already has its counterpart on screen — both audio
      // buttons go disabled, and the mic's label says why.
      console.error("flux: audio poll failed", e);
      setAudio(null);
      throw e; // stops the loop until the next showing
    }
    // A just-toggled mic keeps the state the toggle reported until the endpoint
    // has caught up; everything else in the reading is taken as it comes.
    setAudio((prev) =>
      prev && Date.now() - micWrite.current <= WRITE_SETTLE_MS
        ? { ...state, mic_muted: prev.mic_muted }
        : state,
    );
    if (Date.now() - volumeWrite.current > WRITE_SETTLE_MS) {
      setLevel(Math.round(state.volume * 100));
    }
  }, []);

  useVisiblePoll(poll, AUDIO_POLL_MS);

  /**
   * QT-1's toggle states: read on every showing and every 2 s while the overlay
   * is up, and never once while it is down.
   *
   * A just-pressed tile keeps the state its write reported until the endpoint
   * has caught up, exactly as the mic button does: a radio takes up to 1.5 s to
   * settle, so a poll landing inside that window would flip the tile back to
   * where it was and read as the press having failed.
   */
  const pollToggles = useCallback(async () => {
    let next: ToggleInfo[];
    try {
      next = await listToggles();
    } catch (e) {
      // A background poll, so no strip — the tiles disappear on their own,
      // which is the visible counterpart.
      console.error("flux: toggle poll failed", e);
      setToggles([]);
      throw e; // stops the loop until the next showing
    }
    setToggles((prev) =>
      next.map((row) => {
        const pending = toggleWrites.current.get(row.id);
        if (pending === undefined || Date.now() - pending.at > WRITE_SETTLE_MS) return row;
        // Only the state is held back. Availability and its reason come from
        // the fresh read, because those are the facts a pending write cannot
        // have changed.
        void prev;
        return { ...row, on: pending.on };
      }),
    );
  }, []);

  useVisiblePoll(pollToggles, TOGGLE_POLL_MS);

  // A popover left open when the overlay was dismissed should not be hanging
  // there on the way back in. The retired mic button is reconsidered on the
  // same signal, so plugging a headset in only costs one showing.
  useEffect(() => {
    setVolumeOpen(false);
    setConfirming(null);
    setMicUnavailable(false);
  }, [refreshKey]);

  useEffect(() => {
    if (!volumeOpen) return;
    const onDown = (e: globalThis.MouseEvent) => {
      if (!(e.target as HTMLElement).closest("[data-flux-volume]")) setVolumeOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [volumeOpen]);

  const run = useCallback(
    (action: QuickAction) => {
      const id = action.key;
      if (id === "clipboard" && onOpenClipboard) {
        // CL-21: a view swap, not Win+V. See the note on `ToolsGrid` — the
        // 150 ms focus-handover guess this replaced is FR-2's headline
        // example of the wrong shape. Without a view to swap to — a standalone
        // card in a test — the tile falls through to `runAction`, which is
        // still `Action::WinChord(VK_V)` and still works.
        onOpenClipboard();
        return;
      }
      runAction(id).then(hide, (e) => {
        // Staying open on a failed action: hiding would look like it worked.
        // Staying open is not enough on its own, though — "nothing happened" is
        // also what a dead click looks like — so the failure is said out loud.
        console.error("flux: action failed", id, e);
        notify(`${action.label} failed.`);
      });
    },
    [notify],
  );

  // Focus returns to whichever control opened the dialog; `ConfirmDialog` does
  // that for every caller, so there is nothing to remember here.
  const onPower = (action: QuickAction) => {
    if (!action.confirm) {
      run(action);
      return;
    }
    setConfirming(action);
  };

  const commitVolume = (pct: number) => {
    setLevel(pct);
    volumeWrite.current = Date.now();
    // Written on every step of the drag rather than on release: a volume slider
    // that only takes effect when you let go is impossible to aim by ear.
    setSystemVolume(pct / 100).catch((e) => {
      // The slider keeps the position the user dragged it to for the settle
      // window and then springs back to whatever the endpoint really is, which
      // on its own reads as a bug rather than as a refusal.
      console.error("flux: set volume failed", e);
      notify("Could not change the volume.");
    });
  };

  const onMic = async () => {
    try {
      const muted = await toggleMicMute();
      micWrite.current = Date.now();
      setAudio((prev) => (prev ? { ...prev, mic_muted: muted } : prev));
    } catch (e) {
      // The machine may simply have no capture device — `get_audio_state`
      // cannot tell that apart from an unmuted mic, so the toggle is where it
      // surfaces, and the button retires rather than failing on every press.
      console.error("flux: mic toggle failed", e);
      notify("Could not toggle the microphone — no capture device answered.");
      setMicUnavailable(true);
    }
  };

  /**
   * QT-4: toggles never confirm and always report.
   *
   * Every one of them is reversible in one click, so none opens a dialog; every
   * failure is a strip naming the toggle and the reason Rust gave, because a
   * tile that springs back with no explanation is indistinguishable from a
   * click that never registered.
   */
  const flip = async (row: ToggleInfo) => {
    const wanted = !(row.on ?? false);
    toggleWrites.current.set(row.id, { on: wanted, at: Date.now() });
    setToggles((prev) =>
      prev ? prev.map((t) => (t.id === row.id ? { ...t, on: wanted } : t)) : prev,
    );

    let outcome: ToggleOutcome;
    try {
      outcome = await setToggle(row.id, wanted);
    } catch (e) {
      console.error("flux: toggle failed", row.id, e);
      toggleWrites.current.delete(row.id);
      notify(`${row.label} could not be changed.`);
      void pollToggles().catch(() => {});
      return;
    }

    if (outcome.status !== "ok") {
      // The write did not take, so the optimistic state has to go with it —
      // otherwise the tile sits on a lie for the length of the settle window.
      toggleWrites.current.delete(row.id);
      notify(outcome.message);
    }
    void pollToggles().catch(() => {});
  };

  const drawn = toggles ? orderToggles(toggles, quickToggles ?? []) : [];

  const micMuted = audio?.mic_muted ?? false;
  // Two different silences: nothing has been read yet (the first poll is in
  // flight, or it failed) versus a toggle that came back "no input device".
  // Both disable the button, and saying which is which is the difference
  // between "wait a moment" and "this machine has no microphone".
  const micLabel = micUnavailable
    ? "Microphone unavailable"
    : !audio
      ? "Microphone"
      : micMuted
        ? "Unmute microphone"
        : "Mute microphone";
  // The visible caption says the state rather than only the noun: the careful
  // work `micLabel` does to tell "still polling" from "no capture device" used
  // to be handed to a tooltip nobody hovers.
  const micCaption = micUnavailable ? "No mic" : micMuted ? "Mic off" : "Mic";

  return (
    // z-10 so the volume popover, which overhangs the top of this card, is not
    // painted under the panels above it: every Card is its own stacking context.
    <Card title="Quick Actions" tone="quiet" className="relative z-10">
      {/* A four-column grid, like Tools above it. This card was drawn for the
          old wide bottom band — inline label, a run of tiles, hairline
          dividers — and in a 280px column that wrapped into ragged rows with
          the dividers stranded at the wrap edges. */}
      <div className="grid grid-cols-4 gap-1">
        {POWER_SAFE.map((action) => (
          <ActionTile
            key={action.key}
            label={action.label}
            caption={action.label}
            d={action.d}
            onClick={() => onPower(action)}
          />
        ))}

        {POWER_DESTRUCTIVE.map((action) => (
          <ActionTile
            key={action.key}
            label={action.label}
            caption={action.label}
            d={action.d}
            tone="danger"
            onClick={() => onPower(action)}
          />
        ))}

        <>
          {CAPTURE.map((action) => (
            <ActionTile
              key={action.key}
              label={action.label}
              caption={action.short ?? action.label}
              d={action.d}
              onClick={() => onPower(action)}
            />
          ))}

          <ActionTile
            label={micLabel}
            caption={micCaption}
            d={MIC_D}
            // Slashed while unavailable too: a disabled button whose glyph has
            // simply been dimmed reads as a failed icon rather than as "off", so
            // the state is drawn as well as greyed.
            slashed={micMuted || micUnavailable}
            disabled={micUnavailable || !audio}
            tone={micMuted ? "alert" : "normal"}
            onClick={() => void onMic()}
          />

          <div data-flux-volume="" className="relative flex">
            <ActionTile
              ref={volumeButton}
              label="Volume"
              caption={audio?.muted ? "Volume off" : "Volume"}
              d={VOLUME_D}
              slashed={audio?.muted ?? false}
              disabled={!audio}
              expanded={volumeOpen}
              onClick={() => setVolumeOpen((open) => !open)}
            />
            <AnimatePresence>
              {volumeOpen && level !== null && (
                <VolumePopover
                  level={level}
                  onChange={commitVolume}
                  onClose={() => {
                    setVolumeOpen(false);
                    volumeButton.current?.focus();
                  }}
                />
              )}
            </AnimatePresence>
          </div>
        </>
      </div>

      {/* QT-1's fourth group. Drawn as the same captioned tiles, but each shows
          state rather than firing and forgetting — which is why they are below
          the rule rather than mixed in with the actions above it. */}
      {drawn.length > 0 && (
        <div className="mt-1 grid grid-cols-4 gap-1 border-t border-white/10 pt-1">
          {drawn.map((row) => (
            <ToggleTile key={row.id} row={row} onFlip={() => void flip(row)} />
          ))}
        </div>
      )}

      <AnimatePresence>
        {confirming && (
          <ConfirmDialog
            key={confirming.key}
            message={confirming.confirm ?? ""}
            confirmLabel={confirming.label}
            onConfirm={() => {
              const action = confirming;
              setConfirming(null);
              run(action);
            }}
            onCancel={() => setConfirming(null)}
          />
        )}
      </AnimatePresence>
    </Card>
  );
}

export default QuickActions;
