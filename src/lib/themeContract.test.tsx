// @vitest-environment jsdom
// src/lib/themeContract.test.tsx
import { readFileSync } from "node:fs";
import type { ReactElement } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installFakeBackend, sampleConfig } from "../builder/fakeBackend";
import {
  AudioCard, ClockCard, LaunchCard, RecentCard, SystemCard, TasksCard, ToolsCard, WeatherCard, WorkspaceCard,
} from "../components/WidgetCards";
import { appKey, type Usage } from "./frecency";
import { renderLauncher, uninstallFake } from "../test/renderLauncher";
import { launcherGrid, widgetGrid } from "./regions";
import {
  FLUX_WINDOWS, LAUNCHER_LAYOUTS, LAUNCHER_PARTS, LAUNCHER_REGIONS, WIDGET_CARDS, WIDGET_PARTS, WIDGET_REGIONS,
  type LauncherLayout, type WidgetCard,
} from "./themeContract";

const cards = readFileSync("src/components/WidgetCards.tsx", "utf8");

/** Every literal part name the card source writes, plus the two the audio
 *  transport writes through a ternary. */
function partsInSource(): Set<string> {
  const found = new Set<string>();
  for (const m of cards.matchAll(/data-part="([a-z-]+(?: [a-z-]+)*)"/g)) {
    for (const name of m[1].split(" ")) found.add(name);
  }
  for (const m of cards.matchAll(/data-part=\{[^}]*\}/g)) {
    for (const lit of m[0].matchAll(/"([a-z-]+)"/g)) found.add(lit[1]);
  }
  return found;
}

/** Every literal region name the card source writes, directly or through the
 *  `region` prop of Heading, Quiet and More. */
function regionsInSource(): Set<string> {
  const found = new Set<string>();
  for (const m of cards.matchAll(/data-region="([a-z-]+)"/g)) found.add(m[1]);
  for (const m of cards.matchAll(/<(?:Heading|Quiet|More)\b[^>]*?\bregion="([a-z-]+)"/g)) found.add(m[1]);
  return found;
}

describe("the widget contract", () => {
  it("names the two kinds of window", () => {
    expect(FLUX_WINDOWS).toEqual(["launcher", "widget"]);
  });

  it("lists exactly the parts the cards write", () => {
    expect([...partsInSource()].sort()).toEqual([...WIDGET_PARTS].sort());
  });

  it("has no duplicate names", () => {
    expect(new Set(WIDGET_PARTS).size).toBe(WIDGET_PARTS.length);
    expect(new Set(WIDGET_CARDS).size).toBe(WIDGET_CARDS.length);
  });

  it("lists regions for every card and only for cards", () => {
    expect(Object.keys(WIDGET_REGIONS).sort()).toEqual([...WIDGET_CARDS].sort());
  });

  it("lists exactly the regions the cards write", () => {
    const listed = new Set(Object.values(WIDGET_REGIONS).flat());
    expect([...regionsInSource()].sort()).toEqual([...listed].sort());
  });

  it("uses lowercase, hyphenated names everywhere", () => {
    const all = [...WIDGET_PARTS, ...WIDGET_CARDS, ...Object.values(WIDGET_REGIONS).flat()];
    for (const name of all) expect(name).toMatch(/^[a-z]+(-[a-z]+)*$/);
  });
});

describe("the launcher contract", () => {
  it("names the two layouts", () => {
    expect([...LAUNCHER_LAYOUTS]).toEqual(["workbench", "sheet"]);
  });

  it("lists regions for each layout and only for layouts", () => {
    expect(Object.keys(LAUNCHER_REGIONS).sort()).toEqual([...LAUNCHER_LAYOUTS].sort());
  });

  it("has no duplicate names", () => {
    expect(new Set(LAUNCHER_PARTS).size).toBe(LAUNCHER_PARTS.length);
    for (const l of LAUNCHER_LAYOUTS) expect(new Set(LAUNCHER_REGIONS[l]).size).toBe(LAUNCHER_REGIONS[l].length);
  });

  it("uses lowercase, hyphenated names", () => {
    const all = [...LAUNCHER_PARTS, ...LAUNCHER_LAYOUTS, ...Object.values(LAUNCHER_REGIONS).flat()];
    for (const n of all) expect(n).toMatch(/^[a-z]+(-[a-z]+)*$/);
  });
});

