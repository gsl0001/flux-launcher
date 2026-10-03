import { useSidebarData } from "../SidebarData";
import { VOLUME_D } from "../tiles";

/** The volume as a slider in the open, Control Center style. Always wide. */
export function VolumeModule() {
  const { audio, level, commitVolume } = useSidebarData();

  return (
    <div className="flex h-full w-full items-center gap-2.5 px-3 text-[var(--text-secondary)]">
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
        <path d={VOLUME_D} />
        {audio?.muted && <path d="M4 4 20 20" />}
      </svg>
      <input
        type="range"
        min={0}
        max={100}
        step={1}
        value={level ?? 0}
        disabled={level === null}
        aria-label="Volume"
        onChange={(e) => commitVolume(Number(e.target.value))}
        className="h-1 min-w-0 flex-1 cursor-pointer appearance-none rounded-full bg-white/15 accent-[var(--accent)] disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
      />
      <span className="w-7 shrink-0 text-right font-mono text-xs tabular-nums">
        {level ?? "—"}
      </span>
    </div>
  );
}
