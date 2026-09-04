/**
 * The last capture each window produced, in memory and on disk.
 *
 * A minimized window cannot be captured — Windows renders nothing for it — so
 * on its own every showing drew those tiles as bare icons. But almost every
 * minimized window was *visible* at some earlier capture, and its last picture
 * identifies it far better than an icon does. The active-apps strip records
 * every successful capture here and paints from it before it captures anything
 * (WS-27); the tile's "Minimized" badge is what says the picture is a memory
 * rather than a view.
 *
 * Persisted through IndexedDB rather than localStorage: the shots are a few
 * hundred KB of JPEG each, and IndexedDB writes them one at a time instead of
 * re-serialising the whole set per capture. Persistence is what lets a window
 * minimized before Flux even started still show a picture.
 */

/**
 * What a shot is filed under: the handle *and* the window's identity (WS-28).
 *
 * The handle alone was the recycled-handle hazard this cache's own note
 * recorded — Windows reuses HWNDs, so a picture could outlive its window and
 * attach to a stranger. The identity half is the executable path, folded to
 * lower case because Windows paths are.
 *
 * The title is deliberately *not* in the key. WS-41 rejects it outright, and
 * the reason shows up here as a product defect rather than as theory: a
 * browser's title is its current tab and an editor's is its current file, so
 * keying on it means a window that has been used at all misses this cache, and
 * a minimized tile that had a perfectly good picture falls back to a bare icon.
 * The Rust-side disk cache does key on a title hash, and that is on purpose —
 * PA-24 §3.4 spells that key out, and it is a different cache with a different
 * lifetime.
 *
 * WS-28: the key is the handle plus the window's `identity_key` — AUMID or
 * lowercased exe path, plus the window class — which closes the recycled-handle
 * hazard this note used to record as an upgrade path. A cache entry written
 * under one identity is never returned for a different identity at the same
 * hwnd, and a window whose exe could not be read (SI-34) still keys on its
 * class rather than collapsing every restricted window onto one entry.
 */
export function shotKey(w: { hwnd: number; identity_key?: string; exe?: string }): string {
  return `${w.hwnd}|${(w.identity_key ?? w.exe ?? "").toLowerCase()}`;
}

const shots = new Map<string, string>();

/** Bounded so a long session churning windows cannot hold hundreds of JPEGs. */
const CAP = 60;

const DB_NAME = "flux-shots";
const STORE = "shots";

/** Bumped whenever `shotKey`'s shape changes and the stored rows stop being
 *  reachable: 1 was a bare hwnd, 2 added the executable and a title hash, 3
 *  dropped the title hash again (WS-41), 4 swapped the executable for the
 *  window's `identity_key` (WS-28). Each upgrade drops the store, because this
 *  is a cache and one sweep refills it. */
const DB_VERSION = 4;

/** Null until the open answers, and stays null where IndexedDB is unavailable
 *  or broken — every path below degrades to the in-memory map alone. */
let db: IDBDatabase | null = null;

/** Best-effort, fire-and-forget: a cache write is never worth failing for. */
function persist(run: (store: IDBObjectStore) => void): void {
  if (!db) return;
  try {
    const tx = db.transaction(STORE, "readwrite");
    run(tx.objectStore(STORE));
  } catch (e) {
    console.error("flux: shot cache write failed", e);
  }
}

// Hydration starts at module load, so by the time a view has its window list
// (a third of a second of enumeration) the disk's pictures are already in the
// map. Disk entries never shadow a session capture: fresher always wins.
try {
  const open = indexedDB.open(DB_NAME, DB_VERSION);
  open.onupgradeneeded = () => {
    const upgrading = open.result;
    if (upgrading.objectStoreNames.contains(STORE)) upgrading.deleteObjectStore(STORE);
    upgrading.createObjectStore(STORE);
  };
  open.onsuccess = () => {
    db = open.result;
    const store = db.transaction(STORE, "readonly").objectStore(STORE);
    const keys = store.getAllKeys();
    const values = store.getAll();
    values.onsuccess = () => {
      const ks = keys.result as string[];
      const vs = values.result as string[];
      ks.forEach((k, i) => {
        if (typeof k === "string" && !shots.has(k) && typeof vs[i] === "string") {
          shots.set(k, vs[i]);
        }
      });
    };
  };
  open.onerror = () => console.error("flux: shot cache unavailable", open.error);
} catch (e) {
  console.error("flux: shot cache unavailable", e);
}

export function remember(key: string, shot: string): void {
  // Re-inserting moves the key to the back of the Map's order, so the eviction
  // below is least-recently-captured, not least-recently-created.
  shots.delete(key);
  shots.set(key, shot);
  persist((store) => store.put(shot, key));
  if (shots.size > CAP) {
    const oldest = shots.keys().next().value;
    if (oldest !== undefined) {
      shots.delete(oldest);
      persist((store) => store.delete(oldest));
    }
  }
}

export function recall(key: string): string | null {
  return shots.get(key) ?? null;
}

/**
 * When each window was last *asked* for a picture, whether or not one came
 * back.
 *
 * Lives here rather than in the strip because the floor it feeds is
 * unconditional: no window is re-captured within two seconds (PA-24), and a
 * counter that resets when the overlay is hidden would let a hide-and-show
 * inside those two seconds flash a capture border on every tile again. It is
 * asked-at rather than shot-at because a capture that timed out still spent its
 * 250 ms and still opened a session.
 *
 * In memory only, and bounded by age rather than by count: an entry older than
 * the floor can no longer say no to anything, and it is the only kind that is
 * safe to drop. A window that has not been asked since Flux last started should
 * be photographed.
 */
const askedAt = new Map<string, number>();

/** No window is asked for a picture more often than this, by any caller
 *  (PA-24). Each capture flashes a yellow border on the window it photographs,
 *  and the strip and the background sweep both have to respect that. */
export const RECAPTURE_FLOOR_MS = 2000;

export function markAsked(key: string, when: number): void {
  // Bounded by age, not by count. A count would silently un-floor the oldest
  // entries on a desk with more windows than the cap — which is exactly the
  // desk where a refresh pass is most expensive — and these are numbers, not
  // JPEGs, so the only reason to drop one is that it can no longer say no.
  // Insertion order is ascending by time, so the scan stops at the first
  // entry still inside the floor.
  for (const [stale, at] of askedAt) {
    if (when - at < RECAPTURE_FLOOR_MS) break;
    askedAt.delete(stale);
  }
  askedAt.delete(key);
  askedAt.set(key, when);
}

/** Read straight into `dueForCapture`, which is why it is the whole map: the
 *  decision is over a list of windows, not one at a time. */
export function asked(): ReadonlyMap<string, number> {
  return askedAt;
}

/** Testing seam: the module hydrates itself at import and never otherwise
 *  forgets anything, which would carry one test's shots into the next. */
export function forgetAll(): void {
  shots.clear();
  askedAt.clear();
}
