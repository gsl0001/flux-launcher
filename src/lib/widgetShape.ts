/**
 * A widget card's shape (theme builder piece 4). A theme sets `--w-shape` to
 * `rect` (the default), `rounded` or `circle`; the window's click area follows
 * it (`widget_shape.rs`), and the two grips move so both stay inside it.
 */

export type WidgetShape = "rect" | "rounded" | "circle";

/** The grips' box, in CSS pixels. */
export const GRIP = 22;

/** Where the grips sit on a plain card, from its edges. */
const INSET = 10;

/** Margin kept between a grip box and a curved edge. */
const CLEAR = 4;

export function parseShape(value: string): WidgetShape {
  const v = value.trim().toLowerCase();
  return v === "circle" || v === "rounded" ? v : "rect";
}

export function clampRadius(radius: number, width: number, height: number): number {
  if (!Number.isFinite(radius) || radius < 0) return 0;
  return Math.min(radius, width / 2, height / 2);
}

/**
 * A computed `border-top-left-radius` in CSS pixels. The region's corners are
 * circular, so an elliptical radius (`10px 20px`) is read by its first value,
 * and a percentage is taken of the card's smaller side.
 */
export function readRadius(value: string, width: number, height: number): number {
  const first = value.trim().split(/\s+/)[0] ?? "";
  const n = parseFloat(first);
  if (!Number.isFinite(n) || n < 0) return 0;
  return first.endsWith("%") ? (n / 100) * Math.min(width, height) : n;
}

export interface GripBox {
  left: number;
  top: number;
}

/** Top-left corners of the move grip (upper right) and the resize grip (lower right). */
export function gripSpots(
  shape: WidgetShape,
  width: number,
  height: number,
  radius: number,
): { move: GripBox; resize: GripBox } {
  if (shape === "circle") {
    // On the ellipse at 45° and 315°, pulled in so the whole box is inside.
    const rx = width / 2;
    const ry = height / 2;
    const pull = (GRIP / 2) * Math.SQRT2 + CLEAR;
    const cx = rx + Math.max(0, rx - pull) * Math.SQRT1_2;
    const dy = Math.max(0, ry - pull) * Math.SQRT1_2;
    return {
      move: { left: cx - GRIP / 2, top: ry - dy - GRIP / 2 },
      resize: { left: cx - GRIP / 2, top: ry + dy - GRIP / 2 },
    };
  }
  const inset =
    shape === "rounded" ? Math.max(INSET, Math.ceil(radius * (1 - Math.SQRT1_2)) + CLEAR) : INSET;
  return {
    move: { left: width - inset - GRIP, top: inset },
    resize: { left: width - inset - GRIP, top: height - inset - GRIP },
  };
}

/** Whether a point lies inside the shape; mirrors `region_for` in `widget_shape.rs`. */
export function inShape(
  shape: WidgetShape,
  width: number,
  height: number,
  radius: number,
  x: number,
  y: number,
): boolean {
  if (x < 0 || y < 0 || x > width || y > height) return false;
  if (shape === "rect") return true;
  if (shape === "circle") {
    const rx = width / 2;
    const ry = height / 2;
    return ((x - rx) / rx) ** 2 + ((y - ry) / ry) ** 2 <= 1;
  }
  const r = clampRadius(radius, width, height);
  const cx = Math.min(Math.max(x, r), width - r);
  const cy = Math.min(Math.max(y, r), height - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}
