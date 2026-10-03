import type { ModuleSize } from "../../../lib/commands";
import { Ring, signalColor, ssdAlarm } from "../../SystemRings";
import { useSidebarData } from "../SidebarData";

/** One of CPU, RAM or SSD. Small fits a 1×1 cell; large is the 2×2 dial. */
export function RingModule({ ring, size }: { ring: string; size: ModuleSize }) {
  const { stats, cpu } = useSidebarData();
  const pct = ring === "cpu" ? cpu : ring === "ram" ? stats?.ram_pct : stats?.disk_pct;

  return (
    <div className="flex h-full w-full items-center justify-center p-1">
      <Ring
        label={ring.toUpperCase()}
        pct={pct}
        color={signalColor(pct)}
        alarm={ring === "ssd" && ssdAlarm(pct)}
        maxWidth={size === "large" ? 88 : 34}
        compact={size !== "large"}
      />
    </div>
  );
}
