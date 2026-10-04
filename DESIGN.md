---
name: Flux
description: Signal noir. A local Windows launcher drawn as signal lines pinched through one keystroke.
colors:
  flux-magenta: "#ff2e88"
  flux-magenta-pressed: "#e8297c"
  signal-cyan: "#27e8ff"
  caution: "#ffd60a"
  ember: "#ff5a36"
  ember-wash: "#1f0d0a"
  void: "#08080d"
  panel: "#0d0d14"
  hull: "#11111a"
  tile: "#151520"
  seam: "#1d1d2b"
  wire: "#2a2a3d"
  rule: "#14141f"
  line-art: "#34344a"
  node: "#5a5a78"
  selected-row: "#1a0f17"
  ghost: "#8a89a3"
  fog: "#a6a5bd"
  bone: "#ecebf5"
typography:
  display:
    fontFamily: "Tektur, sans-serif"
    fontSize: "clamp(44px, 5.8vw, 86px)"
    fontWeight: 800
    lineHeight: 0.92
    letterSpacing: "0.01em"
    fontVariation: "'wdth' 100"
  headline:
    fontFamily: "Tektur, sans-serif"
    fontSize: "clamp(30px, 4vw, 44px)"
    fontWeight: 700
    lineHeight: 1
    letterSpacing: "normal"
    fontVariation: "'wdth' 100"
  title:
    fontFamily: "Tektur, sans-serif"
    fontSize: "20px"
    fontWeight: 700
    lineHeight: 1.1
    letterSpacing: "normal"
    fontVariation: "'wdth' 100"
  button:
    fontFamily: "Tektur, sans-serif"
    fontSize: "15px"
    fontWeight: 700
    lineHeight: 1
    letterSpacing: "0.08em"
    fontVariation: "'wdth' 100"
  input:
    fontFamily: "Geist, sans-serif"
    fontSize: "24px"
    fontWeight: 400
    lineHeight: 1.2
  body:
    fontFamily: "Geist, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.6
  row-name:
    fontFamily: "Geist, sans-serif"
    fontSize: "16px"
    fontWeight: 600
    lineHeight: 1.3
  data:
    fontFamily: "Geist Mono, ui-monospace, monospace"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.45
    fontFeature: "'tnum' 1"
  label:
    fontFamily: "Geist Mono, ui-monospace, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.2
    letterSpacing: "0.16em"
    fontFeature: "'tnum' 1"
  key:
    fontFamily: "Geist Mono, ui-monospace, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.2
    letterSpacing: "0.12em"
    fontFeature: "'tnum' 1"
rounded:
  none: "0px"
spacing:
  unit: "8px"
  tight: "8px"
  row: "14px"
  inset: "16px"
  panel: "24px"
  gutter: "clamp(16px, 4vw, 40px)"
  section: "clamp(40px, 6vw, 72px)"
components:
  button-primary:
    backgroundColor: "{colors.flux-magenta}"
    textColor: "{colors.void}"
    typography: "{typography.button}"
    rounded: "{rounded.none}"
    padding: "0 26px"
    height: "56px"
  button-primary-active:
    backgroundColor: "{colors.flux-magenta-pressed}"
    textColor: "{colors.void}"
  button-secondary:
    backgroundColor: "{colors.void}"
    textColor: "{colors.bone}"
    typography: "{typography.button}"
    rounded: "{rounded.none}"
    height: "48px"
  search-field:
    backgroundColor: "{colors.void}"
    textColor: "{colors.bone}"
    typography: "{typography.input}"
    rounded: "{rounded.none}"
    height: "58px"
  result-row:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.bone}"
    typography: "{typography.row-name}"
    padding: "0 16px"
    height: "58px"
  result-row-selected:
    backgroundColor: "{colors.selected-row}"
    textColor: "{colors.bone}"
  key-chip:
    backgroundColor: "{colors.seam}"
    textColor: "{colors.bone}"
    typography: "{typography.key}"
    padding: "4px 9px"
  tag-enter:
    backgroundColor: "{colors.flux-magenta}"
    textColor: "{colors.void}"
    typography: "{typography.key}"
    padding: "4px 10px"
  tag-live:
    backgroundColor: "{colors.signal-cyan}"
    textColor: "{colors.void}"
    typography: "{typography.key}"
    padding: "3px 9px"
  tag-pinned:
    backgroundColor: "{colors.bone}"
    textColor: "{colors.void}"
    typography: "{typography.key}"
    padding: "3px 9px"
  tag-rest:
    backgroundColor: "{colors.seam}"
    textColor: "{colors.fog}"
    typography: "{typography.key}"
    padding: "3px 9px"
  panel:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.bone}"
    rounded: "{rounded.none}"
  tile:
    backgroundColor: "{colors.tile}"
    textColor: "{colors.bone}"
    padding: "10px 12px"
