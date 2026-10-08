import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The registry test below builds the *real* source, which reaches the bridge.
 * The rest of this file injects its deps and never gets here; this mock exists
 * so `defaultSources` can be exercised as the app calls it.
 */
const invoked: string[] = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string) => {
    invoked.push(command);
    if (command === "list_audio_devices") {
      return {
        switching_available: true,
        endpoints: [
          {
            id: "{arctis}",
            name: "Headphones (Arctis Nova)",
            adapter: "USB Audio",
            direction: "render",
            default_console: false,
            default_multimedia: false,
            default_communications: false,
          },
        ],
      };
    }
    if (command === "list_toggles") return [];
    return null;
  },
}));

import {
  createActionSource,
  resetActionCache,
  endpointKey,
  endpointSearchText,
  endpointTitle,
  toggleKey,
  MIN_QUERY_LENGTH,
  type ActionDeps,
  type ActionItem,
} from "./actions";
import type { ResultSource } from "./types";
import { defaultSources } from "./index";
import { score } from "../fuzzy";
import { KEY_PREFIX } from "../kinds";
import type { AudioEndpoint, ToggleInfo } from "../commands";

const endpoint = (
  over: Partial<AudioEndpoint> & Pick<AudioEndpoint, "id" | "name">,
): AudioEndpoint => ({
  adapter: "Realtek(R) Audio",
  direction: "render",
  default_console: false,
  default_multimedia: false,
  default_communications: false,
  ...over,
});

const toggle = (
  over: Partial<ToggleInfo> & Pick<ToggleInfo, "id" | "label">,
): ToggleInfo => ({
  group: "radio",
  on: false,
  available: true,
  unavailable_reason: null,
  ...over,
});

const deps = (
  over: Partial<ActionDeps> = {},
): ActionDeps & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    listAudioDevices: async () => ({
      endpoints: [],
      switching_available: true,
    }),
    listToggles: async () => [],
    setDefaultAudioDevice: async (id: string, roles?: string[]) => {
      calls.push(`audio ${id}${roles ? ` [${roles.join(",")}]` : ""}`);
    },
    setToggle: async (id: string, on: boolean) => {
      calls.push(`toggle ${id} ${on}`);
    },
    ...over,
  };
};

/**
 * SI-19: the enumeration happens on show, and `load` serves what it found.
 *
 * So every test that wants rows does what a showing does — warms, then asks.
 * A `load` on a cold cache deliberately answers with nothing, which is its own
 * test below.
 */
const shown = async <T,>(source: ResultSource<T>) => {
  await source.warm!();
  return source.load();
};

beforeEach(resetActionCache);

