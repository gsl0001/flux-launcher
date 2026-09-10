# Target sizes (AX-9)

AX-9 asks for two things and the test suite can only answer one of them.
`src/lib/a11y/sweep.ts` answers the reachability half, that every element
with a click handler is focusable or names the key that does its job, and
it runs in jsdom, which has no layout, so every box it could measure is
zero. This file is the other half: every interactive box in the running
app, measured, with the ones under 24 x 24 CSS px named.

Measured 2026-09-05 against `feat/production-h1` at `b5a719d`, driven over
the DevTools protocol against the live WebView2 window. The full run, the
machine it ran on and the matrix rows that ran with it are in
`docs/release/verification-2026-09-05.md`.

## How the sweep decides what to measure

An element counts as interactive when any of these holds, checked against
the rendered node rather than guessed from the tag:

- React's fibre props carry an `onClick`, `onPointerDown` or `onMouseDown`
  (so a `<div onClick>` is caught, which is the shape AX-9 exists for);
- it is an enabled `a[href]`, `button`, `input`, `select` or `textarea`;
- it carries an ARIA widget role: button, link, switch, checkbox, radio,
  tab, option, menuitem, slider, combobox;
- it carries a non-negative `tabindex`.

Anything `display: none`, `visibility: hidden`, `disabled` or
`aria-disabled="true"` is skipped, and so is a zero-by-zero box.

## The 23.5 px tolerance, and why it is not a fudge

The display this ran on reports `devicePixelRatio` 1.83. Layout snaps to
device pixels, so a box whose CSS height is exactly `1.5rem` measures
23.992 px, not 24. Failing at a literal 24 would have reported roughly
ninety switches, chips and rail buttons that are 24 px by construction.
The bar is therefore 23.5 px. The smallest genuine shortfall found was
20 px, so nothing ambiguous sits in the gap.

## Under the bar

Six controls, measured before the fix, all fixed in `718fa76`.

| # | Where | Control | Measured | What it was | Fix |
| --- | --- | --- | --- | --- | --- |
| 1 | Overlay, Recent card | "View all" / "Show less" | 51.7 x 17.7 | A bare label at its line height in the card's action slot | `inline-flex min-h-6 items-center` |
| 2 | Settings, General, Pins | drag handle `⠿` | 20.1 x 24.0 | A `<span>` at the glyph's own width | `inline-flex min-w-6 justify-center` |
| 3 | Settings, General, Pins | "Move X up", "Move X down" | 22.0 x 24.0 | `px-1.5` around a single arrow | `inline-flex min-h-6 min-w-6` |
| 4 | Settings, General, Workspaces | "Remove X from <workspace>" | 61.5 x 20.0 | `py-0.5` on a 12 px line | `inline-flex min-h-6 items-center` |
| 5 | Settings, Appearance | "Background dim" slider | 481.5 x 6.0 | The range input *was* the 6 px track, so the hit box was 6 px tall | Box to `h-6`, track moved to `::-webkit-slider-runnable-track` so it still looks the same |
| 6 | Onboarding, step 5 | "Launch Flux at startup" row | 821.5 x 20.0 (input 16 x 16) | The label is the target and it had no minimum height | `min-h-[24px]`, matching the Settings checkbox rows |

Number 3 appears sixteen times on a nine-pin list and number 4 eight times
on an eight-member workspace; number 1 appears on four overlay surfaces.
They are one control each.

## Under the bar and left alone

Three, with the reason. Each still measures under 24 after the fix, and
each should.

| Where | Control | Measured | Why it stays |
| --- | --- | --- | --- |
| Settings, Clipboard | "Open Windows clipboard settings" | 199.0 x 16.0 | An inline link inside a sentence. WCAG 2.5.8 exempts a target "in a sentence or block of text", and giving it a 24 px box would break the paragraph it lives in. |
| Settings, Clipboard and Diagnostics | checkbox `input` | 16.0 x 16.0 | The input sits inside a `<label class="min-h-[24px]">`, and the label is what the pointer hits. The label clears the bar; only the painted box does not. |
| Settings, Snippets and onboarding step 7 | file `input.sr-only` | 1.0 x 1.0 | Visually hidden, opened by a visible "Import…" button that measures well over the bar. It is not a target; it is the mechanism behind one. |

## What is still not automated

The measurement still cannot run in CI: the suite has no layout, and a
green sweep in jsdom would mean nothing. What has changed is that it has
now been run once against the running app and written down, so the next
run has a baseline to differ from rather than a memory to argue with. A
regression is caught by re-running the sweep described above, not by a
test going red.
