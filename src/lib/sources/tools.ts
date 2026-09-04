import { keyFor } from "../kinds";
import type { ResultSource } from "./types";

/**
 * A built-in tool row, as the component that owns its `run` closure describes
 * it. Deciding which rows to show does not need Tauri; performing one does.
 */
export interface ToolEntry {
  /** `tool:<label>` (SI-2) — build it with `toolKey`, never by hand. */
  key: string;
  name: string;
  detail: string;
  run: () => void | Promise<void>;
  /** Flux Settings swaps the view instead of launching, so the overlay stays. */
  keepOpen?: boolean;
}

/** SI-2's `tool:` namespace, as a builder rather than a template literal at
 *  every call site — the same reason `appKey` exists. */
export const toolKey = (label: string) => keyFor("tool", label);

/** The built-in tools as a `ResultSource` (SI-4). */
export function toolSource(tools: ToolEntry[]): ResultSource<ToolEntry> {
  return {
    kind: "tool",
    load: async () => tools,
    toResult: (tool) => ({
      key: tool.key,
      kind: "tool",
      title: tool.name,
      subtitle: tool.detail,
      searchText: [tool.name],
      primary: async () => {
        await tool.run();
      },
      meta: { keepOpen: tool.keepOpen },
    }),
  };
}