/** The fake backend's own sample config, so the cards draw real content. */
const config = sampleConfig({ theme: "noir" });

/** The fake answers `get_usage` with nothing, which leaves the recent card's
 *  apps row out; three launches of pinned apps put it in. */
const usage: Usage = Object.fromEntries(
  config.pins.slice(0, 3).map((path, i) => [appKey(path), { count: 1, last_used_ms: Date.now() - i * 60_000 }]),
);

type Case = {
  card: WidgetCard;
  name: string;
  element: () => ReactElement;
  /** What to press before checking, for a state only a click reaches. */
  press?: string;
  /** Selectors that each match only once the card has drawn its loaded data,
   *  so the checks never run against a loading state. */
  loaded: string[];
};

const CASES: Case[] = [];
const both = (
  card: WidgetCard,
  element: (expanded: boolean) => ReactElement,
  loaded: string[],
  openedAlso: string[] = [],
) => {
  CASES.push({ card, name: card, element: () => element(false), loaded });
  CASES.push({ card, name: `${card}, opened,`, element: () => element(true), loaded: [...loaded, ...openedAlso] });
};

both("clock", (e) => <ClockCard expanded={e} />, ['[data-region="time"]', '[data-region="date"]'], [
  '[data-region="detail"] [data-part~="calendar-day"]',
]);
both("system", (e) => <SystemCard expanded={e} />, ['[data-part~="meter"]:not([data-level="unknown"])'], [
  '[data-region="detail"] [data-part~="row"]',
]);
both(
  "launch",
  (e) => <LaunchCard pins={config.pins} columns={config.launch_columns} vertical={config.launch_vertical} expanded={e} />,
  // A running dot needs both the app index and the window list.
  ['[data-part~="tile"][data-running]'],
);
both("recent", (e) => <RecentCard expanded={e} />, ['[data-region="apps"]', '[data-region="folders"]'], [
  '[data-region="detail"] button[title]',
]);
both(
  "weather",
  (e) => <WeatherCard place={config.weather_place} connected expanded={e} />,
  ['[data-part~="temp"]'],
  ['[data-part~="forecast-hour"]'],
);
both("audio", (e) => <AudioCard expanded={e} />, ['[data-part~="title"]', '[data-region="progress"]'], [
  '[data-region="detail"] [data-part~="row"]',
]);
both("tools", (e) => <ToolsCard tools={config.widget_tools} expanded={e} />, ['[data-region="tools"] [data-part~="tool"]']);
both("tasks", (e) => <TasksCard expanded={e} />, ['[data-region="tasks"] [data-part~="task"]'], [
  '[data-region="detail"]',
]);
both("workspace", (e) => <WorkspaceCard workspaces={config.workspaces} expanded={e} />, [
  '[data-part~="pip"][data-up]',
]);
CASES.push(
  {
    card: "weather",
    name: "weather, not connected,",
    element: () => <WeatherCard place={config.weather_place} connected={false} expanded={false} />,
    loaded: ['[data-region="connect"]'],
  },
  {
    card: "weather",
    name: "weather, no place,",
    element: () => <WeatherCard place="" connected={false} expanded={false} />,
    loaded: ['[data-region="quiet"]'],
  },
  {
    card: "launch",
    name: "launch, adding,",
    element: () => <LaunchCard pins={config.pins} columns={config.launch_columns} vertical={false} expanded />,
    press: 'button[aria-label="Add a pin"]',
    loaded: ['[data-part~="tile"][data-running]', '[data-region="panel"]'],
  },
  {
    card: "tools",
    name: "tools, adding,",
    element: () => <ToolsCard tools={config.widget_tools} expanded />,
    press: 'button[aria-label="Add a tool"]',
    loaded: ['[data-region="detail"]'],
  },
);

/** Children of the grid that aren't grid items: the material behind the card,
 *  and the audio card's absolutely placed wash. */
const NOT_ITEMS = '[data-part~="surface"], [data-part~="cover-wash"], style';

const describeEl = (el: Element) => el.outerHTML.slice(0, 160);

