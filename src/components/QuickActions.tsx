import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type MouseEvent,
  type Ref,
} from "react";
import { AnimatePresence, motion } from "framer-motion";

import Card from "./Card";
import ConfirmDialog from "./ConfirmDialog";
import hide from "../lib/hide";
import { useMotion } from "../lib/MotionProvider";
import { useNotify } from "../lib/notify";
import useVisiblePoll from "../lib/useVisiblePoll";
import { useRefresh } from "../lib/RefreshProvider";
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
 * The glyph for each toggle, and the order the card falls back to.
 *
 * `quick_toggles` in the config is the draw order (QT-1). A toggle that list
 * does not name still draws, after the ones it does — a config from a build
 * that had fewer toggles must not make a new one invisible — and an id in the
 * list that no toggle answers to finds no tile rather than being an error.
 *
 * A power plan's id is `power_plan:<guid>`, so its glyph is matched on the
 * prefix; every scheme on the machine shares one.
 */
const TOGGLE_GLYPHS: Record<string, string> = {
  wifi: "M12 19.5h.01M4.5 11a10.5 10.5 0 0 1 15 0M7.5 14a6.5 6.5 0 0 1 9 0",
  bluetooth: "M8 7.5 16 16l-4 3.5v-15L16 8l-8 8.5",
  dark_mode: "M20 14.7A8 8 0 0 1 9.3 4 8 8 0 1 0 20 14.7Z",
  night_light: "M12 6.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11ZM12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2",
  focus_assist: "M12 4.5a7.5 7.5 0 0 1 7.5 7.5v4l1.5 2.5H3l1.5-2.5v-4A7.5 7.5 0 0 1 12 4.5ZM10 20a2 2 0 0 0 4 0",
  power_plan: "M12 3.5v8M7.8 6.4a7.5 7.5 0 1 0 8.4 0",
};

const glyphFor = (id: string): string =>
  TOGGLE_GLYPHS[id] ?? TOGGLE_GLYPHS[id.split(":")[0]] ?? TOGGLE_GLYPHS.power_plan;

/**
 * Sorts the toggles into the order the card draws them (QT-1).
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

/**
 * How long a write owns the value it wrote. The endpoint takes a moment to
 * settle, so a poll landing right after a change still reports the old reading:
 * it would yank the slider's thumb back to where the volume *was*, and flash the
 * mic button back to its pre-toggle state for a whole poll period.
 */
const WRITE_SETTLE_MS = 1200;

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

const MIC_D = "M12 4a2.5 2.5 0 0 1 2.5 2.5v5a2.5 2.5 0 0 1-5 0v-5A2.5 2.5 0 0 1 12 4ZM6 11a6 6 0 0 0 12 0M12 17v3";
const VOLUME_D = "M4 9.5h3L11 6v12l-4-3.5H4zM15 9.6a3.5 3.5 0 0 1 0 4.8M17.6 7a7 7 0 0 1 0 10";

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
  const confirmTrigger = useRef<HTMLButtonElement | null>(null);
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

  const onPower = (action: QuickAction, button: HTMLButtonElement) => {
    if (!action.confirm) {
      run(action);
      return;
    }
    confirmTrigger.current = button;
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
            onClick={(e) => onPower(action, e.currentTarget)}
          />
        ))}

        {POWER_DESTRUCTIVE.map((action) => (
          <ActionTile
            key={action.key}
            label={action.label}
            caption={action.label}
            d={action.d}
            tone="danger"
            onClick={(e) => onPower(action, e.currentTarget)}
          />
        ))}

        <>
          {CAPTURE.map((action) => (
            <ActionTile
              key={action.key}
              label={action.label}
              caption={action.short ?? action.label}
              d={action.d}
              onClick={(e) => onPower(action, e.currentTarget)}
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
            onCancel={() => {
              setConfirming(null);
              confirmTrigger.current?.focus();
            }}
          />
        )}
      </AnimatePresence>
    </Card>
  );
}

/**
 * One quick toggle: a tile that shows a state rather than firing an action.
 *
 * QT-4's unavailable rule, done exactly the way the mic button already does it
 * when there is no capture device: the reason goes in the `title` *and* in an
 * `aria-describedby` target, so a pointer user hovers it and a screen-reader
 * user is read it — a `title` alone is a fact only a mouse can reach.
 *
 * `on: null` means the state could not be read, and it is never drawn as "off":
 * "off" is a claim the user might act on, and "unknown" is the truth.
 */
function ToggleTile({ row, onFlip }: { row: ToggleInfo; onFlip: () => void }) {
  const reasonId = useId();
  const unavailable = !row.available;
  const on = row.on ?? false;

  return (
    <div className="relative flex">
      <ActionTile
        label={
          unavailable
            ? `${row.label} — unavailable`
            : `${row.label}, ${row.on === null ? "state unknown" : on ? "on" : "off"}`
        }
        caption={row.label}
        title={row.unavailable_reason ?? undefined}
        describedBy={row.unavailable_reason ? reasonId : undefined}
        d={glyphFor(row.id)}
        // Drawn as well as greyed: a disabled tile whose glyph has only been
        // dimmed reads as an icon that failed to load rather than as "off".
        slashed={unavailable || (row.on !== null && !on)}
        disabled={unavailable}
        tone="normal"
        pressed={unavailable ? undefined : row.on === null ? undefined : on}
        onClick={onFlip}
      />
      {row.unavailable_reason && (
        <span id={reasonId} className="sr-only">
          {row.unavailable_reason}
        </span>
      )}
    </div>
  );
}

