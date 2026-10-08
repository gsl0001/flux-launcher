import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { useNotify } from "../../lib/notify";
import { useRefresh } from "../../lib/RefreshProvider";
import type { SidebarNeeds } from "../../lib/sidebarModules";
import useVisiblePoll from "../../lib/useVisiblePoll";
import { useStatsSample } from "../SystemRings";
import { WRITE_SETTLE_MS } from "./tiles";
import {
  getAudioState,
  listToggles,
  setToggle,
  setVolume as setSystemVolume,
  toggleMicMute,
  type AudioState,
  type Stats,
  type ToggleInfo,
  type ToggleOutcome,
} from "../../lib/commands";

/**
 * The column's shared readings. One poll per kind of reading however many
 * modules show it: ten toggle modules are one `list_toggles` every 2 s, not
 * ten. Stats and audio are polled only while a module on the column needs
 * them (`needsFor`); toggles always are, because the gallery and a
 * never-arranged column both list them.
 */

const AUDIO_POLL_MS = 2000;
/** QT-1's read cadence: an external change shows within one poll. */
const TOGGLE_POLL_MS = 2000;

export interface SidebarData {
  stats: Stats | null;
  cpu: number | undefined;
  statsFailed: boolean;
  /** `null` until the first read answers; a failed read keeps the last list. */
  toggles: ToggleInfo[] | null;
  flip: (row: ToggleInfo) => Promise<void>;
  audio: AudioState | null;
  /** Percent, as the volume controls show it; `null` until first read. */
  level: number | null;
  micUnavailable: boolean;
  toggleMic: () => Promise<void>;
  commitVolume: (pct: number) => void;
}

const SidebarContext = createContext<SidebarData | null>(null);

export function useSidebarData(): SidebarData {
  const data = useContext(SidebarContext);
  if (!data) throw new Error("useSidebarData is only available inside SidebarDataProvider");
  return data;
}

export function SidebarDataProvider({
  needs,
  children,
}: {
  needs: SidebarNeeds;
  children: ReactNode;
}) {
  const notify = useNotify();
  const refreshKey = useRefresh();
  const { stats, cpu, failed: statsFailed } = useStatsSample(needs.stats);

  const [audio, setAudio] = useState<AudioState | null>(null);
  const [level, setLevel] = useState<number | null>(null);
  const [micUnavailable, setMicUnavailable] = useState(false);
  const volumeWrite = useRef(0);
  const micWrite = useRef(0);

  const pollAudio = useCallback(async () => {
    if (!needs.audio) return;
    let state: AudioState;
    try {
      state = await getAudioState();
    } catch (e) {
      // A background poll, so no strip: the audio controls go disabled, which
      // is the visible counterpart.
      console.error("flux: audio poll failed", e);
      setAudio(null);
      throw e; // stops the loop until the next showing
    }
    // A just-toggled mic keeps the state the toggle reported until the
    // endpoint has caught up.
    setAudio((prev) =>
      prev && Date.now() - micWrite.current <= WRITE_SETTLE_MS
        ? { ...state, mic_muted: prev.mic_muted }
        : state,
    );
    if (Date.now() - volumeWrite.current > WRITE_SETTLE_MS) {
      setLevel(Math.round(state.volume * 100));
    }
  }, [needs.audio]);

  useVisiblePoll(pollAudio, needs.audio ? AUDIO_POLL_MS : null);

  const [toggles, setToggles] = useState<ToggleInfo[] | null>(null);
  /** Toggles whose write owns their state for the settle window (QT-1). */
  const toggleWrites = useRef(new Map<string, { on: boolean; at: number }>());

  const pollToggles = useCallback(async () => {
    let next: ToggleInfo[];
    try {
      next = await listToggles();
    } catch (e) {
      console.error("flux: toggle poll failed", e);
      // The last good list stays (or null before the first): an empty list
      // would mean "this machine has none" and drop every toggle module.
      throw e;
    }
    setToggles(
      next.map((row) => {
        const pending = toggleWrites.current.get(row.id);
        if (pending === undefined || Date.now() - pending.at > WRITE_SETTLE_MS) return row;
        // Only the state is held back; availability comes from the fresh read.
        return { ...row, on: pending.on };
      }),
    );
  }, []);

  useVisiblePoll(pollToggles, TOGGLE_POLL_MS);

  // The retired mic button is reconsidered on every showing, so plugging a
  // headset in only costs one showing.
  useEffect(() => setMicUnavailable(false), [refreshKey]);

  /** QT-4: toggles never confirm and always report. */
  const flip = useCallback(
    async (row: ToggleInfo) => {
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
        // The write did not take, so the optimistic state goes with it.
        toggleWrites.current.delete(row.id);
        notify(outcome.message);
      }
      void pollToggles().catch(() => {});
    },
    [notify, pollToggles],
  );

  const toggleMic = useCallback(async () => {
    try {
      const muted = await toggleMicMute();
      micWrite.current = Date.now();
      setAudio((prev) => (prev ? { ...prev, mic_muted: muted } : prev));
    } catch (e) {
      // The machine may have no capture device; the button retires rather
      // than failing on every press.
      console.error("flux: mic toggle failed", e);
      notify("Could not toggle the microphone — no capture device answered.");
      setMicUnavailable(true);
    }
  }, [notify]);

  const commitVolume = useCallback(
    (pct: number) => {
      setLevel(pct);
      volumeWrite.current = Date.now();
      // Written on every step of a drag: a volume control that only takes
      // effect on release is impossible to aim by ear.
      setSystemVolume(pct / 100).catch((e) => {
        console.error("flux: set volume failed", e);
        notify("Could not change the volume.");
      });
    },
    [notify],
  );

  const value = useMemo(
    () => ({
      stats,
      cpu,
      statsFailed,
      toggles,
      flip,
      audio,
      level,
      micUnavailable,
      toggleMic,
      commitVolume,
    }),
    [stats, cpu, statsFailed, toggles, flip, audio, level, micUnavailable, toggleMic, commitVolume],
  );

  return <SidebarContext.Provider value={value}>{children}</SidebarContext.Provider>;
}
