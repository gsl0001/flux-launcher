# Greyscale review (AX-10)

AX-10 asks that no meaning in Flux is carried by hue alone, and its acceptance
is a review rather than a test: *"a greyscale render of each wireframe state
remains unambiguous — manual review item, recorded with the screenshots."*
This is the record. What follows is what to look at, what each state must still
say with the colour taken out, and what changed in this pass to make that true.

## How to run it

1. Open Flux and set Appearance → Accent to **slate** — the lowest-chroma
   accent, so anything still relying on hue is at its weakest.
2. Take the screenshots for the states below.
3. Convert each to greyscale (any viewer's desaturate will do; the point is that
   nothing in the process is allowed to re-introduce hue).
4. For each state, answer the question in its row **from the greyscale image
   alone**. An answer that needs the colour version is a failure and gets an
   entry in `docs/KNOWN-ISSUES.md`.

## The states, and what each must still say

| State | The question | What answers it without hue |
| --- | --- | --- |
| Results open, one row highlighted | Which row does Enter act on? | The reticle — four corner brackets, which are structure — plus a background wash. Neither is a hue. |
| A row whose window has closed (SI-75) | Which row is gone? | The word **Gone** on the row, added in this pass. The 50 % dimming stays, but it is no longer the only signal: dimming is a value difference, and a value difference is what greyscale flattens hardest. |
| A minimized window row | Which windows are minimized? | The `Minimized` badge in the subtitle, and the accessible name's `, minimized`. |
| An elevated or off-screen window row | Which rows are restricted? | The badge words `Elevated` and `Display 2`. |
| Telemetry rings at caution and warning | Which reading is bad? | The number and its label; the ring's arc length carries the same fact as its colour. |
| A destructive button (Shut down, Delete everything) | Which button destroys something? | Its word, and under the rose accent a solid fill rather than a 20 % wash — a change of *form*, because under rose the danger tint and the accent are the same warm pink. |
| The hotkey row in a failed state | Is the shortcut bound? | The status text beside it ("Not bound — another app has Ctrl+Space"), not the dot. |
| A pin whose app is missing | Which pin is broken? | The `missing` badge. |
| Clipboard rows: pinned, partial, unavailable | Which is which? | `ClipBadges`, which are words. |

## What this pass changed

- **The stale row gained a word.** It was dimming only, which is exactly the
  colour-only case AX-10 exists for, and dimming is invisible in a greyscale
  print of a dark UI. `SearchBar.tsx` now draws a `Gone` chip on it, and
  `SearchBar.test.tsx` asserts the marker is on the stale row and on no other.
- **Nothing else needed changing.** Every other state above already carried a
  word, a badge or a shape; the review is recorded here so the next person can
  check that rather than rediscover it.

## Where the automated half lives

Contrast — AX-4's side of the same argument — is not a review: it is
`src/lib/a11y/contrast.test.ts`, and its results are in
`docs/a11y/contrast-matrix.md`. Colour-*only meaning* is what cannot be
automated, which is why this page is prose.
