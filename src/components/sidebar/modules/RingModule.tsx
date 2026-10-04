import type { ModuleSize, Stats } from "../../../lib/commands";
import { Ring, signalColor, ssdAlarm } from "../../SystemRings";
import { useSidebarData } from "../SidebarData";

/** The quantity behind the percentage, for the wide size's second line. */
function detailFor(ring: string, stats: Stats | null): string | undefined {
  if (!stats) return undefined;
  // Checked rather than trusted: a line of detail is not worth the column, and
  // a missing number here would otherwise throw out of render.
  const n = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v);
  if (ring === "ram") {
    return n(stats.ram_used_gb) && n(stats.ram_total_gb)
      ? `${stats.ram_used_gb.toFixed(1)}/${Math.round(stats.ram_total_gb)} GB`
      : undefined;
  }
  if (ring === "ssd") return n(stats.disk_free_gb) ? `${Math.round(stats.disk_free_gb)} GB free` : undefined;
  return n(stats.gpu_pct) ? `GPU ${Math.round(stats.gpu_pct)}%` : undefined;
}

/** One of CPU, RAM or SSD. Small fits a 1×1 cell; wide is a ring beside its
 *  label and the quantity behind it; large is the 2×2 dial. */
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
        maxWidth={size === "large" ? 88 : size === "wide" ? 48 : 34}
        compact={size === "small"}
        row={size === "wide"}
        detail={size === "wide" ? detailFor(ring, stats) : undefined}
      />
    </div>
  );
}
