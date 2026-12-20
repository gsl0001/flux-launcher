import type { ThemeRefusal } from "./commands";

/**
 * How the desktop widgets are dressed.
 *
 * One switch, nine answers, every card. The cards themselves never name a
 * colour, a typeface or a corner: each one is written against a small set of
 * custom properties — `--w-bg`, `--w-font`, `--w-ring`, `--w-radius` and their
 * neighbours — and a theme is a block in `widget-themes.css` that sets them. Swapping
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
 * warm paper, a pair of dot-matrix displays — one lit, one printed — and a
 * frosted lozenge with a glow of colour trapped inside it, two heads-up
 * displays, a fight poster, a labelled control panel, a quiet shell and a
 * slab of clear glass that bends the wallpaper at its rim, a thermal camera's
 * view of the machine, a studio full of toys under the lights, the same studio
 * printed flat, a catalogue of hexagonal keys with a holographic sheen, and a
 * soft clay of raised cards and pressed wells with orange liquid in its tubes,
 * in a light and a dark. Each
 * sets its own face, its own numerals, its own edge and its own corner, because
 * a theme that changes only colour is a theme nobody but the person who picked
 * it can see.
 */
export const WIDGET_THEMES = [
  "noir",
  "slate",
  "glass",
  "carbon",
  "paper",
  "everforest",
  "kanagawa",
  "dawn",
  "matrix",
  "halftone",
  "aura",
  "holo",
  "gunmetal",
  "poster",
  "tokyo",
  "caelestia",
  "liquid",
  "thermal",
  "toybox",
  "playroom",
  "prism",
  "pebble",
  "pebble-dark",
] as const;

export type WidgetTheme = (typeof WIDGET_THEMES)[number];

/**
 * Noir is the fallback, matching what a new install is written with (Signal
 * noir, DESIGN.md). Every config Flux has written since this setting existed
 * names its theme, so an existing install keeps the one it already has.
 */
export function resolveWidgetTheme(name: string | undefined): WidgetTheme {
  const key = name ?? "";
  return (WIDGET_THEMES as readonly string[]).includes(key) ? (key as WidgetTheme) : "noir";
}

/**
 * The base a theme file is painted on. Slate, not Noir, when it names none or
 * one this Flux lacks: a theme file is written on top of a neutral base, and
 * Rust resolves it the same way (`themes.rs`).
 */
export function resolveThemeBase(name: string | undefined): WidgetTheme {
  const key = name ?? "";
  return (WIDGET_THEMES as readonly string[]).includes(key) ? (key as WidgetTheme) : "slate";
}

/** What Settings says about a refused file, one sentence each. */
export const THEME_REFUSAL_TEXT: Record<ThemeRefusal, string> = {
  "too-large": "Over 256 KB, so Flux did not load it.",
  "not-utf8": "Not saved as UTF-8 text.",
  "format-newer": "Made for a newer Flux.",
  "format-unreadable": "Its format line is not a whole number Flux reads.",
  "url-not-image-data": "Loads something from outside the file; only data: images are allowed.",
  import: "Uses @import, which themes cannot.",
  "font-face-url": "Loads a font file; use a font installed on Windows by name.",
};

/** What `widget_theme` stores for a theme file — must match `ID_PREFIX` in
 *  `themes.rs`. */
export const USER_THEME_PREFIX = "user:";

export const isUserTheme = (name: string | undefined) => !!name?.startsWith(USER_THEME_PREFIX);

export const WIDGET_THEME_LABELS: Record<WidgetTheme, string> = {
  noir: "Noir",
  slate: "Slate",
  glass: "Glass",
  carbon: "Carbon",
  paper: "Paper",
  everforest: "Everforest",
  kanagawa: "Kanagawa",
  dawn: "Dawn",
  matrix: "Matrix",
  halftone: "Halftone",
  aura: "Aura",
  holo: "Holo",
  gunmetal: "Gunmetal",
  poster: "Poster",
  tokyo: "Tokyo",
  caelestia: "Caelestia",
  liquid: "Liquid",
  thermal: "Thermal",
  toybox: "Toybox",
  playroom: "Playroom",
  prism: "Prism",
  pebble: "Pebble",
  "pebble-dark": "Pebble Dark",
};

/** What each one is, in the words you would use to point at it — the face and
 *  the edge first, because those are what tell them apart at a glance. */
export const WIDGET_THEME_HINTS: Record<WidgetTheme, string> = {
  noir: "Chamfered readouts, square wire edge",
  slate: "Neutral sans, round, no edge",
  glass: "Airy and wide, lit top edge",
  carbon: "Monospaced readout, square bezel",
  paper: "Serif and italic, ruled in ink",
  everforest: "Geometric sans, deeply rounded",
  kanagawa: "Sand frame, numbers in mono",
  dawn: "Warm, open, embossed lip",
  matrix: "Dotted amber on a lit board",
  halftone: "The same dots, printed in ink",
  aura: "Frosted pills, a glow of colour each",
  holo: "Cyan wire HUD, chamfered frames",
  gunmetal: "Steel HUD frame, violet corners",
  poster: "Condensed capitals, black, bone and red",
  tokyo: "Industrial panels, orange tags, kana",
  caelestia: "Soft charcoal, mono readouts, pastels",
  liquid: "Translucent glass with a softly lit rim",
  thermal: "Flat thermal palette, keycaps and housings",
  toybox: "White studio, moulded numerals, yellow bands",
  playroom: "Flat white, periwinkle numerals, cream keys",
  prism: "White hex keys, holographic numerals",
  pebble: "Soft clay, raised and pressed, orange liquid",
  "pebble-dark": "The same clay in charcoal, glowing orange",
};
