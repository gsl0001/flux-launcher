# Writing a widget theme

A widget theme is one `.css` file in `%LocalAppData%\Flux\themes\`. Settings →
Appearance → **Open themes folder** creates the folder and drops
`example.css` in it the first time. Every `.css` file there shows up under
Widget theme, and saving the file you have picked redraws the widgets on the
desktop within a second.

`widget-theme-example.css`, next to this file, is that example. `themes/` holds
six finished ones that go further — Terminal, Brutalist, Cockpit (round
gauges and a dial clock), Sticky Note, Outrun and Bare (no card at all). Copy
any of them into the themes folder to use it.

## The header

```css
/*
 * name: Neon
 * hint: Pink glow, mono numbers
 * base: carbon
 */
```

Every line is optional. `name` defaults to the file name, and `hint` is the
small line under the name in Settings. `base` is the built-in theme painted
underneath, and defaults to `slate`: `slate`, `glass`, `carbon`, `paper`,
`everforest`, `kanagawa`, `dawn`, `matrix`, `halftone`, `aura`, `holo`,
`gunmetal`, `poster`, `tokyo`, `caelestia`, `liquid`, `thermal`, `toybox`,
`playroom`, `prism`. The header must be the first thing in the file.

A theme on `base: liquid` keeps Liquid's tinted glass card and lit rim.

## What a theme can reach

The stylesheet is injected into every widget window after the built-in styles,
so it wins any tie. It is plain CSS, so selectors, `::before`/`::after`,
grid, flex `order`, transforms and `@keyframes` all work.

**Tokens.** Set these on `[data-widget-theme]`:

| Token | What it paints |
| --- | --- |
| `--w-font`, `--w-font-num`, `--w-font-label` | Text face, readout face, label face |
| `--w-font-var` | Variable-font axes for readouts and labels |
| `--w-tracking`, `--w-num-tracking` | Letter spacing for text and readouts |
| `--w-label-case`, `--w-label-tracking`, `--w-label-style` | How labels ("CPU", headings) are set |
| `--w-radius`, `--w-tile-radius` | Card corner; tile corner as a share of the tile |
| `--w-ring` | The card's edge: an inset `box-shadow` |
| `--w-bg` | Card fill |
| `--w-text`, `--w-text-2`, `--w-text-3` | The three text tiers |
| `--w-line` | Hairlines and dividers |
| `--w-field`, `--w-panel`, `--w-hover` | Inputs, inset panels, pointer wash |
| `--w-track`, `--w-tile`, `--w-edge` | Meter tracks, tile fill, tile and badge borders |
| `--w-live`, `--w-warn`, `--w-alert`, `--w-alert-soft` | OK, caution, alert |
| `--w-mark` | Drag grip, resize corner, focus ring |
| `--accent` | Today, on the clock |

**Parts.** Every card's root is `[data-card="…"]` with `data-part="card"`.

| Where | Parts |
| --- | --- |
| Every card | `surface` (the material behind the card), `heading`, `quiet`, `more` (the opened half), `divider`, `row`, `row-label`, `row-value`, `tile`, `tile-label`, `tiles` |
| `clock` | `face`, `time`, `meridiem`, `date`, `weekday`, `day`, `calendar`, `calendar-day` (`data-today`, `data-outside`) |
| `system` | `meters`, `meter` (`data-level` = `ok`, `warn`, `alert` or `unknown`; `--w-pct` = 0–100), `meter-label`, `meter-track`, `meter-fill`, `meter-value`, `network` |
| `launch` | `tiles` (`data-vertical`), `tile` (`data-running`), `running-dot`, `field` |
| `recent` | `tiles` (`data-kind` = `apps` or `folders`), `tile`, `tile-label` |
| `weather` | `now`, `sky-icon`, `temp`, `condition`, `high-low`, `forecast`, `forecast-hour` |
| `audio` | `cover-wash`, `now-playing`, `record`, `title`, `artist`, `progress`, `line-track`, `line-fill`, `controls`, `transports`, `transport`, `transport-lead` |
| `tools` | `tool`, `tile`, `tile-label` |
| `tasks` | `overdue`, `tasks`, `task` (`data-done`, `data-late`), `check`, `task-text`, `task-due` |
| `workspace` | `workspace` (`data-all-open`), `tile`, `workspace-name`, `pip` (`data-up`) |

Some parts set their colour or size inline. Overriding those properties needs
`!important`; overriding the token they read does not. A built-in theme may
mark the same property `!important` too, and then yours wins if its selector is
at least as specific: `[data-widget-theme] [data-part="heading"]` beats the
built-in `[data-widget-theme="aura"] [data-part="heading"]`, because both are
two attribute selectors and your theme loads later.

## Limits

- **No scripts, and nothing from the internet.** The widget windows' content
  security policy blocks `@import`, and any `url()` to a website, so a theme
  cannot load fonts or images from the web. Fonts installed on Windows work by
  name, and images work as `data:` URIs.
- **Up to 256 KB per file.** Anything larger is skipped.
- **No `backdrop-filter`.** Blurring the wallpaper behind several always-on
  windows stops the app responding within a minute (see `--w-blur` in
  `src/index.css`). Long-running animations cost CPU on every card for as long
  as it is on screen.
- **Layout, not content.** A theme can move, hide, resize and redraw what a
  card already shows, but it cannot add a reading the card does not have.
- **The window follows the card.** Each widget window is sized to its card's
  box, so a shadow or glow drawn outside the card is clipped at the window
  edge. Draw edges inset.
