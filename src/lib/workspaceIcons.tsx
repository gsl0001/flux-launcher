/**
 * The icon vocabulary a workspace's `icon` string picks from.
 *
 * Shared rather than duplicated: WorkspaceBar draws these and Settings offers
 * them in the picker, and two copies would drift into a picker that can choose
 * glyphs the bar cannot render.
 */
const WORKSPACE_ICONS: Record<string, string> = {
  code: "M8.5 8.5 5 12l3.5 3.5M15.5 8.5 19 12l-3.5 3.5M13.5 6l-3 12",
  design: "M12 4 4 19h16zM8.5 13h7",
  web: "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16Zm0 0c-2.2 2-3.2 4.7-3.2 8s1 6 3.2 8m0-16c2.2 2 3.2 4.7 3.2 8s-1 6-3.2 8M4.4 9.5h15.2M4.4 14.5h15.2",
  work: "M4 8h16v11H4zM9 8V6a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2",
  media: "M6 5.5 19 12 6 18.5z",
  chat: "M4 6a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H9l-5 4z",
  game: "M7.5 8h9a4.5 4.5 0 0 1 0 9h-9a4.5 4.5 0 0 1 0-9ZM6 12.5h3M7.5 11v3M15 11.5h.01M17 13.5h.01",
  folder: "M4 6a1 1 0 0 1 1-1h4l2 2h8a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z",
};

/** Anything the config names that this build has no glyph for. */
const FALLBACK_ICON = "M5 5h6v6H5zM13 5h6v6h-6zM5 13h6v6H5zM13 13h6v6h-6z";

/** The picker's options, in the order they are offered. */
export const WORKSPACE_ICON_KEYS = Object.keys(WORKSPACE_ICONS);

/** The default for a workspace created without a deliberate choice. */
export const DEFAULT_WORKSPACE_ICON = WORKSPACE_ICON_KEYS[0];

interface WorkspaceIconProps {
  /** A key of the vocabulary above; anything else draws the fallback glyph. */
  name: string;
  className?: string;
}

const GLYPH = "h-[18px] w-[18px] shrink-0";

/** Decorative by design: every caller renders the workspace name beside it.
 *  Only the default size is the launcher's `glyph`: the widget's workspace card
 *  passes its own size, and a widget never carries a launcher part. */
export function WorkspaceIcon({ name, className = GLYPH }: WorkspaceIconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-lpart={className === GLYPH ? "glyph" : undefined}
      className={className}
    >
      <path d={WORKSPACE_ICONS[name] ?? FALLBACK_ICON} />
    </svg>
  );
}

export default WorkspaceIcon;
