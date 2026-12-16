// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { installFakeBackend, neutralIcon, sampleConfig } from "./fakeBackend";

type Internals = {
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  transformCallback: (fn: (payload: unknown) => void) => number;
};
const internals = () => (window as unknown as { __TAURI_INTERNALS__: Internals }).__TAURI_INTERNALS__;

afterEach(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  delete (window as unknown as Record<string, unknown>).__fluxEmit;
});

describe("fake backend", () => {
  it("follows the widget theme unless asked for the launcher's own surface", () => {
    expect(sampleConfig({ theme: "thermal" })).toMatchObject({
      widget_theme: "thermal",
      launcher_follows_widgets: true,
    });
    expect(sampleConfig({ theme: "surface" })).toMatchObject({
      widget_theme: "noir",
      launcher_follows_widgets: false,
    });
  });

  it("answers get_config with the requested layout and motion", async () => {
    installFakeBackend({ theme: "prism", layout: "sheet", motion: "instant" });
    const cfg = (await internals().invoke("get_config")) as Record<string, unknown>;
    expect(cfg.widget_theme).toBe("prism");
    expect(cfg.layout).toBe("sheet");
    expect(cfg.motion).toBe("instant");
  });

  it("gives every app a generated icon, never a file path", async () => {
    installFakeBackend({ theme: "noir" });
    const apps = (await internals().invoke("index_apps")) as Array<{ icon: string }>;
    expect(apps).toHaveLength(9);
    for (const app of apps) expect(app.icon.startsWith("data:image/svg+xml,")).toBe(true);
  });

  it("returns an empty list for the list commands it has no sample for, and null otherwise", async () => {
    installFakeBackend({ theme: "noir" });
    expect(await internals().invoke("snippets_list")).toEqual([]);
    expect(await internals().invoke("list_anything")).toBeNull();
    expect(await internals().invoke("do_something")).toBeNull();
  });

  it("answers the audio devices with an object, not a list", async () => {
    installFakeBackend({ theme: "noir" });
    expect(await internals().invoke("list_audio_devices")).toEqual({ endpoints: [], switching_available: false });
  });

  it("replays events to listeners through __fluxEmit", async () => {
    installFakeBackend({ theme: "noir" });
    const seen: unknown[] = [];
    const handler = internals().transformCallback((e) => seen.push(e));
    await internals().invoke("plugin:event|listen", { event: "x", handler });
    (window as unknown as { __fluxEmit: (e: string, p: unknown) => void }).__fluxEmit("x", 7);
    expect(seen).toEqual([{ event: "x", id: 0, payload: 7 }]);
  });

  it("fills the tasks, tools and workspace cards with real content", async () => {
    installFakeBackend({ theme: "noir" });
    const notes = (await internals().invoke("get_notes")) as {
      tasks: Array<{ done: boolean; due_ms?: number }>;
    };
    expect(notes.tasks).toHaveLength(5);
    expect(notes.tasks.filter((t) => t.done)).toHaveLength(1);
    const frozen = new Date("2026-12-14T18:49:00").getTime();
    expect(notes.tasks.some((t) => t.due_ms !== undefined && t.due_ms < frozen)).toBe(true);

    const cfg = sampleConfig({ theme: "noir" });
    expect(cfg.widget_tools).toHaveLength(4);
    expect(cfg.workspaces.length).toBeGreaterThan(0);
    for (const ws of cfg.workspaces) expect(ws.apps.length).toBeGreaterThan(0);
  });

  it("makes the same icon for the same name", () => {
    expect(neutralIcon("Claude")).toBe(neutralIcon("Claude"));
    expect(neutralIcon("Claude")).not.toBe(neutralIcon("Chrome"));
  });
});
