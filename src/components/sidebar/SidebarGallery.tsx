import { useEffect, useRef } from "react";

import { FAMILY_LABELS, FAMILY_ORDER, type ModuleSpec } from "../../lib/sidebarModules";

/**
 * The "Add a control" sheet: every module not already on the column, grouped
 * by family. It covers the column rather than opening a window, so the
 * overlay keeps its focus. Esc belongs to the column, which closes this
 * before it leaves edit mode.
 */
export function SidebarGallery({
  specs,
  loadingToggles,
  onAdd,
  onClose,
}: {
  specs: readonly ModuleSpec[];
  /** The quick toggles have not loaded yet, so none are offered. */
  loadingToggles: boolean;
  onAdd: (spec: ModuleSpec) => void;
  onClose: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);

  // The column behind is inert, so with nothing to add, Close holds focus.
  useEffect(() => {
    (root.current?.querySelector<HTMLButtonElement>("button[data-add]") ?? closeButton.current)?.focus();
  }, []);

  return (
    <div
      ref={root}
      role="dialog"
      aria-label="Add a control"
      data-lpart="dialog"
      className="absolute inset-x-0 top-0 z-40 flex max-h-[70vh] min-h-full flex-col gap-3 overflow-y-auto rounded-2xl border p-3 shadow-2xl"
      style={{ background: "var(--popover)", borderColor: "var(--panel-border)" }}
    >
      <div className="flex items-center justify-between">
        <h2 data-lpart="eyebrow" data-tone="quiet" className="flux-eyebrow-quiet">
          Add a control
        </h2>
        <button
          ref={closeButton}
          type="button"
          onClick={onClose}
          className="inline-flex min-h-6 items-center rounded-full px-2.5 py-0.5 text-xs text-[var(--text-secondary)] hover:bg-white/10 hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
        >
          Close
        </button>
      </div>

      {loadingToggles && (
        <p className="text-xs text-[var(--text-tertiary)]">Loading the quick toggles…</p>
      )}

      {specs.length === 0 ? (
        !loadingToggles && (
          <p className="text-xs text-[var(--text-tertiary)]">Everything is already on the column.</p>
        )
      ) : (
        FAMILY_ORDER.map((family) => {
          const group = specs.filter((s) => s.family === family);
          if (group.length === 0) return null;
          return (
            <section key={family} aria-label={FAMILY_LABELS[family]} className="flex flex-col gap-1.5">
              <h3 className="text-[11px] uppercase tracking-wider text-[var(--text-tertiary)]">
                {FAMILY_LABELS[family]}
              </h3>
              <div className="grid grid-cols-2 gap-1.5">
                {group.map((spec) => (
                  <button
                    key={spec.id}
                    type="button"
                    data-add=""
                    title={spec.label}
                    onClick={() => onAdd(spec)}
                    className="truncate rounded-lg border border-white/10 bg-white/5 px-2 py-1.5 text-left text-xs text-[var(--text-secondary)] transition hover:bg-white/10 hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
                  >
                    {spec.label}
                  </button>
                ))}
              </div>
            </section>
          );
        })
      )}
    </div>
  );
}
