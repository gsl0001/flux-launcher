import { useEffect, useMemo, useRef, useState } from "react";
import { Reorder, useDragControls } from "framer-motion";

import AppIcon from "../AppIcon";
import AppPicker from "./AppPicker";
import Card from "../Card";
import { useMotion } from "../../lib/MotionProvider";
import { MAX_PINS } from "../../lib/limits";
import type { AppEntry, FluxConfig } from "../../lib/commands";
import type { UseConfig } from "../../lib/useConfig";

/** "…\Start Menu\Programs\Foo.lnk" → "Foo", for pins that left the index. */
const basename = (path: string) =>
  path.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, "") || path;

interface PinsProps {
  config: FluxConfig;
  update: UseConfig["update"];
  apps: AppEntry[];
}

/**
 * The pinned-app editor: drag to reorder, remove, and add from the index.
 *
 * Order is held locally while a drag is in flight and only written when the
 * user lets go. `onReorder` fires on every crossing, and persisting each one
 * would put a dozen saves on the queue for one drag — and make the row jump as
 * the optimistic config came back mid-gesture.
 */
export function Pins({ config, update, apps }: PinsProps) {
  const [order, setOrder] = useState(config.pins);
  // Read when the drag ends rather than closed over at render, so the write
  // cannot miss a crossing that landed after the row last rendered.
  const orderRef = useRef(order);
  orderRef.current = order;

  // A rejected save rolls `config.pins` back, and a pin can also be added from
  // the overlay while Settings is open; either way the list on screen follows
  // what was actually committed rather than the last thing dragged.
  useEffect(() => setOrder(config.pins), [config.pins]);

  const byPath = useMemo(() => new Map(apps.map((app) => [app.path, app])), [apps]);

  const remove = (path: string) => {
    void update({ pins: config.pins.filter((pin) => pin !== path) });
  };

  const move = (from: number, step: number) => {
    const to = from + step;
    if (to < 0 || to >= config.pins.length) return;
    const next = [...config.pins];
    [next[from], next[to]] = [next[to], next[from]];
    void update({ pins: next });
  };

  return (
    <div className="flex flex-col gap-4">
      <Card
        title="Pinned apps"
        action={
          <span className="text-xs text-[var(--text-tertiary)]">
            {config.pins.length === 0 ? "None yet" : "Drag to reorder"}
          </span>
        }
      >
        {config.pins.length === 0 ? (
          <p className="text-sm text-[var(--text-secondary)]">
            Nothing pinned. Add an app below and it lands on the overlay grid.
          </p>
        ) : (
          <Reorder.Group
            axis="y"
            values={order}
            onReorder={setOrder}
            className="flex flex-col gap-2"
          >
            {order.map((path, index) => (
              <PinRow
                key={path}
                path={path}
                index={index}
                last={order.length - 1}
                app={byPath.get(path) ?? null}
                onCommit={() => void update({ pins: orderRef.current })}
                onMove={(step) => move(index, step)}
                onRemove={() => remove(path)}
              />
            ))}
          </Reorder.Group>
        )}
      </Card>

      <Card title="Add a pin">
        <AppPicker
          apps={apps}
          chosen={config.pins}
          label="Search for an app to pin"
          full={
            config.pins.length >= MAX_PINS
              ? `All ${MAX_PINS} slots are taken — remove a pin to add another.`
              : undefined
          }
          onAdd={(path) =>
            void update({ pins: [...config.pins, path].slice(0, MAX_PINS) })
          }
        />
      </Card>
    </div>
  );
}

function PinRow({
  path,
  index,
  last,
  app,
  onCommit,
  onMove,
  onRemove,
}: {
  path: string;
  index: number;
  last: number;
  app: AppEntry | null;
  onCommit: () => void;
  onMove: (step: number) => void;
  onRemove: () => void;
}) {
  const { layoutTransition } = useMotion();
  // Dragging is started from the handle only, so the row's buttons stay
  // clickable instead of every press being read as the start of a drag.
  const controls = useDragControls();
  const name = app?.name ?? basename(path);

  return (
    <Reorder.Item
      value={path}
      dragListener={false}
      dragControls={controls}
      onDragEnd={onCommit}
      // `Reorder.Item` turns `layout` on for us, but leaves it on framer's
      // default spring, which runs well past the 250ms the overlay holds every
      // other transition to. This is the same curve the pinned grid slides its
      // tiles on, so a reorder reads the same in both places — including the
      // one driven by the ↑/↓ buttons rather than by a drag.
      transition={layoutTransition}
      className={`flex items-center gap-3 rounded-xl border border-white/10 bg-white/5 px-3 py-2 ${
        app ? "" : "opacity-45"
      }`}
    >
      <span
        aria-hidden="true"
        onPointerDown={(e) => controls.start(e)}
        // AX-9: the glyph alone drew a 20 px box against the running app, so
        // the handle is widened to the 24 px floor rather than left at its
        // text width.
        className="inline-flex min-w-6 cursor-grab select-none justify-center px-1 text-[var(--text-tertiary)]"
      >
        ⠿
      </span>

      {/* The slot number, which is also the Alt digit the overlay launches it
          with — a key, so it takes the data face. */}
      <span className="w-4 shrink-0 text-right font-mono text-[11px] tabular-nums text-[var(--text-tertiary)]">
        {index + 1}
      </span>

      <AppIcon name={name} icon={app?.icon ?? null} size={24} />

      <span className="flux-title min-w-0 flex-1 truncate text-sm text-[var(--text-primary)]">
        {name}
        {!app && (
          <span className="ml-2 text-[10px] uppercase text-[var(--danger-text)]">missing</span>
        )}
      </span>

      {/* The keyboard route to reordering; the drag handle is pointer-only. */}
      <button
        type="button"
        aria-label={`Move ${name} up`}
        disabled={index === 0}
        onClick={() => onMove(-1)}
        className="inline-flex min-h-6 min-w-6 items-center justify-center rounded-md px-1.5 py-1 text-xs text-[var(--text-secondary)] transition hover:bg-white/10 hover:text-[var(--text-primary)] disabled:opacity-25 disabled:hover:bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
      >
        ↑
      </button>
      <button
        type="button"
        aria-label={`Move ${name} down`}
        disabled={index === last}
        onClick={() => onMove(1)}
        className="inline-flex min-h-6 min-w-6 items-center justify-center rounded-md px-1.5 py-1 text-xs text-[var(--text-secondary)] transition hover:bg-white/10 hover:text-[var(--text-primary)] disabled:opacity-25 disabled:hover:bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
      >
        ↓
      </button>
      <button
        type="button"
        aria-label={`Remove ${name} from pins`}
        onClick={onRemove}
        className="rounded-md px-2 py-1 text-xs text-[var(--text-secondary)] transition hover:bg-red-500/20 hover:text-red-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
      >
        Remove
      </button>
    </Reorder.Item>
  );
}

export default Pins;
