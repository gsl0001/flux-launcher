/**
 * How the desktop widgets are dressed.
 *
 * One switch, nine answers, every card. The cards themselves never name a
 * colour, a typeface or a corner: each one is written against a small set of
 * custom properties — `--w-bg`, `--w-font`, `--w-ring`, `--w-radius` and their
 * neighbours — and a theme is a block in `index.css` that sets them. Swapping
 * the theme is therefore setting one attribute on the widget's root, and adding
 * another is a CSS block and one entry here, with no component to touch.
 *
 * That indirection is the whole design. The alternative — a palette threaded
 * through the cards as props or context — would mean every new token reaching
 * into a dozen components, and a card that forgot to read it would keep its
 * hard-coded colour and quietly ignore the theme.
 *
 * They are objects rather than palettes: a platform widget, a pane of glass, an
 * instrument readout, a printed card, a soft lozenge, an ink block, a sheet of
 * warm paper, and a pair of dot-matrix displays — one lit, one printed. Each
 * sets its own face, its own numerals, its own edge and its own corner, because
 * a theme that changes only colour is a theme nobody but the person who picked
 * it can see.
 */
export const WIDGET_THEMES = [
  "slate",
  "glass",
  "carbon",
  "paper",
  "everforest",
  "kanagawa",
  "dawn",
  "matrix",
  "halftone",
] as const;

export type WidgetTheme = (typeof WIDGET_THEMES)[number];

/**
 * Slate is the fallback, because it is what every widget already looks like:
 * an install that has never heard of this setting must not change appearance
 * the first time it reads a config written by a newer build.
 */
export function resolveWidgetTheme(name: string | undefined): WidgetTheme {
  const key = name ?? "";
  return (WIDGET_THEMES as readonly string[]).includes(key) ? (key as WidgetTheme) : "slate";
}

/** What `widget_theme` stores for a theme file — must match `ID_PREFIX` in
 *  `themes.rs`. */
export const USER_THEME_PREFIX = "user:";

export const isUserTheme = (name: string | undefined) => !!name?.startsWith(USER_THEME_PREFIX);

export const WIDGET_THEME_LABELS: Record<WidgetTheme, string> = {
  slate: "Slate",
  glass: "Glass",
  carbon: "Carbon",
  paper: "Paper",
  everforest: "Everforest",
  kanagawa: "Kanagawa",
  dawn: "Dawn",
  matrix: "Matrix",
  halftone: "Halftone",
};

/** What each one is, in the words you would use to point at it — the face and
 *  the edge first, because those are what tell them apart at a glance. */
export const WIDGET_THEME_HINTS: Record<WidgetTheme, string> = {
  slate: "Neutral sans, round, no edge",
  glass: "Airy and wide, lit top edge",
  carbon: "Monospaced readout, square bezel",
  paper: "Serif and italic, ruled in ink",
  everforest: "Geometric sans, deeply rounded",
  kanagawa: "Sand frame, numbers in mono",
  dawn: "Warm, open, embossed lip",
  matrix: "Dotted amber on a lit board",
  halftone: "The same dots, printed in ink",
};