describe("the rendered cards", () => {
  afterEach(uninstallFake);

  it("covers every card", () => {
    expect([...new Set(CASES.map((c) => c.card))].sort()).toEqual([...WIDGET_CARDS].sort());
  });

  for (const c of CASES) {
    it(`${c.name} names only contract regions and parts`, async () => {
      installFakeBackend({ theme: "noir" });
      const internals = (window as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> } })
        .__TAURI_INTERNALS__;
      const answer = internals.invoke;
      internals.invoke = (cmd, args) => (cmd === "get_usage" ? Promise.resolve(usage) : answer(cmd, args));

      const view = render(c.element());
      if (c.press) {
        const button = await waitFor(() => {
          const found = view.container.querySelector<HTMLElement>(c.press!);
          expect(found, `${c.name}: no ${c.press} to press`).not.toBeNull();
          return found!;
        });
        await act(async () => fireEvent.click(button));
      }
      await waitFor(() => {
        for (const sel of c.loaded) {
          expect(view.container.querySelector(sel), `${c.name}: never drew ${sel}`).not.toBeNull();
        }
      });

      const grid = widgetGrid(view.container)!;
      const seen = new Set<string>();
      for (const child of grid.children) {
        if (child.matches(NOT_ITEMS)) continue;
        const region = child.getAttribute("data-region");
        expect(region, `${c.name}: a direct child of the grid with no region: ${describeEl(child)}`).not.toBeNull();
        expect(WIDGET_REGIONS[c.card], `${c.name}: region "${region}" isn't in the contract`).toContain(region);
        // Two items with one region name would share one cell under a template.
        expect(seen.has(region!), `${c.name}: region "${region}" appears twice`).toBe(false);
        seen.add(region!);
      }
      for (const el of view.container.querySelectorAll("[data-part]")) {
        for (const name of el.getAttribute("data-part")!.split(" ")) {
          expect(WIDGET_PARTS, `${c.name}: part "${name}" isn't in the contract: ${describeEl(el)}`).toContain(name);
        }
      }
      for (const el of view.container.querySelectorAll("[data-region]")) {
        expect(el.parentElement, `${c.name}: a region that isn't a direct child of the grid: ${describeEl(el)}`).toBe(grid);
      }
      expect(view.container.querySelector("[data-lpart]"), `${c.name}: a launcher part inside a widget card`).toBeNull();
    });
  }
});

const lparts = (root: ParentNode) =>
  new Set([...root.querySelectorAll("[data-lpart]")].flatMap((el) => el.getAttribute("data-lpart")!.split(" ")));

type View = Awaited<ReturnType<typeof renderLauncher>>;

const click = (view: View, selector: string) =>
  act(async () => {
    fireEvent.click(view.container.querySelector(selector)!);
  });

const NOTES = "notes.md";

interface LauncherState {
  name: string;
  layout: LauncherLayout;
  query?: string;
  /** Written to localStorage before the render. */
  storage?: Record<string, string>;
  setup?: (view: View) => Promise<void>;
  /** Rendered inside the provider that says the launcher is up. */
  shown?: boolean;
  /** A selector that must be on screen once `setup` is done. */
  ready?: string;
}

const openPreview = async (view: View) => {
  const field = view.container.querySelector<HTMLInputElement>('input[role="combobox"]')!;
  field.setSelectionRange(field.value.length, field.value.length);
  await act(async () => {
    fireEvent.keyDown(field, { key: " ", code: "Space" });
  });
};

const tab = (label: string) => async (view: View) => click(view, `button[aria-label="${label}"]`);

