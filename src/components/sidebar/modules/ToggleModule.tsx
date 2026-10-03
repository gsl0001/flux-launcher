import type { ModuleSize } from "../../../lib/commands";
import { useSidebarData } from "../SidebarData";
import { ActionTile, ToggleTile, glyphFor } from "../tiles";

const KNOWN_NAMES: Record<string, string> = {
  wifi: "Wi-Fi",
  bluetooth: "Bluetooth",
  dark_mode: "Dark mode",
  night_light: "Night light",
  focus_assist: "Focus assist",
};

/** What to call a toggle before `list_toggles` has said: the id is a key, not
 *  a name, and a power plan's carries a GUID. */
const nameFor = (id: string): string =>
  KNOWN_NAMES[id] ?? (id.startsWith("power_plan:") ? "Power plan" : id);

/**
 * One quick toggle. Until `list_toggles` has answered, the module holds its
 * place as a disabled tile rather than vanishing and making the column jump.
 */
export function ToggleModule({
  toggleId,
  label,
  size,
}: {
  toggleId: string;
  label: string;
  size: ModuleSize;
}) {
  const { toggles, flip } = useSidebarData();
  const row = toggles?.find((t) => t.id === toggleId);

  if (!row) {
    // Before the first read the `label` is only the id again (`specFor`).
    const name = toggles === null ? nameFor(toggleId) : label;
    return (
      <ActionTile
        size={size}
        label={`${name}, loading`}
        caption={name}
        d={glyphFor(toggleId)}
        disabled
        onClick={() => {}}
      />
    );
  }
  return <ToggleTile row={row} size={size} onFlip={() => void flip(row)} />;
}
