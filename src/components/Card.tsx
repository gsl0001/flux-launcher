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

/** The one dark-glass surface recipe every Flux panel is built from. */
export function Card({ title, action, className = "", children }: CardProps) {
  return (
    <div
      className={`rounded-2xl border border-white/10 bg-white/5 p-4 backdrop-blur-xl ${className}`}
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
