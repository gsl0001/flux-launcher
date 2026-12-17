import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import {
  AudioCard,
  ClockCard,
  LaunchCard,
  RecentCard,
  SystemCard,
  TasksCard,
  ToolsCard,
  WeatherCard,
  WorkspaceCard,
} from "../components/WidgetCards";
import { getConfig, type FluxConfig } from "../lib/commands";
import { markRegions, widgetGrid } from "../lib/regions";
import { WIDGET_CARDS, type WidgetCard } from "../lib/themeContract";
import { themePaint } from "../lib/themePaint";
import { useThemeStatus } from "../lib/themeStatus";
import { useUserTheme } from "../lib/useUserTheme";
import { parseShape, type WidgetShape } from "../lib/widgetShape";
import { USER_THEME_PREFIX } from "../lib/widgetTheme";
import { COLOR_TOKENS, type ColorToken } from "./state";

/**
 * Every widget card in one document, for the builder's second preview.
 *
 * It repeats `WidgetWindow`'s paint path (the same theme hooks, the same
 * wrapper attributes, the same region marking) and none of its window code: no
 * grips, no fitting, no `set_widget_shape`. `CardBoard.parity.test.tsx` holds
 * the two to the same attributes.
 */

export const BOARD_MESSAGE = "flux-builder:board" as const;

export type BoardMessage = {
  type: typeof BOARD_MESSAGE;
  /** `document.documentElement.scrollHeight`. */
  height: number;
  /** Each card's drawn size, rounded. */
  sizes: Record<WidgetCard, { width: number; height: number }>;
  /** What the base (and file) resolve each colour token to on the first card. */
  tokens: Record<ColorToken, string>;
};

const CAPTION: Record<WidgetCard, string> = {
  clock: "Clock",
  system: "System",
  launch: "Launch",
  recent: "Recent",
  weather: "Weather",
  audio: "Audio",
  tools: "Tools",
  tasks: "Tasks",
  workspace: "Workspaces",
};

function CardFor({ card, config }: { card: WidgetCard; config: FluxConfig }) {
  switch (card) {
    case "clock":
      return <ClockCard expanded={false} />;
    case "weather":
      return <WeatherCard place={config.weather_place} connected={config.weather_connect} expanded={false} />;
    case "system":
      return <SystemCard expanded={false} />;
    case "launch":
      return <LaunchCard pins={config.pins} columns={config.launch_columns} vertical={config.launch_vertical} expanded={false} />;
    case "recent":
      return <RecentCard expanded={false} />;
    case "audio":
      return <AudioCard expanded={false} />;
    case "tools":
      return <ToolsCard tools={config.widget_tools} expanded={false} />;
    case "tasks":
      return <TasksCard expanded={false} />;
    case "workspace":
      return <WorkspaceCard workspaces={config.workspaces} expanded={false} />;
  }
}

