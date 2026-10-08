import { describe, expect, it } from "vitest";

import type { SidebarEntry, ToggleInfo } from "./commands";
import {
  addModule,
  available,
  catalogue,
  cycleSize,
  defaultLayout,
  entriesOf,
  moveModule,
  needsFor,
  orderToggles,
  removeModule,
  resolveLayout,
  sameLayout,
  specFor,
  splitModuleId,
  toSaved,
} from "./sidebarModules";

const toggle = (id: string, label: string): ToggleInfo => ({
  id,
  label,
  group: "radio",
  on: false,
  available: true,
  unavailable_reason: null,
});

const TOGGLES = [
  toggle("wifi", "Wi-Fi"),
  toggle("bluetooth", "Bluetooth"),
  toggle("dark_mode", "Dark mode"),
];

const ids = (list: readonly { id: string }[]) => list.map((e) => e.id);

describe("the default layout", () => {
  it("is today's column: tools, network, rings, actions, then the toggles", () => {
    expect(ids(defaultLayout(TOGGLES, ["dark_mode"]))).toEqual([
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
      "toggle:dark_mode",
      "toggle:wifi",
      "toggle:bluetooth",
    ]);
  });

  it("is small everywhere except the network row and the readings", () => {
    const layout = defaultLayout(TOGGLES, []);
    const wide = new Set(["network", "ring:cpu", "ring:ram", "ring:ssd"]);
    expect(layout.filter((e) => wide.has(e.id)).every((e) => e.size === "wide")).toBe(true);
    expect(layout.filter((e) => !wide.has(e.id)).every((e) => e.size === "small")).toBe(true);
  });
});

describe("resolveLayout", () => {
  it("draws the default for a column that was never arranged", () => {
    expect(ids(resolveLayout([], TOGGLES, []))).toEqual(ids(defaultLayout(TOGGLES, [])));
  });

  it("draws a new toggle on a never-arranged column but not on an arranged one", () => {
    const night = toggle("night_light", "Night light");
    expect(ids(resolveLayout([], [...TOGGLES, night], []))).toContain("toggle:night_light");

    const arranged: SidebarEntry[] = [{ id: "toggle:wifi", size: "small" }];
    expect(ids(resolveLayout(arranged, [...TOGGLES, night], []))).toEqual(["toggle:wifi"]);
  });

  it("skips an id nothing draws", () => {
    const saved: SidebarEntry[] = [
      { id: "future:thing", size: "small" },
      { id: "media", size: "wide" },
    ];
    expect(ids(resolveLayout(saved, TOGGLES, []))).toEqual(["media"]);
  });

  it("resolves a size the module does not offer to its default", () => {
    expect(resolveLayout([{ id: "network", size: "small" }], TOGGLES, [])[0].size).toBe("wide");
  });

  it("keeps a toggle drawable, under a readable name, while the toggles are still loading", () => {
    const placed = resolveLayout(
      [
        { id: "toggle:wifi", size: "small" },
        { id: "toggle:power_plan:{381b4222}", size: "small" },
      ],
      null,
      [],
    );
    expect(placed.map((p) => p.spec.label)).toEqual(["Wi-Fi", "Power plan"]);
  });

  it("drops a toggle the machine no longer offers", () => {
    expect(resolveLayout([{ id: "toggle:focus_assist", size: "small" }], TOGGLES, [])).toEqual([]);
  });

  it("places an id once, the first entry winning", () => {
    const saved: SidebarEntry[] = [
      { id: "media", size: "wide" },
      { id: "media", size: "large" },
    ];
    const placed = resolveLayout(saved, TOGGLES, []);
    expect(placed.map((p) => [p.id, p.size])).toEqual([["media", "wide"]]);
  });

  it("draws no toggle module for a bare toggle prefix", () => {
    expect(resolveLayout([{ id: "toggle:", size: "small" }], null, [])).toEqual([]);
  });
});

describe("specFor", () => {
  it("answers undefined for a toggle id with nothing after the prefix", () => {
    expect(specFor("toggle:", TOGGLES)).toBeUndefined();
    expect(specFor("toggle:", null)).toBeUndefined();
  });
});

