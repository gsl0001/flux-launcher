import { useMemo } from "react";

import type { FluxConfig } from "../../lib/commands";
import type { UseConfig } from "../../lib/useConfig";
import { needsFor, resolveLayout, splitModuleId, type Placed } from "../../lib/sidebarModules";
import { SidebarDataProvider, useSidebarData } from "./SidebarData";
import { ActionModule } from "./modules/ActionModule";
import { MediaModule } from "./modules/MediaModule";
import { NetworkModule } from "./modules/NetworkModule";
import { RingModule } from "./modules/RingModule";
import { ToggleModule } from "./modules/ToggleModule";
import { ToolModule } from "./modules/ToolModule";
import { VolumeModule } from "./modules/VolumeModule";

/** How much of the grid each size covers. */
const SPAN = { small: "", wide: "col-span-2", large: "col-span-2 row-span-2" } as const;

/** `Card`'s surface without its backdrop blur: two dozen blurred modules would
 *  each re-sample the desktop behind the overlay, where three cards used to. */
const MODULE_SURFACE = { background: "var(--panel-bg)", borderColor: "var(--panel-border)" };

/** Four columns whose rows are as tall as a column is wide, so a small module
 *  is square; `cqw` because the column's width is fluid. Eight columns on a
 *  short screen, where the column runs full width. `relative` so a cell's
 *  `offsetLeft` is measured from the grid (the drag uses it). */
const GRID =
  "relative grid grid-cols-4 gap-2 [grid-auto-rows:calc((100cqw_-_1.5rem)/4)] short:grid-cols-8 short:[grid-auto-rows:calc((100cqw_-_3.5rem)/8)]";

export interface SidebarProps {
  config: FluxConfig;
  /** `useConfig().update`, App's one write queue. */
  onUpdate: UseConfig["update"];
  onOpenSettings: () => void;
  onOpenClipboard: () => void;
}

/**
 * The overlay's right column: modules on a grid, in the order and at the sizes
 * the config says (spec: docs/superpowers/specs/2026-10-02-sidebar-control-center-design.md).
 */
export function Sidebar(props: SidebarProps) {
  const needs = useMemo(() => needsFor(props.config.sidebar), [props.config.sidebar]);
  return (
    <SidebarDataProvider needs={needs}>
      <Column {...props} />
    </SidebarDataProvider>
  );
}

function Column({ config, onOpenSettings, onOpenClipboard }: SidebarProps) {
  const { toggles } = useSidebarData();
  const placed = resolveLayout(config.sidebar, toggles, config.quick_toggles);

  return (
    <div className="@container">
      <div role="list" aria-label="Controls" className={GRID}>
        {placed.map((p) => (
          <div
            key={p.id}
            role="listitem"
            data-flux-surface=""
            data-module-id={p.id}
            className={`relative rounded-2xl border ${SPAN[p.size]}`}
            style={MODULE_SURFACE}
          >
            <ModuleBody placed={p} onOpenSettings={onOpenSettings} onOpenClipboard={onOpenClipboard} />
          </div>
        ))}
      </div>
    </div>
  );
}

function ModuleBody({
  placed,
  onOpenSettings,
  onOpenClipboard,
}: {
  placed: Placed;
  onOpenSettings: () => void;
  onOpenClipboard: () => void;
}) {
  const { kind, rest } = splitModuleId(placed.id);
  switch (kind) {
    case "tool":
      return (
        <ToolModule
          tool={rest}
          size={placed.size}
          onOpenSettings={onOpenSettings}
          onOpenClipboard={onOpenClipboard}
        />
      );
    case "ring":
      return <RingModule ring={rest} size={placed.size} />;
    case "network":
      return <NetworkModule />;
    case "action":
      return <ActionModule action={rest} size={placed.size} />;
    case "toggle":
      return <ToggleModule toggleId={rest} label={placed.spec.label} size={placed.size} />;
    case "media":
      return <MediaModule size={placed.size} />;
    case "volume":
      return <VolumeModule />;
    default:
      return null;
  }
}

export default Sidebar;
