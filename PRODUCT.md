# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

(Tauri 2 desktop app for Windows 11; the UI is a React webview, so design language is web-rendered, not native WinUI.)

## Users

Primary: Windows 11 power users who live on the keyboard and want to reach any app, file, Settings page or Control Panel applet without the mouse. Overlapping audience: privacy-minded users who chose Flux because it has no account, no subscription and no telemetry. (Owner answered "1 and 3" to the audience question; recorded as both.)

## Product Purpose

Flux is a local launcher that runs from the system tray as one full-screen overlay, shown and hidden rather than opened and closed (Ctrl+Space). It searches Start Menu apps, Store/UWP apps, recent files and tools, and keeps a pinned grid (Alt+1–9), clipboard history, snippets, space-bar file preview and an optional desktop widget layer. Success: the user stops reaching for the Start menu.

## Positioning

Lead with the instrument panel: Flux is a launcher and a live readout on one sheet. CPU, RAM and SSD readings, widgets and the clipboard sit beside search, so summoning Flux tells you the state of the machine as well as taking you somewhere. Supporting truths: it switches to an already-open window instead of starting a second copy, and it reaches Settings pages and Control Panel applets by name.

## Operating Context

Summoned many times a day over whatever is on the desktop, at any wallpaper brightness, for seconds at a time. Keyboard-first; the mouse is secondary.

## Capabilities and Constraints

- Network: exactly three kinds of request — the update check (can be turned off), a web search the user pressed Enter on, and Open-Meteo only while the weather card is on, a place is set and the user has pressed Connect.
- Ships as a per-machine MSI (`Flux_<version>_x64_en-US.msi`). Current version 0.2.0.
- Telemetry readings must mean the same thing in every theme; users can pick an accent and a surface style in Settings, and several widget themes exist.
- Undecided: pricing/licensing, website, distribution beyond the MSI.

## Brand Commitments

- The name **Flux** is kept. Everything else about the visual identity (icon, color, type) is open for replacement.
- Must not feel playful: no mascots, bouncy illustration or toy-like tone.
- Owner-pinned aesthetic (2026-10-03): modern cyberpunk, minimal, with abstract SVG vector art. Earlier directions (amber/Inter, ink/volt, white high-density mosaic) were rejected as too plain.

## Evidence on Hand

README.md, CHANGELOG.md, `docs/PRIVACY-CLAUSES.md` (maps every privacy sentence to its requirement), current app icon in `src-tauri/icons/`. No testimonials, user counts, benchmarks or press exist; do not fabricate them.

## Product Principles

1. The machine's state is part of the answer: show readings, not just results.
2. Go to what is already open before starting anything new.
3. Local by default; every network request is named and most are user-initiated.
4. Shown, not opened: presence should cost nothing.