---

# Design System: Flux

> **Migration status.** This file records the **Signal noir** brand world as built on the brand boards (key visual, identity, system, art, launcher sheet, website; finish review verdict "ship"). **The app now ships it as the default:** the Flux accent, the Noir surface and the Noir widget theme. `src/theme.css` carries the tokens and, under `:root[data-surface="noir"]`, the component layer (square radii, 45° cuts, key chips, tags, the framed search field, panel header bands, the selected-row flag, buttons, notices). In the app the fonts are bundled (`@fontsource-variable/*`), never fetched; the Google Fonts request below is for the brand boards only. The role mapping is `--font-ui` Geist, `--font-data` Geist Mono, `--font-title` Geist (long, user-supplied titles), `--font-display` Tektur. The other accents and surfaces remain user choices with their earlier look.

## Overview

**Creative North Star: "The Aperture"**

Everything on the PC funnels through one keystroke into one sheet. The world draws that literally: a field of thin signal lines, structural and grey, pinched through a single chamfered aperture labelled CTRL+SPACE, with exactly one magenta line glowing as it passes through. It is modern cyberpunk held to a minimal budget: a near-black void, hairline wire frames, 45-degree cut corners, and abstract SVG vector art generated from real product data rather than drawn as scenery. The world rejects both the frosted-glass launcher and neon-everywhere cyberpunk; neon here is spent, not sprayed.

Density is that of an instrument panel. The launcher sheet carries search, results, pinned apps, toggles, readings, clipboard and widgets at once, organised by 1px hairlines and tonal steps rather than cards and shadows. Type splits three ways: a squared, uppercase techno display face for names and headings, a quiet grotesque for reading, and a monospace for anything the machine says (paths, keys, readings). The surface stays legible over any wallpaper because it is opaque void, not translucent glass.

The tone is serious. The interface is terse and literal; it says what happens and what to press, never film-hacker theatre.

**Key Characteristics:**
- Void-dark, opaque surfaces stepped by tone (void, panel, hull, tile, seam) with 1px wire hairlines and zero shadows.
- One identity accent (Flux magenta) spent on the mark and the one action; one data accent (signal cyan) for live and nominal readings and focus.
- 45-degree chamfers on the top-right and bottom-left corners only; nothing is ever rounded.
- Glow belongs to vector lines alone, never to type, boxes or the mark.
- Abstract SVG art is generated from product data: wire lines carry structure, cyan carries live data, magenta appears once.

## Colors

A void-and-bone neutral ramp carrying two neon spends (magenta for identity and action, cyan for live data) and a fixed two-step telemetry warning scale. The System board budgets the screen at roughly 82% void and hull, 12% bone, 4% cyan and 2% magenta.

