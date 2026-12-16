import type { HTMLAttributes, Ref } from "react";
import { motion, type MotionValue, type Transition } from "framer-motion";

import { splitModuleId, type Placed } from "../../lib/sidebarModules";
import { ActionModule } from "./modules/ActionModule";
import { MediaModule } from "./modules/MediaModule";
import { NetworkModule } from "./modules/NetworkModule";
import { RingModule } from "./modules/RingModule";
import { ToggleModule } from "./modules/ToggleModule";
import { ToolModule } from "./modules/ToolModule";
import { VolumeModule } from "./modules/VolumeModule";

/** How much of the grid each size covers. */
const SPAN = { small: "", wide: "col-span-2", large: "col-span-2 row-span-2" } as const;

/** A module's tile: the same lift the old Tools tiles had. Plain classes, not
 *  the `data-flux-surface` panel recipe — `.flux-sheet` flattens every surface
 *  inside it. The column's root is the one surface, for click-away. */
const TILE = "flux-tile-frame border border-white/10 bg-white/5";

/** The column's handlers: edit-mode keys, right-click, long press and drag. */
type CellEvents = Pick<
  HTMLAttributes<HTMLDivElement>,
  | "onKeyDown"
  | "onContextMenu"
  | "onPointerDown"
  | "onPointerMove"
  | "onPointerUp"
  | "onPointerCancel"
  | "onPointerLeave"
>;

interface ModuleCellProps extends CellEvents {
  ref: Ref<HTMLDivElement>;
  placed: Placed;
  /** Its place in the column, which staggers the jiggle. */
  index: number;
  editing: boolean;
  /** Lifted by a drag: it follows the pointer by `x`/`y` rather than sliding. */
  dragged: boolean;
  x: MotionValue<number>;
  y: MotionValue<number>;
  /** Changes only with the arrangement, so cells re-measure only then. */
  layoutKey: string;
  /** From the column: framer reads it once per component, at mount, so cells
   *  added later would otherwise disagree with the rest. */
  reduceMotion: boolean | null;
  transition: Transition;
  onRemove: () => void;
  onResize: () => void;
  onOpenSettings: () => void;
  onOpenClipboard: () => void;
}

/** One module on the grid: its body, and in edit mode the jiggle and badges. */
export function ModuleCell({
  ref,
  placed: p,
  index,
  editing,
  dragged,
  x,
  y,
  layoutKey,
  reduceMotion,
  transition,
  onRemove,
  onResize,
  onOpenSettings,
  onOpenClipboard,
  ...events
}: ModuleCellProps) {
  return (
    <motion.div
      // `position`: a size change jumps rather than stretching the
      // content; only the slide to a new place animates, on the
      // user's motion preset. The dragged cell follows the pointer.
      layout={reduceMotion || dragged ? false : "position"}
      layoutDependency={layoutKey}
      transition={transition}
      ref={ref}
      role="listitem"
      tabIndex={editing ? 0 : undefined}
      aria-label={
        editing
          ? `${p.spec.label}, ${p.size}. Arrow keys move it, Delete removes it, S changes its size.`
          : undefined
      }
      data-module-id={p.id}
      data-lpart="module"
      data-size={p.size}
      {...events}
      // In edit mode a press is about the module, never for it:
      // nothing inside runs, the edit badges excepted.
      onClickCapture={(e) => {
        if (!editing || (e.target as HTMLElement).closest("[data-edit-control]")) return;
        e.preventDefault();
        e.stopPropagation();
      }}
      className={`relative rounded-2xl ${TILE} ${SPAN[p.size]} ${
        dragged
          ? "z-20 cursor-grabbing touch-none shadow-2xl"
          : editing
            ? "flux-jiggle cursor-grab touch-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
            : ""
      }`}
      // Staggered so the column does not rock in lockstep.
      style={{
        animationDelay: `${(index % 5) * -70}ms`,
        x: dragged ? x : 0,
        y: dragged ? y : 0,
      }}
    >
      <div className="relative h-full w-full" inert={editing}>
        <ModuleBody placed={p} onOpenSettings={onOpenSettings} onOpenClipboard={onOpenClipboard} />
      </div>
      {editing && !dragged && <EditBadges placed={p} onRemove={onRemove} onResize={onResize} />}
    </motion.div>
  );
}

/** The minus badge at the top left, and the size badge at the bottom right for
 *  a module with more than one size. */
function EditBadges({
  placed,
  onRemove,
  onResize,
}: {
  placed: Placed;
  onRemove: () => void;
  onResize: () => void;
}) {
  const { label } = placed.spec;
  return (
    <>
      <button
        type="button"
        data-edit-control=""
        aria-label={`Remove ${label}`}
        title={`Remove ${label}`}
        onClick={onRemove}
        className="absolute -top-2 -left-2 z-10 flex h-6 w-6 items-center justify-center rounded-full border border-white/20 bg-[var(--popover)] text-[var(--text-primary)] hover:bg-[var(--danger-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
      >
        <svg viewBox="0 0 12 12" aria-hidden="true" className="h-2.5 w-2.5">
          <path d="M2.5 6h7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      </button>
      {placed.spec.sizes.length > 1 && (
        <button
          type="button"
          data-edit-control=""
          aria-label={`Change size of ${label}, now ${placed.size}`}
          title="Change size"
          onClick={onResize}
          className="absolute -right-1 -bottom-1 z-10 flex h-6 w-6 items-center justify-center rounded-full border border-white/20 bg-[var(--popover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
        >
          <svg viewBox="0 0 12 12" fill="none" aria-hidden="true" className="h-2.5 w-2.5">
            <path
              d="M7 2.5h2.5V5M5 9.5H2.5V7M9.5 2.5 6.5 5.5M2.5 9.5l3-3"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      )}
    </>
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
