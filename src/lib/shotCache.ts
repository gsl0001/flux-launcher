/**
 * The last capture each window produced, in memory and on disk.
 *
 * A minimized window cannot be captured — Windows renders nothing for it — so
 * on its own every showing drew those tiles as bare icons. But almost every
 * minimized window was *visible* at some earlier capture, and its last picture
 * identifies it far better than an icon does. Mission Control and the
 * active-apps strip both record every successful capture here and fall back to
 * it for windows they cannot photograph now; the tile's "Minimized" badge is
 * what says the picture is a memory rather than a view.
 *
 * Persisted through IndexedDB rather than localStorage: the shots are a few
 * hundred KB of JPEG each, and IndexedDB writes them one at a time instead of
 * re-serialising the whole set per capture. Persistence is what lets a window
 * minimized before Flux even started still show a picture — the window (and so
 * its hwnd) outlives Flux's own restarts.
 *
 * ponytail: keyed by hwnd alone, and Windows recycles hwnds, so a picture can
 * in principle outlive its window and attach to a stranger. The "Minimized"
 * badge already frames it as a memory; key by hwnd+exe if it ever misleads.
 */

const shots = new Map<number, string>();

/** Bounded so a long session churning windows cannot hold hundreds of JPEGs. */
const CAP = 60;

const DB_NAME = "flux-shots";
const STORE = "shots";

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
  const open = indexedDB.open(DB_NAME, 1);
  open.onupgradeneeded = () => open.result.createObjectStore(STORE);
  open.onsuccess = () => {
    db = open.result;
    const store = db.transaction(STORE, "readonly").objectStore(STORE);
    const keys = store.getAllKeys();
    const values = store.getAll();
    values.onsuccess = () => {
      const ks = keys.result as number[];
      const vs = values.result as string[];
      ks.forEach((k, i) => {
        if (!shots.has(k) && typeof vs[i] === "string") shots.set(k, vs[i]);
      });
    };
  };
  open.onerror = () => console.error("flux: shot cache unavailable", open.error);
} catch (e) {
  console.error("flux: shot cache unavailable", e);
}

export function remember(hwnd: number, shot: string): void {
  // Re-inserting moves the key to the back of the Map's order, so the eviction
  // below is least-recently-captured, not least-recently-created.
  shots.delete(hwnd);
  shots.set(hwnd, shot);
  persist((store) => store.put(shot, hwnd));
  if (shots.size > CAP) {
    const oldest = shots.keys().next().value;
    if (oldest !== undefined) {
      shots.delete(oldest);
      persist((store) => store.delete(oldest));
    }
  }
}

export function recall(hwnd: number): string | null {
  return shots.get(hwnd) ?? null;
}
