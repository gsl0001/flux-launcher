# Flux

**A fast, private launcher for Windows 11.** Press `Ctrl+Space`, type a few
letters, and jump to an app, an open window, a setting, a file, a clipboard
entry or a snippet, without touching the mouse.

![Flux search](site/shots/search.jpg)

- **No account, no subscription, no telemetry.** Everything stays on your PC.
- **Switches to what's already open** instead of starting a second copy.
- **Lives in the system tray** and appears instantly as a full-screen overlay.

> **Status:** 0.2.2, early release. Windows 11 only (x64). There is no
> prebuilt installer download yet; see [Build it yourself](#build-it-yourself).

---

## What it does

| Feature | What you get |
| --- | --- |
| **Search everything** | Apps, open windows, Windows Settings pages, Control Panel, recent files and folders, snippets and quick actions in one list. |
| **Window switching** | Pick a running app to bring its window to the front. `Shift+Enter` opens a new copy instead. |
| **Clipboard history** | `Ctrl+Alt+V` shows what you copied earlier. Passwords from password managers are never saved. |
| **Snippets** | Type a short trigger (like `;sig`) and it expands into text. Supports `{date}`, `{time}`, `{clipboard}` and fill-in fields. Imports Espanso YAML. |
| **Quick Look** | Press `Space` on a file to preview it without opening it. |
| **Audio and toggles** | Switch speakers or headphones, and toggle things like dark mode, from the search box. |
| **Custom commands** | Type `/` to run your own commands, set up in Settings → Commands. |
| **Desktop widgets** *(optional)* | Clock, system meters, weather, recents, pinned apps, now playing, to-dos, workspaces and tools, sitting on your desktop. |
| **Themes** | 23 widget themes: Noir, Slate, Glass, Carbon, Paper, Everforest, Kanagawa, Dawn, Matrix, Halftone, Aura, Holo, Gunmetal, Poster, Tokyo, Caelestia, Liquid, Thermal, Toybox, Playroom, Prism, Pebble and Pebble Dark. You can also [write your own](docs/widget-themes.md). |

## Keyboard shortcuts

**Global** (work from anywhere; change them in Settings):

| Action | Shortcut | If that's taken |
| --- | --- | --- |
| Show / hide Flux | `Ctrl+Space` | `Alt+Space` |
| Clipboard history | `Ctrl+Alt+V` | `Ctrl+Shift+V` |
| Next audio output | `Ctrl+Alt+O` | `Ctrl+Shift+O` |

**Inside Flux:**

| Key | Does |
| --- | --- |
| `↑` / `↓` | Move the selection |
| `Enter` | Open or run the selected item |
| `Shift+Enter` | Alternate action (for example, run an app as administrator, or a private web search) |
| `Tab` | Show all actions for the selected item |
| `Space` | Preview the selected file (Quick Look) |
| `/` | Your custom commands |
| `//` | Search clipboard history |
| `Esc` | Clear the search, or close Flux |

If another app already uses a shortcut, Settings tells you under that row so
you can pick another one. Changes apply immediately, with no restart.

## Privacy

Flux only goes online when you ask it to:

| Request | When | How to stop it |
| --- | --- | --- |
| Web search | Only when you press `Enter` on a web search row | Don't press it |
| Weather ([Open-Meteo](https://open-meteo.com)) | Only if the weather widget is on, you set a place and you press Connect on the widget | Turn off the widget, clear the place, or press Disconnect in Settings |
| Updates | This build does not check for updates. Watch the [GitHub page](https://github.com/gsl0001/flux-launcher) for new versions. | Nothing to turn off |

- No analytics. The build fails if an HTTP library sneaks into the app.
- **Settings → Privacy** lists every file Flux stores, with its size.
- **"Delete everything Flux has stored"** wipes it all in one click.
- Logs never contain your searches, and file paths are shortened.

Full statement: [site/privacy.html](site/privacy.html).

### Where your data lives

| Folder | Contains |
| --- | --- |
| `%AppData%\com.flux.launcher\` | Settings, usage history (for ranking), notes, icons |
| `%LocalAppData%\Flux\` | Clipboard history, snippets, cache, logs, crash reports |

## Build it yourself

You need **Windows 11 x64** and:

1. [Node.js 22](https://nodejs.org/) (the version is in `.nvmrc`)
2. [Rust](https://rustup.rs/) (`rustup` picks the right version from `rust-toolchain.toml` for you)
3. The [Tauri prerequisites for Windows](https://tauri.app/start/prerequisites/) (Microsoft C++ Build Tools and WebView2)

Then:

```bash
git clone https://github.com/gsl0001/flux-launcher.git
cd flux-launcher
npm ci
npm run tauri dev      # run Flux in development mode
npm run tauri build    # build the installer
```

The installer lands at
`src-tauri/target/release/bundle/msi/Flux_<version>_x64_en-US.msi`. It
installs to `%ProgramFiles%\Flux\` and asks for administrator permission.
If you installed an older build with the NSIS (`.exe`) installer, uninstall it
first.

## Run the checks

```bash
npm run build && npx tsc --noEmit && npx vitest run
cd src-tauri && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
```

Every pull request runs these, plus security, size and performance checks, on
GitHub-hosted Windows runners ([.github/workflows/ci.yml](.github/workflows/ci.yml)).

## Contributing

Bug reports and pull requests are welcome. Please
[open an issue](https://github.com/gsl0001/flux-launcher/issues) first for
anything large.

## More documentation

| Doc | For |
| --- | --- |
| [docs/TECHNICAL-OVERVIEW.md](docs/TECHNICAL-OVERVIEW.md) | How Flux works inside, with requirement IDs and CI gates |
| [docs/KNOWN-ISSUES.md](docs/KNOWN-ISSUES.md) | Known limitations of this release |
| [docs/widget-themes.md](docs/widget-themes.md) | Writing your own widget theme |
| [CHANGELOG.md](CHANGELOG.md) | What changed in each version |
| [DESIGN.md](DESIGN.md) | Visual design notes |

## Built with

[Tauri 2](https://tauri.app/), [React 19](https://react.dev/) and Rust.
