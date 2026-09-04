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

## What is not on this page

Two things, deliberately.

**Update checks.** 0.2 ships no updater, so there is no update endpoint, no
signature check to get wrong, and no retry behaviour to attack. Checking for a
new version is a manual visit to the releases page; `docs/KNOWN-ISSUES.md`
records it as a gap rather than as a design.

**Telemetry.** There is none, at any level, opt-in included — 01's non-goal 2.
The absence is the control, so there is no row for it.
