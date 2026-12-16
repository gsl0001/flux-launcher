import { useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";

import {
  isClipGlyph,
  isSettingGlyph,
  type ClipGlyph,
  type RowGlyph,
  type SettingGlyph,
} from "../lib/kinds";

/** A drive path, a UNC path, or a rooted one: the shapes a cached icon has. */
export const isFilePath = (value: string) => /^(?:[a-zA-Z]:[\\/]|\\\\|\/)/.test(value);

interface AppIconProps {
  /**
   * Drives the fallback letter. Deliberately not used as alt text: every caller
   * renders the name as visible text beside the icon, so the image is purely
   * decorative and `alt=""` keeps it from being announced twice.
   */
  name: string;
  /** Absolute path to a cached PNG, a data URL, or `null` when extraction failed. */
  icon: string | null;
  /** Edge length in pixels. */
  size?: number;
  /** Some rows are not apps and must not wear an app's letter-avatar costume:
   *  a folder whose stock icon failed to extract, a `/command`, which has no
   *  image at all, or a `setting` row, which carries one of the fourteen
   *  category glyphs instead of an icon (SI-11). Selects the drawn fallback. */
  glyph?: RowGlyph;
  /** A launcher part the caller's slot gives the icon, named on its root
   *  alongside the fallback's own part. */
  lpart?: string;
  /** False in a widget card: launcher part names belong to the launcher, and a
   *  widget must render none (theme contract). */
  parts?: boolean;
}

/**
 * The fourteen category glyphs a `setting` row draws (SI-11).
 *
 * Paths rather than an icon dependency, and monoline rather than filled, so
 * they read as one family with the `command` glyph above and with the stroke
 * icons on the column's tool modules — a settings row sitting between an app
 * tile and a tool tile must not be the only thing in the list wearing a
 * different costume.
 *
 * Extracted shell icons are explicitly rejected by SI-11: extraction for ~325
 * entries is a cold-start cost, and Settings pages have no distinct icons to
 * extract anyway.
 */
const SETTING_GLYPH_PATHS: Record<SettingGlyph, string[]> = {
  // A person: head and shoulders.
  account: ["M12 11.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z", "M5 19.5c0-3 3.1-4.5 7-4.5s7 1.5 7 4.5"],
  // Four tiles.
  apps: ["M4.5 4.5h5v5h-5z", "M14.5 4.5h5v5h-5z", "M4.5 14.5h5v5h-5z", "M14.5 14.5h5v5h-5z"],
  // A monitor beside a handset.
  devices: ["M3 5.5h11v8H3z", "M6.5 18h4", "M8.5 13.5V18", "M17.5 8.5h3.5v10h-3.5z"],
  // The universal access figure.
  accessibility: [
    "M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18Z",
    "M8 9.5h8",
    "M12 9.5v3.5",
    "M12 13 9.75 17.5",
    "M12 13l2.25 4.5",
  ],
  // A gamepad.
  gaming: ["M6.5 8h11a4 4 0 0 1 0 8h-11a4 4 0 0 1 0-8Z", "M8 12h3", "M9.5 10.5v3", "M15.5 11h.01", "M17.5 13h.01"],
  // Wi-Fi arcs.
  network: ["M2.5 9.5a15 15 0 0 1 19 0", "M5.5 13a10.5 10.5 0 0 1 13 0", "M8.5 16.5a6 6 0 0 1 7 0", "M12 20h.01"],
  // A painter's palette.
  personalization: [
    "M12 3.5a8.5 8.5 0 0 0 0 17c1.1 0 1.9-.85 1.9-1.9 0-1.35 1.05-2.4 2.4-2.4h1.3a3.4 3.4 0 0 0 3.4-3.4c0-4.9-4-9.3-9-9.3Z",
    "M7.5 12.5h.01",
    "M9.5 8.5h.01",
    "M14 8h.01",
  ],
  // A shield.
  privacy: ["M12 3.5 19 6.3v4.6c0 4.3-2.8 8.1-7 9.6-4.2-1.5-7-5.3-7-9.6V6.3z"],
  // A magnifier.
  search: ["M11 4.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Z", "M15.8 15.8 20.5 20.5"],
  // A speaker with two waves.
  sound: ["M4 9.5h3L11 6v12l-4-3.5H4z", "M14.8 9.8a4 4 0 0 1 0 4.4", "M17.4 7.4a7.5 7.5 0 0 1 0 9.2"],
  // A chip with pins.
  system: ["M6.5 6.5h11v11h-11z", "M10 10h4v4h-4z", "M9.5 6.5V3.5", "M14.5 6.5V3.5", "M9.5 20.5v-3", "M14.5 20.5v-3", "M6.5 9.5h-3", "M6.5 14.5h-3", "M20.5 9.5h-3", "M20.5 14.5h-3"],
  // A clock.
  time: ["M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17Z", "M12 7.5V12l3 1.8"],
  // A refresh arrow.
  update: ["M19.5 12a7.5 7.5 0 1 1-2.4-5.5", "M19.5 4v4h-4"],
  // Sliders.
  controlpanel: [
    "M4 7h16",
    "M4 12h16",
    "M4 17h16",
    "M14.5 5.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Z",
    "M8.5 10.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Z",
    "M15.5 15.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Z",
  ],
};

/**
 * SI-14's four clipboard type glyphs — the fallback when the source app's icon
 * is unknown. Monoline, like the `command` and `snippet` glyphs above.
 */
const CLIP_GLYPH_PATHS: Record<ClipGlyph, string[]> = {
  // Lines of text on a page.
  "clip-text": ["M6 4h12v16H6z", "M9 9h6", "M9 13h6", "M9 17h3"],
  // A chain link.
  "clip-link": ["M10 13.5a3.5 3.5 0 0 0 5 0l3-3a3.5 3.5 0 0 0-5-5l-1.5 1.5", "M14 10.5a3.5 3.5 0 0 0-5 0l-3 3a3.5 3.5 0 0 0 5 5L12.5 17"],
  // A framed picture with a hill and a sun.
  "clip-image": ["M4 5.5h16v13H4z", "M8 11a1.2 1.2 0 1 0 0-2.4A1.2 1.2 0 0 0 8 11Z", "M4.5 16.5 9 12l3.5 3 2.5-2 4.5 4"],
  // Two stacked sheets.
  "clip-files": ["M9 3.5h6.5L19 7v10.5H9z", "M15 3.5V7h4", "M15 20.5H5V7"],
};

/**
 * An app or file icon, with a letter avatar for everything that has no PNG.
 *
 * Cached icons are files on disk, so they are only reachable through Tauri's
 * asset protocol (enabled in tauri.conf.json, scoped to the icon cache).
 * Outside a Tauri window `convertFileSrc` returns a URL nothing serves, which
 * lands on the same fallback as a missing icon rather than a broken image.
 */
export function AppIcon({ name, icon, size = 32, glyph, lpart, parts = true }: AppIconProps) {
  const part = (own?: string) => (parts ? [lpart, own].filter(Boolean).join(" ") || undefined : undefined);
  // Keyed by src rather than a bare boolean: a tile reused for a different app
  // (React recycles these rows as the search results change) must get a fresh
  // attempt instead of inheriting the previous icon's failure.
  const [failed, setFailed] = useState<string | null>(null);

  // Some rows carry a symbolic name here ("speaker", "toggle") rather than a
  // file. Asking the asset protocol for one is refused and logged as an error
  // on every render, for an image that was never going to load.
  const src =
    icon && icon !== failed
      ? icon.startsWith("data:")
        ? icon
        : isFilePath(icon)
          ? convertFileSrc(icon)
          : null
      : null;

  if (src) {
    return (
      <img
        src={src}
        alt=""
        width={size}
        height={size}
        draggable={false}
        data-lpart={part()}
        onError={() => setFailed(icon)}
        className="shrink-0 rounded-md object-contain"
        style={{ width: size, height: size }}
      />
    );
  }

  if (glyph === "folder") {
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        width={size}
        height={size}
        data-lpart={part()}
        className="shrink-0 text-[var(--text-secondary)]"
        fill="currentColor"
      >
        <path d="M3 6a2 2 0 0 1 2-2h4.2a2 2 0 0 1 1.4.6L12 6h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6Z" />
      </svg>
    );
  }

  if (glyph === "snippet") {
    // SI-17's "snippet glyph": a page with two lines of text on it, drawn in
    // the same stroke style as the command chevron so a mixed pool reads as one
    // set of icons rather than two.
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        width={size}
        height={size}
        data-lpart={part("icon-plate")}
        className="shrink-0 rounded-md border border-white/10 bg-white/5 p-1 text-[var(--text-secondary)]"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M6 4h8l4 4v12H6z" />
        <path d="M9 12h6" />
        <path d="M9 16h4" />
      </svg>
    );
  }

  // SI-14's type glyphs, drawn in the same stroke family as the two above so a
  // clipboard row whose source app has no cached icon still reads as a row and
  // not as a broken image.
  if (glyph && isClipGlyph(glyph)) {
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        width={size}
        height={size}
        data-lpart={part("icon-plate")}
        className="shrink-0 rounded-md border border-white/10 bg-white/5 p-1 text-[var(--text-secondary)]"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {CLIP_GLYPH_PATHS[glyph].map((d) => (
          <path key={d} d={d} />
        ))}
      </svg>
    );
  }

  if (glyph === "command") {
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        width={size}
        height={size}
        data-lpart={part("icon-plate")}
        className="shrink-0 rounded-md border border-white/10 bg-white/5 p-1 text-[var(--text-secondary)]"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M5 7l5 5-5 5" />
        <path d="M13 17h6" />
      </svg>
    );
  }

  if (glyph && isSettingGlyph(glyph)) {
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        width={size}
        height={size}
        data-lpart={part("icon-plate")}
        className="shrink-0 rounded-md border border-white/10 bg-white/5 p-1 text-[var(--text-secondary)]"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {SETTING_GLYPH_PATHS[glyph].map((d) => (
          <path key={d} d={d} />
        ))}
      </svg>
    );
  }

  return (
    <div
      aria-hidden="true"
      data-lpart={part("monogram")}
      className="flex shrink-0 select-none items-center justify-center rounded-md bg-[var(--hull)] font-mono font-semibold text-[var(--text-secondary)]"
      style={{
        width: size,
        height: size,
        fontSize: Math.max(10, Math.round(size * 0.45)),
      }}
    >
      {name.trim().charAt(0).toUpperCase() || "?"}
    </div>
  );
}

export default AppIcon;
