# Threat model

PR-4: this page and the table in
`docs/superpowers/specs/production/05-product-surface-quality-release.md` §7.3
are one table. The "residual risk" column is published exactly as it is
written there, because a threat model that quietly drops its own residuals is a
marketing page. `no_threat_row_is_lost_on_the_way_to_the_docs` in
`src-tauri/src/netpolicy.rs` fails the build if the two ever differ, so this
file cannot drift and cannot be softened on its own.

Flux does not claim a protection it does not have. Where the honest answer is
"the operating system's trust boundary is where ours ends", that is the answer
given.

| Threat | What Flux does | Residual risk |
| --- | --- | --- |
| **Malicious local process reads Flux's stores** | Sensitive stores are DPAPI-encrypted to the user account, so another *user* on the machine cannot read them | A process running **as the same user** can decrypt them — that is the OS's trust boundary and Flux does not claim otherwise. Stated plainly in the privacy page rather than implied away. |
| **Shoulder-surfing the overlay** | Clipboard content is never shown at rest (PS-10) and never in the general pool at all (CL-16) — it takes the `//` prefix or the clipboard shortcut to put any of it on screen; previews of clipboard text are truncated to one line; a "Blur clipboard previews until I focus a row" option is available on the Clipboard page | A user who deliberately opens their own history in public sees it. |
| **Screen sharing / recording captures the overlay** | The overlay window is *not* excluded from capture by default (it would break legitimate demos and screenshots); clipboard mode sets `WDA_EXCLUDEFROMCAPTURE` on the overlay for as long as that mode is open, and says so with a small "hidden from screen capture" chip | Between mode entry and the compositor honouring the flag there is a sub-frame window; unmeasurable in practice, recorded anyway. |
| **Lost or stolen laptop** | DPAPI keys are tied to the user account, so an offline attacker needs the account password or a DPAPI-recoverable backup; Flux documents that **BitLocker is the actual defence** and says so rather than implying DPAPI is one | Without BitLocker, an attacker with the account password gets everything the user had. |
| **Password copied into history** | PR-5 | An app that sets no marker and is not on the exclusion list will have its content stored. Mitigated by pre-filling the exclusion list with detected password managers. |
| **AV/EDR treats Flux as spyware** | QA-32 (clean-scan gate), MSI-preferred distribution, signed builds, documented behaviour | Heuristic engines will still flag new versions occasionally; the response is a submission process, not a code change. |
| **Malicious file previewed** | Previews are rendered in the webview with no script execution, no external resource loading, and a size ceiling; archives and executables are never parsed, only described | A webview renderer bug remains a webview renderer bug. |

## Themes

The table above is §7.3's, kept identical to it. Themes arrived after §7.3 was
written, so their entry follows as its own table with the same three columns.

**The asset.** A theme file is third-party CSS. It is injected into the
launcher and the widget windows, which show installed apps, file names, window
titles, clipboard text and whatever the user is typing in the search field. A
theme is therefore code that sits next to the most private text Flux shows, and
the controls below assume the author may be hostile.

