# Flux — Visual Direction

Date: 2026-08-22
Status: approved (directed)

## The brief, pinned

**Subject:** a full-screen overlay launcher for one Windows power user who lives
in terminals — trading systems, build pipelines, a 17 GB Rust target directory.

**The page's single job:** get out of the way in under two seconds.

That last line is the whole design. Almost every interface is designed for
dwell; this one is designed for *departure*. Anything that rewards looking at it
is working against it.

## What is wrong with the current design

It is competent and it is a default. Near-black plus one bright accent, glass
cards, `rounded-2xl`, backdrop blur — the look any brief would produce for the
word "launcher". Two independent reviewers reached the same verdict from
different directions: **it reads as a dashboard**, because eight equally-weighted
panels tell the user they are eight peers when one of them is the app and seven
are shelves.

The repo is named `contol-hud`. A HUD is the opposite of a dashboard: peripheral
rather than central, transparent rather than panelled, one signal colour rather
than a palette, and built to be read in a glance rather than studied. That is
both the user's own word for it and an exact description of the job.

## Direction: instrument, not dashboard

### Colour

Six user-selectable accents stay — they are a shipped feature. What changes is
what colour *means*:

- **Accent = "you are here."** Focus, selection, the active result. Nothing else.
  Currently it also tints the CPU ring and assorted decoration, which is why the
  eye lands nowhere in particular.
- **Signal = "the machine says."** Telemetry gets a fixed semantic scale that is
  independent of the accent, so a disk at 87% means the same thing whichever
  accent is chosen. This also fixes a measured defect: the healthy-SSD colour is
  currently byte-identical to the default amber accent, so two of three rings
  are the same colour out of the box.
- **Everything else is grey**, and the greys are cool rather than neutral —
  instrumentation, not paper.

```
--void      #06070A   the dim; near-black, faintly blue
--rule      #1F2430   hairlines and brackets
--text      #E8ECF2   primary, cool white
--muted     #7C8798   secondary, cool grey
--nominal   #4ADE80   telemetry: fine
--caution   #FBBF24   telemetry: worth knowing
--warning   #F87171   telemetry: act
```

### Type

Inter everywhere is the neutral delivery vehicle. Flux's content is almost
entirely *machine data* — file paths, window titles, AUMIDs, percentages, key
combinations — so the type should say so.

- **Space Grotesk** for names and UI. It has real character (the odd `g`, tight
  apertures) and reads as instrument labelling rather than product marketing.
- **IBM Plex Mono** for every piece of machine data: paths, percentages, key
  combos, counts, the pin digits. Used far more aggressively than a normal app
  would, because here it is true rather than decorative.
- Long window titles stay in the grotesk, where readability outranks flavour.

The six-step scale from the previous round holds; only the faces and their
assignment change.

### Structure

Replace eight rounded translucent boxes with **one bracketed frame**.

```
┌ ─                                                      ─ ┐
   FLUX                                        CPU  18 ▁▃▅
                                               RAM  47 ▅▅▅
                                               SSD  87 ▇▇▇
          ┌─                                ─┐
             search apps, files, tools
          └─                                ─┘
           1  2  3  4  5  6  7  8  9

           RECENT
           dashboard.tsx      C:\projects\…      2m

   ─────────────────────────────────────────────────────
   LOCK  SLEEP  SHUT  RESTART  ‖  CLIP  SHOT  MIC  VOL
└ ─                                                      ─ ┘
```

- **Corner brackets and hairlines** instead of a border on all four sides of
  eight cards. The desktop reads through; Flux is an overlay again.
- **Telemetry moves to the periphery**, top-right, as a compact readout. Three
  large rings in a dedicated column is the dashboard tell; a HUD puts the
  numbers where you can ignore them.
- **The search field is the central instrument** — physically central and the
  largest thing on screen.

A substrate stays behind text. The previous round measured that transparent
panels destroy contrast, so brackets replace the card *frame*, not the scrim.

### Signature

**The reticle.** A thin bracket that frames the search field and *travels* to
the selected result as you arrow through it — a targeting marker acquiring a
lock. One element, moving, that answers "what will Enter do".

This replaces a selected-row treatment measured at 1.26:1 — invisible under the
slate accent — with a structural device that does not depend on hue at all. It
is the one bold thing; everything around it stays quiet.

## Restraint

Spend the boldness on the reticle. The telemetry bars stay flat, the brackets
stay hairline, and no panel gains an effect it does not need. The quality floor
is unchanged and non-negotiable: visible keyboard focus, reduced motion
respected, and the contrast tiers the last round established.

Removed from the first draft: sparkline history on the telemetry readout. It
was the accessory to take off before leaving the house — a launcher does not
need to plot CPU over time.
