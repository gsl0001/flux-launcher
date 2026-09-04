import type { AppEntry, RecentFile, Snippet, WindowInfo } from "../commands";
import { appSource } from "./apps";
import { recentSource } from "./recents";
import { createActionSource } from "./actions";
import { settingsSource } from "./settings";
import { snippetSource } from "./snippets";
import { toolSource, type ToolEntry } from "./tools";
import { windowSource } from "./windows";
import type { AnySource } from "./types";

export { appSource } from "./apps";
export { recentSource } from "./recents";
export { toolKey, toolSource, type ToolEntry } from "./tools";
export { commandSource } from "./customCommands";
export { settingsSource } from "./settings";
export { createActionSource } from "./actions";
export {
  snippetKey,
  snippetSource,
  snippetSubtitle,
  snippetTitle,
  type SnippetDeps,
} from "./snippets";
export {
  collapseWindowGroups,
  windowKey,
  windowSource,
  MAX_PROMOTED_WINDOWS,
  TITLE_PROMOTE_MARGIN,
  WINDOW_INHERIT,
} from "./windows";
export type {
  Alternates,
  AnySource,
  Frecency,
  MatchMode,
  ResultRowSpec,
  ResultSource,
  RowMeta,
  ScoredRow,
  SecondaryAction,
  WindowRowFacts,
} from "./types";

export interface SourceDeps {
  apps: AppEntry[];
  recents: RecentFile[];
  /** Built by the component, because a tool's `run` is a closure it owns. */
  tools: ToolEntry[];
  /** The open windows, kept warm by the store's change event (SI-6) so a
   *  keystroke never pays for an enumeration. */
  windows?: WindowInfo[];
  /** How many monitors are attached — the SI-32 subtitle badge. */
  monitors?: number;
  /** SI-25: window groups the user has expanded. */
  expandedGroups?: ReadonlySet<string>;
  launchApp: (path: string) => void | Promise<void>;
  openPath: (path: string) => void | Promise<void>;
  /** SI-28: re-runs a window's own executable when its app is not in the index,
   *  which is what keeps `Shift+Enter` on a portable app's window from being an
   *  affordance that does nothing. */
  runProgram?: (path: string) => void | Promise<void>;
  /**
   * `FluxConfig.audio_keep_comms_device` (AU-3).
   *
   * It reaches the pool as a dep rather than being read inside the source
   * because the config crosses the bridge once, at the view, and a source that
   * fetched it per epoch would be doing a round-trip per keystroke. When it is
   * on, an output row grows the second command family — "Set X as the
   * communications device" — as its `Ctrl+Enter` verb; when it is off the
   * primary already sets all three roles and the alternate would be a second
   * button doing a subset of the first.
   *
   * Optional so that the seven existing call sites in tests keep compiling and
   * keep the shipped default.
   */
  keepCommsDevice?: boolean;
  /**
   * The snippet store (SI-17), already loaded by the view.
   *
   * A dep rather than a fetch inside the source, for `keepCommsDevice`'s
   * reason: the list crosses the bridge once per showing, and a source that
   * fetched it per epoch would be a round-trip per keystroke (SI-85). Optional
   * so the existing call sites keep compiling; omitted, the source asks the
   * backend itself.
   */
  snippets?: Snippet[];
  /**
   * How the overlay asks for one of SN-3's named fills. Resolving to `null`
   * cancels. Absent — as in every test pool — a snippet with an unfilled name
   * reports what it needs instead of expanding blind.
   */
  promptFill?: (name: string, snippet: Snippet) => Promise<string | null>;
}

/**
 * The registry: every source the general pool asks, in registration order.
 *
 * Registration order is only a tiebreak of a tiebreak — ranking is by score,
 * then the SI-67 kind order, and `sort` is stable — but it is the order the
 * pool was built in before `ResultSource` existed, so it is kept.
 *
 * **Adding a source is one line here and one module next door.** Push it in,
 * and cancellation (PA-33), the epoch stamp (SI-72), the kind prior (SI-66),
 * the diversity quota (SI-68) and the freeze/append machine (SI-73–75) apply to
 * it with no further wiring.
 */
export function defaultSources(deps: SourceDeps): AnySource[] {
  return [
    appSource(deps.apps, deps.launchApp),
    // Registered ahead of the rest for no ordering reason — ranking is by score
    // — but because switch-don't-launch is what this pool is for.
    windowSource(deps.windows ?? [], {
      apps: deps.apps,
      monitors: deps.monitors,
      expandedGroups: deps.expandedGroups,
      launchApp: deps.launchApp,
      runProgram: deps.runProgram,
    }),
    toolSource(deps.tools),
    recentSource(deps.recents, deps.openPath),
    settingsSource,
    // Built per call rather than shared, because AU-3's comms family depends on
    // a setting: a module-level singleton would be built before the config was
    // read and would never see it change.
    createActionSource(undefined, deps.keepCommsDevice ?? false),
    // SI-16, SI-17. Registered unconditionally: SN-8 gates the *hook*, not the
    // overlay path, and the overlay path is a complete feature on its own — so
    // unlike the clipboard there is no setting under which this source should
    // be absent from the pool.
    snippetSource(deps.snippets, { promptFill: deps.promptFill }),

    // The rest of Horizon 1 plugs in here. Each is one `push`, and nothing
    // below this comment changes when they land:
    //
    //   T5  fileIndexSource(queryFiles)             — SI-12, SI-45…SI-59
    //
    // Clipboard entries never join this array: CL-16 keeps them behind
    // clipboard mode, and SI-13 says a disabled source is not registered at all
    // rather than registered and returning nothing.
  ];
}
