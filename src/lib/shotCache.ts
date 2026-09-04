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
 * attach to a stranger. The identity half is the executable and a hash of the
 * title, which is the same shape the Rust-side cache files a still under
 * (PA-24 §3.4).
 *
 * ponytail: WS-1 puts a real `identity_key` on every window — AUMID or
 * lowercased exe path, plus window class, plus a same-key ordinal (WS-41) —
 * computed once in the window store. When `ActiveApp` carries that field, this
 * becomes `${hwnd}|${w.identity_key}` and `titleHash` goes away.
 */
export function shotKey(w: { hwnd: number; exe: string; title: string }): string {
  return `${w.hwnd}|${w.exe.toLowerCase()}|${titleHash(w.title)}`;
}

/** FNV-1a, 32 bits, hex. Matches `fnv1a` in `thumbs.rs` in spirit, not in
 *  bytes — nothing compares the two, they only have to be stable each side. */
function titleHash(title: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < title.length; i += 1) {
    hash ^= title.charCodeAt(i) & 0xff;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

const shots = new Map<string, string>();

/** Bounded so a long session churning windows cannot hold hundreds of JPEGs. */
const CAP = 60;

const DB_NAME = "flux-shots";
const STORE = "shots";

/** Bumped from 1 when the key changed from a bare hwnd to hwnd+identity. The
 *  old rows are keyed by number and can never be read back under the new keys,
 *  so the upgrade drops them: this is a cache, and one sweep refills it. */
const DB_VERSION = 2;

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

/** Testing seam: the module hydrates itself at import and never otherwise
 *  forgets anything, which would carry one test's shots into the next. */
export function forgetAll(): void {
  shots.clear();
}
