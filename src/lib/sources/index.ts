import type { AppEntry, RecentFile, WindowInfo } from "../commands";
import { appSource } from "./apps";
import { recentSource } from "./recents";
import actionSource from "./actions";
import { settingsSource } from "./settings";
import { toolSource, type ToolEntry } from "./tools";
import { windowSource } from "./windows";
import type { AnySource } from "./types";

export { appSource } from "./apps";
export { recentSource } from "./recents";
export { toolKey, toolSource, type ToolEntry } from "./tools";
export { commandSource } from "./customCommands";
export { settingsSource } from "./settings";
export { default as actionSource } from "./actions";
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
    }),
    toolSource(deps.tools),
    recentSource(deps.recents, deps.openPath),
    settingsSource,
    actionSource,

    // The rest of Horizon 1 plugs in here. Each is one `push`, and nothing
    // below this comment changes when they land:
    //
    //   T5  fileIndexSource(queryFiles)             — SI-12, SI-45…SI-59
    //   T7  snippetSource(snippets, expand)         — SI-16, SI-17
    //
    // Clipboard entries never join this array: CL-16 keeps them behind
    // clipboard mode, and SI-13 says a disabled source is not registered at all
    // rather than registered and returning nothing.
  ];
}
