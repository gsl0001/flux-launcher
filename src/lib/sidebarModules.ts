import type { ModuleSize, SidebarEntry, ToggleInfo } from "./commands";

/**
 * The overlay's right column as modules: what exists, the sizes each offers,
 * the default arrangement, and the edits edit mode makes.
 *
 * Pure, so each rule in the design
 * (`docs/superpowers/specs/2026-10-02-sidebar-control-center-design.md`) is a
 * test rather than a claim. `Sidebar.tsx` draws what this decides.
 */

export type ModuleFamily = "tools" | "system" | "actions" | "media";

export interface ModuleSpec {
  id: string;
  family: ModuleFamily;
  label: string;
  /** The sizes it offers; the first is the size it is added at. */
  sizes: readonly ModuleSize[];
}

/** One module as the column draws it: a saved entry joined to its spec, at a
 *  size the module actually offers. */
export interface Placed {
  id: string;
  size: ModuleSize;
  spec: ModuleSpec;
}

const TILE: readonly ModuleSize[] = ["small", "wide"];
/** Wide first, so it is what a ring is added at and what the default column
 *  draws: a 1×1 ring was too small to read across a room, and two wide rings
 *  share a row the way the readings belong together. */
const RING: readonly ModuleSize[] = ["wide", "small", "large"];

const STATIC: readonly ModuleSpec[] = [
  { id: "tool:terminal", family: "tools", label: "Terminal", sizes: TILE },
  { id: "tool:snipping", family: "tools", label: "Snipping", sizes: TILE },
  { id: "tool:calculator", family: "tools", label: "Calculator", sizes: TILE },
  { id: "tool:clipboard", family: "tools", label: "Clipboard", sizes: TILE },
  { id: "tool:screen_record", family: "tools", label: "Record", sizes: TILE },
  { id: "tool:settings_app", family: "tools", label: "Settings", sizes: TILE },
  { id: "ring:cpu", family: "system", label: "CPU", sizes: RING },
  { id: "ring:ram", family: "system", label: "RAM", sizes: RING },
  { id: "ring:ssd", family: "system", label: "SSD", sizes: RING },
  { id: "network", family: "system", label: "Network", sizes: ["wide"] },
  { id: "action:screenshot", family: "actions", label: "Screenshot", sizes: TILE },
  { id: "action:lock", family: "actions", label: "Lock", sizes: TILE },
  { id: "action:sleep", family: "actions", label: "Sleep", sizes: TILE },
  { id: "action:shutdown", family: "actions", label: "Shut down", sizes: TILE },
  { id: "action:restart", family: "actions", label: "Restart", sizes: TILE },
  { id: "action:mic", family: "actions", label: "Microphone", sizes: TILE },
  { id: "action:volume", family: "actions", label: "Volume", sizes: TILE },
  { id: "media", family: "media", label: "Now playing", sizes: ["wide", "large"] },
  { id: "volume", family: "media", label: "Volume slider", sizes: ["wide"] },
];

/** Today's column, as modules: what an install that never pressed Edit draws.
 *  The toggles follow, in `quick_toggles` order. */
const DEFAULT_IDS: readonly string[] = [
  "tool:terminal",
  "tool:snipping",
  "tool:calculator",
  "tool:clipboard",
  "tool:screen_record",
  "tool:settings_app",
  "network",
  "ring:cpu",
  "ring:ram",
  "ring:ssd",
  "action:screenshot",
  "action:lock",
  "action:sleep",
  "action:shutdown",
  "action:restart",
  "action:mic",
  "action:volume",
];

export const FAMILY_ORDER: readonly ModuleFamily[] = ["tools", "system", "actions", "media"];

export const FAMILY_LABELS: Record<ModuleFamily, string> = {
  tools: "Tools",
  system: "System",
  actions: "Actions",
  media: "Media",
};

const TOGGLE_PREFIX = "toggle:";

const toggleModuleId = (toggleId: string) => `${TOGGLE_PREFIX}${toggleId}`;

