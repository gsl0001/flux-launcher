import { useSidebarData } from "../SidebarData";
import { VOLUME_D } from "../tiles";

/** The volume as a slider in the open, Control Center style. Always wide. */
export function VolumeModule() {
  const { audio, level, commitVolume } = useSidebarData();

  return (
    <div className="flex h-full w-full items-center gap-2 px-2.5 text-[var(--text-secondary)]">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        data-lpart="glyph"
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
        disabled={!audio || level === null}
        aria-label="Volume"
        data-lpart="module-control"
        onChange={(e) => commitVolume(Number(e.target.value))}
        className="h-1 min-w-0 flex-1 cursor-pointer appearance-none rounded-full bg-white/15 accent-[var(--accent)] disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
      />
    </div>
  );
}
