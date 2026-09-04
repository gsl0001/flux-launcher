import { useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";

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
   *  a folder whose stock icon failed to extract, or a `/command`, which has no
   *  image at all. Selects the drawn fallback for those. */
  glyph?: "folder" | "command" | "snippet";
}

/**
 * An app or file icon, with a letter avatar for everything that has no PNG.
 *
 * Cached icons are files on disk, so they are only reachable through Tauri's
 * asset protocol (enabled in tauri.conf.json, scoped to the icon cache).
 * Outside a Tauri window `convertFileSrc` returns a URL nothing serves, which
 * lands on the same fallback as a missing icon rather than a broken image.
 */
export function AppIcon({ name, icon, size = 32, glyph }: AppIconProps) {
  // Keyed by src rather than a bare boolean: a tile reused for a different app
  // (React recycles these rows as the search results change) must get a fresh
  // attempt instead of inheriting the previous icon's failure.
  const [failed, setFailed] = useState<string | null>(null);

  const src =
    icon && icon !== failed
      ? icon.startsWith("data:")
        ? icon
        : convertFileSrc(icon)
      : null;

  if (src) {
    return (
      <img
        src={src}
        alt=""
        width={size}
        height={size}
        draggable={false}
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

  if (glyph === "command") {
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        width={size}
        height={size}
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

  return (
    <div
      aria-hidden="true"
      className="flex shrink-0 select-none items-center justify-center rounded-md font-semibold text-white/90"
      style={{
        width: size,
        height: size,
        fontSize: Math.max(10, Math.round(size * 0.45)),
        background: `linear-gradient(135deg, var(--accent), var(--accent-strong))`,
      }}
    >
      {name.trim().charAt(0).toUpperCase() || "?"}
    </div>
  );
}

export default AppIcon;
