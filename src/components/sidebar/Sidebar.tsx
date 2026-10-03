import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { motion, useMotionValue, useReducedMotion } from "framer-motion";

import { useMotion } from "../../lib/MotionProvider";
import { useRefresh, useVisibility } from "../../lib/RefreshProvider";
import type { FluxConfig, SidebarEntry } from "../../lib/commands";
import type { UseConfig } from "../../lib/useConfig";
import {
  addModule,
  available,
  cycleSize,
  entriesOf,
  moveModule,
  needsFor,
  removeModule,
  resolveLayout,
  sameLayout,
  splitModuleId,
  toSaved,
  type Placed,
} from "../../lib/sidebarModules";
import { SidebarDataProvider, useSidebarData } from "./SidebarData";
import { SidebarGallery } from "./SidebarGallery";
import { ActionModule } from "./modules/ActionModule";
import { MediaModule } from "./modules/MediaModule";
import { NetworkModule } from "./modules/NetworkModule";
import { RingModule } from "./modules/RingModule";
import { ToggleModule } from "./modules/ToggleModule";
import { ToolModule } from "./modules/ToolModule";
import { VolumeModule } from "./modules/VolumeModule";

/**
 * The overlay's right column: modules on a grid, arranged by the user the way
 * iOS Control Center is (spec:
 * docs/superpowers/specs/2026-10-02-sidebar-control-center-design.md).
 *
 * Edit mode is entered with the Edit button, a right-click, or a long press on
 * any module. In it modules wiggle and do nothing when pressed; a badge removes
 * one, another cycles its size, and the keyboard does both (AX-8). Every edit is
 * saved at once, so leaving — Done, Esc, or the overlay hiding — loses nothing.
 */

/** How much of the grid each size covers. */
const SPAN = { small: "", wide: "col-span-2", large: "col-span-2 row-span-2" } as const;

/** A module's tile: the same lift the old Tools tiles had. Plain classes, not
 *  the `data-flux-surface` panel recipe — `.flux-sheet` flattens every surface
 *  inside it. The column's root is the one surface, for click-away. */
const TILE = "border border-white/10 bg-white/5";

/** Four columns whose rows are as tall as a column is wide, so a small module
 *  is square; `cqw` because the column's width is fluid. Eight columns on a
 *  short screen, where the column runs full width. `relative` so a cell's
 *  `offsetLeft` is measured from the grid (the drag uses it). */
const GRID =
  "relative grid grid-cols-4 gap-2 [grid-auto-rows:calc((100cqw_-_1.5rem)/4)] short:grid-cols-8 short:[grid-auto-rows:calc((100cqw_-_3.5rem)/8)]";

/** How long a press must be held to enter edit mode, and how far it may
 *  wander before it is a drag rather than a press. */
const LONG_PRESS_MS = 500;
const LONG_PRESS_SLOP = 8;
/** How far a pressed module must move in edit mode before it is being dragged. */
const DRAG_THRESHOLD = 4;

/** A press that began in a module's own transient UI — the volume slider, its
 *  popover (`data-flux-popover`), or a confirm dialog, which React portals out
 *  but still bubbles through the cell — is about that UI, never a long press or
 *  right-click on the module. */
const fromTransientUi = (e: { currentTarget: Element; target: EventTarget }) =>
  !e.currentTarget.contains(e.target as Node) ||
  (e.target as Element).closest?.("input, [data-flux-popover]") != null;

export interface SidebarProps {
  config: FluxConfig;
  /** `useConfig().update`, App's one write queue. */
  onUpdate: UseConfig["update"];
  onOpenSettings: () => void;
  onOpenClipboard: () => void;
}

export function Sidebar(props: SidebarProps) {
  const needs = useMemo(() => needsFor(props.config.sidebar), [props.config.sidebar]);
  return (
    <SidebarDataProvider needs={needs}>
      <Column {...props} />
    </SidebarDataProvider>
  );
}