| Threat | What Flux does | Residual risk |
| --- | --- | --- |
| **A theme sends what is on screen to a server** (a `url()` that carries a selector's value, a font or image fetched from a site, `@import`) | Three layers. (1) The content security policy allows no remote source in the five directives CSS can use: `default-src`, `style-src`, `img-src`, `font-src` and `media-src` name only `'self'`, `'unsafe-inline'`, `'none'`, `asset:`, `http://asset.localhost`, `data:` and `blob:`. `src/lib/csp.test.ts` fails the build if a remote host appears in any of them, in the release or the dev policy. `connect-src` is not checked because it names Open-Meteo for the weather card and CSS cannot open a connection. (2) Both validators refuse a file whose `url()`, `src()` or `image-set()` string is anything other than `data:image/…`, that contains `@import`, or that has any URL inside `@font-face`. They read the file with a real CSS tokenizer, so escapes such as `u\72l(` and `@\69mport` are caught and a commented-out `@import` is not. (3) `e2e/theme-network.spec.ts` loads each bypass under Flux's policy and asserts that no request leaves the page. | The policy is enforced by the webview. A webview bug that ignored it would defeat layer 1; layer 2 would still refuse the file, and the test in layer 3 would show the break after an upgrade. |
| **A theme draws a fake Flux prompt** (a copy of the confirm dialog, text injected with `content`) | The guard layer, `src/guard.css`, which wins over every theme, removes generated content (`content`) from the search region, the notice strip and the confirm dialog, and pins the confirm dialog's display, position, stacking, colours and opacity, and those of its buttons and text, so a theme cannot hide, move or recolour it. `e2e/theme-guard.spec.ts` attacks each rule from a theme's side. | A theme can still make Flux's own windows look wrong in ways the guard does not list. It cannot make the confirm dialog say something else. |
| **A theme hides or covers the search field** | Two controls. The guard layer keeps the search field and the elements around it from being hidden by `visibility`, `clip-path`, `mask` or `filter`, and keeps the input's font size, caret colour and the property its text colour comes from at Flux's own values. `opacity`, `transform` and the colour tokens (a theme can set `--text-primary: transparent`) are left to the theme on purpose, because the entrance animation uses the first two and every theme sets the third, and the runtime check covers them. After the entrance animation the runtime check tests that the field is visible, that its text colour is not transparent, that it is inside the viewport and that it is the topmost element at its centre; if not, the theme is turned off and Flux opens in safe mode. | The check runs once each time a theme is applied or reloaded (once per theme id and file content), not on every show. A theme that hides the field later, for example after a delay, is caught only when the theme is next applied or reloaded: after an edit, a new pick or a restart. |
| **A theme captures clicks meant for Flux** | The guard layer turns off pointer events on the `::before` and `::after` of the parts a theme styles, so a transparent overlay drawn that way cannot take a click. The runtime check's topmost-at-the-centre test catches an overlay that sits on the search field. | A theme can still place an element over some other control that the check does not test. |
| **A theme pins the CPU** (animations, large filters) | The guard layer pauses theme animations while Flux's motion setting is instant and while a window is not shown. The watchdog in each window watches long tasks. When long tasks fill more than half of each of two consecutive 10 second windows, the theme is turned off for that run: Flux paints the theme's base and injects none of its rules, and Settings says why. Nothing is written to `flux.config.json`. Editing the file or picking another theme ends it; a restart clears it and the watchdog runs again. | Detection takes between 10 and 20 seconds, during which the machine is slow. A theme that stays just under half is not turned off. |
| **A broken theme leaves no way back** | Safe mode: tray item "Open in safe mode", the `--safe-mode` launch argument, or the optional `safe_mode_hotkey` shortcut. It is held in memory in the Rust process, applies to every window, makes the launcher and Settings paint without the picked theme file, and ends when the launcher is next hidden. It never changes the config, so the theme returns on the next show. | The tray item and the launch argument need Flux's process to be running or startable. The shortcut is unbound until the user sets one. |
| **A theme file that is too large, not text, or broken** | Files over 256 KB and files that are not UTF-8 are refused before they load. A file with a syntax error is not refused, since CSS is meant to recover; the parser skips the broken rules and Settings says part of the theme could not be read. | A theme can be valid, harmless and still ugly. Flux's controls are about network, trust and being able to leave, not taste. |

**The two validators.** Flux's list and reload path uses Rust (`cssparser`, in
`src-tauri/src/themes.rs`); the theme builder uses TypeScript (`css-tree`, in
`src/lib/themeValidate.ts`). They are two implementations of one rule, and
`src/lib/__fixtures__/theme-import` holds the byte-exact files and the expected
verdict for each in `cases.json`. Both test suites read that folder, so a
change to one validator that the other does not follow fails a test. The
fixtures are marked `-text` in `.gitattributes` so line-ending conversion
cannot change what is being tested.

## What is not on this page

Two things, deliberately.

**Update checks.** 0.2 ships no updater, so there is no update endpoint, no
signature check to get wrong, and no retry behaviour to attack. Checking for a
new version is a manual visit to the releases page; `docs/KNOWN-ISSUES.md`
records it as a gap rather than as a design.

**Telemetry.** There is none, at any level, opt-in included — 01's non-goal 2.
The absence is the control, so there is no row for it.
