/**
 * The `action` kind's source: audio endpoints and quick toggles as ranked rows.
 *
 * Spec 02 SI-18 (parameterised actions), spec 04 AU-4 and QT-1. Everything a
 * row needs — its key, its wording, what pressing it does — is decided here;
 * `buildResults` owns where it lands, and `minQueryLength` is the AU-4 rule
 * this source *declares* and the pool enforces.
 */

import {
  listAudioDevices,
  listToggles,
  setDefaultAudioDevice,
  setToggle,
  type AudioDevices,
  type AudioEndpoint,
  type AudioRole,
  type ToggleInfo,
} from "../commands";
import { keyFor } from "../kinds";
import type { ResultRowSpec, ResultSource, RowFields } from "./types";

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
  setDefaultAudioDevice(id: string, roles?: AudioRole[]): Promise<unknown>;
  setToggle(id: string, on: boolean): Promise<unknown>;
}

/**
 * Both setters *resolve* with an outcome rather than rejecting, so a failed
 * switch looked like success: the overlay hid and no strip said why. Turns any
 * outcome that is not `ok`/`switched` into the rejection the row runner shows.
 */
function check(outcome: unknown): void {
  if (outcome && typeof outcome === "object" && "status" in outcome) {
    const { status, message } = outcome as { status: string; message?: string };
    if (status !== "ok" && status !== "switched") {
      throw new Error(message ?? `could not apply that (${status})`);
    }
  }
}

const REAL: ActionDeps = {
  listAudioDevices,
  listToggles,
  setDefaultAudioDevice,
  setToggle,
};

/** AU-4. Below this the endpoints stay out of the pool: with an empty query,
 *  "Speakers", "Headphones" and "Monitor" would take three of the top rows for
 *  no reason. `/audio` lists them regardless and does not come through here. */
export const MIN_QUERY_LENGTH = 2;

/** SI-2's `act:` namespace, through the shared builder so the prefix is stated
 *  in exactly one place. The target is the endpoint id or the scheme GUID —
 *  never a display name, so renaming a device keeps its usage history. */
export function endpointKey(endpoint: AudioEndpoint): string {
  return keyFor("action", `audio.default:${endpoint.id}`);
}

export function toggleKey(toggle: ToggleInfo): string {
  const scheme = toggle.id.startsWith("power_plan:")
    ? toggle.id.slice("power_plan:".length)
    : null;
  return keyFor(
    "action",
    scheme === null ? `toggle.${toggle.id}` : `power.plan:${scheme}`,
  );
}

