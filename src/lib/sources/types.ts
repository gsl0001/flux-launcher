/**
 * The one interface a search source implements (SI-4).
 *
 * Adding a kind to the pool is meant to be additive and nothing else: write a
 * `ResultSource`, push it into the array in `./index.ts`, and the ranking,
 * cancellation, quota and stability machinery in `buildResults.ts` and
 * `resultList.ts` apply to it unchanged.
 */

/** A row's alternate verbs, per section 05's Enter matrix (KB-8). */
export interface SecondaryAction {
  label: string;
  run: () => Promise<void>;
}

/**
 * What a source says about one item, before ranking.
 *
 * `searchText` is the list of fields the query is matched against and `weights`
 * scales them one-for-one; the best weighted field wins, which is the `max`-of-
 * fields shape SI-16 (snippet name vs trigger) and SI-23 (window title vs app
 * name) both call for. One unweighted field is the ordinary case and scores
 * exactly what `fuzzyScored` scored before this interface existed.
 */
export interface ResultRowSpec {
  key: string;
  kind: string;
  title: string;
  subtitle?: string;
  icon?: string;
  searchText: string[];
  weights?: number[];
  primary: () => Promise<void>;
  secondary?: SecondaryAction[];
  /** Flux's own presentation extras. Optional, so a source that only fills the
   *  fields above still satisfies the interface. */
  meta?: RowMeta;
}

export interface RowMeta {
  /** Tooltip: the full path the subtitle abbreviates. */
  tooltip?: string;
  /** Drawn instead of a letter avatar when there is no icon. */
  glyph?: "folder" | "command";
  /** Apps only — the value stored in `config.pins`. */
  pinPath?: string;
  /** The row swaps the view instead of launching, so the overlay stays. */
  keepOpen?: boolean;
  /** A status row, not an action: picking it must do nothing at all. */
  hint?: boolean;
}

export interface ResultSource<T> {
  /** The `ResultKind` every row from this source carries. */
  kind: string;
  /**
   * The source's candidate items for this epoch.
   *
   * `signal` is aborted the moment a newer keystroke starts an epoch (PA-33,
   * SI-76): a source that reaches out of process must stop, not finish and
   * discard. A source that answers from memory may ignore it.
   */
  load(signal?: AbortSignal): Promise<T[]>;
  toResult(item: T): ResultRowSpec;
  /** Below this many characters the source is not asked at all (SI-15, SI-61). */
  minQueryLength?: number;
}

/**
 * A source of unknown item type, which is what a heterogeneous registry holds.
 *
 * `toResult` is declared as a method, so TypeScript relates it bivariantly and a
 * `ResultSource<AppEntry>` is assignable here without a cast at the call site.
 */
export type AnySource = ResultSource<unknown>;
