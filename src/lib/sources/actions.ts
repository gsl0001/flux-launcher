/**
 * The `action` kind's source: audio endpoints and quick toggles as ranked rows.
 *
 * Spec 02 SI-18 (parameterised actions), spec 04 AU-4 and QT-1. Everything a
 * row needs — its key, its wording, what pressing it does — is decided here;
 * `buildResults` owns where it lands, and the pool's minimum-query rule is
 * enforced by the caller reading `minQueryLength` (AU-4 belongs to this source
 * to *declare*, not to police).
 */

import {
  cycleOutputDevice,
  listAudioDevices,
  listToggles,
  setDefaultAudioDevice,
  setToggle,
  type AudioDevices,
  type AudioEndpoint,
  type ToggleInfo,
} from "../commands";

/** The registration shape `buildResults` consumes. */
export interface ResultSource<T> {
  kind: string;
  load(): Promise<T[]>;
  toResult(item: T): {
    key: string;
    kind: string;
    title: string;
    subtitle?: string;
    icon?: string;
    searchText: string[];
    weights?: number[];
    primary: () => Promise<void>;
    secondary?: Array<{ label: string; run: () => Promise<void> }>;
  };
}

/** One row's worth of live state, before it is dressed as a result. */
export type ActionItem =
  | { sort: "endpoint"; endpoint: AudioEndpoint }
  | { sort: "toggle"; toggle: ToggleInfo };

/**
 * What this source needs from the backend, injected so the wording and keying
 * rules are testable without a sound card or a radio.
 */
export interface ActionDeps {
  listAudioDevices(): Promise<AudioDevices>;
  listToggles(): Promise<ToggleInfo[]>;
  setDefaultAudioDevice(id: string): Promise<unknown>;
  setToggle(id: string, on: boolean): Promise<unknown>;
}

const REAL: ActionDeps = {
  listAudioDevices,
  listToggles,
  setDefaultAudioDevice: (id) => setDefaultAudioDevice(id),
  setToggle,
};

/** AU-4. Below this the endpoints stay out of the pool: with an empty query,
 *  "Speakers", "Headphones" and "Monitor" would take three of the top rows for
 *  no reason. `/audio` lists them regardless and does not come through here. */
export const MIN_QUERY_LENGTH = 2;

/** SI-2's `act:` namespace. The target is the endpoint id or the scheme GUID —
 *  never a display name, so renaming a device keeps its usage history. */
export function endpointKey(endpoint: AudioEndpoint): string {
  return `act:audio.default:${endpoint.id}`;
}

export function toggleKey(toggle: ToggleInfo): string {
  const scheme = toggle.id.startsWith("power_plan:")
    ? toggle.id.slice("power_plan:".length)
    : null;
  return scheme === null
    ? `act:toggle.${toggle.id}`
    : `act:power.plan:${scheme}`;
}

export function endpointTitle(endpoint: AudioEndpoint): string {
  const verb = endpoint.direction === "render" ? "output" : "input";
  return `Switch ${verb} to ${endpoint.name}`;
}

/** The subtitle SI-18 asks for: the provider, and the current state when there
 *  is one worth naming. */
export function endpointSubtitle(endpoint: AudioEndpoint): string {
  const isDefault =
    endpoint.default_console ||
    endpoint.default_multimedia ||
    endpoint.default_communications;
  const provider = endpoint.direction === "render" ? "Output" : "Input";
  if (isDefault) return `${provider} · Currently default`;
  return endpoint.adapter ? `${provider} · ${endpoint.adapter}` : provider;
}

/** QT-1's phrasing rule: a switch is named by what pressing it would do, so it
 *  is read off the *current* state. A picker is never phrased as "turn off". */
export function toggleTitle(toggle: ToggleInfo): string {
  if (toggle.group === "power_plan") return toggle.label;
  return toggle.on === true
    ? `Turn ${toggle.label} off`
    : `Turn ${toggle.label} on`;
}

export function toggleSubtitle(toggle: ToggleInfo): string {
  if (toggle.group === "power_plan") {
    return toggle.on ? "Power plan · Currently active" : "Power plan";
  }
  if (toggle.on === null) return "Quick toggle";
  return toggle.on ? "Quick toggle · On" : "Quick toggle · Off";
}

/**
 * The strings a query is matched against.
 *
 * The device's own name carries the most weight and the sentence around it the
 * least, so that `headphones` finds "Headphones (Arctis Nova)" rather than
 * every row that happens to contain the word "switch".
 */
export function endpointSearchText(endpoint: AudioEndpoint): string[] {
  const verb = endpoint.direction === "render" ? "output speakers" : "input microphone";
  return [endpoint.name, endpoint.adapter, endpointTitle(endpoint), verb].filter(
    (s) => s.length > 0,
  );
}

export function toggleSearchText(toggle: ToggleInfo): string[] {
  return [toggle.label, toggleTitle(toggle)];
}

const ENDPOINT_WEIGHTS = [1, 0.6, 0.5, 0.4];
const TOGGLE_WEIGHTS = [1, 0.5];

/**
 * Builds the source. `deps` exists for the tests; production calls this with
 * nothing.
 */
export function createActionSource(deps: ActionDeps = REAL): ResultSource<ActionItem> & {
  minQueryLength: number;
} {
  return {
    kind: "action",
    minQueryLength: MIN_QUERY_LENGTH,

    async load() {
      const [devices, toggles] = await Promise.all([
        deps.listAudioDevices(),
        deps.listToggles(),
      ]);

      // AU-2: with no `IPolicyConfig` the endpoint rows do not enter the pool
      // at all. A row that cannot do the thing it names is worse than no row;
      // `/audio` still lists the devices and sends the user to Settings.
      const endpoints: ActionItem[] = devices.switching_available
        ? devices.endpoints.map((endpoint) => ({ sort: "endpoint", endpoint }))
        : [];

      // QT-4 draws an unavailable toggle as a disabled tile with its reason.
      // A ranked row has no such affordance — it would look ordinary and then
      // fail — so an unavailable toggle stays out of the pool and lives only
      // on the Quick Actions card.
      const available: ActionItem[] = toggles
        .filter((toggle) => toggle.available)
        .map((toggle) => ({ sort: "toggle", toggle }));

      return [...endpoints, ...available];
    },

    toResult(item) {
      if (item.sort === "endpoint") {
        const { endpoint } = item;
        return {
          key: endpointKey(endpoint),
          kind: "action",
          title: endpointTitle(endpoint),
          subtitle: endpointSubtitle(endpoint),
          icon: endpoint.direction === "render" ? "speaker" : "microphone",
          searchText: endpointSearchText(endpoint),
          weights: ENDPOINT_WEIGHTS,
          primary: async () => {
            await deps.setDefaultAudioDevice(endpoint.id);
          },
        };
      }

      const { toggle } = item;
      return {
        key: toggleKey(toggle),
        kind: "action",
        title: toggleTitle(toggle),
        subtitle: toggleSubtitle(toggle),
        icon: toggle.group === "power_plan" ? "battery" : "toggle",
        searchText: toggleSearchText(toggle),
        weights: TOGGLE_WEIGHTS,
        primary: async () => {
          // A picker is selected, not flipped: `on` is ignored backend-side
          // for a power plan, and sending `false` would read as "unset the
          // scheme", which is not a thing.
          const next = toggle.group === "power_plan" ? true : toggle.on !== true;
          await deps.setToggle(toggle.id, next);
        },
      };
    },
  };
}

/** The cycle hotkey's command, re-exported so T11 can bind it without reaching
 *  past this module into `commands.ts`. */
export { cycleOutputDevice };