export function endpointTitle(endpoint: AudioEndpoint): string {
  const verb = endpoint.direction === "render" ? "output" : "input";
  return `Switch audio ${verb} to ${endpoint.name}`;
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
 * every row that happens to contain the word "switch". The pool takes the best
 * weighted field, so the sentence is there to catch `switch audio` and never to
 * decide between two devices.
 */
export function endpointSearchText(endpoint: AudioEndpoint): string[] {
  const verb =
    endpoint.direction === "render" ? "output speakers" : "input microphone";
  return [
    endpoint.name,
    endpoint.adapter,
    endpointTitle(endpoint),
    verb,
  ].filter((s) => s.length > 0);
}

export function toggleSearchText(toggle: ToggleInfo): string[] {
  return [toggle.label, toggleTitle(toggle)];
}

const ENDPOINT_WEIGHTS = [1, 0.6, 0.5, 0.4];
const TOGGLE_WEIGHTS = [1, 0.5];

/** SI-84's cheap match fields, closed over nothing but the item. */
const actionFields = (item: ActionItem): RowFields =>
  item.sort === "endpoint"
    ? { searchText: endpointSearchText(item.endpoint), weights: ENDPOINT_WEIGHTS }
    : { searchText: toggleSearchText(item.toggle), weights: TOGGLE_WEIGHTS };

/**
 * AU-3's second command family, as `Ctrl+Enter` on an output row.
 *
 * It exists only when the user has asked to keep a separate communications
 * device: with `audio_keep_comms_device` off, the primary verb already sets all
 * three roles and this alternate would be a second button that does a subset of
 * the first. `Ctrl+Enter` rather than `Shift+Enter` because KB-8 puts the
 * narrowing, inspect-side verb there.
 */
export function commsAlternate(
  endpoint: AudioEndpoint,
  deps: ActionDeps,
): ResultRowSpec["alternates"] {
  if (endpoint.direction !== "render") return undefined;
  return {
    ctrl: {
      label: `Set ${endpoint.name} as the communications device`,
      run: async () => {
        check(await deps.setDefaultAudioDevice(endpoint.id, ["communications"]));
      },
    },
  };
}

/**
 * How long an enumeration stands before `load` asks for a fresh one (SI-19).
 *
 * SI-19's rule is "enumerated on overlay show, cached for the lifetime of the
 * showing", and `warm()` is what a showing calls. This is the backstop for a
 * showing that stays up: a card left open for an hour should not still be
 * offering the headphones that were unplugged fifty minutes ago. Past it,
 * `load` still answers from the cache and refreshes behind the keystroke.
 */
export const ACTION_CACHE_MS = 30_000;

/** The last enumeration, and when it was taken. */
interface Snapshot {
  items: ActionItem[];
  at: number;
}

/**
 * Module-level, not per-source, because `createActionSource` is called afresh
 * on every render of the pool (see `defaultSources`) and a cache that lived on
 * the source object would be thrown away with it every keystroke.
 */
let snapshot: Snapshot | null = null;
let inFlight: Promise<ActionItem[]> | null = null;

/** For the tests, which must not inherit each other's enumerations. */
export function resetActionCache(): void {
  snapshot = null;
  inFlight = null;
}

/** What `load` used to do inline: two COM round-trips behind the bridge. */
async function enumerate(deps: ActionDeps): Promise<ActionItem[]> {
  const [devices, toggles] = await Promise.all([
    deps.listAudioDevices(),
    deps.listToggles(),
  ]);

  // AU-2: with no `IPolicyConfig` the endpoint rows do not enter the pool at
  // all. A row that cannot do the thing it names is worse than no row;
  // `/audio` still lists the devices and sends the user to Settings.
  const endpoints: ActionItem[] = devices.switching_available
    ? devices.endpoints.map((endpoint) => ({ sort: "endpoint" as const, endpoint }))
    : [];

  // QT-4 draws an unavailable toggle as a disabled tile with its reason. A
  // ranked row has no such affordance — it would look ordinary and then fail —
  // so an unavailable toggle stays out of the pool and lives only on the Quick
  // Actions card.
  const available: ActionItem[] = toggles
    .filter((toggle) => toggle.available)
    .map((toggle) => ({ sort: "toggle" as const, toggle }));

  return [...endpoints, ...available];
}

/**
 * Takes a fresh enumeration, or joins the one already running.
 *
 * One in flight at a time: a showing that warms while a background refresh is
 * still out would otherwise start a second pair of COM calls for the same
 * answer.
 */
function refresh(deps: ActionDeps): Promise<ActionItem[]> {
  inFlight ??= enumerate(deps)
    .then((items) => {
      snapshot = { items, at: Date.now() };
      return items;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/**
 * SI-87's prefetch for this source, and SI-19's "on show, not on keystroke".
 *
 * Exported as well as being the source's `warm` so the show path can call it
 * without building a pool first.
 */
export function warmActions(deps: ActionDeps = REAL): Promise<void> {
  return refresh(deps).then(
    () => undefined,
    (e) => {
      // A sound card that would not answer is not a reason to fail the
      // showing. `load` will serve whatever it last had, or nothing.
      console.error("flux: could not warm the action source", e);
    },
  );
}

/**
 * Builds the source. `deps` exists for the tests; production calls this with
 * nothing.
 *
 * `keepCommsDevice` mirrors `FluxConfig.audio_keep_comms_device` (AU-3) and
 * decides whether the comms alternate is offered at all. It is passed in rather
 * than read here because the config crosses the bridge once, at the controller,
 * and a source that fetched it per epoch would be doing a round-trip per
 * keystroke.
 */
export function createActionSource(
  deps: ActionDeps = REAL,
  keepCommsDevice = false,
): ResultSource<ActionItem> {
  return {
    kind: "action",
    synchronous: true,
    minQueryLength: MIN_QUERY_LENGTH,

    warm: () => warmActions(deps),

    /**
     * SI-19 and SI-85: the answer is whatever the last enumeration found, and
     * this returns it without awaiting anything.
     *
     * It used to `await` both COM round-trips on every keystroke. They are
     * single-digit milliseconds each, which is precisely the trap — they are
     * fast enough that nobody noticed them costing the 2 ms budget on a quiet
     * machine, and slow enough to blow it whenever the audio stack is busy.
     * SI-85 is a hard sum and no COM call may sit on the keystroke path.
     *
     * A cold cache paints without this source and starts filling it, which is
     * the deadline behaviour SI-84 describes: a source that is not ready is
     * left out of this epoch, not waited for.
     */
    async load(signal) {
      const stale = !snapshot || Date.now() - snapshot.at >= ACTION_CACHE_MS;
      if (stale) {
        // Deliberately not awaited: the next epoch gets the fresh answer.
        void warmActions(deps);
      }
      // The abort is honoured where it can be — by dropping the answer rather
      // than letting a superseded epoch's rows into the pool (SI-76).
      if (signal?.aborted) return [];
      return snapshot?.items ?? [];
    },

    fields: actionFields,

    toResult(item): ResultRowSpec {
      if (item.sort === "endpoint") {
        const { endpoint } = item;
        return {
          key: endpointKey(endpoint),
          kind: "action",
          title: endpointTitle(endpoint),
          subtitle: endpointSubtitle(endpoint),
          icon: endpoint.direction === "render" ? "speaker" : "microphone",
          ...actionFields(item),
          primary: async () => {
            check(await deps.setDefaultAudioDevice(endpoint.id));
          },
          alternates: keepCommsDevice
            ? commsAlternate(endpoint, deps)
            : undefined,
        };
      }

      const { toggle } = item;
      return {
        key: toggleKey(toggle),
        kind: "action",
        title: toggleTitle(toggle),
        subtitle: toggleSubtitle(toggle),
        icon: toggle.group === "power_plan" ? "battery" : "toggle",
        ...actionFields(item),
        primary: async () => {
          // A picker is selected, not flipped: `on` is ignored backend-side for
          // a power plan, and sending `false` would read as "unset the scheme",
          // which is not a thing.
          const next = toggle.group === "power_plan" ? true : toggle.on !== true;
          check(await deps.setToggle(toggle.id, next));
        },
      };
    },
  };
}

