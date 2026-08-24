/**
 * The last capture each window produced, for the lifetime of the session.
 *
 * A minimized window cannot be captured — Windows renders nothing for it — so
 * on its own every showing drew those tiles as bare icons. But almost every
 * minimized window was *visible* at some earlier capture, and its last picture
 * identifies it far better than an icon does. Mission Control and the
 * active-apps strip both record every successful capture here and fall back to
 * it for windows they cannot photograph now; the tile's "Minimized" badge is
 * what says the picture is a memory rather than a view.
 */

const shots = new Map<number, string>();

/** Bounded so a long session churning windows cannot hold hundreds of PNGs. */
const CAP = 60;

export function remember(hwnd: number, shot: string): void {
  // Re-inserting moves the key to the back of the Map's order, so the eviction
  // below is least-recently-captured, not least-recently-created.
  shots.delete(hwnd);
  shots.set(hwnd, shot);
  if (shots.size > CAP) {
    const oldest = shots.keys().next().value;
    if (oldest !== undefined) shots.delete(oldest);
  }
}

export function recall(hwnd: number): string | null {
  return shots.get(hwnd) ?? null;
}