const KNOWN_TOGGLE_NAMES: Record<string, string> = {
  wifi: "Wi-Fi",
  bluetooth: "Bluetooth",
  dark_mode: "Dark mode",
  night_light: "Night light",
  focus_assist: "Focus assist",
};

/** What to call a toggle before `list_toggles` has said: the id is a key, not
 *  a name, and a power plan's carries a GUID. */
export const toggleName = (id: string): string =>
  KNOWN_TOGGLE_NAMES[id] ?? (id.startsWith("power_plan:") ? "Power plan" : id);

/** `kind:rest`, split on the first colon only: a power plan's toggle id,
 *  `power_plan:<guid>`, carries a colon of its own. */
export function splitModuleId(id: string): { kind: string; rest: string } {
  const at = id.indexOf(":");
  return at === -1 ? { kind: id, rest: "" } : { kind: id.slice(0, at), rest: id.slice(at + 1) };
}

const toggleSpec = (id: string, label: string): ModuleSpec => ({
  id,
  family: "actions",
  label,
  sizes: TILE,
});

/** Everything that can be on the column, given the toggles this machine has. */
export function catalogue(toggles: readonly ToggleInfo[]): ModuleSpec[] {
  return [...STATIC, ...toggles.map((t) => toggleSpec(toggleModuleId(t.id), t.label))];
}

/**
 * The spec for one id, or `undefined` for an id nothing draws.
 *
 * `toggles` is `null` until the first `list_toggles` answers. A toggle id stays
 * drawable meanwhile — its module shows itself disabled until the read lands —
 * because dropping it would make the column jump when the answer arrives. Its
 * label is `toggleName`'s guess until then.
 */
export function specFor(
  id: string,
  toggles: readonly ToggleInfo[] | null,
): ModuleSpec | undefined {
  if (id.startsWith(TOGGLE_PREFIX)) {
    const toggleId = id.slice(TOGGLE_PREFIX.length);
    if (toggleId === "") return undefined;
    if (toggles === null) return toggleSpec(id, toggleName(toggleId));
    const row = toggles.find((t) => t.id === toggleId);
    return row ? toggleSpec(id, row.label) : undefined;
  }
  return STATIC.find((s) => s.id === id);
}

/**
 * Sorts the toggles into the order `quick_toggles` names (QT-1): the named ones
 * first, in that order, then everything else in the backend's order. An id no
 * toggle answers to is ignored.
 */
export function orderToggles(toggles: readonly ToggleInfo[], wanted: readonly string[]): ToggleInfo[] {
  const rank = new Map(wanted.map((id, i) => [id, i]));
  const named = toggles
    .filter((t) => rank.has(t.id))
    .sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0));
  return [...named, ...toggles.filter((t) => !rank.has(t.id))];
}

export function defaultLayout(
  toggles: readonly ToggleInfo[],
  quickToggles: readonly string[],
): SidebarEntry[] {
  return [
    ...DEFAULT_IDS.map((id): SidebarEntry => {
      const spec = STATIC.find((s) => s.id === id);
      return { id, size: spec ? spec.sizes[0] : "small" };
    }),
    ...orderToggles(toggles, quickToggles).map(
      (t): SidebarEntry => ({ id: toggleModuleId(t.id), size: TILE[0] }),
    ),
  ];
}

/**
 * What the column draws. An empty saved list is the default; an id nothing
 * draws is skipped (and kept by `toSaved`); a size the module does not offer
 * becomes its default size. An id already placed is skipped, the first entry
 * winning, so React keys stay unique even for a hand-edited or optimistic list.
 *
 * `toggles` null means not loaded yet (toggle modules stay drawable); `[]`
 * means loaded and there are none (toggle modules are not drawn).
 */
