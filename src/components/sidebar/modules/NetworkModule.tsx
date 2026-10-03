import { WifiRow } from "../../SystemRings";
import { useSidebarData } from "../SidebarData";

/** The Wi-Fi row the System card used to end with. Always wide. */
export function NetworkModule() {
  const { stats, statsFailed } = useSidebarData();
  return (
    <div role="group" aria-label="Wi-Fi network" className="flex h-full w-full items-center">
      <WifiRow ssid={stats?.wifi_ssid ?? null} failed={statsFailed} framed={false} />
    </div>
  );
}
