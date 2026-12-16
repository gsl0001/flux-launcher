// src/lib/themeContract.ts
/**
 * Every name a theme may target, in one place.
 *
 * The docs page is generated from this file (`scripts/gen-theme-docs.mjs`),
 * the builder (plan 6) reads it for its pickers, and tests hold it to the
 * rendered UI. The contract only grows: adding a card, part or region never
 * changes the theme format number. A renamed part keeps its old name too,
 * because part attributes are space-separated lists and the docs tell authors
 * to match them with `~=`. A region can't be aliased (an element has one grid
 * area), so renaming or removing one needs a new format number.
 */

/** `<html data-flux-window="…">`, so a theme can scope a rule to one window. */
export const FLUX_WINDOWS = ["launcher", "widget"] as const;

/** `data-card` on each card's root. */
export const WIDGET_CARDS = [
  "clock", "system", "launch", "recent", "weather", "audio", "tools", "tasks", "workspace",
] as const;
export type WidgetCard = (typeof WIDGET_CARDS)[number];

/** `data-part`, on any card. */
export const WIDGET_PARTS = [
  "artist", "calendar", "calendar-day", "card", "check", "condition", "controls", "cover-wash",
  "date", "day", "divider", "face", "field", "forecast", "forecast-hour", "heading", "high-low",
  "line-fill", "line-track", "meridiem", "meter", "meter-fill", "meter-label", "meter-track",
  "meter-value", "meters", "more", "network", "now", "now-playing", "overdue", "pip", "progress",
  "quiet", "record", "row", "row-label", "row-value", "running-dot", "sky-icon", "surface", "task",
  "task-due", "task-text", "tasks", "temp", "tile", "tile-label", "tiles", "time", "title", "tool",
  "transport", "transport-lead", "transports", "weekday", "workspace", "workspace-name",
] as const;

/**
 * `data-region`: the direct children of each card's layout grid, in the order
 * they render. The clock's grid is its `face`; every other card's is the card
 * root. A region that isn't present in the current state (a collapsed card has
 * no `detail`) is simply absent.
 */
export const WIDGET_REGIONS: Record<WidgetCard, readonly string[]> = {
  clock: ["time", "meridiem", "date", "detail"],
  system: ["meters", "network", "detail"],
  launch: ["tiles", "panel"],
  recent: ["heading", "apps", "folders", "quiet", "detail"],
  weather: ["heading", "quiet", "connect", "now", "detail"],
  audio: ["now-playing", "progress", "controls", "detail"],
  tools: ["quiet", "tools", "error", "detail"],
  tasks: ["header", "quiet", "tasks", "more-count", "detail"],
  workspace: ["heading", "quiet", "list", "error", "detail"],
};
