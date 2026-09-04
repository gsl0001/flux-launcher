import type { AppEntry, ClipRow, RecentFile, SettingEntry, WindowInfo } from "../commands";
import type { Usage } from "../frecency";
import appsJson from "./apps.json";
import clipsJson from "./clips.json";
import filesJson from "./files.json";
import usageJson from "./usage.json";
import windowsJson from "./windows.json";
import shippedCatalogue from "../../../src-tauri/resources/settings-index.json";

/**
 * SI-89's corpora, behind one loader each.
 *
 * A loader rather than a bare re-export because three of the six need a shape
 * change on the way out — the app corpus has no `target`, the settings
 * catalogue calls its command `invoke`, and the file corpus is a seed that the
 * PA-27 benchmark scales — and doing that at each call site is how two tests
 * end up measuring two different corpora and reporting one number.
 *
 * Every fixture here is a frozen snapshot, and it will drift from any real
 * machine. That is intended: its value is as a fixed corpus that makes two
 * scoring or latency changes comparable, not as a description of an install.
 *
 * Regenerate the three SI-89 additions with `node scripts/gen-perf-fixtures.mjs`.
 */

/** The names SI-89's table lists, which `fixtures.test.ts` asserts are present. */
export const FIXTURE_FILES = [
  "apps.json",
  "usage.json",
  "windows.json",
  "settings.json",
  "files.json",
  "clips.json",
] as const;

export type FixtureName = (typeof FIXTURE_FILES)[number];

/**
 * `settings.json` is SI-89's one row that is not a file under this directory:
 * the table says "the shipped catalogue, loaded directly", and a copy of it
 * here would be a second catalogue that drifts from the one that ships. The
 * loader points at `resources/settings-index.json` instead, and the presence
 * test knows this row resolves there.
 */
export const SETTINGS_FIXTURE_PATH = "src-tauri/resources/settings-index.json";

/** A frozen snapshot of one real machine: 230 apps. */
export function fixtureApps(): AppEntry[] {
  return (appsJson as Array<{ name: string; path: string; kind: string }>).map((a) => ({
    name: a.name,
    path: a.path,
    target: a.path,
    icon: null,
    kind: a.kind as AppEntry["kind"],
  }));
}

/** That machine's launch history, as `frecency` reads it. */
export function fixtureUsage(): Usage {
  return usageJson as unknown as Usage;
}

/** ~40 windows: six Chrome, two Explorer, one minimized, one elevated, one
 *  off-screen, one whose exe could not be read. */
export function fixtureWindows(): WindowInfo[] {
  return windowsJson as unknown as WindowInfo[];
}

/** ~200 clipboard entries, including pinned, image, files, truncated and
 *  unavailable ones. */
export function fixtureClips(): ClipRow[] {
  return clipsJson as unknown as ClipRow[];
}

/**
 * The shipped settings catalogue, with the one rename `settings_index.rs`
 * performs on the way across the bridge.
 */
export function fixtureSettings(): SettingEntry[] {
  const { entries } = shippedCatalogue as unknown as {
    entries: Array<Omit<SettingEntry, "command"> & { invoke: string }>;
  };
  return entries.map(({ invoke, ...entry }) => ({ ...entry, command: invoke }));
}

/**
 * How many times the committed seed is repeated to reach PA-27's corpus.
 *
 * PA-27 measures against "an index of 250,000 files" and SI-89 commits 5,000.
 * Committing a quarter of a million records would put a 35 MB blob in the
 * repository that no reviewer can read and that git would carry forever, so the
 * seed is 5,000 rows of realistic path shapes and the benchmark repeats it 50
 * times under distinct shard directories. What that buys is honest and what it
 * does not is worth saying: the *volume* the scorer walks is PA-27's, and the
 * *variety* of names is the seed's, so a scoring change whose cost depends on
 * name diversity rather than on corpus size is understated here. The number
 * this harness publishes is therefore labelled with its multiplier, and any
 * claim made from it carries the same label.
 */
export const FILE_SCALE = 50;

/** The committed seed, unscaled: ~5,000 records. */
export function fixtureFiles(): RecentFile[] {
  return filesJson as unknown as RecentFile[];
}

/**
 * The seed repeated `times` over, each copy under its own shard directory so
 * the paths stay unique and the names stay findable.
 *
 * `times = FILE_SCALE` is PA-27's 250,000.
 */
export function scaledFiles(times: number = FILE_SCALE): RecentFile[] {
  const seed = fixtureFiles();
  const out: RecentFile[] = new Array(seed.length * times);
  let at = 0;
  for (let shard = 0; shard < times; shard += 1) {
    for (const file of seed) {
      // The shard goes into the path, not the name: SI-23 matches on the name,
      // and a corpus of 250,000 rows whose names all carry a distinguishing
      // number would be an easier corpus to rank than the real one.
      out[at] = { ...file, path: file.path.replace(/^([A-Z]:\\)/u, `$1s${shard}\\`) };
      at += 1;
    }
  }
  return out;
}
