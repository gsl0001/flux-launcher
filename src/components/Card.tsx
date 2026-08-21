import type { ReactNode } from "react";

interface CardProps {
  /** Section heading; omitted for chrome-less cards (badges, tiles). */
  title?: string;
  /** Rendered at the right end of the title row (counts, "View all", …). */
  action?: ReactNode;
  /** Appended after the recipe, so callers can override any of it. */
  className?: string;
  children?: ReactNode;
}

/**
 * The one dark-glass surface recipe every Flux panel is built from.
 *
 * `data-flux-surface` marks it as chrome rather than background: it is how
 * App's click-away dismissal tells "clicked a panel" from "clicked the dim".
 * Anything interactive outside a Card must carry the same attribute.
 *
 * `data-flux-surface` and `data-surface` are unrelated despite the name: the
 * first is that click-away contract, the second is the visual treatment the
 * user picked, and it lives on <html> rather than here. The `--panel-*` tokens
 * below are what carries the treatment down to this panel.
 */
export function Card({ title, action, className = "", children }: CardProps) {
  return (
    <div
      data-flux-surface=""
      className={`rounded-2xl border p-4 ${className}`}
      style={{
        background: "var(--panel-bg)",
        borderColor: "var(--panel-border)",
        backdropFilter: "blur(var(--panel-blur))",
      }}
    >
      {title && (
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-[0.14em] text-white/50">
            {title}
          </h2>
          {action}
        </div>
      )}
      {children}
    </div>
  );
}

export default Card;
