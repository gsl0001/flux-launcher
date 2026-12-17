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

  it("answers the weather card's Open-Meteo requests without the network", async () => {
    installFakeBackend({ theme: "noir" });
    const cfg = sampleConfig({ theme: "noir" });
    expect(cfg.weather_place).not.toBe("");
    expect(cfg.weather_connect).toBe(true);

    const found = await fetch("https://geocoding-api.open-meteo.com/v1/search?count=1&name=x").then((r) => r.json());
    expect(found.results[0].name).toBe(cfg.weather_place);
    const data = await fetch("https://api.open-meteo.com/v1/forecast?latitude=1").then((r) => r.json());
    expect(typeof data.current.temperature_2m).toBe("number");
    // The forecast strip starts at the hour after `current.time`, so that hour
    // must be in the series with hours after it.
    const at = data.hourly.time.findIndex((t: string) => t.slice(0, 13) === data.current.time.slice(0, 13));
    expect(at).toBeGreaterThanOrEqual(0);
    expect(data.hourly.time.length - at).toBeGreaterThan(6);
  });

  it("plays a track with a timeline, a cover and a volume the card can print", async () => {
    installFakeBackend({ theme: "noir" });
    const track = (await internals().invoke("get_now_playing")) as {
      title: string;
      playing: boolean;
      position_s: number;
      duration_s: number;
    };
    expect(track.title).toBe("Sample Track");
    expect(track.playing).toBe(true);
    expect(track.position_s).toBeGreaterThan(0);
    expect(track.position_s).toBeLessThan(track.duration_s);
    expect(String(await internals().invoke("get_media_art"))).toMatch(/^data:image\/svg\+xml,/);
    const audio = (await internals().invoke("get_audio_state")) as { volume: number };
    expect(audio.volume).toBeGreaterThan(0);
    expect(audio.volume).toBeLessThanOrEqual(1);
  });

  it("makes the same icon for the same name", () => {
    expect(neutralIcon("Claude")).toBe(neutralIcon("Claude"));
    expect(neutralIcon("Claude")).not.toBe(neutralIcon("Chrome"));
  });
});

describe("asTauri", () => {
  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).isTauri;
  });

  it("is off by default, so the review page is unchanged", async () => {
    installFakeBackend({ theme: "noir" });
    expect((window as unknown as Record<string, unknown>).isTauri).toBeUndefined();
    expect(await internals().invoke("wallpaper_backdrop", { x: 0, y: 0, width: 8, height: 8, knownRevision: null })).toBeNull();
  });

  it("answers the wallpaper and the window's real size", async () => {
    installFakeBackend({ theme: "liquid", asTauri: true });
    expect((window as unknown as Record<string, unknown>).isTauri).toBe(true);
    const buf = (await internals().invoke("wallpaper_backdrop", { x: 0, y: 0, width: 8, height: 4, knownRevision: null })) as ArrayBuffer;
    expect(new DataView(buf).getUint32(4, true)).toBe(8);
    const size = await internals().invoke("plugin:window|inner_size", { label: "main" });
    expect(size).toEqual({
      width: Math.round(window.innerWidth * window.devicePixelRatio),
      height: Math.round(window.innerHeight * window.devicePixelRatio),
    });
    expect(await internals().invoke("plugin:window|inner_position", { label: "main" })).toEqual({ x: 0, y: 0 });
    expect(await internals().invoke("plugin:window|scale_factor", { label: "main" })).toBe(window.devicePixelRatio);
  });
});