const STATES: LauncherState[] = [
  ...LAUNCHER_LAYOUTS.flatMap((layout): LauncherState[] => [
    { name: `${layout}`, layout },
    { name: `${layout} with results`, layout, query: "notes", ready: '[role="option"]' },
    { name: `${layout} with settings rows`, layout, query: "/", ready: '[data-lpart~="icon-plate"]' },
    { name: `${layout} with letter icons`, layout, query: "lock", ready: '[data-lpart~="monogram"]' },
    { name: `${layout} with Quick Look`, layout, query: NOTES, setup: openPreview, ready: '[data-lpart~="preview-pane"]' },
    {
      name: `${layout} with the clipboard note`,
      layout,
      storage: { "flux.clipboard_note_armed": "1" },
      ready: '[data-lpart~="notice"]',
    },
  ]),
  { name: "workbench on Workspaces", layout: "workbench", setup: tab("Workspaces") },
  { name: "workbench on All apps", layout: "workbench", setup: tab("All apps") },
  { name: "workbench on Files", layout: "workbench", setup: tab("Files") },
  {
    name: "workbench in add mode",
    layout: "workbench",
    setup: async (view) => {
      const add = [...view.container.querySelectorAll("button")].find((b) => b.textContent?.trim() === "+ Add")!;
      await act(async () => fireEvent.click(add));
    },
  },
  {
    name: "workbench with the sidebar gallery open",
    layout: "workbench",
    shown: true,
    setup: async (view) => {
      // Editing waits for the quick toggles to load.
      await waitFor(() => expect(view.container.querySelector('button[aria-label="Edit controls"]:not([disabled])')).not.toBeNull());
      await click(view, 'button[aria-label="Edit controls"]');
      fireEvent.click(await screen.findByRole("button", { name: "Add control" }));
    },
    ready: '[data-lpart~="dialog"]',
  },
];

/** Renders one state and returns its view once it has drawn what it names. */
async function renderState(state: LauncherState): Promise<View> {
  for (const [k, v] of Object.entries(state.storage ?? {})) window.localStorage.setItem(k, v);
  const view = await renderLauncher(state.layout, state.query, state.shown);
  await state.setup?.(view);
  if (state.ready) {
    await waitFor(() => expect(view.container.querySelector(state.ready!), `${state.name}: never drew ${state.ready}`).not.toBeNull());
  }
  return view;
}

describe("the rendered launcher", () => {
  // This jsdom build ships no `localStorage`; the clipboard note's flag needs a store.
  beforeEach(() => {
    const store = new Map<string, string>();
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
        clear: () => store.clear(),
      },
    });
    // Once a store exists, the one-time card would otherwise cover the launcher.
    window.localStorage.setItem("flux.whatsNew.v1", "1");
  });
  afterEach(uninstallFake);

  it.each(STATES.map((s) => [s.name, s] as const))("%s holds to the contract", async (name, state) => {
    const view = await renderState(state);
    const { layout } = state;

    const grid = launcherGrid(view.container)!;
    expect(grid.dataset.layout).toBe(layout);
    const seen = new Set<string>();
    for (const child of grid.children) {
      const region = child.getAttribute("data-region");
      expect(region, `${name}: a direct child of the grid with no region: ${describeEl(child)}`).not.toBeNull();
      expect(LAUNCHER_REGIONS[layout], `${name}: region "${region}" isn't in the contract`).toContain(region);
      expect(seen.has(region!), `${name}: region "${region}" appears twice`).toBe(false);
      seen.add(region!);
    }
    for (const el of view.container.querySelectorAll("[data-region]")) {
      // A widget card could appear in the launcher one day; it has its own grid.
      if (el.closest("[data-card]")) continue;
      expect(el.parentElement, `${name}: a region that isn't a direct child of the grid: ${describeEl(el)}`).toBe(grid);
    }
    for (const el of view.container.querySelectorAll("[data-lpart]")) {
      for (const n of el.getAttribute("data-lpart")!.split(" ")) {
        expect(LAUNCHER_PARTS, `${name}: part "${n}" isn't in the contract: ${describeEl(el)}`).toContain(n);
      }
      expect(el.hasAttribute("data-part"), `${name}: both data-part and data-lpart: ${describeEl(el)}`).toBe(false);
    }
    expect(view.container.querySelector("[data-part]"), `${name}: a widget part in the launcher`).toBeNull();
  });

  it("renders every part and every region across the states", async () => {
    const parts = new Set<string>();
    const regions: Record<LauncherLayout, Set<string>> = { workbench: new Set(), sheet: new Set() };
    for (const state of STATES) {
      const view = await renderState(state);
      for (const n of lparts(view.container)) parts.add(n);
      for (const child of launcherGrid(view.container)!.children) {
        regions[state.layout].add(child.getAttribute("data-region")!);
      }
      uninstallFake();
    }
    expect([...LAUNCHER_PARTS].filter((p) => !parts.has(p))).toEqual([]);
    for (const layout of LAUNCHER_LAYOUTS) {
      expect(LAUNCHER_REGIONS[layout].filter((r) => !regions[layout].has(r)), `${layout}: regions never rendered`).toEqual([]);
    }
  }, 20_000);
});