### Primary
- **Flux Magenta** (#ff2e88): the mark, every primary action (Download, the selected row's Enter tag, the search field's focus frame and caret), and the single "YOU" line in the key visual's flow field. Measures 5.7:1 against void; text on it is always void. Also the `::selection` background on every surface.
- **Pressed Magenta** (#e8297c): the pressed state of a magenta fill. Void text on it measures 4.8:1.

### Secondary
- **Signal Cyan** (#27e8ff): live data and nominal readings (meters under 70%), the WINDOW kind tag for running windows, "ON" toggle states, `/` command names, keyboard shortcuts quoted in body content, link hover, and the 2px focus outline. 13.4:1 against void.

### Tertiary
- **Caution** (#ffd60a): readings from 70% to 84%, and the outline of the ELEVATED tag on windows running as administrator.
- **Ember** (#ff5a36): readings at 85% and above, and failures. A failure notice sits on **Ember Wash** (#1f0d0a) inside a 1px ember border with a 1.5-stroke ember warning triangle.

### Neutral
- **Void** (#08080d): the page and sheet ground, the text colour on every neon fill, and the inner fill of secondary buttons and the search field.
- **Panel** (#0d0d14): the fill of large chamfered panels (launcher columns, the website's request table).
- **Hull** (#11111a): control and icon-cell fill, and the swatch neutral for "void + hull" in the spend bar.
- **Tile** (#151520): raised tiles inside a panel: pinned-app slots and widget cards.
- **Seam** (#1d1d2b): key chips, resting tags, the unlit cells and arcs of meters and gauges, and inner dividers inside panels.
- **Wire** (#2a2a3d): the 1px frame around panels, figures, sections, header and footer; the primary hairline.
- **Rule** (#14141f): row dividers inside lists and the background grid lines of the key visual.
- **Line Art** (#34344a): the structural strokes of generated art (flow lines, traces, spectrum bars, mid ridgelines).
- **Node** (#5a5a78): input pins and trace terminals in generated art.
- **Selected Row** (#1a0f17): the magenta-tinted fill under the currently selected result.
- **Ghost** (#8a89a3): labels, metadata, timestamps and secondary mono text (5.9:1 on void, 5.5:1 on hull).
- **Fog** (#a6a5bd): body copy and supporting lines, including the second line of headlines (8.3:1 on void).
- **Bone** (#ecebf5): primary text, wordmark, row names and the aperture outline (16.9:1 on void).

### Named Rules
**The Spent Neon Rule.** Magenta marks the mark and the one action on a screen: primary actions, the Enter tag and the single "YOU" line. Cyan marks live data and focus. Neither is ever used as decoration, a background wash, or body text colour.

**The Void Text Rule.** Text on any neon fill (magenta, pressed magenta, cyan, bone tags) is void (#08080d). Never white, never bone on magenta.

**The Fixed Telemetry Rule.** Readings below 70% are cyan, 70% to 84% caution, 85% and above ember, on every surface and in every theme, regardless of which accent a user picks. A reading's colour is its meaning.

## Typography

**Display Font:** Tektur (with sans-serif fallback), always uppercase, width axis pinned to 100.
**Body Font:** Geist (with sans-serif fallback).
**Label/Mono Font:** Geist Mono (with ui-monospace, monospace fallback), tabular numerals on.

**Character:** Tektur's squared, chamfer-cut letterforms echo the 45-degree corners of the world and carry names, headings and buttons; Geist reads quietly underneath; Geist Mono is the machine's voice for paths, keys and readings.

**Loading.** All three families load from one Google Fonts request: `family=Tektur:wdth,wght@75..100,400..900&family=Geist:wght@300..700&family=Geist+Mono:wght@400..600&display=swap`. Tektur's width axis tops out at 100. Requesting a wider range (for example `wdth` up to 125) makes Google Fonts return HTTP 400, and because all three families share the request, the whole stylesheet fails and every face falls back. Every Tektur element also sets `font-stretch: 100%` explicitly.

### Hierarchy
- **Hero** (Tektur 800, 200px on the key visual, line-height 0.82, 0.02em tracking): the wordmark at poster scale only.
- **Display** (Tektur 800, clamp(44px, 5.8vw, 86px), line-height 0.92, 0.01em): the website hero headline; its second clause drops to fog.
- **Headline** (Tektur 700, clamp(30px, 4vw, 44px), line-height 1): section headings. Board headings use a fixed 30px.
- **Title** (Tektur 700, 18 to 22px): figure captions, the Quick Look file title, widget readings (Tektur 600 to 700 at 22 to 26px).
- **Button** (Tektur 700, 14 to 18px, 0.08em tracking, uppercase): every button and the primary download link.
- **Input** (Geist 400, 20 to 24px): the search field's typed query, with a magenta caret.
- **Row name** (Geist 600, 15 to 16px): result names and interface emphasis.
- **Body** (Geist 400, 15px, line-height 1.6; lead copy 18px): reading text in fog, capped at 46 to 62ch.
- **Data** (Geist Mono 400, 13px, tabular): paths, `ms-settings:` URIs, shortcuts, file metadata. Large readings use Geist Mono 500 at up to 44px with -0.02em tracking.
- **Label** (Geist Mono 400, 12px, 0.16em tracking, uppercase, ghost): panel headers, field labels, figure and gauge captions.
- **Key** (Geist Mono 400, 12 to 13px, 0.12em tracking): key chips, kind tags, state tags, navigation links (13px, 0.14em).

### Named Rules
**The Three Voices Rule.** Tektur names things, Geist explains them, Geist Mono reports what the machine says. A path, a shortcut or a percentage is never set in Geist; a paragraph is never set in Tektur.

**The Width 100 Rule.** Tektur is always requested as `wdth 75..100` and set at `font-stretch: 100%`. Never request a width above 100.

## Layout

The base unit is 8px with 1px hairlines; in practice the build steps 8, 12, 14, 16 and 24px, with 14px the common gap between panels, chips and rows. Boards are padded 56px vertically and 64px horizontally.

**The launcher sheet** is a fixed three-column grid (300px, flexible, 380px) under a 76px top bar holding the mark and wordmark, the search field (flexible width), three segmented gauges and the clock. Panel headers are 36px tall with 16px side padding and a seam bottom border; list rows are 38 to 40px; result rows are 58px with an 84px kind column. Hints for the keyboard sit as a wrap of key chips under the results.

**The website** is fluid: a 1360px max-width container with clamp(16px, 4vw, 40px) side gutters, clamp(40px, 7vw, 96px) hero padding and clamp(40px, 6vw, 72px) between sections. Each section is a flex-wrap pair: a heading column (flex 1 1 280px) beside a content column (flex 2 1 520px), stacking naturally on narrow screens. Grids use `repeat(auto-fit, minmax(min(100%, 200px), 1fr))` so they never overflow. At 600px and below the header download button hides (the hero carries it) and the widget grid drops to two columns. Sections are separated by full-width 1px wire borders or by the trace section break.

## Elevation & Depth

The system has no shadows (the System board states the count: zero). Depth comes from tonal steps on the void (void, then panel, hull, tile, seam, each a little lighter and bluer) and from 1px wire hairlines. Because CSS borders do not follow a clip-path, a chamfered frame is built as a wire-coloured outer element with 1px padding wrapping an inner element with the same chamfer.

Light exists only as glow on vector lines: the single hot magenta line in a generated piece is drawn twice, a crisp stroke (1.6 to 2.2px) over a blurred copy (5 to 7px wide, Gaussian blur stdDeviation 3 to 4, 70 to 75% opacity).

### Named Rules
**The Lines Glow, Type Doesn't Rule.** Glow is allowed on vector lines and nowhere else: never on type, boxes, buttons or the mark.

**The Hairline Rule.** Separation is a 1px line or a tonal step, never a shadow or a gradient.

## Shapes

Corners are cut at 45 degrees on the top-right and bottom-left only; the top-left and bottom-right stay square. Nothing is rounded (`rounded.none`). Three chamfer sizes recur in the build: 6px on chips, tags, key caps, icon cells and widget tiles; 12px on buttons, the search field and inline key chips on the website; 24px on large panels in both the launcher sheet and the website. The magenta lockup plate uses 18px.

Icons are drawn at 24px on a 1.5 stroke, in the same chamfered geometry (the search icon is an octagon, the window icon has a cut corner). Meter cells are skewed -20 degrees; gauges are 270-degree arcs broken into segments at 62% duty. Generated traces run orthogonally with 45-degree jogs, ending in small square nodes.

**The Mark.** An F drawn as a circuit trace on a 64-unit grid: path `M18 54V18L26 10H47M18 33H31L37 27`, 6-unit stroke with mitred joins, a hollow entry node (r 4.5, 3-unit stroke, void fill) at the foot, filled nodes (r 4) at the exit and the branch. Current enters at the hollow node, branches once and leaves at the top. Lockups: magenta mark with bone wordmark on void; void mark and wordmark on bone; void wordmark alone on a chamfered magenta plate. The app icon is a magenta tile chamfered 14 of 64 units with the trace in void; at 24px and below the stroke thickens to 9, and at 32px and below the nodes drop.

**The Chamfer Rule.** 45 degrees only, top-right and bottom-left only. Never rounded, never all four corners.

## Components

### Buttons
Blunt, uppercase and cut.
- **Shape:** 12px chamfer.
- **Primary:** magenta fill, void Tektur 700 at 14 to 18px, 0.08em tracking; 44px tall in the header, 48px on boards, 56px for the hero download with 26px side padding and an optional 2-stroke void download glyph.
- **Pressed:** fill drops to pressed magenta (#e8297c), text stays void.
- **Focus:** a 2px signal cyan outline offset 3px outside the chamfered shape.
- **Secondary:** void fill inside a 1px wire chamfered frame, bone text, same type.

### Search field
The one focused control on the sheet.
- **Style:** 12px chamfer, 1px magenta frame (built as a magenta wrapper with 1px padding), void interior, 52 to 58px tall. Chamfered-octagon search icon in fog at 20 to 22px, query in Geist 400 at 20 to 24px with a magenta caret.
- **Trailing:** a ghost mono result count, then the magenta ENTER tag naming the action (for example "ENTER · SWITCH").

### Result rows
- **Rest:** panel fill, rule divider below, a seam kind tag (fog text, 0.12em) in an 84px column, the name in Geist 600 and a ghost mono detail line that truncates with an ellipsis.
- **Running window:** the WINDOW kind tag fills cyan with void text.
- **Selected:** fill becomes selected-row (#1a0f17), a 12px magenta corner flag sits in the top-left, the kind tag fills magenta, and a magenta ENTER tag appears at the right edge. Only one row is ever selected.

### Tags and key chips
- **Key chip:** seam fill, Geist Mono 12 to 13px, 6px chamfer (12px on the website), bone text. Used for every shortcut, in hint rows and tables.
- **State tags:** RUNNING and ON in cyan with void text; PINNED in bone with void text; resting states (OFF, LINK, IMAGE, PATH) in seam with fog text; ELEVATED as a 1px caution outline with caution text and no fill.

### Readings
- **Segmented meter:** 20 cells, 3px gap, 12px tall, skewed -20 degrees; lit cells take the telemetry colour, unlit cells are seam. Mono label left, mono percentage right in the same telemetry colour.
- **Segmented gauge:** a 270-degree arc of 18 (sheet) or 24 (website) segments, lit in the telemetry colour, unlit in seam, value centred in Geist Mono or Tektur 700.
- **Per-thread bars:** slanted bars on a seam base, each coloured by its own load threshold.
- Sample values always carry a caution "SAMPLE DATA" or "SAMPLE READINGS" disclosure.

### Panels
- **Corner Style:** 24px chamfer.
- **Background:** panel (#0d0d14) inside a 1px wire frame.
- **Header:** 36px band, a bone label on the left, a ghost mono hint on the right (shortcut, count or limit), seam border below.
- **Tiles inside:** tile fill (#151520), 6px chamfer; pinned-app tiles carry a slot number top-left, a 24px 1.5-stroke icon and a fog caption.

### Notices
- **Failure:** ember-wash fill, 1px ember border, ember triangle icon, a plain sentence naming what Windows refused and why.
- **Empty:** 1px dashed wire border, fog sentence ("Nothing matched..."), and the fallback action as a magenta ENTER chip.

### Navigation
Geist Mono 13px uppercase links at 0.14em tracking, bone at rest, cyan on hover, cyan focus outline. The header pairs the 34px mark and Tektur 800 wordmark on the left with the magenta download button on the right, above a 1px wire border.

### Signature: the chromatic split
The wordmark or mark drawn three times with `mix-blend-mode: screen`: cyan shifted left, magenta shifted right (5px at a 150px wordmark; 1.6 units at a 3x mark) and bone on top at 80 to 85% opacity, over bone scanlines at a 4px pitch and 4 to 5% opacity. It belongs to identity and launch or release imagery; the launcher interface never uses it.

### Signature: generated vector art
Six generators, each fed by product data, share one palette contract: line-art strokes for structure, cyan for live data, and exactly one magenta element.
- **Aperture** (key visual, splash): N input lines on cubic Béziers pinched through a chamfered aperture to 6 to 7% of their spread and released to about 70%; every sixth or seventh line is cyan (its exit dashed `2 10` on the key visual), one line is the glowing magenta "YOU", and pins mark the inputs.
- **Contour** (wallpaper, installer): seven days of CPU load as stacked, occluding ridgelines from Monday at the back to today in cyan at the front, with a magenta square on today's peak.
- **Trace** (section breaks, social): orthogonal branches with 45-degree jogs radiating from the mark, ending in square nodes.
- **Rings** (readings, widgets): CPU, RAM and SSD as concentric segmented 270-degree arcs in telemetry colours, with a tick ring.
- **Spectrum** (changelog, headers): a day of readings as a barcode of vertical bars, the tallest in cyan and one bar in magenta.
- **Split** (launch, release posts): the mark in chromatic split over scanlines, crossed by two void scan breaks.
- **Section break** (website): a 24px-tall wire trace with 45-degree jogs across the content width and one short cyan live segment, drawn with `vector-effect: non-scaling-stroke`.

## Do's and Don'ts

### Do:
- **Do** keep magenta to the mark, primary actions, the Enter tag and the single "YOU" line, and put void text on it (5.7:1; pressed #e8297c at 4.8:1).
- **Do** use signal cyan for live and nominal data and for the 2px focus outline offset 3px.
- **Do** colour every reading by the fixed thresholds: under 70% cyan, 70% to 84% caution, 85% and above ember.
- **Do** cut corners at 45 degrees on the top-right and bottom-left only, using 6px for chips, 12px for controls and 24px for panels.
- **Do** separate with 1px wire or rule hairlines and tonal steps from void to seam.
- **Do** set names, headings and buttons in uppercase Tektur at width 100, paths, keys and readings in Geist Mono with tabular numerals, and reading text in Geist.
- **Do** load Tektur as `wdth,wght@75..100,400..900` and set `font-stretch: 100%`.
- **Do** generate art from product data, with one magenta element per piece and glow only on that line.
- **Do** say what happens and what to press, in numbers rather than adjectives.

### Don't:
- **Don't** request a Tektur width above 100; Google Fonts returns HTTP 400 and every family in the request fails to load.
- **Don't** round anything: no rounded tiles, buttons, fields or app icon.
- **Don't** put glow on type, boxes, buttons or the mark, and don't use drop shadows anywhere.
- **Don't** mirror, thin, recolour or glow the mark.
- **Don't** spray neon: no magenta or cyan washes, gradients or decorative fills.
- **Don't** put white or bone text on a magenta fill.
- **Don't** use translucent frosted-glass surfaces; the sheet is opaque void.
- **Don't** write film-hacker copy ("Jacking you in...") or vague reassurance ("Your data is safe with us").
- **Don't** reach for the pre-migration values (amber #f59e0b, void #06070a, Inter); they survive only as the non-default accent and surface options.