export function resolveLayout(
  saved: readonly SidebarEntry[],
  toggles: readonly ToggleInfo[] | null,
  quickToggles: readonly string[],
): Placed[] {
  const source = saved.length === 0 ? defaultLayout(toggles ?? [], quickToggles) : saved;
  const placed: Placed[] = [];
  const seen = new Set<string>();
  for (const entry of source) {
    if (seen.has(entry.id)) continue;
    const spec = specFor(entry.id, toggles);
    if (!spec) continue;
    seen.add(entry.id);
    const size = spec.sizes.includes(entry.size) ? entry.size : spec.sizes[0];
    placed.push({ id: entry.id, size, spec });
  }
  return placed;
}

export const entriesOf = (placed: readonly Placed[]): SidebarEntry[] =>
  placed.map(({ id, size }) => ({ id, size }));

/**
 * The list to write after an edit: the edited, drawable entries, then every
 * saved entry this build could not draw — a module from a newer build, or a
 * toggle this machine stopped offering — so a round trip keeps it. An id this
 * build could not draw appears at most once, the first entry winning.
 */
export function toSaved(
  edited: readonly SidebarEntry[],
  saved: readonly SidebarEntry[],
  placed: readonly Placed[],
): SidebarEntry[] {
  const taken = new Set([...placed.map((p) => p.id), ...edited.map((e) => e.id)]);
  const hidden: SidebarEntry[] = [];
  for (const entry of saved) {
    if (taken.has(entry.id)) continue;
    taken.add(entry.id);
    hidden.push(entry);
  }
  return [...edited, ...hidden];
}

/** Whether an edit changed nothing, so the column can skip a save. */
export function sameLayout(a: readonly SidebarEntry[], b: readonly SidebarEntry[]): boolean {
  return a.length === b.length && a.every((e, i) => e.id === b[i].id && e.size === b[i].size);
}

export function addModule(list: readonly SidebarEntry[], spec: ModuleSpec): SidebarEntry[] {
  if (list.some((e) => e.id === spec.id)) return [...list];
  return [...list, { id: spec.id, size: spec.sizes[0] }];
}

/**
 * Refuses to remove the last module: an empty list means never arranged, and
 * would bring the default back.
 */
export function removeModule(list: readonly SidebarEntry[], id: string): SidebarEntry[] {
  if (list.length <= 1) return [...list];
  return list.filter((e) => e.id !== id);
}

/**
 * Operates on the drawn entries (`entriesOf(placed)`), then `toSaved` restores
 * what could not be drawn; indices into the raw saved list would be off by the
 * hidden entries. `to` is the module's index in the result.
 */
export function moveModule(list: readonly SidebarEntry[], from: number, to: number): SidebarEntry[] {
  if (from < 0 || from >= list.length) return [...list];
  const target = Math.max(0, Math.min(list.length - 1, to));
  const next = [...list];
  const [entry] = next.splice(from, 1);
  next.splice(target, 0, entry);
  return next;
}

/**
 * Operates on the drawn entries (`entriesOf(placed)`), then `toSaved` restores
 * what could not be drawn; indices into the raw saved list would be off by the
 * hidden entries.
 */
export function cycleSize(
  list: readonly SidebarEntry[],
  id: string,
  spec: ModuleSpec,
): SidebarEntry[] {
  return list.map((e) => {
    if (e.id !== id) return e;
    const at = spec.sizes.indexOf(e.size);
    return { ...e, size: spec.sizes[(at + 1) % spec.sizes.length] };
  });
}

/** The gallery: every module not already on the column, in catalogue order. */
export function available(placed: readonly Placed[], toggles: readonly ToggleInfo[]): ModuleSpec[] {
  const on = new Set(placed.map((p) => p.id));
  return catalogue(toggles).filter((s) => !on.has(s.id));
}

export interface SidebarNeeds {
  stats: boolean;
  audio: boolean;
}

/** Which shared polls the column needs, read off the saved list so it is known
 *  before the toggles have loaded. */
export function needsFor(saved: readonly SidebarEntry[]): SidebarNeeds {
  const ids = saved.length === 0 ? DEFAULT_IDS : saved.map((e) => e.id);
  return {
    stats: ids.some((id) => id.startsWith("ring:") || id === "network"),
    audio: ids.some((id) => id === "action:mic" || id === "action:volume" || id === "volume"),
  };
}
