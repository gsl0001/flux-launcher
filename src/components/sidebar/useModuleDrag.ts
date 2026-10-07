import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { useMotionValue } from "framer-motion";

import type { SidebarEntry } from "../../lib/commands";
import { moveModule } from "../../lib/sidebarModules";

/** How far a pressed module must move in edit mode before it is being dragged. */
const DRAG_THRESHOLD = 4;

export interface ModuleDragOptions {
  /** The grid, which cells are measured from (`offsetLeft`), so `relative`. */
  grid: RefObject<HTMLElement | null>;
  /** Every cell by module id; each carries `data-module-id`. */
  cells: RefObject<Map<string, HTMLElement>>;
  /** The order a drag starts from. */
  base: () => SidebarEntry[];
  /** A drop that moved something: the new order, and the module dragged. */
  onDrop: (order: SidebarEntry[], id: string) => void;
}

/**
 * Edit mode's drag: a press on a module that travels `DRAG_THRESHOLD` lifts it,
 * the module under the pointer takes its place, and the release saves the new
 * order. One drag at a time, by pointer id; the column decides when a press
 * may start one.
 */
export function useModuleDrag({ grid, cells, base, onDrop }: ModuleDragOptions) {
  /** The live order while a module is dragged; `null` otherwise. */
  const [order, setOrder] = useState<SidebarEntry[] | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const x = useMotionValue(0);
  const y = useMotionValue(0);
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
  /** Read at call time, so `cancel` is stable and the column's Esc effect
   *  does not re-subscribe on every render. */
  const caller = useRef({ base, onDrop });
  useLayoutEffect(() => {
    caller.current = { base, onDrop };
  });
  /** The live order, written synchronously with every reorder. A release can
   *  arrive before React has committed the last pointermove's reorder, and
   *  `order` (the state) is then a render behind: dropping it snapped the
   *  module back. A ref set in a `setOrder` updater would lag the same way,
   *  since updaters run at render, so the order is computed here instead. */
  const live = useRef<SidebarEntry[] | null>(null);
  const setLive = (next: SidebarEntry[] | null) => {
    live.current = next;
    setOrder(next);
  };

  /** Ends a drag: drops `drop` if a drag was under way, puts everything back
   *  otherwise. A press that never became a drag drops nothing. Whatever
   *  ended, nothing is left lifted. */
  const end = useCallback(
    (drop: SidebarEntry[] | null) => {
      const d = drag.current;
      drag.current = null;
      lastTarget.current = null;
      if (drop && d?.active) caller.current.onDrop(drop, d.id);
      live.current = null;
      setOrder(null);
      setDragId(null);
      x.set(0);
      y.set(0);
    },
    [x, y],
  );
  const cancel = useCallback(() => end(null), [end]);
  const isActive = useCallback(() => drag.current?.active === true, []);

  /** Puts the dragged cell under the pointer, measured from its current slot:
   *  `offsetLeft` ignores the transform, so this holds as the slot changes. */
  const follow = () => {
    const d = drag.current;
    const el = d ? cells.current.get(d.id) : undefined;
    const box = grid.current?.getBoundingClientRect();
    if (!d || !el || !box) return;
    x.set(pointer.current.x - d.grabX - box.left - el.offsetLeft);
    y.set(pointer.current.y - d.grabY - box.top - el.offsetTop);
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
    const list = live.current ?? caller.current.base();
    const from = list.findIndex((e) => e.id === d.id);
    const to = list.findIndex((e) => e.id === target);
    if (from !== -1 && to !== -1 && from !== to) setLive(moveModule(list, from, to));
  };

  const down = (e: ReactPointerEvent<HTMLElement>, id: string) => {
    // One drag at a time: a second pointer is ignored, and this pointer's own
    // earlier press, whose release went missing, is dropped first.
    if (drag.current) {
      if (drag.current.pointerId !== e.pointerId) return;
      end(null);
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

  const move = (e: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointerId) return;
    // A mouse moving with no button down lost its release to a gap or outside
    // the column: drop where it is.
    if (e.pointerType === "mouse" && e.buttons === 0) {
      end(live.current);
      return;
    }
    pointer.current = { x: e.clientX, y: e.clientY };
    if (!d.active) {
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < DRAG_THRESHOLD) return;
      d.active = true;
      setDragId(d.id);
      setLive(caller.current.base());
    }
    follow();
    retarget();
  };

  const up = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.pointerId === drag.current?.pointerId) end(live.current);
  };

  const cancelPointer = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.pointerId === drag.current?.pointerId) end(null);
  };

  return { order, dragId, x, y, isActive, cancel, down, move, up, cancelPointer };
}
