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
}

/**
 * An app or file icon, with a letter avatar for everything that has no PNG.
 *
 * Cached icons are files on disk, so they are only reachable through Tauri's
 * asset protocol (enabled in tauri.conf.json, scoped to the icon cache).
 * Outside a Tauri window `convertFileSrc` returns a URL nothing serves, which
 * lands on the same fallback as a missing icon rather than a broken image.
 */
export function AppIcon({ name, icon, size = 32 }: AppIconProps) {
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
