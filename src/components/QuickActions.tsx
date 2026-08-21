import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type Ref,
} from "react";

import Card from "./Card";
import ConfirmDialog from "./ConfirmDialog";
import hide from "../lib/hide";
import useVisiblePoll from "../lib/useVisiblePoll";
import { useRefresh } from "../lib/RefreshProvider";
import {
  getAudioState,
  runAction,
  setVolume as setSystemVolume,
  toggleMicMute,
  type ActionId,
  type AudioState,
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

/** Matches ToolsGrid: Win+V follows the focused window, so Flux leaves first. */
const CLIPBOARD_FOCUS_HANDOVER_MS = 150;

const AUDIO_POLL_MS = 2000;

/**
 * How long a write owns the value it wrote. The endpoint takes a moment to
 * settle, so a poll landing right after a change still reports the old reading:
 * it would yank the slider's thumb back to where the volume *was*, and flash the
 * mic button back to its pre-toggle state for a whole poll period.
 */
const WRITE_SETTLE_MS = 1200;

interface PowerAction {
  key: ActionId;
  label: string;
  d: string;
  /** The question asked before it runs; `null` for the reversible ones. */
  confirm: string | null;
}

const POWER: PowerAction[] = [
  { key: "lock", label: "Lock", d: "M7 11V8a5 5 0 0 1 10 0v3M5.5 11h13v9.5h-13z", confirm: null },
  { key: "sleep", label: "Sleep", d: "M20 14.7A8 8 0 0 1 9.3 4 8 8 0 1 0 20 14.7Z", confirm: null },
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
  {
    key: "clipboard",
    label: "Clipboard history",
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

const MIC_D = "M12 4a2.5 2.5 0 0 1 2.5 2.5v5a2.5 2.5 0 0 1-5 0v-5A2.5 2.5 0 0 1 12 4ZM6 11a6 6 0 0 0 12 0M12 17v3";
const VOLUME_D = "M4 9.5h3L11 6v12l-4-3.5H4zM15 9.6a3.5 3.5 0 0 1 0 4.8M17.6 7a7 7 0 0 1 0 10";

export function QuickActions() {
  const [audio, setAudio] = useState<AudioState | null>(null);
  /** Percent, and the value the slider actually shows; null until first read. */
  const [level, setLevel] = useState<number | null>(null);
  const [micUnavailable, setMicUnavailable] = useState(false);
  const [volumeOpen, setVolumeOpen] = useState(false);
  const [confirming, setConfirming] = useState<PowerAction | null>(null);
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

  const run = useCallback((id: ActionId) => {
    if (id === "clipboard") {
      hide();
      setTimeout(() => {
        // Nothing left on screen to report a failure on, so it is only logged.
        runAction(id).catch((e) => console.error("flux: clipboard history failed", e));
      }, CLIPBOARD_FOCUS_HANDOVER_MS);
      return;
    }
    runAction(id).then(hide, (e) => {
      // Staying open on a failed action: hiding would look like it worked.
      console.error("flux: action failed", id, e);
    });
  }, []);

  const onPower = (action: PowerAction, button: HTMLButtonElement) => {
    if (!action.confirm) {
      run(action.key);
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
    setSystemVolume(pct / 100).catch((e) => console.error("flux: set volume failed", e));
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
      setMicUnavailable(true);
    }
  };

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

  return (
    // z-10 so the volume popover, which overhangs the top of this card, is not
    // painted under the panels above it: every Card is its own stacking context.
    <Card title="Quick Actions" className="relative z-10">
      <div className="flex flex-wrap items-center gap-2">
        {POWER.map((action) => (
          <IconButton
            key={action.key}
            label={action.label}
            d={action.d}
            onClick={(e) => onPower(action, e.currentTarget)}
          />
        ))}

        <IconButton
          label={micLabel}
          d={MIC_D}
          // Slashed while unavailable too: a disabled button whose glyph has
          // simply been dimmed reads as a failed icon rather than as "off", so
          // the state is drawn as well as greyed.
          slashed={micMuted || micUnavailable}
          disabled={micUnavailable || !audio}
          tone={micMuted ? "alert" : "normal"}
          onClick={() => void onMic()}
        />

        <div data-flux-volume="" className="relative">
          <IconButton
            ref={volumeButton}
            label="Volume"
            d={VOLUME_D}
            slashed={audio?.muted ?? false}
            disabled={!audio}
            expanded={volumeOpen}
            onClick={() => setVolumeOpen((open) => !open)}
          />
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
        </div>
      </div>

      {confirming && (
        <ConfirmDialog
          message={confirming.confirm ?? ""}
          confirmLabel={confirming.label}
          onConfirm={() => {
            const action = confirming;
            setConfirming(null);
            run(action.key);
          }}
          onCancel={() => {
            setConfirming(null);
            confirmTrigger.current?.focus();
          }}
        />
      )}
    </Card>
  );
}

interface IconButtonProps {
  label: string;
  d: string;
  /** Draws the "off" diagonal through the glyph (muted mic, muted output). */
  slashed?: boolean;
  disabled?: boolean;
  expanded?: boolean;
  tone?: "normal" | "alert";
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
  ref?: Ref<HTMLButtonElement>;
}

function IconButton({
  label,
  d,
  slashed = false,
  disabled = false,
  expanded,
  tone = "normal",
  onClick,
  ref,
}: IconButtonProps) {
  return (
    <button
      type="button"
      ref={ref}
      title={label}
      aria-label={label}
      aria-expanded={expanded}
      disabled={disabled}
      onClick={onClick}
      // A disabled control still has to look like a control. The glyph used to
      // drop to `text-white/20` — 1.9:1, an empty square you could not tell
      // apart from an icon that failed to load — so it is floored at the
      // tertiary tier and the border is left at full strength; the slash and
      // the cursor say "not now", not the invisibility.
      className={`flex h-10 w-10 items-center justify-center rounded-xl border border-white/10 bg-white/5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0a0a0e] ${
        disabled
          ? "cursor-not-allowed text-[var(--text-tertiary)]"
          : tone === "alert"
            ? "danger-action"
            : "text-[var(--text-secondary)] hover:border-white/20 hover:bg-white/10 hover:text-[var(--text-primary)]"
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
        className="h-[18px] w-[18px]"
      >
        <path d={d} />
        {slashed && <path d="M4 4 20 20" />}
      </svg>
    </button>
  );
}

/** The volume slider, in a popover that follows the pinned-tile menu's rules. */
function VolumePopover({
  level,
  onChange,
  onClose,
}: {
  level: number;
  onChange: (pct: number) => void;
  onClose: () => void;
}) {
  const slider = useRef<HTMLInputElement>(null);

  useEffect(() => slider.current?.focus(), []);

  return (
    <div
      data-flux-surface=""
      className="absolute bottom-full left-1/2 z-30 mb-2 flex w-48 -translate-x-1/2 items-center gap-3 rounded-xl border border-white/10 bg-[var(--popover)] px-3 py-2 shadow-2xl"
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
      <span className="w-8 shrink-0 text-right text-xs tabular-nums text-[var(--text-secondary)]">
        {level}
      </span>
    </div>
  );
}

export default QuickActions;
