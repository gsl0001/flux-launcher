// @vitest-environment jsdom
// src/lib/themeContract.test.tsx
import { readFileSync } from "node:fs";
import type { ReactElement } from "react";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import App from "../App";
import { installFakeBackend, sampleConfig } from "../builder/fakeBackend";
import {
  AudioCard, ClockCard, LaunchCard, RecentCard, SystemCard, TasksCard, ToolsCard, WeatherCard, WorkspaceCard,
} from "../components/WidgetCards";
import { appKey, type Usage } from "./frecency";
import { widgetGrid } from "./regions";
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

const realFetch = window.fetch;

function uninstallFake() {
  cleanup();
  window.fetch = realFetch;
  const w = window as unknown as Record<string, unknown>;
  delete w.__TAURI_INTERNALS__;
  delete w.__TAURI_EVENT_PLUGIN_INTERNALS__;
  delete w.__fluxEmit;
}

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
    });
  }
});

async function renderLauncher(layout: LauncherLayout, query?: string) {
  installFakeBackend({ theme: "noir", layout });
  const view = render(<App />);
  const input = await waitFor(() => {
    const found = view.container.querySelector<HTMLInputElement>('input[role="combobox"]');
    expect(found).not.toBeNull();
    return found!;
  });
  if (query) {
    fireEvent.change(input, { target: { value: query } });
    await waitFor(() => expect(view.container.querySelector('[role="option"]')).not.toBeNull());
  }
  return view;
}

const lparts = (root: ParentNode) =>
  new Set([...root.querySelectorAll("[data-lpart]")].flatMap((el) => el.getAttribute("data-lpart")!.split(" ")));

describe("the rendered launcher", () => {
  afterEach(uninstallFake);

  it.each(LAUNCHER_LAYOUTS)("%s names only contract parts", async (layout) => {
    const view = await renderLauncher(layout);
    for (const name of lparts(view.container)) expect(LAUNCHER_PARTS).toContain(name);
    expect(view.container.querySelector("[data-part]")).toBeNull();
  });

  it("renders every part across the two layouts", async () => {
    const seen = new Set<string>();
    for (const layout of LAUNCHER_LAYOUTS) {
      for (const query of [undefined, "notes"]) {
        const view = await renderLauncher(layout, query);
        for (const n of lparts(view.container)) seen.add(n);
        uninstallFake();
      }
    }
    // Parts that only exist in a state these renders don't reach are covered
    // by the state cases.
    const stateOnly = ["dialog", "notice", "preview-body", "icon-plate", "monogram"];
    expect([...LAUNCHER_PARTS].filter((p) => !seen.has(p) && !stateOnly.includes(p))).toEqual([]);
  });
});