describe("the action source", () => {
  it("declares the query length AU-4 requires, and the action kind", () => {
    const source = createActionSource(deps());
    expect(source.kind).toBe("action");
    expect(source.minQueryLength).toBe(MIN_QUERY_LENGTH);
    expect(MIN_QUERY_LENGTH).toBe(2);
  });

  it("keys every row in the shared act: namespace, on ids rather than names", () => {
    const speakers = endpoint({
      id: "{0.0.0.00000000}.{abc}",
      name: "Speakers",
    });
    expect(endpointKey(speakers)).toBe(
      `${KEY_PREFIX.action}audio.default:{0.0.0.00000000}.{abc}`,
    );

    expect(toggleKey(toggle({ id: "wifi", label: "Wi-Fi" }))).toBe(
      `${KEY_PREFIX.action}toggle.wifi`,
    );
    expect(
      toggleKey(
        toggle({
          id: "power_plan:{381b}",
          label: "Power plan: Balanced",
          group: "power_plan",
        }),
      ),
    ).toBe(`${KEY_PREFIX.action}power.plan:{381b}`);

    // Renaming a device must not change its key, or its history is orphaned.
    const renamed = { ...speakers, name: "Desk speakers" };
    expect(endpointKey(renamed)).toBe(endpointKey(speakers));
  });

  it("names output and input endpoints as imperative sentences", async () => {
    const source = createActionSource(
      deps({
        listAudioDevices: async () => ({
          switching_available: true,
          endpoints: [
            endpoint({
              id: "out",
              name: "Headphones (Arctis Nova)",
              default_console: true,
            }),
            endpoint({
              id: "in",
              name: "Microphone (Arctis Nova)",
              direction: "capture",
            }),
          ],
        }),
      }),
    );

    const rows = (await shown(source)).map((item) => source.toResult(item));
    expect(rows.map((r) => r.title)).toEqual([
      "Switch audio output to Headphones (Arctis Nova)",
      "Switch audio input to Microphone (Arctis Nova)",
    ]);
    expect(rows[0].subtitle).toBe("Output · Currently default");
    expect(rows[1].subtitle).toBe("Input · Realtek(R) Audio");
    expect(rows.every((r) => r.kind === "action")).toBe(true);
  });

  it("matches 'switch to headphones' through the real matcher (AU-4)", () => {
    // The acceptance criterion, run against `fuzzy.ts` rather than against a
    // substring check: the sentence has to be reachable from the words a person
    // actually types, and the device's own name has to be the field that wins.
    const arctis = endpoint({ id: "out", name: "Headphones (Arctis Nova)" });
    const speakers = endpoint({ id: "spk", name: "Speakers (Realtek Audio)" });

    const best = (device: AudioEndpoint, query: string) =>
      Math.max(
        ...endpointSearchText(device).map((field) => score(query, field) ?? -Infinity),
      );

    expect(score("switch to headphones", endpointTitle(arctis))).not.toBeNull();
    expect(best(arctis, "switch to headphones")).toBeGreaterThan(
      best(speakers, "switch to headphones"),
    );
    // And the bare device name, which is what people usually type.
    expect(best(arctis, "headphones")).toBeGreaterThan(best(speakers, "headphones"));
  });

  it("weights the device name above the sentence around it", async () => {
    const source = createActionSource(
      deps({
        listAudioDevices: async () => ({
          switching_available: true,
          endpoints: [endpoint({ id: "out", name: "Headphones (Arctis Nova)" })],
        }),
      }),
    );
    const [row] = (await shown(source)).map((item) => source.toResult(item));
    expect(row.searchText[0]).toBe("Headphones (Arctis Nova)");
    expect(row.weights?.[0]).toBeGreaterThan(row.weights?.[2] ?? 1);
  });

  it("leaves endpoints out of the pool when Windows will not let Flux switch", async () => {
    // AU-2's degraded surface: `/audio` still lists devices, the pool does not.
    const source = createActionSource(
      deps({
        listAudioDevices: async () => ({
          switching_available: false,
          endpoints: [endpoint({ id: "out", name: "Speakers" })],
        }),
        listToggles: async () => [toggle({ id: "wifi", label: "Wi-Fi" })],
      }),
    );
    const items = await shown(source);
    expect(items.every((i: ActionItem) => i.sort === "toggle")).toBe(true);
  });

  it("drops a superseded epoch's rows rather than ranking them", async () => {
    const source = createActionSource(
      deps({
        listAudioDevices: async () => ({
          switching_available: true,
          endpoints: [endpoint({ id: "out", name: "Speakers" })],
        }),
      }),
    );
    await source.warm!();
    const controller = new AbortController();
    controller.abort();
    expect(await source.load(controller.signal)).toEqual([]);
  });

  it("phrases a toggle by the state it is in", async () => {
    const source = createActionSource(
      deps({
        listToggles: async () => [
          toggle({ id: "wifi", label: "Wi-Fi", on: true }),
          toggle({ id: "bluetooth", label: "Bluetooth", on: false }),
          toggle({
            id: "power_plan:{381b}",
            label: "Power plan: Balanced",
            group: "power_plan",
            on: true,
          }),
        ],
      }),
    );
    const rows = (await shown(source)).map((item) => source.toResult(item));
    expect(rows.map((r) => r.title)).toEqual([
      "Turn Wi-Fi off",
      "Turn Bluetooth on",
      "Power plan: Balanced",
    ]);
    expect(rows[2].subtitle).toBe("Power plan · Currently active");
  });

  it("keeps an unavailable toggle off the pool", async () => {
    const source = createActionSource(
      deps({
        listToggles: async () => [
          toggle({
            id: "bluetooth",
            label: "Bluetooth",
            available: false,
            unavailable_reason: "group policy",
          }),
        ],
      }),
    );
    expect(await shown(source)).toEqual([]);
  });

  it("flips a switch and selects a picker", async () => {
    const d = deps({
      listToggles: async () => [
        toggle({ id: "wifi", label: "Wi-Fi", on: true }),
        toggle({
          id: "power_plan:{381b}",
          label: "Power plan: Balanced",
          group: "power_plan",
          on: false,
        }),
      ],
      listAudioDevices: async () => ({
        switching_available: true,
        endpoints: [endpoint({ id: "{0.0.0}", name: "Speakers" })],
      }),
    });
    const source = createActionSource(d);
    const rows = (await shown(source)).map((item) => source.toResult(item));
    for (const row of rows) await row.primary();

    expect(d.calls).toEqual([
      "audio {0.0.0}",
      "toggle wifi false",
      // A picker is selected, never unset: it is always sent `true`.
      "toggle power_plan:{381b} true",
    ]);
  });

  // The setters resolve with an outcome rather than rejecting, so a refusal has
  // to become a rejection here or the overlay hides as if it had worked.
  it("rejects when the backend reports the switch did not happen", async () => {
    const d = deps({
      listToggles: async () => [toggle({ id: "bluetooth", label: "Bluetooth" })],
      listAudioDevices: async () => ({
        switching_available: true,
        endpoints: [endpoint({ id: "{0.0.0}", name: "Speakers" })],
      }),
      setDefaultAudioDevice: async () => ({ status: "failed", device: "x", message: "no audio" }),
      setToggle: async () => ({ status: "denied", id: "bluetooth", message: "radio denied" }),
    });
    const source = createActionSource(d);
    const [audio, radio] = (await shown(source)).map((item) => source.toResult(item));
    await expect(audio.primary()).rejects.toThrow("no audio");
    await expect(radio.primary()).rejects.toThrow("radio denied");
  });

  it("offers the communications family only when the user keeps one (AU-3)", async () => {
    const devices = async () => ({
      switching_available: true,
      endpoints: [
        endpoint({ id: "{out}", name: "Arctis Nova" }),
        endpoint({ id: "{in}", name: "Arctis Mic", direction: "capture" as const }),
      ],
    });

    const off = createActionSource(deps({ listAudioDevices: devices }), false);
    const offRows = (await shown(off)).map((item) => off.toResult(item));
    expect(offRows.every((r) => r.alternates === undefined)).toBe(true);

    resetActionCache();
    const d = deps({ listAudioDevices: devices });
    const on = createActionSource(d, true);
    const rows = (await shown(on)).map((item) => on.toResult(item));

    expect(rows[0].alternates?.ctrl?.label).toBe(
      "Set Arctis Nova as the communications device",
    );
    // Only outputs: there is no communications role to move an input into.
    expect(rows[1].alternates).toBeUndefined();
    // KB-8 has no Shift verb for an action row.
    expect(rows[0].alternates?.shift).toBeUndefined();

    await rows[0].alternates!.ctrl!.run();
    expect(d.calls).toEqual(["audio {out} [communications]"]);
  });

  it("offers no toggle alternates, per SI-18", async () => {
    const source = createActionSource(
      deps({
        listToggles: async () => [toggle({ id: "wifi", label: "Wi-Fi" })],
      }),
      true,
    );
    const [row] = (await shown(source)).map((item) => source.toResult(item));
    expect(row.alternates).toBeUndefined();
  });

  /**
   * SI-19 and SI-85: no COM call sits on the keystroke path.
   *
   * `load` used to await both round trips per epoch. A cold cache now paints
   * without this source and starts filling it, rather than holding the frame.
   */
  it("answers a cold keystroke with nothing and never awaits the bridge", async () => {
    let devicesAsked = 0;
    let resolveDevices: (v: { switching_available: boolean; endpoints: AudioEndpoint[] }) => void =
      () => {};
    const source = createActionSource(
      deps({
        listAudioDevices: () => {
          devicesAsked += 1;
          return new Promise((resolve) => {
            resolveDevices = resolve;
          });
        },
      }),
    );

    // The enumeration is still in flight, and the keystroke does not wait.
    expect(await source.load()).toEqual([]);
    expect(devicesAsked).toBe(1);

    resolveDevices({
      switching_available: true,
      endpoints: [endpoint({ id: "out", name: "Speakers" })],
    });
    // One turn for the enumeration to land in the cache.
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    const rows = (await source.load()).map((item) => source.toResult(item));
    expect(rows.map((r) => r.title)).toEqual(["Switch audio output to Speakers"]);
    // And a second keystroke costs no further round trip.
    await source.load();
    expect(devicesAsked).toBe(1);
  });

  /** SI-87: the showing's `warm` is what populates it, and every keystroke
   *  inside that showing is free. */
  it("populates the cache from warm, and the keystrokes after it cost nothing", async () => {
    const d = deps({
      listAudioDevices: async () => ({
        switching_available: true,
        endpoints: [endpoint({ id: "out", name: "Speakers" })],
      }),
    });
    let asked = 0;
    const counted: ActionDeps = {
      ...d,
      listAudioDevices: async () => {
        asked += 1;
        return d.listAudioDevices();
      },
    };
    const source = createActionSource(counted);

    await source.warm!();
    expect((await source.load()).length).toBe(1);
    expect(asked).toBe(1);

    // Every keystroke of the showing after it, free: SI-19's "cached for the
    // lifetime of the showing", which is what the 2 ms budget depends on.
    for (let i = 0; i < 20; i += 1) await source.load();
    expect(asked).toBe(1);

    // The next showing takes a fresh reading, so a device unplugged in between
    // stops being offered.
    await source.warm!();
    expect(asked).toBe(2);
  });
});