export function CardBoard() {
  const [config, setConfig] = useState<FluxConfig | null>(null);
  const [shapes, setShapes] = useState<Partial<Record<WidgetCard, WidgetShape>>>({});
  const [sizes, setSizes] = useState<Partial<BoardMessage["sizes"]>>({});
  const board = useRef<HTMLDivElement>(null);
  const wrapperRefs = useRef<Partial<Record<WidgetCard, HTMLElement | null>>>({});

  useEffect(() => {
    let live = true;
    getConfig().then(
      (cfg) => live && setConfig(cfg),
      (e) => console.error("flux: card board config failed", e),
    );
    return () => {
      live = false;
    };
  }, []);

  const themeFile = useUserTheme(config?.widget_theme);
  const themeStatus = useThemeStatus();
  const paint = themePaint(config?.widget_theme, themeFile, config?.high_contrast, themeStatus);
  const ready = config !== null && themeFile.status !== "loading";

  const wrappers = () =>
    WIDGET_CARDS.flatMap((card) => {
      const el = wrapperRefs.current[card];
      return el ? [[card, el] as const] : [];
    });

  // Region marking, and each card's shape, after every paint of a theme.
  useLayoutEffect(() => {
    if (!ready) return;
    const next: Partial<Record<WidgetCard, WidgetShape>> = {};
    for (const [card, wrapper] of wrappers()) {
      const grid = widgetGrid(wrapper);
      if (grid) markRegions(grid);
      const cardEl = wrapper.querySelector<HTMLElement>('[data-part~="card"]');
      if (cardEl) next[card] = parseShape(getComputedStyle(cardEl).getPropertyValue("--w-shape"));
    }
    setShapes((prev) => (WIDGET_CARDS.every((c) => prev[c] === next[c]) ? prev : next));
  }, [ready, paint.base, paint.css]);

  // Cards change their own content (the app index lands, a forecast loads), and
  // a theme can move regions without touching the DOM.
  useLayoutEffect(() => {
    const root = board.current;
    if (!root || !ready) return;
    const mark = () => {
      for (const [, wrapper] of wrappers()) {
        const grid = widgetGrid(wrapper);
        if (grid) markRegions(grid);
      }
    };
    const watch = new MutationObserver(mark);
    watch.observe(root, { childList: true, subtree: true });
    window.addEventListener("resize", mark);
    return () => {
      watch.disconnect();
      window.removeEventListener("resize", mark);
    };
  }, [ready, paint.base, paint.css]);

  const post = useCallback(() => {
    if (window.parent === window || !board.current) return;
    const sizes = {} as BoardMessage["sizes"];
    const list = wrappers();
    for (const [card, wrapper] of list) {
      const rect = wrapper.getBoundingClientRect();
      sizes[card] = { width: Math.round(rect.width), height: Math.round(rect.height) };
    }
    setSizes((prev) =>
      WIDGET_CARDS.every((c) => prev[c]?.width === sizes[c]?.width && prev[c]?.height === sizes[c]?.height) ? prev : sizes,
    );
    const tokens = {} as BoardMessage["tokens"];
    const style = list[0] ? getComputedStyle(list[0][1]) : null;
    for (const t of COLOR_TOKENS) tokens[t] = style?.getPropertyValue(t).trim() ?? "";
    const message: BoardMessage = {
      type: BOARD_MESSAGE,
      height: document.documentElement.scrollHeight,
      sizes,
      tokens,
    };
    window.parent.postMessage(message, location.origin);
  }, []);

  // At most one post per animation frame, whatever asks for it.
  const frame = useRef<number | undefined>(undefined);
  const schedule = useCallback(() => {
    if (frame.current !== undefined) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = undefined;
      post();
    });
  }, [post]);

  useEffect(() => {
    if (!ready) return;
    schedule();
  }, [ready, paint.base, paint.css, shapes, schedule]);

  useEffect(() => {
    const root = board.current;
    if (!root || !ready || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(schedule);
    observer.observe(root);
    return () => observer.disconnect();
  }, [ready, schedule]);

  useEffect(
    () => () => {
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    },
    [],
  );

  if (!ready) return <div ref={board} />;

  return (
    <div ref={board} style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-start", gap: 32, padding: 32 }}>
      {paint.css !== null && <style>{paint.css}</style>}
      {WIDGET_CARDS.map((card) => (
        <figure key={card} style={{ margin: 0, display: "flex", flexDirection: "column", gap: 8 }}>
          <div
            ref={(el) => {
              wrapperRefs.current[card] = el;
            }}
            data-widget-theme={paint.base}
            data-user-theme={paint.user?.id.slice(USER_THEME_PREFIX.length)}
            data-shape={shapes[card] ?? "rect"}
            className="group relative flex flex-col"
            style={{ width: "max-content" }}
          >
            <CardFor card={card} config={config} />
          </div>
          <figcaption style={{ font: "12px/1.3 system-ui, sans-serif", color: "#6b7280" }}>
            {CAPTION[card]}
            {sizes[card] ? ` · ${sizes[card].width} × ${sizes[card].height}` : ""}
          </figcaption>
        </figure>
      ))}
    </div>
  );
}
