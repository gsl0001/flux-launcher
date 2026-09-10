import { describe, expect, it } from "vitest";

import { accessibleName } from "./resultName";
import { actionsFor } from "../components/RowActions";
import type { Result } from "./buildResults";

/**
 * AX-7 and KB-6, as pure functions.
 *
 * Both are the kind of rule a DOM test states badly: "what is this row called"
 * and "what verbs does this kind offer" are answers about the row, and asserting
 * them through a rendered listbox buries them in query syntax.
 */

const row = (over: Partial<Result> = {}): Result =>
  ({
    key: "app:C:/chrome.exe",
    kind: "app",
    name: "Chrome",
    detail: "C:/Program Files",
    icon: null,
    run: async () => {},
    ...over,
  }) as Result;

describe("AX-7, the accessible name", () => {
  /** `"{name}, {kind}, {detail}"` is the base. */
  it("is the name, the kind and the detail", () => {
    expect(accessibleName(row())).toBe("Chrome, app, C:/Program Files");
  });

  /** A row with no detail does not get a trailing comma and an empty field. */
  it("leaves the detail out when there is none", () => {
    expect(accessibleName(row({ detail: "" }))).toBe("Chrome, app");
  });

  /** The suffix T8 left for T11: only where Space will actually preview. */
  it("adds ', previewable' exactly where the preview binding is live", () => {
    expect(accessibleName(row({ kind: "file", name: "report.pdf" }), true)).toBe(
      "report.pdf, file, C:/Program Files, previewable",
    );
    expect(accessibleName(row({ kind: "file", name: "report.pdf" }), false)).toBe(
      "report.pdf, file, C:/Program Files",
    );
  });

  it("says a window is minimized", () => {
    const name = accessibleName(
      row({
        kind: "window",
        name: "Inbox",
        window: { hwnd: 1, z: 0, group: "g", identityKey: "k", minimized: true },
      }),
    );
    expect(name).toContain(", minimized");
  });

  it("says how many windows a collapsed group stands for", () => {
    const name = accessibleName(
      row({
        kind: "window",
        window: { hwnd: 1, z: 0, group: "g", identityKey: "k", minimized: false, groupSize: 3 },
      }),
    );
    expect(name).toContain(", 3 windows");
  });

  /** SI-75: a row whose target has gone says so, not only by being dimmed. */
  /** AX-7's `", elevated"` — WS-10 / SI-34's restricted window. */
  it("says a window belongs to an elevated process", () => {
    const name = accessibleName(
      row({
        kind: "window",
        window: { hwnd: 1, z: 0, group: "g", identityKey: "k", minimized: false, restricted: true },
      }),
    );
    expect(name).toContain(", elevated");
  });

  /** AX-7's `", off-screen"` — SI-32. */
  it("says a window is off-screen", () => {
    const name = accessibleName(
      row({
        kind: "window",
        window: { hwnd: 1, z: 0, group: "g", identityKey: "k", minimized: false, offScreen: true },
      }),
    );
    expect(name).toContain(", off-screen");
  });

  /** Neither suffix appears on a window that is neither. */
  it("says neither of an ordinary window", () => {
    const name = accessibleName(
      row({
        kind: "window",
        window: {
          hwnd: 1,
          z: 0,
          group: "g",
          identityKey: "k",
          minimized: false,
          restricted: false,
          offScreen: false,
        },
      }),
    );
    expect(name).not.toContain("elevated");
    expect(name).not.toContain("off-screen");
  });

  /** AX-7 lists them in this order, so two rows in the same state read alike:
   *  minimized, then the group count, then the two window states. */
  it("orders elevated and off-screen after the count", () => {
    const name = accessibleName(
      row({
        kind: "window",
        window: {
          hwnd: 1,
          z: 0,
          group: "g",
          identityKey: "k",
          minimized: true,
          restricted: true,
          offScreen: true,
          groupSize: 2,
        },
      }),
    );
    expect(name.indexOf("minimized")).toBeLessThan(name.indexOf("2 windows"));
    expect(name.indexOf("2 windows")).toBeLessThan(name.indexOf("elevated"));
    expect(name.indexOf("elevated")).toBeLessThan(name.indexOf("off-screen"));
  });

  it("says a row is stale", () => {
    expect(accessibleName(row({ stale: true }))).toContain(", stale");
  });

  /** SI-70's collapse is a fact about the list, and it is announced. */
  it("says which of how many a collapsed list is showing", () => {
    expect(accessibleName(row({ collapsedOf: 14 }))).toContain(", 1 of 14");
  });

  /** The suffixes always come in AX-7's order, so two rows in the same state
   *  are described the same way round. */
  it("puts the suffixes in one order", () => {
    const name = accessibleName(
      row({
        kind: "window",
        name: "Inbox",
        detail: "Mail",
        stale: true,
        window: {
          hwnd: 1,
          z: 0,
          group: "g",
          identityKey: "k",
          minimized: true,
          groupSize: 2,
          restricted: true,
          offScreen: true,
        },
      }),
      true,
    );
    // All six suffixes at once, spelled as the whole name rather than as
    // indexes: AX-7's acceptance is the order, and an assertion on the sentence
    // cannot pass while the sentence is wrong.
    expect(name).toBe(
      "Inbox, window, Mail, minimized, 2 windows, elevated, off-screen, stale, previewable",
    );
  });
});

describe("KB-6, the verbs a row offers", () => {
  /** Every row has a primary; the label is a verb, not the row's own name. */
  it("always offers the primary, named as a verb", () => {
    expect(actionsFor(row()).map((a) => a.label)).toEqual(["Launch"]);
    expect(actionsFor(row({ kind: "window" })).map((a) => a.label)).toEqual([
      "Switch to this window",
    ]);
    expect(actionsFor(row({ kind: "setting" })).map((a) => a.label)).toEqual([
      "Open this settings page",
    ]);
  });

  /** KB-8's matrix has holes, so a row with no `Shift+Enter` verb offers none
   *  rather than a placeholder that does nothing. */
  it("offers only the alternates the row actually has", () => {
    const withCtrl = row({
      kind: "setting",
      alternates: { ctrl: { label: "Copy the URI", run: async () => {} } },
    });
    const menu = actionsFor(withCtrl);
    expect(menu.map((a) => a.label)).toEqual(["Open this settings page", "Copy the URI"]);
    expect(menu.map((a) => a.chord)).toEqual([null, "Ctrl+Enter"]);
  });

  it("keeps KB-8's column order: primary, shift, ctrl", () => {
    const both = row({
      alternates: {
        shift: { label: "Launch a new window", run: async () => {} },
        ctrl: { label: "Open the install folder", run: async () => {} },
      },
    });
    expect(actionsFor(both).map((a) => a.chord)).toEqual([null, "Shift+Enter", "Ctrl+Enter"]);
  });

  /** A hint row does nothing when picked, so a menu over it would lie. */
  it("offers nothing on a hint row", () => {
    expect(actionsFor(row({ hint: true }))).toEqual([]);
    expect(actionsFor(undefined)).toEqual([]);
  });
});
