/**
 * The Flux mark: an F drawn as a circuit trace (DESIGN.md › Shapes › The Mark).
 * Current enters at the hollow node, branches once and leaves at the top.
 *
 * Decorative wherever it appears beside the word "Flux", so it is hidden from
 * assistive tech by default; pass `label` where the mark stands alone.
 */
export function FluxMark({ size = 24, label }: { size?: number; label?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className="shrink-0"
    >
      <path
        d="M18 54V18L26 10H47M18 33H31L37 27"
        fill="none"
        stroke="var(--accent)"
        strokeWidth="6"
        strokeLinejoin="miter"
      />
      <circle cx="18" cy="54" r="4.5" fill="var(--void)" stroke="var(--accent)" strokeWidth="3" />
      <circle cx="49" cy="10" r="4" fill="var(--accent)" />
      <circle cx="39" cy="25" r="4" fill="var(--accent)" />
    </svg>
  );
}

export default FluxMark;