/** The hairline that says "the two on the right are a different kind of thing". */
interface ActionTileProps {
  /** The full name, announced and shown on hover. */
  label: string;
  /** The caption printed under the glyph. */
  caption: string;
  d: string;
  /** Draws the "off" diagonal through the glyph (muted mic, muted output). */
  slashed?: boolean;
  disabled?: boolean;
  expanded?: boolean;
  /** Overrides the hover tooltip; the label is used when it is not given. QT-4
   *  puts the unavailable reason here as well as in `describedBy`. */
  title?: string;
  /** Id of an element carrying the reason this control cannot be used (QT-4). */
  describedBy?: string;
  /** A toggle's state, for `aria-pressed`. Omitted on the fire-and-forget
   *  tiles, which are buttons rather than toggles and must not claim to be. */
  pressed?: boolean;
  /** `alert` is a state the control is *in*; `danger` is what it will do. */
  tone?: "normal" | "alert" | "danger";
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
  ref?: Ref<HTMLButtonElement>;
}

function ActionTile({
  label,
  caption,
  d,
  slashed = false,
  disabled = false,
  expanded,
  title,
  describedBy,
  pressed,
  tone = "normal",
  onClick,
  ref,
}: ActionTileProps) {
  return (
    <button
      type="button"
      ref={ref}
      title={title ?? label}
      aria-label={label}
      aria-expanded={expanded}
      aria-pressed={pressed}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={onClick}
      // A disabled control still has to look like a control. The glyph used to
      // drop to `text-white/20` — 1.9:1, an empty square you could not tell
      // apart from an icon that failed to load — so it is floored at the
      // tertiary tier and the border is left at full strength; the slash and
      // the cursor say "not now", not the invisibility.
      // A glyph over a word, with no fill and no border: hover is the only box
      // it ever draws. The disabled colour is still floored at the tertiary
      // tier — a control you cannot read is worse than one you cannot press.
      className={`flex w-full flex-col items-center justify-center gap-1 rounded-lg px-1 py-2 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0a0a0e] ${
        disabled
          ? "cursor-not-allowed text-[var(--text-tertiary)]"
          : tone === "normal"
            ? "text-[var(--text-secondary)] hover:bg-white/10 hover:text-[var(--text-primary)]"
            : "text-[var(--danger-text)] hover:bg-[var(--danger-soft)]"
      }`}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className="h-[18px] w-[18px] shrink-0"
      >
        <path d={d} />
        {slashed && <path d="M4 4 20 20" />}
      </svg>
      <span
        aria-hidden="true"
        style={{ fontSize: "var(--text-badge)" }}
        className="whitespace-nowrap text-center"
      >
        {caption}
      </span>
    </button>
  );
}

/**
 * The volume slider, in a popover that follows the pinned-tile menu's rules.
 *
 * It used to be a bare conditional — the one popover of three that appeared and
 * disappeared with no transition while the search dropdown had a proper one —
 * so it is routed through the shared `dropdown` vocabulary and gets the same
 * enter, exit and preset scaling as everything else that opens.
 *
 * The offset clears the card's heading row. At `mb-2` the panel landed on the
 * "QUICK ACTIONS" title, reading as a rendering fault rather than as a layer;
 * it now sits clear above the card, and a caret at its foot points back at the
 * control so it still reads as belonging to that button.
 *
 * Centring is on the wrapper, not on this element: framer writes the animated
 * `y` into the inline `transform`, which would overwrite a `-translate-x-1/2`
 * utility and slide the popover half its width off-centre.
 */
function VolumePopover({
  level,
  onChange,
  onClose,
}: {
  level: number;
  onChange: (pct: number) => void;
  onClose: () => void;
}) {
  const { dropdown } = useMotion();
  const slider = useRef<HTMLInputElement>(null);

  useEffect(() => slider.current?.focus(), []);

  return (
    <div className="absolute bottom-full left-1/2 z-30 mb-12 w-48 -translate-x-1/2">
      <motion.div
        data-flux-surface=""
        initial={dropdown.initial}
        animate={dropdown.animate}
        exit={dropdown.exit}
        transition={dropdown.transition}
        className="relative flex items-center gap-3 rounded-xl border border-white/10 bg-[var(--popover)] px-3 py-2 shadow-2xl"
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          // Esc closes the popover only; App's listener would take the overlay.
          e.stopPropagation();
          onClose();
        }}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) onClose();
        }}
      >
        <input
          ref={slider}
          type="range"
          min={0}
          max={100}
          step={1}
          value={level}
          aria-label="Volume"
          onChange={(e) => onChange(Number(e.target.value))}
          className="h-1 flex-1 cursor-pointer appearance-none rounded-full bg-white/15 accent-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--popover)]"
        />
        <span className="w-8 shrink-0 text-right font-mono text-xs tabular-nums text-[var(--text-secondary)]">
          {level}
        </span>
        {/* A rotated square rather than a border-triangle, so it carries the
            popover's own fill and border and reads as the panel's corner. Only
            the two edges facing out are drawn; the panel covers the rest. */}
        <span
          aria-hidden="true"
          className="absolute left-1/2 top-full h-2.5 w-2.5 -translate-x-1/2 -translate-y-[6px] rotate-45 rounded-[2px] border-b border-r border-white/10 bg-[var(--popover)]"
        />
      </motion.div>
    </div>
  );
}

export default QuickActions;
