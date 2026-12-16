import type { ReactNode } from "react";

interface CardProps {
  /** Section heading; omitted for chrome-less cards (badges, tiles). */
  title?: string;
  /**
   * How loudly the heading speaks.
   *
   * The overlay's eight panel headings were one recipe at one volume, which told
   * the user that Search and Active Apps are peers when one of them is the app
   * and the rest are shelves. `quiet` is the second rank, for the ambient
   * panels: Workspaces, Active Apps.
   */
  tone?: "primary" | "quiet";
  /**
   * Inner padding. A flat `p-4` ran from the narrowest cards to the 950px
   * Recent one, so the largest surfaces were the tightest relative to their
   * content; `roomy` is for the three that carry the overlay's primary content.
   */
  padding?: "default" | "roomy";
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
export function Card({
  title,
  tone = "primary",
  padding = "default",
  action,
  className = "",
  children,
}: CardProps) {
  return (
    <div
      data-flux-surface=""
      data-lpart="pane"
      className={`flux-card flux-panel flux-panel-blur rounded-2xl border ${padding === "roomy" ? "p-4" : "p-3"} ${className}`}
    >
      {title && (
        <div data-lpart="pane-head" className="flux-card-head mb-2 flex items-center justify-between">
          <h2
            data-lpart="eyebrow"
            data-tone={tone === "quiet" ? "quiet" : undefined}
            className={tone === "quiet" ? "flux-eyebrow-quiet" : "flux-eyebrow"}
          >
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
