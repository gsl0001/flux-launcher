import { isPartKey, type PartKey } from "./parts";
import type { Painted, SharedRow } from "./shared";
import { COLOR_TOKENS, FONT_SLOTS, type ColorToken, type FontSlot } from "./state";

/**
 * The messages between the shell and its frames for picking parts. Every one
 * is posted to `location.origin` only, and every receiver also checks
 * `event.origin` and `event.source` before reading it with these functions.
 */

/** Frame to shell: the part a click (or the shell's `select`) picked. */
export const SELECT_MESSAGE = "flux-builder:select";
/** Frame to shell, on load and whenever the set changes: the parts it renders. */
export const PARTS_MESSAGE = "flux-builder:parts";
/** Shell to frame: Select or Interact. */
export const MODE_MESSAGE = "flux-builder:mode";
/** Shell to frame: outline every element of a part (or none); with `select`, also pick the first.
 *  With `refresh` too, the pick is the shell's current one read again in a
 *  reloaded frame: nothing scrolls, and the frame answers it as a refresh. */
export const HIGHLIGHT_MESSAGE = "flux-builder:highlight";
/** Frame to shell, in Select mode: a shell key pressed while focus was in the
 *  frame. A click in a frame can leave focus there, where the shell never sees the key. */
export const KEY_MESSAGE = "flux-builder:key";

export type Mode = "select" | "interact";

/** The keys the shell answers wherever focus is: Escape clears the selection,
 *  Ctrl+Z undoes, Ctrl+Shift+Z and Ctrl+Y redo. */
export type ShellKey = "escape" | "undo" | "redo";
const SHELL_KEYS: readonly ShellKey[] = ["escape", "undo", "redo"];

export function shellKey(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">): ShellKey | null {
  if (e.key === "Escape") return e.ctrlKey || e.metaKey || e.altKey ? null : "escape";
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const key = e.key.toLowerCase();
  if (key === "z") return e.shiftKey ? "redo" : "undo";
  return key === "y" ? "redo" : null;
}

export interface KeyMessage {
  type: typeof KEY_MESSAGE;
  key: ShellKey;
}

export interface SelectMessage {
  type: typeof SELECT_MESSAGE;
  key: PartKey;
  shared: SharedRow[];
  painted: Painted;
  /** The same pick read again after the theme changed: the shell updates the
   *  values of its current selection, and ignores it for any other part. */
  refresh?: true;
}
export interface PartsMessage {
  type: typeof PARTS_MESSAGE;
  keys: PartKey[];
}
export interface ModeMessage {
  type: typeof MODE_MESSAGE;
  mode: Mode;
}
export interface HighlightMessage {
  type: typeof HIGHLIGHT_MESSAGE;
  key: PartKey | null;
  select?: boolean;
  refresh?: true;
}

/** A picked part, as the shell keeps it. */
export type Selection = Omit<SelectMessage, "type" | "refresh">;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function readRow(v: unknown): SharedRow | null {
  if (!isRecord(v)) return null;
  if (v.kind === "color" && typeof v.token === "string" && (COLOR_TOKENS as readonly string[]).includes(v.token))
    return { kind: "color", token: v.token as ColorToken };
  if (v.kind === "font" && typeof v.slot === "string" && (FONT_SLOTS as readonly string[]).includes(v.slot))
    return { kind: "font", slot: v.slot as FontSlot };
  if (v.kind === "radius") return { kind: "radius" };
  return null;
}

function readPaintedData(v: unknown): Painted | null {
  if (!isRecord(v)) return null;
  const { color, background, border, font, size, weight, radius, opacity } = v;
  const colorOrNull = (c: unknown) => (c === null ? null : typeof c === "string" ? c : undefined);
  const backdrop = colorOrNull(v.backdrop);
  const behind = colorOrNull(v.behind);
  if (backdrop === undefined || behind === undefined) return null;
  if (typeof color !== "string" || typeof background !== "string" || typeof border !== "string" || typeof font !== "string") return null;
  if (!isNumber(size) || !isNumber(weight) || !isNumber(radius) || !isNumber(opacity)) return null;
  return { color, background, border, backdrop, behind, font, size, weight, radius, opacity };
}

export function readSelect(data: unknown): SelectMessage | null {
  if (!isRecord(data) || data.type !== SELECT_MESSAGE || !isPartKey(data.key) || !Array.isArray(data.shared)) return null;
  const painted = readPaintedData(data.painted);
  if (!painted) return null;
  const shared = data.shared.map(readRow).filter((r): r is SharedRow => r !== null);
  return { type: SELECT_MESSAGE, key: data.key, shared, painted, ...(data.refresh === true && { refresh: true }) };
}

export function readParts(data: unknown): PartsMessage | null {
  if (!isRecord(data) || data.type !== PARTS_MESSAGE || !Array.isArray(data.keys)) return null;
  return { type: PARTS_MESSAGE, keys: data.keys.filter(isPartKey) };
}

export function readMode(data: unknown): Mode | null {
  if (!isRecord(data) || data.type !== MODE_MESSAGE) return null;
  return data.mode === "select" || data.mode === "interact" ? data.mode : null;
}

export function readKey(data: unknown): ShellKey | null {
  if (!isRecord(data) || data.type !== KEY_MESSAGE) return null;
  return SHELL_KEYS.find((k) => k === data.key) ?? null;
}

export function readHighlight(data: unknown): HighlightMessage | null {
  if (!isRecord(data) || data.type !== HIGHLIGHT_MESSAGE) return null;
  if (data.key !== null && !isPartKey(data.key)) return null;
  return { type: HIGHLIGHT_MESSAGE, key: data.key, select: data.select === true, ...(data.refresh === true && { refresh: true }) };
}