describe("edits", () => {
  const list: SidebarEntry[] = [
    { id: "a", size: "small" },
    { id: "b", size: "small" },
    { id: "c", size: "small" },
  ];

  it("adds a module at its default size, once", () => {
    const media = specFor("media", TOGGLES)!;
    const added = addModule(list, media);
    expect(added[added.length - 1]).toEqual({ id: "media", size: "wide" });
    expect(addModule(added, media)).toEqual(added);
  });

  it("removes a module", () => {
    expect(ids(removeModule(list, "b"))).toEqual(["a", "c"]);
  });

  it("refuses to remove the last module, which would bring the default back", () => {
    const only: SidebarEntry[] = [{ id: "a", size: "small" }];
    expect(removeModule(only, "a")).toEqual([{ id: "a", size: "small" }]);
  });

  it("moves a module and clamps at the ends", () => {
    expect(ids(moveModule(list, 0, 2))).toEqual(["b", "c", "a"]);
    expect(ids(moveModule(list, 2, -5))).toEqual(["c", "a", "b"]);
  });

  it("cycles through the sizes a module offers and wraps", () => {
    const ring = specFor("ring:cpu", TOGGLES)!;
    const small = cycleSize([{ id: "ring:cpu", size: "wide" }], "ring:cpu", ring);
    expect(small[0].size).toBe("small");
    const big = cycleSize(small, "ring:cpu", ring);
    expect(big[0].size).toBe("large");
    expect(cycleSize(big, "ring:cpu", ring)[0].size).toBe("wide");
  });

  it("leaves a single-size module alone", () => {
    const net = specFor("network", TOGGLES)!;
    expect(cycleSize([{ id: "network", size: "wide" }], "network", net)[0].size).toBe("wide");
  });
});

describe("sameLayout", () => {
  const list: SidebarEntry[] = [
    { id: "a", size: "small" },
    { id: "b", size: "wide" },
  ];

  it("is true for lists with the same ids and sizes in the same order", () => {
    expect(sameLayout(list, [{ id: "a", size: "small" }, { id: "b", size: "wide" }])).toBe(true);
    expect(sameLayout([], [])).toBe(true);
  });

  it("is false for a different order", () => {
    expect(sameLayout(list, [list[1], list[0]])).toBe(false);
  });

  it("is false for a different size", () => {
    expect(sameLayout(list, [list[0], { id: "b", size: "small" }])).toBe(false);
  });

  it("is false for different lengths", () => {
    expect(sameLayout(list, [list[0]])).toBe(false);
    expect(sameLayout([list[0]], list)).toBe(false);
  });
});

describe("saving", () => {
  it("keeps what it could not draw, after what it could", () => {
    const saved: SidebarEntry[] = [
      { id: "future:thing", size: "small" },
      { id: "media", size: "wide" },
      { id: "tool:terminal", size: "small" },
    ];
    const placed = resolveLayout(saved, TOGGLES, []);
    const edited = removeModule(entriesOf(placed), "media");

    expect(toSaved(edited, saved, placed)).toEqual([
      { id: "tool:terminal", size: "small" },
      { id: "future:thing", size: "small" },
    ]);
  });

  it("keeps an id it could not draw only once, the first entry winning", () => {
    const saved: SidebarEntry[] = [
      { id: "future:x", size: "small" },
      { id: "future:x", size: "wide" },
      { id: "tool:terminal", size: "small" },
    ];
    const placed = resolveLayout(saved, TOGGLES, []);

    expect(toSaved(entriesOf(placed), saved, placed)).toEqual([
      { id: "tool:terminal", size: "small" },
      { id: "future:x", size: "small" },
    ]);
  });
});

describe("the gallery", () => {
  it("offers everything that is not already on the column", () => {
    const placed = resolveLayout([{ id: "media", size: "wide" }], TOGGLES, []);
    const offered = ids(available(placed, TOGGLES));

    expect(offered).not.toContain("media");
    expect(offered).toContain("volume");
    expect(offered).toContain("toggle:bluetooth");
    expect(offered.length).toBe(catalogue(TOGGLES).length - 1);
  });
});

describe("module ids", () => {
  it("splits on the first colon only", () => {
    expect(splitModuleId("toggle:power_plan:{381b}")).toEqual({
      kind: "toggle",
      rest: "power_plan:{381b}",
    });
    expect(splitModuleId("network")).toEqual({ kind: "network", rest: "" });
  });
});

describe("what the column needs polled", () => {
  it("polls stats and audio for the default column", () => {
    expect(needsFor([])).toEqual({ stats: true, audio: true });
  });

  it("polls neither for a column of tools", () => {
    expect(needsFor([{ id: "tool:terminal", size: "small" }])).toEqual({
      stats: false,
      audio: false,
    });
  });
});

describe("toggle order (QT-1)", () => {
  it("draws the named toggles in the order the config names them", () => {
    expect(ids(orderToggles(TOGGLES, ["dark_mode", "wifi", "bluetooth"]))).toEqual([
      "dark_mode",
      "wifi",
      "bluetooth",
    ]);
  });

  it("draws an unnamed toggle after the named ones", () => {
    expect(ids(orderToggles(TOGGLES, ["bluetooth"]))).toEqual(["bluetooth", "wifi", "dark_mode"]);
  });

  it("ignores an id that no toggle answers to", () => {
    expect(ids(orderToggles(TOGGLES, ["night_light", "wifi"]))).toEqual([
      "wifi",
      "bluetooth",
      "dark_mode",
    ]);
  });
});