/**
 * The wiring, not the source: AU-3's setting has to survive the trip from
 * `FluxConfig` through `defaultSources` to the row the user presses. It got
 * this far once and stopped at the registry, which registered a fixed source
 * that could never see the flag.
 */
describe("the registered action source (AU-3)", () => {
  const registry = (keepCommsDevice?: boolean) =>
    defaultSources({
      apps: [],
      recents: [],
      tools: [],
      launchApp: () => {},
      openPath: () => {},
      keepCommsDevice,
    }).find((source) => source.kind === "action")!;

  const headphonesRow = async (keepCommsDevice?: boolean) => {
    const source = registry(keepCommsDevice);
    const items = await shown(source);
    const rows = items.map((item) => source.toResult(item));
    return rows.find((row) => row.title.includes("Headphones"))!;
  };

  it("carries the communications alternate when the user keeps one", async () => {
    const row = await headphonesRow(true);
    expect(row.title).toBe("Switch audio output to Headphones (Arctis Nova)");
    expect(row.alternates?.ctrl?.label).toBe(
      "Set Headphones (Arctis Nova) as the communications device",
    );
  });

  it("does not, when they do not", async () => {
    expect((await headphonesRow(false)).alternates).toBeUndefined();
    // Unset is the shipped default, and the shipped default is off.
    expect((await headphonesRow()).alternates).toBeUndefined();
  });

  it("reaches the bridge for its rows", async () => {
    // Its own `load`, and its own slice of the log: reading `invoked` as it
    // stood after the tests above made this pass on their traffic rather than
    // on anything it did itself.
    const before = invoked.length;
    await registry().warm!();
    expect(invoked.slice(before)).toContain("list_audio_devices");
  });
});
