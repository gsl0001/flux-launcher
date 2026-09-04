# Changelog

All notable changes to Flux are recorded here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
Flux uses [semantic versioning](https://semver.org/spec/v2.0.0.html) as PA-22
defines it: `MAJOR.MINOR.PATCH`, single-sourced across `package.json`,
`src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`, with a CI step that fails
when the three disagree.

Two numbers version independently of the release version and are recorded here
whenever they move (PA-22):

- the **config schema** (`flux.config.json`'s `schema` field, PA-40) — now **2**;
- the **helper protocol** (`PROTOCOL_VERSION`, §1.4) — not yet shipped.

`MAJOR` is reserved for a change that invalidates a user's config or data store
in a way migration cannot fix. `1.0.0` is the first release with the signed MSI,
the helper and `uiAccess` — that is what "production" means here.

## [Unreleased]

Horizon 1. Nothing in this section has shipped.

### Changed

- **Config schema 1 → 2.** `flux.config.json` gains a `schema` field, and load
  applies an ordered migration chain (PA-40). Migration 1→2 normalises the
  accent aliases on disk: `orange` becomes `amber` and `purple` becomes
  `violet`. The read-time aliases stay forever regardless, so a hand-edited file
  saying `orange` still works. Before the first migration writes, the previous
  file is copied to `flux.config.json.v1.bak` — one per schema, no timestamps,
  so it cannot accumulate. A file whose schema is *higher* than the running
  build's loads normally and is never written back, so running a newer build and
  then downgrading does not cost you your settings.
- **The default accent is now `amber`**, which is what `orange` already resolved
  to. Nothing about an existing install's appearance changes.
- **Window switching replaces window launching.** A window that is already open
  is offered as a window rather than as another copy of the app, and selecting
  it focuses that window (WS-1…WS-23, SI-20…SI-35).
- **Window previews are captured with Windows.Graphics.Capture** instead of
  `PrintWindow`, which returned black on every GPU-composited window — which in
  2026 is every browser and every Electron app (PA-23). Live previews stay off
  by default: Windows paints a yellow border around anything a capture session
  is open on, and an unpackaged app cannot suppress it (PA-24).

### Added

- **A log file.** Diagnostics go to
  `%LocalAppData%\Flux\logs\flux-YYYY-MM-DD.jsonl`, rotating by day and by size,
  five files of five megabytes (PA-46). Before this, every diagnostic in the app
  was written to a console that does not exist in a release build.
- **Redaction, structurally.** Your profile directory is replaced with
  `%USERPROFILE%` in every logged path at every level, and at the default level
  a path keeps only its extension. Search queries, clipboard contents and
  snippets are never logged, at any level, in any build (PA-47).
- **Crash capture.** A Rust panic is written to the log and to
  `%LocalAppData%\Flux\crashes\`, with a backtrace, before the process dies
  (PA-48). If the overlay's webview crashes, Flux rebuilds the window and keeps
  going; past three rebuilds in ten minutes it stays in the tray with the hotkey
  still registered (PA-49).
- **Diagnostics you can send us.** "Copy diagnostics" puts a Markdown block on
  the clipboard and "Save diagnostics bundle" writes a `.zip` — both local, both
  redacted, neither uploaded anywhere (PA-51).
- **A content security policy** on the main window, which previously had none
  (PA-53).
- **Latency and memory measurement.** Keystroke-to-paint and cold-invoke times
  are sampled into a ring buffer, and the memory figure counts the WebView2
  child processes rather than just `flux.exe` (PA-27…PA-31).
- **Clipboard history**, off until you turn it on, encrypted at rest, with
  password managers excluded by default (CL-8…CL-13).
- **A settings catalogue**: Windows' own Settings pages are searchable from the
  overlay (SI-36…SI-44).
- **Audio device switching** and quick toggles from the overlay (AU-2…AU-5,
  QT-1, QT-2).

### Fixed

- **The first keystroke after the hotkey is never dropped** (PA-32). The overlay
  appears the instant the hotkey fires, which can be before the app has finished
  starting — so anything typed in that gap used to land nowhere. Two changes fix
  it: the shortcut is not registered until the app index is in memory (or 1.5
  seconds have passed, whichever comes first, with the tray reading
  `Flux — starting…` until then), and a buffer in the page itself catches
  anything typed before the search field exists and replays it.
- **A superseded search stops immediately** instead of finishing and having its
  answer thrown away (PA-33). Every keystroke starts a new generation, and work
  from an older one abandons at its next checkpoint.

### Security

- **There is still no telemetry, and now it is checked rather than promised.**
  CI fails the build if an HTTP client enters the dependency tree, if an
  analytics package enters the npm tree, or if any source file names a host that
  is not on an explicit allow-list (PA-52). There is no analytics endpoint, no
  crash-reporting service, and no "anonymous usage statistics" toggle — not even
  one defaulted to off.
- `cargo deny`, `cargo audit` and `npm audit` run on every pull request and
  block on any High or Critical advisory (PA-61). The Rust toolchain and the
  Node version are pinned, and builds use `--locked`.
