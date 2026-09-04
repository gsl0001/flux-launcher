import { describe, expect, it } from "vitest";

import {
  createActionSource,
  endpointKey,
  toggleKey,
  MIN_QUERY_LENGTH,
  type ActionDeps,
  type ActionItem,
} from "./actions";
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

const toggle = (over: Partial<ToggleInfo> & Pick<ToggleInfo, "id" | "label">): ToggleInfo => ({
  group: "radio",
  on: false,
  available: true,
  unavailable_reason: null,
  ...over,
});

const deps = (over: Partial<ActionDeps> = {}): ActionDeps & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    listAudioDevices: async () => ({ endpoints: [], switching_available: true }),
    listToggles: async () => [],
    setDefaultAudioDevice: async (id: string) => {
      calls.push(`audio ${id}`);
    },
    setToggle: async (id: string, on: boolean) => {
      calls.push(`toggle ${id} ${on}`);
    },
    ...over,
  };
};

describe("the action source", () => {
  it("declares the query length AU-4 requires, and the action kind", () => {
    const source = createActionSource(deps());
    expect(source.kind).toBe("action");
    expect(source.minQueryLength).toBe(MIN_QUERY_LENGTH);
    expect(MIN_QUERY_LENGTH).toBe(2);
  });

  it("keys every row in the act: namespace, on ids rather than names", () => {
    const speakers = endpoint({ id: "{0.0.0.00000000}.{abc}", name: "Speakers" });
    expect(endpointKey(speakers)).toBe("act:audio.default:{0.0.0.00000000}.{abc}");

    expect(toggleKey(toggle({ id: "wifi", label: "Wi-Fi" }))).toBe("act:toggle.wifi");
    expect(
      toggleKey(
        toggle({ id: "power_plan:{381b}", label: "Power plan: Balanced", group: "power_plan" }),
      ),
    ).toBe("act:power.plan:{381b}");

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
            endpoint({ id: "out", name: "Headphones (Arctis Nova)", default_console: true }),
            endpoint({ id: "in", name: "Microphone (Arctis Nova)", direction: "capture" }),
          ],
        }),
      }),
    );

    const rows = (await source.load()).map((item) => source.toResult(item));
    expect(rows.map((r) => r.title)).toEqual([
      "Switch output to Headphones (Arctis Nova)",
      "Switch input to Microphone (Arctis Nova)",
    ]);
    expect(rows[0].subtitle).toBe("Output · Currently default");
    expect(rows[1].subtitle).toBe("Input · Realtek(R) Audio");
    expect(rows.every((r) => r.kind === "action")).toBe(true);
  });

  it("matches an endpoint on its own name, not only on the sentence", async () => {
    const source = createActionSource(
      deps({
        listAudioDevices: async () => ({
          switching_available: true,
          endpoints: [endpoint({ id: "out", name: "Headphones (Arctis Nova)" })],
        }),
      }),
    );
    const [row] = (await source.load()).map((item) => source.toResult(item));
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
    const items = await source.load();
    expect(items.every((i: ActionItem) => i.sort === "toggle")).toBe(true);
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
    const rows = (await source.load()).map((item) => source.toResult(item));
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
    expect(await source.load()).toEqual([]);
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
    const rows = (await source.load()).map((item) => source.toResult(item));
    for (const row of rows) await row.primary();

    expect(d.calls).toEqual([
      "audio {0.0.0}",
      "toggle wifi false",
      // A picker is selected, never unset: it is always sent `true`.
      "toggle power_plan:{381b} true",
    ]);
  });

  it("offers no secondary actions, per SI-18", async () => {
    const source = createActionSource(
      deps({
        listToggles: async () => [toggle({ id: "wifi", label: "Wi-Fi" })],
      }),
    );
    const [row] = (await source.load()).map((item) => source.toResult(item));
    expect(row.secondary).toBeUndefined();
  });
});
