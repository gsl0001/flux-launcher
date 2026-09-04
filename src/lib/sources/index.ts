import type { AppEntry, RecentFile } from "../commands";
import { appSource } from "./apps";
import { recentSource } from "./recents";
import actionSource from "./actions";
import { settingsSource } from "./settings";
import { toolSource, type ToolEntry } from "./tools";
import type { AnySource } from "./types";

export { appSource } from "./apps";
export { recentSource } from "./recents";
export { toolKey, toolSource, type ToolEntry } from "./tools";
export { commandSource } from "./customCommands";
export { settingsSource } from "./settings";
export { default as actionSource } from "./actions";
export type {
  Alternates,
  AnySource,
  MatchMode,
  ResultRowSpec,
  ResultSource,
  RowMeta,
  SecondaryAction,
} from "./types";

export interface SourceDeps {
  apps: AppEntry[];
  recents: RecentFile[];
  /** Built by the component, because a tool's `run` is a closure it owns. */
  tools: ToolEntry[];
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
    toolSource(deps.tools),
    recentSource(deps.recents, deps.openPath),
    settingsSource,
    actionSource,

    // The rest of Horizon 1 plugs in here. Each is one `push`, and nothing
    // below this comment changes when they land:
    //
    //   T3  windowSource(windows, focusWindow)      — SI-5…SI-10, SI-20…SI-28
    //       TODO(T3): SI-75 — the window source also owns the disappearance
    //       signal: when a refresh drops a hwnd that is in the frozen list,
    //       `SearchBar` must call `markStale` with that `win:` key rather than
    //       rebuilding the list. The hook point is marked in `SearchBar.tsx`.
    //   T5  fileIndexSource(queryFiles)             — SI-12, SI-45…SI-59
    //   T7  snippetSource(snippets, expand)         — SI-16, SI-17
    //
    // Clipboard entries never join this array: CL-16 keeps them behind
    // clipboard mode, and SI-13 says a disabled source is not registered at all
    // rather than registered and returning nothing.
  ];
}
