import { useEffect, useRef, useState } from "react";
import { AnimatePresence } from "framer-motion";

import ConfirmDialog from "../../ConfirmDialog";
import hide from "../../../lib/hide";
import { useNotify } from "../../../lib/notify";
import { useRefresh } from "../../../lib/RefreshProvider";
import { runAction, type ActionId, type ModuleSize } from "../../../lib/commands";
import { useSidebarData } from "../SidebarData";
import { ActionTile, MIC_D, VOLUME_D, VolumePopover } from "../tiles";

interface RunnableAction {
  key: ActionId;
  label: string;
  d: string;
  /** The question asked before it runs; `null` for the reversible ones. */
  confirm: string | null;
}

const RUNNABLE: Record<string, RunnableAction> = {
  screenshot: {
    key: "screenshot",
    label: "Screenshot",
    d: "M4 8h3l1.5-2h7L17 8h3v11H4zM12 16.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z",
    confirm: null,
  },
  lock: { key: "lock", label: "Lock", d: "M7 11V8a5 5 0 0 1 10 0v3M5.5 11h13v9.5h-13z", confirm: null },
  sleep: { key: "sleep", label: "Sleep", d: "M20 14.7A8 8 0 0 1 9.3 4 8 8 0 1 0 20 14.7Z", confirm: null },
  shutdown: {
    key: "shutdown",
    label: "Shut down",
    d: "M12 3.5v8M7.8 6.4a7.5 7.5 0 1 0 8.4 0",
    confirm: "Shut down the computer?",
  },
  restart: {
    key: "restart",
    label: "Restart",
    d: "M20 12a8 8 0 1 1-2.4-5.7M20.5 3.5v4.2h-4.2",
    confirm: "Restart the computer?",
  },
};

/** The machine-level actions: power, capture, the mic and the volume button. */
export function ActionModule({ action, size }: { action: string; size: ModuleSize }) {
  if (action === "mic") return <MicTile size={size} />;
  if (action === "volume") return <VolumeTile size={size} />;
  const def = RUNNABLE[action];
  return def ? <RunTile def={def} size={size} /> : null;
}

/** Shut down and Restart ask first and wear the danger tone; the rest run on
 *  the press. A failure keeps the overlay up and says what failed. */
function RunTile({ def, size }: { def: RunnableAction; size: ModuleSize }) {
  const notify = useNotify();
  const refreshKey = useRefresh();
  const [confirming, setConfirming] = useState(false);

  // A question left open when the overlay was dismissed is not still asking.
  useEffect(() => setConfirming(false), [refreshKey]);

  const run = () =>
    runAction(def.key).then(hide, (e) => {
      console.error("flux: action failed", def.key, e);
      notify(`${def.label} failed.`);
    });

  return (
    <>
      <ActionTile
        size={size}
        label={def.label}
        caption={def.label}
        d={def.d}
        tone={def.confirm ? "danger" : "normal"}
        onClick={() => (def.confirm ? setConfirming(true) : void run())}
      />
      <AnimatePresence>
        {confirming && (
          <ConfirmDialog
            message={def.confirm ?? ""}
            confirmLabel={def.label}
            onConfirm={() => {
              setConfirming(false);
              void run();
            }}
            onCancel={() => setConfirming(false)}
          />
        )}
      </AnimatePresence>
    </>
  );
}

function MicTile({ size }: { size: ModuleSize }) {
  const { audio, micUnavailable, toggleMic } = useSidebarData();
  const muted = audio?.mic_muted ?? false;
  // "Still polling" and "no capture device" both disable the button; the label
  // says which, because they ask for different things from the user.
  const label = micUnavailable
    ? "Microphone unavailable"
    : !audio
      ? "Microphone"
      : muted
        ? "Unmute microphone"
        : "Mute microphone";
  const caption = micUnavailable ? "No mic" : muted ? "Mic off" : "Mic";

  return (
    <ActionTile
      size={size}
      label={label}
      caption={caption}
      d={MIC_D}
      slashed={muted || micUnavailable}
      disabled={micUnavailable || !audio}
      tone={muted ? "alert" : "normal"}
      onClick={() => void toggleMic()}
    />
  );
}

function VolumeTile({ size }: { size: ModuleSize }) {
  const { audio, level, commitVolume } = useSidebarData();
  const refreshKey = useRefresh();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);

  // A popover left open when the overlay was dismissed should not be hanging
  // there on the way back in.
  useEffect(() => setOpen(false), [refreshKey]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest("[data-flux-volume]")) setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [open]);

  return (
    // Raised while open so the popover paints over the modules after it.
    <div data-flux-volume="" className={`relative flex h-full w-full ${open ? "z-30" : ""}`}>
      <ActionTile
        ref={button}
        size={size}
        label="Volume"
        caption={audio?.muted ? "Volume off" : "Volume"}
        d={VOLUME_D}
        slashed={audio?.muted ?? false}
        disabled={!audio}
        expanded={open}
        onClick={() => setOpen((was) => !was)}
      />
      <AnimatePresence>
        {open && level !== null && (
          <VolumePopover
            level={level}
            onChange={commitVolume}
            onClose={() => {
              setOpen(false);
              button.current?.focus();
            }}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
