import type { AppEntry } from "./commands";

/**
 * Best-effort first pins, in the order they are offered. Matched loosely
 * against the index because Windows names these differently across versions
 * ("Visual Studio Code", "Google Chrome", "Windows Terminal"); anything not
 * installed is skipped rather than leaving a dead tile.
 */
export const SUGGESTED_PINS = ["visual studio code", "chrome", "terminal"];

/**
 * Picks one installed app per suggestion, in suggestion order.
 *
 * An app already taken by an earlier needle is not offered again — "Windows
 * Terminal" should not fill both the terminal and the chrome slot just because
 * a machine has an odd Start menu — so the result never repeats a path.
 */
export function suggestPins(apps: AppEntry[], needles: string[] = SUGGESTED_PINS): string[] {
  const picked: string[] = [];
  for (const needle of needles) {
    const match = apps.find(
      (app) => app.name.toLowerCase().includes(needle) && !picked.includes(app.path),
    );
    if (match) picked.push(match.path);
  }
  return picked;
}
