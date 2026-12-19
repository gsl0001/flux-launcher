import { describe, expect, it } from "vitest";

import { LAUNCHER_PARTS, WIDGET_CARDS, WIDGET_PARTS } from "../lib/themeContract";
import { frameOf, isPartKey, opacityAllowed, partLabel, rootCard, setPart, splitKey, withProp } from "./parts";

describe("part keys", () => {
  it("accepts every card's parts and every launcher part", () => {
    for (const card of WIDGET_CARDS) for (const part of WIDGET_PARTS) expect(isPartKey(`${card}/${part}`)).toBe(true);
    for (const part of LAUNCHER_PARTS) expect(isPartKey(`launcher/${part}`)).toBe(true);
  });

  it.each(["clock", "clock/", "/time", "clock/nope", "nope/time", "launcher/time", "clock/dim", "clock/time/x", "__proto__", 7, null])(
    "refuses %j",
    (v) => expect(isPartKey(v)).toBe(false),
  );

  it("splits a key and names the frame that renders it", () => {
    expect(splitKey("clock/time")).toEqual({ scope: "clock", part: "time" });
    expect(splitKey("launcher/field-input")).toEqual({ scope: "launcher", part: "field-input" });
    expect(frameOf("clock/time")).toBe("cards");
    expect(frameOf("launcher/field")).toBe("launcher");
  });

  it("labels a part with its card", () => {
    expect(partLabel("clock/time")).toBe("Clock › time");
    expect(partLabel("workspace/heading")).toBe("Workspaces › heading");
    expect(partLabel("launcher/field")).toBe("Launcher › field");
  });

  it("knows a card's root: its card part, or the clock's face", () => {
    expect(rootCard("system/card")).toBe("system");
    expect(rootCard("clock/face")).toBe("clock");
    expect(rootCard("system/face")).toBeNull();
    expect(rootCard("clock/time")).toBeNull();
    expect(rootCard("launcher/pane")).toBeNull();
  });

  it("never offers opacity on the search field", () => {
    expect(opacityAllowed("launcher/field")).toBe(false);
    expect(opacityAllowed("launcher/field-input")).toBe(false);
    expect(opacityAllowed("launcher/field-icon")).toBe(true);
    expect(opacityAllowed("clock/time")).toBe(true);
  });
});

describe("editing a part", () => {
  it("sets and clears one property without touching the rest", () => {
    expect(withProp(undefined, "color", "#ff0000")).toEqual({ color: "#ff0000" });
    expect(withProp({ color: "#ff0000", size: 120 }, "color", undefined)).toEqual({ size: 120 });
    expect(withProp({ size: 120 }, "size", undefined)).toBeUndefined();
  });

  it("adds, replaces and removes a part without mutating", () => {
    const parts = { "clock/time": { color: "#ff0000" } };
    expect(setPart(parts, "clock/date", { size: 90 })).toEqual({ "clock/time": { color: "#ff0000" }, "clock/date": { size: 90 } });
    expect(setPart(parts, "clock/time", undefined)).toEqual({});
    expect(parts).toEqual({ "clock/time": { color: "#ff0000" } });
  });
});
