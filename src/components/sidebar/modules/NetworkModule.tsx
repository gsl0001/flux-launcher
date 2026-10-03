import { WifiRow } from "../../SystemRings";
import { useSidebarData } from "../SidebarData";

/** The Wi-Fi row the System card used to end with. Always wide. */
export function NetworkModule() {
  const { stats, statsFailed } = useSidebarData();
  return (
    <div className="flex h-full w-full items-center">
      <WifiRow ssid={stats?.wifi_ssid ?? null} failed={statsFailed} framed={false} />
    </div>
  );
}
