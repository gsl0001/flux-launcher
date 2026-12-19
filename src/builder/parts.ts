import { LAUNCHER_PARTS, WIDGET_CARDS, WIDGET_PARTS, type WidgetCard } from "../lib/themeContract";
import type { Font } from "./state";

/**
 * The parts a person can style one at a time: a widget part scoped by its card
 * (`clock/time`) or a launcher part (`launcher/field`). The names are the theme
 * contract's, so a key always names something a theme may target.
 */

export type WidgetPart = (typeof WIDGET_PARTS)[number];
export type LauncherPart = (typeof LAUNCHER_PARTS)[number];
export type PartKey = `${WidgetCard}/${WidgetPart}` | `launcher/${LauncherPart}`;

export const PART_WEIGHTS = [300, 400, 500, 600, 700] as const;
export type PartWeight = (typeof PART_WEIGHTS)[number];

/** One part's own settings. Colour and border are `#rrggbb`, the background
 *  `#rrggbb` or `#rrggbbaa`; size and opacity are percentages, radius is px. */
export interface PartStyle {
  color?: string;
  background?: string;
  border?: string;
  font?: Font;
  size?: number;
  weight?: PartWeight;
  radius?: number;
  opacity?: number;
}
export type PartProp = keyof PartStyle;
export type PartMap = Partial<Record<PartKey, PartStyle>>;

export const SIZE_MIN = 50;
export const SIZE_MAX = 200;
export const SIZE_STEP = 5;
export const OPACITY_MIN = 20;
export const OPACITY_MAX = 100;
export const OPACITY_STEP = 5;
export const MAX_PARTS = 200;

export const CARD_LABELS: Record<WidgetCard, string> = {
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

export function isPartKey(v: unknown): v is PartKey {
  if (typeof v !== "string") return false;
  const slash = v.indexOf("/");
  if (slash === -1) return false;
  const scope = v.slice(0, slash);
  const part = v.slice(slash + 1);
  if (scope === "launcher") return (LAUNCHER_PARTS as readonly string[]).includes(part);
  return (WIDGET_CARDS as readonly string[]).includes(scope) && (WIDGET_PARTS as readonly string[]).includes(part);
}

export function splitKey(key: PartKey): { scope: WidgetCard | "launcher"; part: string } {
  const slash = key.indexOf("/");
  return { scope: key.slice(0, slash) as WidgetCard | "launcher", part: key.slice(slash + 1) };
}

/** Which preview renders the part. */
export function frameOf(key: PartKey): "launcher" | "cards" {
  return key.startsWith("launcher/") ? "launcher" : "cards";
}

export function partLabel(key: PartKey): string {
  const { scope, part } = splitKey(key);
  return `${scope === "launcher" ? "Launcher" : CARD_LABELS[scope]} › ${part}`;
}

/** The card whose root this part is (its `card` part, or the clock's `face`,
 *  which is the clock's grid), or null. */
export function rootCard(key: PartKey): WidgetCard | null {
  const { scope, part } = splitKey(key);
  if (scope === "launcher") return null;
  return part === "card" || (scope === "clock" && part === "face") ? scope : null;
}

/** Flux turns a theme off when the search field cannot be seen (`searchUsable`
 *  in `themeCheck.ts`), so the field never gets an opacity of its own. */
const NO_OPACITY: readonly PartKey[] = ["launcher/field", "launcher/field-input"];
export const opacityAllowed = (key: PartKey) => !NO_OPACITY.includes(key);

/** `style` with one property set, or removed when `value` is undefined;
 *  undefined when nothing is left. */
export function withProp<P extends PartProp>(style: PartStyle | undefined, prop: P, value: PartStyle[P]): PartStyle | undefined {
  const next: PartStyle = { ...style };
  if (value === undefined) delete next[prop];
  else next[prop] = value;
  return Object.keys(next).length ? next : undefined;
}

export function setPart(parts: PartMap, key: PartKey, style: PartStyle | undefined): PartMap {
  const next: PartMap = { ...parts };
  if (style) next[key] = style;
  else delete next[key];
  return next;
}