function Column({ config, onUpdate, onOpenSettings, onOpenClipboard }: SidebarProps) {
  const { toggles } = useSidebarData();
  const refreshKey = useRefresh();
  const visible = useVisibility();
  const reduceMotion = useReducedMotion();
  const { layoutTransition } = useMotion();
  const [editing, setEditing] = useState(false);
  const [galleryOpen, setGalleryOpen] = useState(false);
  /** The list just written, drawn until the last save in flight settles, so a
   *  second key press builds on the first rather than on the stale config.
   *  Not until the config changes: `useConfig` queues its writes, so an earlier
   *  save's config lands while a later one still waits. */
  const [pending, setPending] = useState<SidebarEntry[] | null>(null);
  /** The live order while a module is dragged; `null` otherwise. */
  const [order, setOrder] = useState<SidebarEntry[] | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const dragX = useMotionValue(0);
  const dragY = useMotionValue(0);
  const latestSave = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(editing);
  const cells = useRef(new Map<string, HTMLElement>());
  const focusAfter = useRef<string | null>(null);
  const restoreAddFocus = useRef(false);
  const press = useRef<{ x: number; y: number; timer: number } | null>(null);
  const drag = useRef<{
    id: string;
    pointerId: number;
    x: number;
    y: number;
    grabX: number;
    grabY: number;
    active: boolean;
  } | null>(null);
  const pointer = useRef({ x: 0, y: 0 });
  /** The module the dragged one last swapped with, so a swap does not undo
   *  itself while that module is still sliding out from under the pointer. */
  const lastTarget = useRef<string | null>(null);

  const saved = pending ?? config.sidebar;
  const settled = resolveLayout(saved, toggles, config.quick_toggles);
  const placed = order ? resolveLayout(order, toggles, config.quick_toggles) : settled;

  /** A never-arranged column draws every toggle once they load; editing it
   *  before then would save a layout without them, so edit mode waits. */
  const canEdit = saved.length > 0 || toggles !== null;
  /** Cells re-measure only when the arrangement changes, not on every poll. */
  const layoutKey = placed.map((p) => `${p.id}:${p.size}`).join("|");
  /** The module that takes a removed one's place, for focus. */
  const neighbourOf = (index: number) => placed[index + 1]?.id ?? placed[index - 1]?.id ?? null;
  /** Never drawn over a column that has left edit mode, even for the render
   *  before the effect below resets `galleryOpen`. While it is drawn, the
   *  column behind it is inert. */
  const sheetOpen = editing && galleryOpen;
  /** Closing without adding; an add focuses the new module instead. */
  const closeGallery = () => {
    restoreAddFocus.current = true;
    setGalleryOpen(false);
  };

  // The overlay hiding leaves edit mode at once, so the jiggle does not run in
  // a window nobody can see and the next showing never paints a frame of it;
  // every edit is already saved. The showing resets it too, for a hide and a
  // show that land in one render and so never draw `visible` false.
  useEffect(() => {
    if (!visible) setEditing(false);
  }, [visible]);
  useEffect(() => setEditing(false), [refreshKey]);

  // KB-10: edit mode is a layer above the query, and the gallery a layer above
  // edit mode, so Esc peels them in that order before it can reach the search
  // field or App's dismissal. Capture phase on window runs ahead of both. An
  // Esc pressed in a field outside the column is that field's, so the search
  // layers still get it. A drag in progress is cancelled first of all.
  useEffect(() => {
    if (!editing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const target = e.target as Node | null;
      if (target !== document.body && !root.current?.contains(target)) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (drag.current?.active) endDrag(false);
      else if (galleryOpen) closeGallery();
      else setEditing(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [editing, galleryOpen]);

  // Leaving edit mode (the overlay hiding mid-drag, say) cancels a drag, so a
  // later release does not drop it.
  useEffect(() => {
    if (!editing) {
      setGalleryOpen(false);
      endDrag(false);
    }
  }, [editing]);

  // Focus survives the switch: on the way in a module's own control turns
  // inert, so its cell takes focus; on the way out the cells stop taking
  // focus, so Edit does.
  useLayoutEffect(() => {
    if (editing === wasEditing.current) return;
    wasEditing.current = editing;
    const active = document.activeElement;
    if (editing) {
      const owner = active?.closest<HTMLElement>("[data-module-id]");
      if (owner && owner !== active && grid.current?.contains(owner)) owner.focus();
    } else if (active === document.body || (active && grid.current?.contains(active))) {
      editButton.current?.focus();
    }
  }, [editing]);

  // After an edit, focus follows the module that moved or was just added, or
  // the one that took a removed module's place.
  useLayoutEffect(() => {
    const id = focusAfter.current;
    if (!id) return;
    focusAfter.current = null;
    cells.current.get(id)?.focus();
  });

  // Closing the gallery without adding puts the keyboard back on Add control.
  // Here rather than in the close handler: until this render the column was
  // inert, and inert content takes no focus.
  useLayoutEffect(() => {
    if (galleryOpen || !restoreAddFocus.current) return;
    restoreAddFocus.current = false;
    addButton.current?.focus();
  });

  const cancelPress = () => {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
  };
  useEffect(() => cancelPress, []);

  const save = (edited: SidebarEntry[], focus: string | null = null) => {
    if (!canEdit) return;
    // An edit that changed nothing (Left on the first module, a drop back where
    // it started) writes nothing, and leaves a never-arranged column that way.
    // Against `settled`, not `placed`: a drop's order is what `placed` draws.
    if (sameLayout(edited, entriesOf(settled))) return;
    const next = toSaved(edited, saved, settled);
    focusAfter.current = focus;
    setPending(next);
    // `update` never rejects; a failed save has already rolled the config back,
    // so clearing draws that.
    const seq = ++latestSave.current;
    void onUpdate({ sidebar: next }).then(() => {
      if (seq === latestSave.current) setPending(null);
    });
  };

  /** Ends a drag: saves the new order on a drop, puts everything back on a
   *  cancel. A press that never became a drag saves nothing. Whatever ended,
   *  nothing is left lifted. */
  const endDrag = (commit: boolean) => {
    const d = drag.current;
    drag.current = null;
    lastTarget.current = null;
    if (commit && d?.active && order) save(order, d.id);
    setOrder(null);
    setDragId(null);
    dragX.set(0);
    dragY.set(0);
  };

  /** Puts the dragged cell under the pointer, measured from its current slot:
   *  `offsetLeft` ignores the transform, so this holds as the slot changes. */
  const follow = () => {
    const d = drag.current;
    const el = d ? cells.current.get(d.id) : undefined;
    const box = grid.current?.getBoundingClientRect();
    if (!d || !el || !box) return;
    dragX.set(pointer.current.x - d.grabX - box.left - el.offsetLeft);
    dragY.set(pointer.current.y - d.grabY - box.top - el.offsetTop);
  };

  // A reorder moves the dragged cell's slot; re-anchor it before paint.
  useLayoutEffect(() => {
    if (!dragId) return;
    const d = drag.current;
    const el = cells.current.get(dragId);
    // A forward move re-inserts the dragged node, which releases capture in
    // Chromium; without it, a pointer that outruns the cell loses the drag.
    if (d && el?.hasPointerCapture && !el.hasPointerCapture(d.pointerId)) {
      try {
        el.setPointerCapture(d.pointerId);
      } catch {
        // The pointer went up meanwhile; a mouse's next move drops the drag.
      }
    }
    follow();
  }, [order, dragId]);

  /** The module under the pointer takes the dragged one's place. */
  const retarget = () => {
    const d = drag.current;
    if (!d) return;
    const under = (document.elementsFromPoint?.(pointer.current.x, pointer.current.y) ?? [])
      .map((el) => el.closest<HTMLElement>("[data-module-id]"))
      .find((el) => el !== null && el.dataset.moduleId !== d.id);
    const target = under?.dataset.moduleId ?? null;
    if (target === lastTarget.current) return;
    lastTarget.current = target;
    if (!target) return;
    setOrder((current) => {
      const list = current ?? entriesOf(settled);
      const from = list.findIndex((e) => e.id === d.id);
      const to = list.findIndex((e) => e.id === target);
      return from === -1 || to === -1 || from === to ? list : moveModule(list, from, to);
    });
  };

  const onCellKeyDown = (e: ReactKeyboardEvent<HTMLElement>, index: number, p: Placed) => {
    // `sheetOpen`: the cell is inert behind the gallery; a key that reaches it
    // anyway is not an edit. Nor is one pressed mid-drag: the drop would undo it.
    if (!editing || sheetOpen || dragId !== null || e.target !== e.currentTarget) return;
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    // Only a move repeats while held; a held Delete would empty the column.
    if (e.repeat && !e.key.startsWith("Arrow")) return;
    const entries = entriesOf(placed);
    const move = (to: number) => {
      if (to >= 0 && to < entries.length) save(moveModule(entries, index, to), p.id);
    };
    switch (e.key) {
      case "ArrowLeft":
      case "ArrowUp":
        move(index - 1);
        break;
      case "ArrowRight":
      case "ArrowDown":
        move(index + 1);
        break;
      case "Delete":
      case "Backspace":
        save(removeModule(entries, p.id), neighbourOf(index));
        break;
      case "s":
      case "S":
        if (p.spec.sizes.length > 1) save(cycleSize(entries, p.id, p.spec), p.id);
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  const onCellPointerDown = (e: ReactPointerEvent<HTMLElement>, id: string) => {
    // `> 0` rather than `!== 0`: an event with no button is the primary one.
    if (e.button > 0 || fromTransientUi(e)) return;
    if (!editing) {
      if (!canEdit) return;
      cancelPress();
      press.current = {
        x: e.clientX,
        y: e.clientY,
        timer: window.setTimeout(() => {
          press.current = null;
          setEditing(true);
        }, LONG_PRESS_MS),
      };
      return;
    }
    // The grid is inert behind the gallery; a press that reaches it anyway is
    // not a drag.
    if (sheetOpen || (e.target as HTMLElement).closest("[data-edit-control]")) return;
    // One drag at a time: a second pointer is ignored, and this pointer's own
    // earlier press, whose release went missing, is dropped first.
    if (drag.current) {
      if (drag.current.pointerId !== e.pointerId) return;
      endDrag(false);
    }
    const el = e.currentTarget;
    const box = grid.current?.getBoundingClientRect();
    if (!box) return;
    // Captured so the drag survives the pointer leaving the column.
    el.setPointerCapture?.(e.pointerId);
    drag.current = {
      id,
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      // From the slot, as `follow` measures, so the jiggle's tilt cannot skew it.
      grabX: e.clientX - box.left - el.offsetLeft,
      grabY: e.clientY - box.top - el.offsetTop,
      active: false,
    };
  };

  const onCellPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const p = press.current;
    if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > LONG_PRESS_SLOP) cancelPress();

    const d = drag.current;
    if (!d || e.pointerId !== d.pointerId) return;
    // A mouse moving with no button down lost its release to a gap or outside
    // the column: drop where it is.
    if (e.pointerType === "mouse" && e.buttons === 0) {
      endDrag(true);
      return;
    }
    pointer.current = { x: e.clientX, y: e.clientY };
    if (!d.active) {
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < DRAG_THRESHOLD) return;
      d.active = true;
      setDragId(d.id);
      setOrder(entriesOf(settled));
    }
    follow();
    retarget();
  };

  return (
    <div
      ref={root}
      data-flux-surface=""
      // Tells layers that take Esc from anywhere (add-mode) to leave this press to the column.
      data-flux-esc-layer={editing ? "" : undefined}
      className="group/side relative flex min-h-0 flex-col gap-2"
    >
      <div className="flex justify-end" inert={sheetOpen}>
        <button
          ref={editButton}
          type="button"
          aria-label={editing ? "Done editing controls" : "Edit controls"}
          disabled={!editing && !canEdit}
          title={!editing && !canEdit ? "Waiting for the quick toggles to load" : undefined}
          onClick={() => setEditing((on) => !on)}
          className={`inline-flex min-h-6 items-center rounded-full px-2.5 py-0.5 text-xs font-medium transition focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] ${
            editing
              ? "bg-[var(--accent)] text-white"
              : "text-[var(--text-tertiary)] opacity-0 hover:text-[var(--text-primary)] group-hover/side:opacity-100"
          }`}
        >
          {editing ? "Done" : "Edit"}
        </button>
      </div>

      <div className="@container" inert={sheetOpen}>
        <div
          ref={grid}
          role="list"
          aria-label="Controls"
          className={GRID}
          // In edit mode a click on the gaps between modules leaves edit mode,
          // as a tap on empty space does on iOS.
          // AX-9: the gaps take no focus; Esc does the same job.
          data-flux-key-equivalent="Escape"
          onClick={(e) => {
            if (editing && e.target === e.currentTarget) setEditing(false);
          }}
        >
          {placed.map((p, index) => {
            const dragged = p.id === dragId;
            return (
              <motion.div
                key={p.id}
                // `position`: a size change jumps rather than stretching the
                // content; only the slide to a new place animates, on the
                // user's motion preset. The dragged cell follows the pointer.
                layout={reduceMotion || dragged ? false : "position"}
                layoutDependency={layoutKey}
                transition={layoutTransition}
                ref={(el: HTMLDivElement | null) => {
                  if (el) cells.current.set(p.id, el);
                  else cells.current.delete(p.id);
                }}
                role="listitem"
                tabIndex={editing ? 0 : undefined}
                aria-label={
                  editing
                    ? `${p.spec.label}, ${p.size}. Arrow keys move it, Delete removes it, S changes its size.`
                    : undefined
                }
                data-module-id={p.id}
                onKeyDown={(e) => onCellKeyDown(e, index, p)}
                onContextMenu={(e) => {
                  if (fromTransientUi(e)) return;
                  e.preventDefault();
                  if (canEdit) setEditing(true);
                }}
                onPointerDown={(e) => onCellPointerDown(e, p.id)}
                onPointerMove={onCellPointerMove}
                onPointerUp={(e) => {
                  cancelPress();
                  if (e.pointerId === drag.current?.pointerId) endDrag(true);
                }}
                onPointerCancel={(e) => {
                  cancelPress();
                  if (e.pointerId === drag.current?.pointerId) endDrag(false);
                }}
                onPointerLeave={cancelPress}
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
                  x: dragged ? dragX : 0,
                  y: dragged ? dragY : 0,
                }}
              >
                <div className="h-full w-full" inert={editing}>
                  <ModuleBody
                    placed={p}
                    onOpenSettings={onOpenSettings}
                    onOpenClipboard={onOpenClipboard}
                  />
                </div>
                {editing && !dragged && (
                  <EditBadges
                    placed={p}
                    onRemove={() => save(removeModule(entriesOf(placed), p.id), neighbourOf(index))}
                    onResize={() => save(cycleSize(entriesOf(placed), p.id, p.spec))}
                  />
                )}
              </motion.div>
            );
          })}
          {editing && (
            <div role="listitem" className="col-span-2">
              <button
                ref={addButton}
                type="button"
                onClick={() => setGalleryOpen(true)}
                className="flex h-full w-full items-center justify-center gap-1.5 rounded-2xl border border-dashed border-white/20 text-xs text-[var(--text-secondary)] transition hover:bg-white/5 hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
              >
                <svg viewBox="0 0 12 12" aria-hidden="true" className="h-3 w-3">
                  <path d="M6 2v8M2 6h8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                </svg>
                Add control
              </button>
            </div>
          )}
        </div>
      </div>

      {sheetOpen && (
        <SidebarGallery
          specs={available(placed, toggles ?? [])}
          loadingToggles={toggles === null}
          onAdd={(spec) => {
            save(addModule(entriesOf(placed), spec), spec.id);
            setGalleryOpen(false);
          }}
          onClose={closeGallery}
        />
      )}
    </div>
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

export default Sidebar;
