import { THEMES_CHANGED_EVENT, type UserTheme } from "../lib/commands";
import { validateTheme } from "../lib/themeValidate";

/**
 * How the builder's text reaches its previews. The shell posts the whole file;
 * each frame checks it exactly as Flux would and hands it to the real theme
 * path through the fake backend (`list_widget_themes`, `flux:themes-changed`).
 */
export const CSS_MESSAGE = "flux-builder:css";
export const BOARD_MESSAGE = "flux-builder:board";
export const DEBOUNCE_MS = 250;

/** What Flux would list for this text, as `user:builder`. */
export function builderTheme(text: string): UserTheme {
  return { ...validateTheme("builder", new TextEncoder().encode(text)), id: "user:builder" };
}

/** Frame side. Returns a function that stops listening. */
export function listenForTheme(): () => void {
  const w = window as unknown as { __fluxUserThemes: UserTheme[]; __fluxEmit: (e: string, p: unknown) => void };
  const onMessage = (e: MessageEvent) => {
    if (e.origin !== location.origin || e.source !== window.parent) return;
    const data = e.data as { type?: unknown; text?: unknown } | null;
    if (data?.type !== CSS_MESSAGE || typeof data.text !== "string") return;
    // In place: `installFakeBackend` answers `list_widget_themes` from this array.
    w.__fluxUserThemes.splice(0, w.__fluxUserThemes.length, builderTheme(data.text));
    w.__fluxEmit(THEMES_CHANGED_EVENT, null);
  };
  window.addEventListener("message", onMessage);
  return () => window.removeEventListener("message", onMessage);
}

/** Shell side: a debounced send to whatever frames `frames()` returns. */
export function themeSender(frames: () => Window[]) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const post = (text: string) => {
    for (const f of frames()) f.postMessage({ type: CSS_MESSAGE, text }, location.origin);
  };
  const send = (text: string) => {
    clearTimeout(timer);
    timer = setTimeout(() => post(text), DEBOUNCE_MS);
  };
  send.now = (text: string) => {
    clearTimeout(timer);
    post(text);
  };
  return send;
}
