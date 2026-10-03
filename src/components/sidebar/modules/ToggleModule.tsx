import type { ModuleSize } from "../../../lib/commands";
import { useSidebarData } from "../SidebarData";
import { ActionTile, ToggleTile, glyphFor } from "../tiles";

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
    return (
      <ActionTile
        size={size}
        label={`${label}, loading`}
        caption={label}
        d={glyphFor(toggleId)}
        disabled
        onClick={() => {}}
      />
    );
  }
  return <ToggleTile row={row} size={size} onFlip={() => void flip(row)} />;
}
