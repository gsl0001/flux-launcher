# Flux — Production Spec, Section 01: Platform & Architecture

| | |
| --- | --- |
| **Section** | 01 — Platform & Architecture |
| **Date** | 2026-09-03 |
| **Status** | draft |
| **Repo** | `C:\spy\contol-hud` (Flux, currently v0.1.0) |
| **Implements** | `docs/superpowers/research-2026-09-03-windows-launcher-gap.html` |
| **Depends on** | Nothing. This is the base section; every other section assumes the process model, budgets and data locations defined here. |
| **Depended on by** | **02 Search & Indexing** (needs the elevated helper and its IPC, and implements PA-34's stability rule), **03 Window Switching & Placement** (needs `uiAccess`, the capture subsystem and the elevated-window constraint), **04 Clipboard, Snippets, Quick Look, Selection Actions & Devices** (needs the encrypted store layout and the data locations), **05 Product Surface, Quality & Release** (needs the latency budgets as release gates, the result-stability rule, the config schema-version model and the diagnostics surface). |

## What this section is

The parts of Flux that are not features: how many processes there are and what
each is allowed to do, how a build becomes a thing a stranger can install and
trust, how windows get captured, what "fast" means as a number somebody can
fail a build on, and where bytes live on disk.

It is written for the shipping product, not the current prototype. Where it
changes behaviour that exists today, the file is named.

Three of the report's conclusions are load-bearing here and are treated as
settled rather than re-argued:

1. Fast file indexing needs `$MFT` and USN journal access, which needs
   administrator privilege; the UI must not be elevated.
2. MSIX is ruled out, which rules out package identity, which rules out
   suppressing the Windows.Graphics.Capture border.
3. There is no telemetry. Ever. That is a positioning commitment, not a
   default that can be flipped.

---

## 1. Process model

### 1.1 The split

Flux ships as **two executables and exactly two long-lived processes**.

| Process | Image | Runs as | Integrity | Started by | Purpose |
| --- | --- | --- | --- | --- | --- |
| **UI** | `%ProgramFiles%\Flux\flux.exe` | interactive user | Medium, `uiAccess=true` | per-user autostart | Tray icon, overlay window, widget windows, all Win32 calls that need the user's own desktop and token |
| **Helper** | `%ProgramFiles%\Flux\flux-indexer.exe` | `LocalSystem` | System | Service Control Manager | Volume-level `$MFT` parse, USN journal tail, the machine-wide path index, and nothing else |

The UI process is the one that exists today (`src-tauri/src/lib.rs`): one tray
process, one main overlay window labelled `main`, N per-widget windows labelled
`widget-*` (`src-tauri/src/widgets.rs`), the global-shortcut plugin, and the
show/hide lifecycle with its `flux:visibility` and `flux:open-view` events. None
of that changes shape. The helper is new.

**PA-1.** The UI process must never run elevated, and must never request
elevation, at any point in its lifetime.
*Acceptance:* `flux.exe`'s embedded manifest declares
`<requestedExecutionLevel level="asInvoker" uiAccess="true" />`. A test launches
the installed build from a standard (non-administrator) account and asserts:
no UAC prompt appears, `GetTokenInformation(TokenElevation)` on the process
reports not elevated, and a file dragged from Explorer onto the overlay is
accepted. An automated check greps the built binary's manifest for
`requireAdministrator` and `highestAvailable` and fails on either.

**PA-2.** The helper must expose no capability the UI could use to escalate. Its
IPC surface is read-only queries over an index it owns. It has no verb that
launches a process, writes a file outside its own data directory, changes a
setting, or returns file *contents*.
*Acceptance:* the `Request` enum (§1.4) contains no variant that writes or
executes; a test enumerates the enum's variants and asserts the set matches an
explicit allow-list held in the test.

**PA-3.** The UI is fully functional with the helper absent. Every helper-backed
capability has a degradation path (§1.7) that produces results, not an error
banner.
*Acceptance:* with the `Flux Indexer` service stopped and its pipe absent, the
overlay opens within the cold-invoke budget, a file query returns results from
the Windows Search fallback, and Settings → Diagnostics shows
`Index: Windows Search (helper not running)`. No modal, no red strip.

### 1.2 Why a Windows service, and not a scheduled task

**Decision: a Windows service**, `FluxIndexer`, installed per-machine by the MSI,
`SERVICE_AUTO_START` with delayed start, running as `LocalSystem`.

The reasons are supervision and honesty about privilege. A service is restarted
by the SCM on crash with a configured backoff, starts before any user logs on so
the index is warm at first hotkey rather than at first *login plus N seconds*,
survives fast user switching and multiple simultaneous sessions with one index
rather than one per session, is stopped and started deterministically by the
installer during upgrade, and is visible to the user in `services.msc` as a thing
they can turn off. Its elevation is a fact recorded once at install time, in the
one UAC prompt the product ever shows.

Rejected alternatives, recorded so they are not re-litigated:

- *A scheduled task registered with "Run with highest privileges", launched at
  logon.* This is the common trick and it is worse in four ways. The task
  inherits the logged-on account, so on a machine where the user is a standard
  user it simply fails — and standard-user machines are exactly the managed
  machines where a launcher has to behave. It has no crash supervision: a task
  that dies stays dead until the next logon. Its start latency is unbounded and
  deliberately so; Task Scheduler batches and delays. And the task definition is
  writable by any administrator process, so it is a persistence primitive we
  would be handing out for free.
- *Elevating the UI process itself.* Ruled out by the report and by PA-1. An
  elevated window cannot receive drag-and-drop from Explorer (UIPI blocks the
  drop), and a UAC prompt on every launch of a launcher is absurd.
- *An on-demand elevated helper launched with `ShellExecute("runas")` when the
  user first searches files.* One UAC prompt per session, at the least welcome
  possible moment, and no warm index at the first hotkey — which violates the
  report's own first correctness rule.
- *No elevated component at all; Windows Search only.* This is the fallback, not
  the product. The report's loudest finding is that Windows Search is
  universally routed around.

### 1.3 IPC transport

**Decision: a named pipe**, message mode, `\\.\pipe\Flux.Indexer.v1`.

A named pipe is the only local transport on Windows that lets the server learn
who the client is without inventing an authentication scheme. `GetNamedPipeClientProcessId`
and `ImpersonateNamedPipeClient` are exactly the two primitives §1.5 needs. A
loopback TCP socket has neither, is reachable from every process and container on
the machine, and shows up in firewall audits as a listening server on an
end-user's desktop — which is the last thing a product whose pitch is "nothing
leaves the machine" should be doing. A Unix domain socket on `AF_UNIX` (supported
since Windows 10 1803) has the file-path ACL but not the client-PID call, and its
Rust support on Windows is thin.

- Server: `CreateNamedPipeW`, `PIPE_TYPE_MESSAGE | PIPE_READMODE_MESSAGE | PIPE_WAIT`,
  `FILE_FLAG_FIRST_PIPE_INSTANCE` on the first instance, `FILE_FLAG_OVERLAPPED`,
  max 8 concurrent instances, 64 KiB in/out buffers.
- Client: `CreateFileW` with `SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION`,
  so a hijacked server can identify the caller but never impersonate it.
- Framing: a 4-byte little-endian unsigned length, then that many bytes of
  MessagePack (`rmp-serde`). Maximum frame 1 MiB in either direction; a larger
  declared length is a protocol error and closes the connection.
- Encoding rationale: MessagePack rather than JSON because result batches are on
  the keystroke hot path and a 200-row JSON parse per keystroke is a measurable
  fraction of the 32 ms budget in §4. Both sides derive `Serialize`/`Deserialize`
  from one shared crate, `flux-ipc`, which is the single source of the schema.

**PA-4.** The wire schema lives in exactly one crate and both processes depend on
it; neither may hand-roll a frame.
*Acceptance:* `flux-ipc` exists as a workspace member; `cargo tree` shows both
binaries depending on it; a round-trip property test encodes and decodes every
`Request` and `Response` variant.

### 1.4 Message schema

```rust
// crate: flux-ipc

/// Bumped only when the wire format changes, independently of the product
/// version. A mismatch is a hard refusal on both sides, never a best effort.
pub const PROTOCOL_VERSION: u32 = 1;

pub struct Envelope<T> {
    /// Correlates a response to its request. Monotonic per connection.
    pub id: u64,
    /// The query generation this belongs to; see PA-33 (hard cancel).
    pub generation: u64,
    pub body: T,
}

pub enum Request {
    /// First frame on every connection. Nothing else is accepted before it.
    Hello { protocol: u32, client_version: String },
    /// Cheap liveness + index state, for the Settings row and the health poll.
    Status,
    /// The hot path. `limit` is capped server-side at 1000.
    Query { text: String, limit: u32, kinds: QueryKinds, roots: Vec<String> },
    /// Cancels every in-flight request whose generation is below `generation`.
    Cancel { generation: u64 },
    /// Ask for a full rescan of one volume. Rate-limited to once per 10 min.
    Reindex { volume: String },
    /// Graceful teardown of this connection.
    Goodbye,
}

pub enum Response {
    Hello { protocol: u32, helper_version: String, session: SessionId },
    Status(IndexStatus),
    /// Results stream as batches so the UI can paint the first rows early.
    Results { batch: Vec<Hit>, more: bool },
    Accepted,
    Error { code: ErrorCode, message: String },
}

pub struct Hit {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub modified_unix_ms: u64,
    pub is_dir: bool,
    /// Server-side match quality only. Frecency and cross-kind ranking stay in
    /// the UI, where the usage store lives.
    pub match_score: i32,
}

pub struct IndexStatus {
    pub state: IndexState,          // Cold | Building { pct: u8 } | Ready | Degraded
    pub files_indexed: u64,
    pub volumes: Vec<VolumeStatus>, // per volume: fs kind, ready, last USN
    pub memory_bytes: u64,
    pub built_at_unix_ms: u64,
}

pub enum ErrorCode {
    ProtocolMismatch, NotAuthorized, Busy, Malformed,
    IndexUnavailable, VolumeUnsupported, RateLimited,
}
```

Rules the schema encodes rather than documents:

- The helper never ranks by frecency. `usage.json` is per-user data in the user's
  own profile and the helper is a machine-wide `LocalSystem` service; giving it
  the user's launch history would be a privacy regression for no gain. The helper
  returns a match score; `src/lib/frecency.ts` still owns the final order, as
  specified in `docs/superpowers/specs/2026-08-21-search-improvements-design.md`.
- `Results` streams. The first batch is capped at 24 rows so it can be painted
  inside the keystroke budget; subsequent batches are up to 200.
- There is no `Open`, `Launch`, `Read`, `Write` or `Delete`. Acting on a path is
  always the UI's own call with the user's own token.

### 1.5 Authentication between the two processes

The threat is a local unprivileged process — malware, or another app — driving
the elevated helper, or standing up a fake helper the UI would talk to. Both
directions are authenticated.

**PA-5 (server authenticates client).** Before answering anything but `Hello`,
the helper must establish that the connected client is the installed, signed
`flux.exe`.
Procedure, in order, on every new connection:
1. `GetNamedPipeClientProcessId` → PID.
2. `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION)` and
   `QueryFullProcessImageNameW` → image path. Compare case-insensitively against
   the helper's own directory joined with `flux.exe`; anything else is
   `NotAuthorized`.
3. `WinVerifyTrust` on that image path with `WTD_CHOICE_FILE`, then read the
   signer certificate and compare its SHA-256 thumbprint against a thumbprint
   **compiled into the helper** at build time. A valid signature by the wrong
   publisher is a rejection.
4. `ImpersonateNamedPipeClient` once, capture the caller's user SID and a token
   handle for the access checks in PA-6, then revert.

The PID-reuse race between steps 1 and 2 is closed by holding the process handle
opened in step 2 for the lifetime of the connection and re-checking that the
handle's PID still matches before the first `Query` is served; a recycled PID
yields a handle to a different, now-dead process and the check fails.

*Acceptance:* an integration test connects to the pipe from a small unsigned test
executable and asserts it receives `Error { code: NotAuthorized }` and the
connection closes, with nothing else served. A second test copies the real
`flux.exe` to `%TEMP%` and asserts it is also rejected (path check), proving the
check is not signature-only.

**PA-6 (results are filtered to what the caller may see).** The index contains
every path on every NTFS volume, including other users' profiles. Results are
filtered by an access check against the impersonated caller token before they
leave the helper.
Implementation: for each candidate hit, check the *containing directory* against
a per-connection LRU cache of directory→allowed decisions (capacity 4096), using
`AccessCheck` with the caller's token against the directory's security
descriptor. Per-file checks are too slow for the budget; per-directory is the
right granularity because Windows ACLs are inherited per directory in practice.
*Acceptance:* running as user A, a query that would match a file under user B's
`Desktop` returns zero hits; the same query run as an administrator who has been
granted access returns the hit. The cache must not leak across connections — a
test asserts a new connection re-checks.

**PA-7 (client authenticates server).** The UI must not talk to a squatted pipe.
- The helper creates the first instance with `FILE_FLAG_FIRST_PIPE_INSTANCE`; if
  the name is already taken the service logs `pipe name squatted`, refuses to
  serve, and enters a 60-second retry loop rather than serving on a name it does
  not own.
- The pipe's DACL is set explicitly at creation (no `NULL` DACL, ever): `SYSTEM`
  and `Administrators` full control; `Authenticated Users` granted only
  `FILE_GENERIC_READ | FILE_GENERIC_WRITE | SYNCHRONIZE`, with `FILE_CREATE_PIPE_INSTANCE`
  explicitly denied so no other process can add an instance to the name.
- The UI, after connecting, calls `GetNamedPipeServerProcessId` and applies the
  same image-path and signature check as PA-5 in reverse, against
  `flux-indexer.exe`. A failure means the UI closes the connection, logs, and
  drops to the fallback ladder permanently for that session.

*Acceptance:* a test process creates `\\.\pipe\Flux.Indexer.v1` before the service
starts; the service must refuse to serve and log the squat, and the UI must
refuse the impostor and report `Index: unavailable (helper could not be verified)`
in Diagnostics.

**PA-8 (protocol version is a hard gate).** If `Hello` reports a `protocol` other
than the client's own `PROTOCOL_VERSION`, both sides answer `ProtocolMismatch`
and close. There is no negotiation and no compatibility shim.
*Acceptance:* a test client sending `protocol: 999` receives `ProtocolMismatch`
and is disconnected; the UI in that state reports
`Index: helper version mismatch — restart or reinstall` and uses the fallback.

### 1.6 Lifecycle

- **Install.** The MSI registers the service (`FluxIndexer`, display name
  `Flux Indexer`, delayed auto-start, `LocalSystem`), sets failure actions to
  restart after 5 s, 10 s, then 60 s with a 24-hour reset window, and starts it.
  *This describes the unconditional-install branch of open question 4. Section
  05's onboarding takes the other branch — OB-3 does not ask for the helper
  during onboarding at all, and requests it, with its own UAC prompt, the first
  time the user turns on Flux's own file index. Whichever branch the product
  owner picks, both sections must be amended together; the rest of this section
  is unaffected because the fallback ladder (§1.7) makes the helper optional
  either way.*
- **Start.** The service builds its index before it accepts connections; while
  building it accepts connections and answers `Status` with
  `Building { pct }` and every `Query` with `Error { IndexUnavailable }`, so the
  UI can show progress and fall back per query rather than waiting.
- **Connect.** The UI connects lazily on the first file query, not at startup,
  and keeps one connection for the process lifetime. A dropped connection is
  retried with backoff (250 ms, 1 s, 5 s, then every 30 s), never on the UI
  thread, never blocking a query — the query in flight when the pipe drops falls
  back immediately.
- **Crash.** The SCM restarts per the failure actions. The UI observes the pipe
  close, degrades, and retries. Three helper crashes within 10 minutes put the UI
  into fallback for the rest of the session and log
  `helper unstable; staying on fallback`.
- **Upgrade.** The installer stops the service, replaces both binaries, and
  starts it. Because `PROTOCOL_VERSION` may change, the UI must be prepared to
  find a helper it cannot speak to — see PA-8 — and the installer's final step
  restarts the UI process for the logged-on user.
- **Stop / disabled.** A user who sets the service to Disabled gets the fallback
  ladder forever, silently, with the state visible in Diagnostics. That is a
  supported configuration, not an error.
- **Shutdown.** On `SERVICE_CONTROL_STOP` or `SERVICE_CONTROL_PRESHUTDOWN` the
  helper flushes its index and the last-seen USN per volume within 5 seconds so
  the next start is an incremental catch-up, not a full rebuild.

**PA-9.** The UI must never block on the helper. Every IPC call has a deadline:
`Hello` 500 ms, `Status` 250 ms, `Query` 120 ms to first batch. Exceeding a
deadline abandons the request and answers from the fallback.
*Acceptance:* a test helper that accepts connections and never replies must not
change the measured p99 keystroke-to-paint by more than 5 ms.

### 1.7 Degradation ladder

For any file query, in order, first tier that can answer wins:

1. **Flux index via the helper** — helper connected, verified, `Ready`.
2. **Windows Search** (`ISearchQueryHelper` + OLE DB over the `SystemIndex`
   catalog) — no privilege required, present on every stock Windows 11, and the
   report names it as both the fallback and the first content-search path.
3. **Bounded live walk** of `%UserProfile%` (Desktop, Documents, Downloads,
   Pictures, Videos, Music, and OneDrive roots), depth-limited to 6, hard-stopped
   at 400 ms or 20,000 entries, whichever comes first.
4. **Recent files only** — what `src-tauri/src/recent.rs` already provides.

Tier 4 always answers. Apps, tools, settings, windows, clipboard and commands are
never affected by any of this; they are indexed in the UI process and have no
helper dependency at all.

**PA-10.** The active tier is visible, named, and never inferred by the user from
result quality.
*Acceptance:* Settings → Diagnostics shows one line naming the tier and the
reason for anything below tier 1 (`not installed`, `not running`, `disabled by
policy`, `version mismatch`, `verification failed`, `still building — 62%`). The
string is asserted for each of those six states in a test.

**PA-11.** Everything's IPC may be used opportunistically and must never be
required, per the report's warning about Flow Launcher's four-plus open bugs from
exactly that dependency.
*Acceptance:* uninstalling Everything changes no Flux behaviour; a test with the
Everything IPC window absent asserts the tier ladder is unchanged. The Everything
path is an accelerator inside tier 1 only.

---

## 2. Distribution & trust

### 2.1 Installer

**Decision: MSI only.** The WiX-based `msi` bundle target that Tauri already
produces (`src-tauri/target/release/bundle/msi/Flux_<version>_x64_en-US.msi`,
per `README.md`) becomes the single supported artifact. The NSIS target is
removed from `tauri.conf.json`'s `bundle.targets`, which is currently `"all"`.

Reasons, in order of weight:

- The report names Tauri's NSIS installer as a known antivirus false-positive
  magnet and notes the MSI triggers fewer. For an app that reads the MFT, watches
  the clipboard and captures the screen, that margin is not optional.
- `uiAccess` requires installation to a *secure location*. MSI installs
  per-machine to `%ProgramFiles%` naturally; Tauri's NSIS installer defaults to a
  per-user `%LocalAppData%` install, which would silently break `uiAccess` for
  most users.
- Only the MSI can register the `FluxIndexer` service, set its failure actions,
  and remove it cleanly on uninstall as part of a transacted install.
- MSIs are deployable by group policy and Intune without repackaging, which is
  free reach into managed machines.

Rejected alternatives:

- *MSIX / Microsoft Store.* Ruled out by the report: container isolation breaks
  apps that hook Windows APIs; `inputObservation` is restricted to "select
  Microsoft partners"; Tauri has no native MSIX bundler. The knock-on cost —
  no package identity, therefore no `graphicsCaptureWithoutBorder`, therefore
  the yellow border in §3 — is accepted deliberately.
- *NSIS.* Above.
- *Portable ZIP.* No service, no Program Files, no `uiAccess`, no clean uninstall
  of a global hotkey and a clipboard store. It would ship a permanently degraded
  product wearing the same name. If a portable build is ever wanted it is a
  separate SKU with the helper and `uiAccess` compiled out and the limitations
  stated on the download page.
- *winget.* Not an installer; a manifest pointing at the MSI. Ship it, after the
  MSI has SmartScreen reputation, as a distribution channel — not as a substitute.

**PA-12.** The release build produces exactly one installer artifact and it
installs per-machine to `%ProgramFiles%\Flux\`.
*Acceptance:* `npm run tauri build` emits an `msi` and no `nsis` directory; a
scripted install on a clean VM places `flux.exe` and `flux-indexer.exe` in
`C:\Program Files\Flux\`, registers the `FluxIndexer` service, and creates no
files under `%LocalAppData%\Programs` or `%LocalAppData%\Flux\`.

*Implementation note (2026-09-05): the acceptance was observed, from the
package rather than from an install.* The first MSI this project has ever built
(see PA-30's note of the same date) carries `ALLUSERS = 1` and an `INSTALLDIR`
of `ProgramFiles64Folder\Flux`, and its `Directory` table mentions no
`LocalAppDataFolder` at all, so nothing it writes can land under
`%LocalAppData%\Programs` or `%LocalAppData%\Flux\`. Exactly one artifact is
emitted and there is no `nsis` directory. `scripts/msi-layout.ps1` reads this
out of the package; a per-machine install itself needs an elevation prompt that
an unattended session cannot answer — `msiexec /quiet` still raises one for a
package no policy deploys — so the install half of the acceptance is still owed
and is row 15 of `docs/release/manual-matrix.md` (05's own matrix numbers the
same case M-12★).

The MSI also installs `flux-testwin.exe`, which is a defect against 03 §9.2 and
is recorded there and in `docs/KNOWN-ISSUES.md`.

*Implementation note (2026-09-04, closed) — PA-12 landed in 0.2.0.*
`src-tauri/tauri.conf.json` carried `bundle.targets: "all"`, so the NSIS
installer this decision removes was still produced. Its per-user default
installs into `%LocalAppData%\<product>` — which is **the same folder §6.2
defines as the local data root**, so an NSIS-installed machine has `flux.exe`
and `uninstall.exe` sitting beside `logs\`, `crashes\` and `store\`. That was
found by 05's PR-2 walk, which had to skip top-level `*.exe` at the local root
to avoid reporting the application as an unclaimed data store.

The ruling was that **neither location moves**: the install target stays
`%ProgramFiles%\Flux\` per this requirement, and the local data root stays
`%LocalAppData%\Flux\` per §6.2. `bundle.targets` is now `["msi"]`, so the two
never share a folder for any install this build produces. PR-2's blanket
`*.exe` skip went with the condition that created it, replaced by a tolerance
for exactly `flux.exe` and `uninstall.exe` at the local root, named in code with
the reason: a machine that had 0.1 still carries those two. The acceptance above
now names `%LocalAppData%\Flux\` as well, so a build that regresses to a
per-user install fails it. A developer machine still carrying those binaries
from an earlier NSIS install therefore passes the walk, because both are named
in `not_a_store` as pre-0.2 leftovers; any other unclaimed file at the local
root still fails it.

### 2.2 Code signing

**PA-13.** Authenticode signing is a **build** requirement, not a release
nicety. An unsigned `flux.exe` with `uiAccess="true"` in its manifest will not
start at all — Windows refuses to create the process — so an unsigned release
build is not a degraded product, it is a broken one.
Signed artifacts: `flux.exe`, `flux-indexer.exe`, every bundled DLL Flux itself
produces, the MSI, and the updater payload.
Signature parameters: SHA-256 digest, RFC 3161 timestamp from at least two
configured timestamp authorities with automatic failover (an untimestamped
signature dies with the certificate).

*Acceptance:* a CI step runs `signtool verify /pa /all` on every artifact and
fails the build on any unsigned or untimestamped file. A separate step asserts
`flux.exe`'s manifest contains `uiAccess="true"` and that
`flux-indexer.exe`'s does not.

**PA-14.** Development and CI-test builds must carry a manifest **without**
`uiAccess`, because such a build runs from `target\release` and would refuse to
start. This is a build-profile switch, not a manual edit.
*Acceptance:* `cargo build` from the repo produces a runnable `flux.exe`;
`cargo build --features uiaccess` (set by the release pipeline) produces one with
the flag, and running that copy from outside `%ProgramFiles%` fails with
`ERROR_ELEVATION_REQUIRED` — which the test asserts, so the mechanism is proven
rather than assumed.

### 2.3 What `uiAccess` buys, and what it costs

`uiAccess="true"` on a signed binary in a secure location exempts the process
from User Interface Privilege Isolation. It is **not** elevation: the process
still runs at Medium integrity with the user's own token, so drag-and-drop from
Explorer keeps working — which is precisely why it is the right tool and
elevation is not.

What it buys, all of it named in the report's "hotkeys over elevated windows"
trap row:

- `SetForegroundWindow` succeeds while an elevated window (Task Manager, an
  elevated terminal, regedit) holds the foreground. Without it, the overlay shows
  but cannot take focus, and the user's typing goes into the elevated app — which
  is the "it randomly stops working" that users report.
- The overlay draws above elevated windows rather than behind them.
- `SetWindowPos` against elevated windows still fails; `uiAccess` does not grant
  window-manipulation rights over higher-integrity processes. Section 03 must
  handle that separately and say so in the UI.

**PA-15.** With an elevated window focused, the hotkey shows the overlay, the
overlay takes keyboard focus, and typed characters land in the search field.
*Acceptance:* a manual and scripted test with Task Manager (elevated) focused:
press the hotkey, type `notep`, assert the search field contains `notep` and
Task Manager did not receive the keystrokes. This test runs against an installed,
signed build only, and is part of the release checklist rather than CI.

### 2.4 SmartScreen reputation

EV certificates no longer grant instant SmartScreen reputation; it accrues per
publisher identity and per file over downloads. The strategy is therefore about
*stability of identity*:

**PA-16.** One publisher identity, never rotated casually.
- One code-signing certificate subject for the life of the product; renew with
  the same subject and the same CA. A changed subject resets reputation to zero.
- One canonical download origin and one canonical filename pattern
  (`Flux_<version>_x64_en-US.msi`). Mirrors and rehosts do not accumulate
  reputation and dilute it.
- Every release is submitted to Microsoft's file-analysis intake before
  publication, not after complaints (§2.5).
- The download page publishes the SHA-256 of the MSI and the certificate
  thumbprint, so a user who does hit a SmartScreen warning has a way to check
  rather than a reason to leave.

*Acceptance:* a release checklist item, recorded in the release notes issue,
naming the submission timestamp and the subject/thumbprint used. A CI step
asserts the signing certificate thumbprint matches the one pinned in
`release/pinned-cert.txt`, so an accidental cert change fails the build.

### 2.5 Antivirus false positives

The report is blunt: an app that reads the MFT, registers global hotkeys, watches
the clipboard and captures the screen is behaviourally indistinguishable from
spyware to a heuristic engine. This is planned for, not reacted to.

**PA-17.** No release ships until it has been scanned and cleared.
*Acceptance:* a release gate uploads the MSI and both EXEs to VirusTotal via API
and fails the release if more than **two** engines flag it, or if **any** of
Microsoft Defender, Kaspersky, ESET, Bitdefender or Norton flags it. The gate
prints the report URL into the build log.

**PA-18.** A documented, repeatable submission process exists at
`docs/release/av-false-positives.md`, listing per-vendor submission URLs, the
exact wording used, the behavioural justification document to attach (which
enumerates why Flux reads the MFT, hooks hotkeys and reads the clipboard, and
what it does not do), and the expected turnaround. Submissions are filed for
every flagged engine in the same release cycle, before publication.
*Acceptance:* the file exists, names at least the five engines above plus a
Windows Defender submission link, and the release checklist references it.

**PA-19.** Behaviours that are indistinguishable from malware to a heuristic and
that Flux does not need are not implemented. Specifically: no low-level keyboard
hook (`WH_KEYBOARD_LL`) for the global hotkey — `RegisterHotKey` only; no code
injection into other processes; no driver or kernel component; no self-modifying
or packed executable; no downloading and executing code outside the signed
updater path.

**The one sanctioned `WH_KEYBOARD_LL` in the product is section 04's snippet
expansion hook (SN-5).** It is not an exception to the reasoning above but a
bounded application of it: expansion cannot be built without it, it is
**off until the user enables it** (SN-8), the hook procedure buffers and returns
and does nothing else, and the buffer is never persisted, logged or transmitted
(SN-6). It carries an approved `// av-exempt:` justification, it is named in the
behavioural justification document of PA-18, and the global hotkey still does
not use it. No second low-level hook is admitted without amending this
requirement.
*Acceptance:* a source-level check greps for `SetWindowsHookEx`,
`CreateRemoteThread`, `WriteProcessMemory` and `VirtualAllocEx` in
`src-tauri/` and fails the build on a hit that is not accompanied by an approved
`// av-exempt:` justification comment.

*Implementation note (2026-09-04, accepted deviation):* Flux installs **two** low-level
hooks under this requirement, not one. The keyboard hook (`WH_KEYBOARD_LL`) is
section 04's SN-5; the second is a click-only `WH_MOUSE_LL` whose procedure sets
a single atomic and calls `CallNextHookEx`, which is SN-6's mouse reset. It
reads no coordinates, no window, and no button beyond "a button went down", and
it is installed and removed with the keyboard hook by the same SN-8 gate. Both
carry the `av-exempt:` marker the CI step greps for.

### 2.6 Auto-update

**Decision: the Tauri updater plugin** (`tauri-plugin-updater`), with the
elevated helper performing the install.

- **Manifest.** A static `latest.json` per channel at the pinned update origin,
  fetched over HTTPS with certificate validation, no redirects followed to
  another origin.
- **Signing.** Tauri's updater uses a minisign keypair separate from the
  Authenticode certificate. The private key lives only in the CI secret store;
  the public key is compiled into `tauri.conf.json`. An update whose signature
  does not verify is discarded and logged; there is no override.
- **Channels.** `stable` (default) and `beta` (opt-in in Settings). The channel is
  part of the manifest URL; there is no way for a manifest to move a client
  between channels.
- **Elevation.** The payload is the new MSI. Because Flux is installed
  per-machine, applying it needs elevation — and the `FluxIndexer` service
  already has it. The UI downloads and verifies the MSI, then asks the helper
  (over the same authenticated pipe, via an `ApplyUpdate` verb that is the single
  exception to PA-2 and is specified with its own constraints) to run
  `msiexec /i <path> /qn`. The helper re-verifies the Authenticode signature and
  publisher thumbprint of the MSI itself before executing it, and will only
  execute a file inside `%ProgramData%\Flux\updates\`, a directory whose ACL
  denies write to non-administrators. No UAC prompt is shown.
- **When.** Checked at most once every 24 hours, never during the first 60
  seconds after launch, never while the overlay is visible. Installed only when
  the overlay has been hidden for 5 minutes, or at next launch. The check can be
  turned off entirely in Settings, and when it is off no network call is made at
  all (§7).
- **Rollback.** The installer keeps the previous MSI at
  `%ProgramData%\Flux\updates\previous.msi`. If the newly installed `flux.exe`
  exits non-zero or fails to register its tray icon within 20 seconds on three
  consecutive launches, the helper reinstalls `previous.msi` and writes a
  `rollback` record to its log. A rolled-back version is recorded in
  `%ProgramData%\Flux\updates\blocked.json` and will not be offered again.

**PA-20.** An update with an invalid minisign signature, an invalid Authenticode
signature, or a publisher thumbprint mismatch is never executed.
*Acceptance:* three tests, one per failure mode, assert the helper answers
`Error { NotAuthorized }`, leaves the installed version untouched, and logs.

**PA-21.** Turning off automatic updates results in zero outbound network
traffic from Flux.
*Acceptance:* the idle-capture test in PA-52 is run with updates disabled and
must show no packets.

### 2.7 Versioning

**PA-22.** Semantic versioning, `MAJOR.MINOR.PATCH`, single-sourced.
- `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json` must
  agree; today all three say `0.1.0` and nothing enforces it.
- The git commit SHA is embedded as build metadata and shown in Diagnostics, not
  in the version string the installer uses (MSI `ProductVersion` accepts only
  three numeric fields).
- `PROTOCOL_VERSION` (§1.4) and the config `schema` number (§6.1) version
  independently and are documented in `CHANGELOG.md` whenever they move.
- MAJOR is reserved for a change that invalidates a user's config or data store
  in a way migration cannot fix. `1.0.0` is the first release with the signed
  MSI, the helper and `uiAccess` — that is what "production" means here.

*Acceptance:* a CI step parses all three files and fails on disagreement.

---

## 3. Capture subsystem migration

### 3.1 The defect

`src-tauri/src/thumbs.rs` captures with `PrintWindow` and
`PW_RENDERFULLCONTENT`. Its own doc comment claims that flag "makes `PrintWindow`
work on the modern desktop", and the research stream found otherwise: on
GPU-composited, hardware-accelerated windows the call returns black or fails —
a category that in 2026 is every Chromium browser and every Electron app. The
existing `is_blank` guard turns that into an icon card rather than a black
rectangle, which is why the bug reads as "some windows just show icons" instead
of as a bug.

### 3.2 The replacement

**PA-23.** Window capture is Windows.Graphics.Capture, obtained for a specific
`HWND` via `IGraphicsCaptureItemInterop::CreateForWindow` — no picker UI, no user
prompt.

Shape of the implementation (crate surface only; `thumbs.rs` is rewritten):

- `windows` crate features added: `Graphics_Capture`,
  `Graphics_DirectX_Direct3D11`, `Win32_Graphics_Direct3D11`,
  `Win32_Graphics_Dxgi`, `Win32_System_WinRT_Graphics_Capture`.
- **One `ID3D11Device` per capture thread**, created lazily with
  `D3D_DRIVER_TYPE_HARDWARE`, falling back to `D3D_DRIVER_TYPE_WARP`, wrapped in
  an `IDirect3DDevice` via `CreateDirect3D11DeviceFromDXGIDevice`. Device loss —
  and *only* device loss, `DXGI_ERROR_DEVICE_REMOVED` or
  `DXGI_ERROR_DEVICE_RESET` — drops that thread's device and recreates it once
  per capture attempt. Every other failure is about the capture rather than the
  device, and rebuilding a working device for one of those throws away the thing
  the device exists to amortise and then fails the same way.

  > **Amended from "one process-wide device".** A device is cheap to share but
  > its *immediate context* is not: `ID3D11DeviceContext` must be externally
  > synchronised, and it is what a capture reads its staging texture through. A
  > single process-wide device therefore puts one mutex across every capture,
  > serialising exactly the three concurrent captures WS-27 asks the strip to
  > issue. Captures run on Tauri's blocking pool, whose threads are reused, so a
  > thread-local device is created about as rarely as a process-wide one and
  > needs no lock at all. This is what `thumbs.rs` implements.
- Per capture: `CreateForWindow` → `Direct3D11CaptureFramePool::CreateFreeThreaded`
  (free-threaded, because captures run on the blocking pool exactly as the current
  code does and must not need the caller's apartment to pump) → `CreateCaptureSession`
  → `IsCursorCaptureEnabled = false` → `StartCapture` → take the first frame that
  arrives → copy to a staging texture → map → downscale → close the session and
  pool.
- `GraphicsCaptureSession::IsSupported` is checked once at startup; on a machine
  where it is false the ladder starts at tier 2.
- Timeout: 250 ms per window for the first frame. A window that does not produce
  one in that time is a miss, not a hang. This replaces the `IsHungAppWindow`
  guard's purpose — WGC does not send `WM_PRINT` and does not block on a
  non-pumping window, which is a second reason to move.

### 3.3 The yellow border, and the product decision it forces

WGC draws a yellow border around anything being captured.
`GraphicsCaptureSession.IsBorderRequired = false` requires the
`graphicsCaptureWithoutBorder` restricted capability, which requires package
identity, which requires MSIX, which §2.1 rules out. There is no way around this
and the spec does not pretend otherwise.

**PA-24. Product decision: on-demand stills, not live tiles.**

- Window thumbnails are captured **on demand**: once when the overlay is shown,
  and again when a window's foreground state changes while the overlay is up.
  The current 1 Hz live-preview polling is removed as the default behaviour. In
  the active-apps strip a refresh pass captures only tiles scrolled into view
  (Section 03, WS-27), and in the result list only the selected row (WS-26).
- Each capture opens a session, takes one frame, and closes it. The border is
  therefore a brief flash on the captured window rather than a permanent yellow
  frame around every window on the desktop.
- Captures for a showing are issued at most 4 concurrently (the existing grid
  behaviour) and no window is re-captured more than once per 2 seconds.
- **Each live tier carries a 750 ms ceiling** (`thumbs::TIER_BUDGET`, added
  2026-09-05). It is derived from the 2-second re-capture floor above — both
  live tiers together must fit well inside it — and it is three times WGC's own
  250 ms first-frame budget in §3.4, so a merely slow tier is not cut off. The
  hazard it exists for is `PrintWindow`: a synchronous `WM_PRINT` into a window
  that is not pumping messages never returns, and Win32 offers no way to
  interrupt it, so the wedged call is left to finish on its own thread while the
  ladder moves on — its session guard still closes the session, just later. A
  timeout records the hwnd in the capture-failure set and is counted in ST-17's
  Capture row, which is why this requirement names "timed out" beside minimized
  and protected.
- A **"Live window previews"** setting exists, defaults to **off**, and its
  description says plainly that Windows will draw a yellow border around every
  previewed window while it is on. Turning it on restores continuous capture at
  1 Hz. Section 05 owns where that switch lives in Settings (§4.3, the Windows
  page) and section 03 owns what the two states mean in each surface (WS-26,
  WS-27); the default is this requirement's.
- The last good capture is persisted, so a window that cannot be captured this
  time — minimized, protected, timed out — shows its last picture rather than a
  bare icon. This behaviour already exists (commit `27656a4`, "a minimized window
  shows its last picture, not a bare icon") and is retained as tier 4 below.

*Acceptance:* with default settings, opening the overlay over a Chromium window
produces a real thumbnail (not the icon card); the yellow border is visible for
less than 500 ms and is gone once the overlay is painted.

"No capture session outlives its `capture()` call" is asserted in **two halves**,
because the interesting failures are the ones a desktop run does not reach.
A session is held by a `Drop` guard that maintains a process-wide open-session
count, and:

- an **ordinary test**, running on any machine, asserts that count returns to
  zero on every way out of a capture's scope — a normal return, an early return
  from a window that produced no frame inside the timeout, a `?` propagating a
  failed driver call, and a panic unwinding through the guard — and that it is
  zero after every walk of the ladder, over every outcome the ladder has
  (a tier that wins, a tier that comes back flat, a tier that misses, a
  minimized window, and a walk that reaches the icon card);
- an **`#[ignore]`d desktop test** enumerates the visible top-level windows and
  asserts the same count is zero after capturing each of up to twenty of them.

The count stands in for the refcount: a `GraphicsCaptureSession` is a COM object
with no lifetime observable from outside, and what the requirement is actually
about is whether a session is still open, which is what the count says.

### 3.4 Fallback ordering

For one window, in order; the first tier that yields a frame that passes the
flat-colour rule wins:

1. **WGC** — `CreateForWindow`, one frame, 250 ms timeout.
2. **`PrintWindow(PW_RENDERFULLCONTENT)`** — the existing path in `thumbs.rs`,
   retained verbatim including its `IsIconic` and `IsHungAppWindow` guards. It
   still works for plain GDI and WPF windows and costs nothing to keep.
3. **DWM thumbnail** (`DwmRegisterThumbnail` / `DwmUpdateThumbnailProperties`) —
   **specified in prose, deliberately not implemented.** The report's trap table
   is the reason: a DWM thumbnail renders *above* the destination window's
   content, so no selection border, label or hover chrome can be drawn over it,
   and inside a webview it is worse. It is also not a readback — it yields no
   pixels to inspect against the flat-colour rule or to encode — so it could
   never be a rung of this ladder in the first place; it could only ever be a
   different way of drawing a preview, on a surface that draws no chrome over
   the image at all. No such surface exists in Flux, so `thumbs.rs` carries this
   reasoning as a comment and no code: a disabled stub would be a rung nothing
   ever stands on, and a flag that no build has ever set is a claim the tests
   cannot check. The ladder in code is therefore WGC, then `PrintWindow`, then
   tier 4 below.
4. **Cached last-good shot** from `%LocalAppData%\Flux\cache\thumbs\<hwnd-key>.jpg`,
   keyed by window class + executable path + title hash so it survives an HWND
   change across a restart of the target app.
5. **Icon and title card** — the existing final state.

**PA-25. The flat-colour rejection rule is retained and applies to every live
capture tier.** A frame whose every *pixel* is the same colour is discarded and
the ladder continues. This is `is_blank` in `thumbs.rs`, already correct in
comparing per pixel rather than per byte (a solid navy window repeats
`0, 0, 128`, whose bytes are plainly not all equal), and it is already covered by
`is_blank_compares_pixels_not_bytes`.
The rule does **not** apply to tier 4: a cached shot was validated when it was
written, and re-validating it would only cost CPU.
*Acceptance:* the existing tests stay green; a new test asserts that a WGC frame
that comes back uniformly black falls through to `PrintWindow` and, if that is
also blank, to the cache and then the icon — a four-step ladder exercised with a
mock capture backend.

**PA-26.** A capture that fails at every tier is not an error the frontend must
handle. `capture_window` keeps its current contract: `Ok(None)` means "draw the
icon card", `Err` is reserved for a handle that is not a window at all, which
tells the frontend its list is stale.
*Acceptance:* unchanged from today; the existing `capture_window` doc contract is
asserted by a test that passes a bogus HWND and expects `Err`.

---

## 4. Performance budgets as contractual requirements

These are not aspirations. They are the product's positioning (report
recommendation 05), they are shown in Settings, and they fail builds.

### 4.1 The numbers

| Budget | p50 | p99 | Hard fail |
| --- | --- | --- | --- |
| Keystroke to paint | ≤ 8 ms | ≤ 32 ms | > 50 ms |
| Cold invoke (hotkey → overlay painted) | ≤ 60 ms | ≤ 120 ms | > 200 ms |
| Process start (launch → tray icon + hotkey registered) | ≤ 900 ms | ≤ 2000 ms | > 3000 ms |
| Idle resident memory, UI process tree | ≤ 120 MB | ≤ 150 MB | > 200 MB |
| Idle resident memory, per enabled widget card | — | ≤ 12 MB | > 15 MB |
| Idle resident memory, helper at 1M files | ≤ 100 MB | ≤ 120 MB | > 400 MB |
| Installer size | — | — | > 12 MB |
| Installed footprint, excluding indexes and caches | — | — | > 40 MB |

### 4.2 How each is measured

**PA-27. Keystroke to paint.** The timer starts in the search input's `keydown`
handler, at the first statement, with `performance.now()`. It stops in the
`requestAnimationFrame` callback that runs immediately after the React commit
that rendered the result list for that keystroke — implemented as a
`useLayoutEffect` on the results array that schedules one rAF and records the
delta. Both timestamps are on the same clock in the same process, so there is no
clock-skew term.
Samples are held in a fixed 500-entry ring buffer in the UI process; percentiles
are computed over the buffer. The buffer is not persisted.
*Acceptance:* a scripted run types a 12-character query at 40 ms intervals
against an index of 250,000 files and asserts p99 ≤ 32 ms.

**PA-28. Cold invoke.** The timer starts inside the global-shortcut plugin
handler in `src-tauri/src/lib.rs`, at the first statement of the closure, with
`Instant::now()`. Rust emits the start instant as microseconds-since-process-start
on the existing `flux:visibility` event payload — which today carries a bare
`true` and gains a struct. The frontend stops the timer in the first rAF after
the overlay's entrance-eligible first paint, converting to the same base via a
process-start epoch handshake performed once at startup. The measured value is
the delta.
The overlay's entrance animation is deliberately outside the budget: the budget
is "the sheet is on screen with a focused, typeable search field", not "the
animation finished". The 500 ms end-to-end entrance budget documented in
`README.md` remains separate and unchanged.
*Acceptance:* 50 hotkey invocations, scripted, asserting p99 ≤ 120 ms. The
existing `scripts/verify-release.ps1` grows this as a measured step.

**PA-29. Idle resident memory.** The number is **private working set**: the
resident private bytes Task Manager shows as "Memory (private working set)",
read from the `WorkingSetPrivate` performance counter and summed over the
process tree rooted at `flux.exe` — which must include the `msedgewebview2.exe` children WebView2
spawns (browser, GPU and renderer processes), because attributing only
`flux.exe` would report a number that is roughly a third of the truth and the
report's whole point is that the memory number has to survive an argument.
Widget windows count. The helper is measured separately as a single process.
Measured after 10 minutes idle with the overlay hidden, following one
show/hide cycle and one search.

Earlier revisions of this paragraph cited `GetProcessMemoryInfo`'s
`PrivateUsage`. That field is private **commit**, not resident bytes, and on a
WebView2 tree it reads roughly twice this number; it is reported beside the
budget so a Diagnostics reading is legible as an upper bound, and it is never
gated on.
*Acceptance:* a CI job on a fixed runner spec runs the sequence three times and
asserts the median of each tree total against the table.

*Implementation note, 2026-09-04 — the unit, the configuration, and the
residual.* This requirement had been measured once, at 799.6 MB, and recorded as
a fourfold breach of its hard fail. Both halves of that reading were wrong, in
ways this note fixes and in ways it does not.

**The unit.** The acceptance names no field at all; it asks for a median of
three tree totals against the table. What named a field was the rule paragraph
itself, which said "private working set" and then cited
`GetProcessMemoryInfo`'s `PrivateUsage` in the same sentence, and those are two
different quantities. `PrivateUsage` is private **commit** — address
space the tree has reserved whether or not any of it is in RAM. On a WebView2
tree the two differ by about two to one, and nearly all of the gap is the GPU
process, which commits around 100 MB and keeps under 20 MB resident. Where the
words and the field disagree the words win, because the ceilings were written
for them, and the rule paragraph above no longer contradicts itself:
`scripts/verify-release.ps1` takes both figures, reports both, and **gates on
the resident one** (`WorkingSetPrivate`, what Task Manager calls "Memory
(private working set)"). Settings → Diagnostics keeps showing the
commit figure, which is what the named API returns, and `perf.rs` says so beside
it — a reading there is an upper bound on this budget rather than the budget's
own number.

**The configuration.** "Widget windows count" is true and was left to chance:
every widget card is its own window and its own WebView2 renderer, so the total
moves by roughly 11 MB resident per card and the first reading was taken against
whatever layout that desk had persisted. A budget measured against an unknown
configuration is not a measurement. The idle case is therefore pinned: the
release script seeds the shipped default — the widget layer **on**, with the two
cards `widget_cards` defaults to, `clock` and `system` — before it launches the
build, and restores the machine's own profile afterwards. That configuration is
what this requirement's ceiling is asserted against, and the script exits
non-zero above 150 MB.

**What it reads, and the residual.** Measured on a desk, so by RL-1 not
publishable as the project's number: 106.5 MB with the layer off, **137.4 MB in
the pinned idle case**, 240.1 MB with all nine cards switched on. The idle case
is inside the ceiling. All nine cards is over the hard fail by 40.1 MB, and this
task does not fix it.

**Why it does not.** Two of the three available remedies were measured and
rejected. Browser arguments do nothing: seven switch sets, including
`--renderer-process-limit=1`, `--process-per-site` and three GPU variants, were
verified to reach the browser process and not one changed the process count or
the total — WebView2 gives every `ICoreWebView2Controller` its own renderer and
will not merge them. Lazy creation has nothing to skip: a card that is switched
on is on a screen, and a saved position that has gone off-screen is already
re-stacked rather than left hidden. That leaves one host window per monitor
drawing every card, which would collapse nine renderers into one and land
scenario (c) at roughly 150 MB — on the line, not under it. It is not done here,
and the trade-off is recorded rather than taken: independent placement is what
`widgets.rs` chose one window per card for, and a single monitor-sized
always-on-bottom window has to earn its clicks back with a Win32 hit-test region
maintained as cards move, or it swallows every click on the desktop behind it.
Trading a widget layer that works for a number that would still sit on its
ceiling is the wrong way round. The residual is named in `docs/KNOWN-ISSUES.md`
under RL-1 with the per-process breakdown behind it.

*Owner ruling, 2026-09-05 — the configuration the ceilings are asserted
against, and the cap that keeps the hard fail reachable.* PA-29's ceilings are
asserted against the **shipped default configuration**: the widget layer on,
with the two cards `widget_cards` defaults to, `clock` and `system`. That reads
**137.4 MB of 150 MB** and is met. The widget layer's marginal cost is about
**11.4 MB resident per card**, and it is linear, so it is budgeted by its own
row in §4.1 rather than left to whatever a desk has persisted. The Settings
picker therefore **allows at most six cards enabled at once**, which keeps the
reachable maximum at about **183 MB**, under §8.2's 200 MB hard fail; the
seventh and later cards draw greyed with the reason beside them, because a
control that silently does nothing is worse than one that says why.

*Implementation note, 2026-09-05, the two memory fields.* PA-29's memory is two report fields. `idle_memory_ui_tree_bytes` is resident private bytes over the UI process tree after the idle wait, budgeted at 150 MB and written only by `scripts/verify-release.ps1`, whose PA-29 step now fails rather than gating on a tree in which any process had no resident sample. `live_memory_ui_tree_commit_bytes` is private commit over the same tree, read live by Settings → Diagnostics; it carries no ceiling, because commit is about twice resident on a WebView2 tree and PA-29's budget is written for the resident number. PA-29's acceptance names no API field.

The ceiling, as opposed to the hard fail, is still exceeded from the fourth card
on. That is **an open deviation against §8.2 for opt-in configurations**,
recorded here and in `docs/KNOWN-ISSUES.md` rather than closed by moving the
number: a user who turns on four cards is asking for four renderers, and the
honest answer is to say what they cost. The Horizon-2 path that closes it is one
host window per monitor drawing every card, which collapses the renderers into
one; it is not taken here because it has to earn its clicks back with a Win32
hit-test region maintained as cards move, or it swallows every click on the
desktop behind it.

*Implementation note, 2026-09-04, T15 — where each budget is measured, and
which are not (RL-1).* The harness landed with this task; the ruling it forces
is that a budget with no measurement is recorded as unmeasured, never as a pass
and never as a published number.

- **PA-27** is measured in CI on every pull request, by a scripted vitest run
  that types twelve characters at 40 ms against the 250,000-file corpus and
  reads `perf.ts`'s own keystroke ring. The corpus is a committed 5,000-record
  seed repeated fifty times under distinct shard directories, because a quarter
  of a million committed records is a 35 MB blob no reviewer can read; the
  multiplier is `FILE_SCALE` and is stated wherever the number is.
- **PA-28** is **not** measured in CI and cannot be: the timer starts inside the
  global-shortcut closure of a running, installed app, and a GitHub runner has
  no desktop session to press a hotkey in. It is measured by
  `scripts/verify-release.ps1`, which drives 50 scripted invocations on a desk
  and writes `cold_invoke_p50` and `cold_invoke_p99` into `perf-report.json`.
  What that script times is the outside view — hotkey sent to overlay visible
  and in the foreground — which bounds the in-app number from above, and the
  report says so beside the field. The `perf` job leaves both fields absent
  rather than writing a zero.
- **PA-29's memory figure** is likewise the release script's, for the same
  reason plus one more: the number is a sum over a live WebView2 process tree
  after ten minutes idle, and neither the tree nor the idle exists in CI. What
  CI does measure is the *cost of taking the reading*, because a Diagnostics
  panel whose Refresh stalls is a defect this harness can catch. The acceptance
  clause "a CI job on a fixed runner spec" is honoured for everything the
  runner can produce: the `perf` job pins `windows-latest` and records the
  runner in the report, so two pull requests' numbers are comparable.
- **Process start to tray icon**, the 24-hour soak and idle CPU with hooks
  installed have no harness yet. They are listed as unmeasured in
  `docs/KNOWN-ISSUES.md` and no claim may be made from them.

*Owner ruling, 2026-09-04, T15 review — the scaled corpus, and what the
keystroke sample contains.*

**The 250,000 files may be built, not committed.** `FILE_SCALE = 50` over a
committed 5,000-record seed is accepted as this acceptance's corpus. The
benchmark searches a quarter of a million distinct records in memory, which is
what the clause asks for; committing them would be a 35 MB blob and would buy
nothing the multiplier does not. The residual is named rather than waved past:
the variety of *names* is the seed's five thousand, so a query that matches one
name matches fifty rows, and the corpus therefore exercises the scan honestly
and the ranking tail optimistically. Any future claim about ranking quality at
scale needs a wider seed; a claim about scan cost does not.

**The file corpus is deliberately outside PA-27's sample, and that is correct.**
The harness stops the keystroke timer at the first partial the pool paints — the
synchronous sources' list — and records the file source's cost in SI-84's `file`
ring instead. This reads like a dodge and is not: SI-84 puts the index behind
helper IPC at 25 ms with a 120 ms deadline and SI-73–75 append its rows to a
list already on screen, so a harness that scored 250,000 rows inside the
keystroke sample would be measuring an architecture Flux does not have. The
clause's "against an index of 250,000 files" is honoured as *with an index of
that size present and being searched*, which is the user-visible claim. Recorded
here so the next reader does not re-litigate it.

*Owner ruling, 2026-09-04, T15 review — the Rust benchmark's shape, and the
hole the gate still has.* `src-tauri/src/perf/bench.rs` as a `#[cfg(test)]`
benchmark gated on `FLUX_BENCH=1`, rather than a `[[bench]]` or a `src/bin/`
target, is accepted: `lib.rs` declares its modules privately, so a separate
crate cannot reach `keep_window` or `switch` without widening the crate's public
surface for the harness's convenience, which is the wrong way round.
But the gating has a failure mode the harness does not yet close. `flux_bench`
*passes* when `FLUX_BENCH` is unset, and `scripts/perf-gate.mjs` only prints an
absent field before exiting zero. So a `perf` job that lost the environment
variable, or a renamed benchmark file, is green having measured nothing — which
is exactly the "a budget with no measurement is recorded as unmeasured, never as
a pass" rule failing open. RL-1's rule is hereby made mechanical: the gate takes
the set of fields the running job claims to produce and **fails on an absent
one**, and only the fields no CI job can produce (PA-28's two and PA-29's memory
figure) are permitted to be missing.

**PA-30. Bundle size.** The MSI's byte size, asserted exactly in CI. Installed
footprint is the sum of file sizes under `%ProgramFiles%\Flux\` after install.
*Acceptance:* CI fails on either ceiling. The frontend bundle is additionally
tracked (`dist/` total, gzip and raw) and reported per-PR as a delta, without a
hard gate, so growth is visible before it is a problem.

*Implementation note (2026-09-05): both ceilings executed for the first time.*
Until this date no MSI had ever been produced, so both weigh-in steps had only
ever taken their inert branch and PA-30 was a gate that had never run. The cause
was one line: the crate has two `[[bin]]` targets and no `default-run`, so
`tauri build` failed at "failed to find main binary" before the bundler started,
while every CI job named `--bin flux` and never noticed. With `default-run =
"flux"` the build completes and emits exactly one artifact, which is also the
first observation of PA-12's acceptance.

*Corrected (T20): that execution was at a desk, and CI was still inert.* The
note above is true of the machine it was written on and was read as though it
were true of the workflow. It was not: the two weigh-in steps lived in the
`build` job, which compiles the debug profile and runs no bundler, so
`src-tauri/target/release/bundle/msi/*.msi` matched nothing on every hosted run
and both steps exited 0 having weighed nothing. Fixing `default-run` made a
desk build possible; it did not arm a gate, because no job in the workflow ran
`tauri build`. **The gate is armed from T20's commit on**, by a `bundle` job on
`windows-latest` that runs `npm run tauri build` and then both weigh-in steps
against the artefact it produced, with no "if there is one" branch left in
either: an absent MSI is now a failure. It writes `installer_bytes` and
`installed_footprint_bytes` through `scripts/perf-field.mjs` and uploads the
partial report, and the `perf` job depends on it, seeds its own report from that
artifact and names `ci-bundle` in `--measured-by`, so an absent size field fails
the run rather than being promoted as unmeasured.

**The two numbers below are therefore still a desk measurement.** 6,283,264 B
and 17,802,721 B were taken on `DESKTOP-FI74M0N`, not on a fixed runner, and by
RL-1 they are not the project's published numbers. The first hosted run of the
`bundle` job is what replaces them.

Measured on `DESKTOP-FI74M0N` at 139b6b3, 0.2.0: the MSI is **6,283,264 bytes**
against the 12 MB ceiling, and the installed footprint is **17,802,721 bytes**
against 40 MB. Both steps print those numbers rather than the "no bundle"
message, and both exit 1 when the ceiling is forced under the artefact, so
neither branch is inert any more.

The footprint step was measuring the wrong set of files, which only a real
bundle could reveal. It weighed `target/release` and named what it believed
shipped: it excluded `flux-testwin.exe`, which `tauri build` does bundle (see 03
§9.2's note of the same date), and counted `resources/icon.ico`, which is not
installed as a file. The two errors partly cancelled, at 17,532,267 against a
true 17,802,721. It now reads the MSI's own `File` table through
`scripts/msi-payload.ps1`, so the gate asks the bundle rather than keeping a
list of names beside a bundler that keeps its own.

**That sum is a proxy, and it is named as one.** This requirement's words are
"the sum of file sizes under `%ProgramFiles%\Flux\` **after install**", and
what the step measures is the MSI's own `File` table, which is what the package
declares it will write. The two agree unless the installer writes something the
table does not carry or the file system stores something differently, and
neither has been checked: no install of this package has been performed (see
PA-12's note and `docs/release/manual-matrix.md` row 15). The proxy is the right
thing to gate on either way, because it is what CI can weigh, but the number
above is not yet a measurement of a directory on a machine.

**PA-31. Reporting.** Settings → Diagnostics shows, live: keystroke-to-paint p50
and p99 over the current session, last cold-invoke time, process-start time, UI
tree private working set, helper working set and index size, and the app version
and build SHA. These are read from the same ring buffers CI asserts against —
one implementation, not two.
*Acceptance:* the panel renders all eight values with the overlay open, and a
test asserts the percentile function used by the panel is the same exported
function the CI harness calls.

### 4.3 The three correctness rules

**PA-32. The index is warm before the first hotkey; the first keystroke is never
dropped.**
- The app index (Start Menu `.lnk` scan and `shell:AppsFolder` enumeration, per
  `src-tauri/src/apps.rs` and `packaged.rs`) starts loading in `setup()` before
  the window is created, on a worker.
- The global shortcut is registered **after** that index is in memory, or after
  1.5 s, whichever comes first. Until then the tray tooltip reads
  `Flux — starting…`. Registering earlier is what produces the failure the report
  names: the hotkey fires, the overlay opens, and the first keystroke lands in a
  field that is not yet mounted.
- On every showing, the search input is mounted, focused and typeable **in the
  same frame the overlay first paints**, not in a subsequent effect.
- Any keystroke that arrives between the OS focusing the window and React
  hydrating is buffered by a native input element that is present from the first
  byte of HTML and replayed into the controlled component on hydration.

*Acceptance:* a script sends the hotkey and then `chr` at 10 ms, 20 ms and 30 ms
after it, from a cold process start, and asserts the search field contains
exactly `chr` in all three runs and that the first result is a Chrome-family
match. This test is run 20 times and must pass 20 times; a single drop is a
failure.

**PA-33. In-flight queries are hard-cancelled on every keystroke.**
- Every keystroke increments a `generation: u64` in the UI.
- The generation is passed into every Rust command and every IPC request.
- Rust checks the generation at every yield point — per directory batch, per 256
  scored candidates, per IPC batch received — and abandons stale work
  immediately rather than finishing it and discarding the result.
- The frontend discards any response whose generation is not the current one,
  before it touches state.
- The helper honours `Cancel { generation }` by aborting every in-flight request
  below that generation.

*Acceptance:* typing a 6-character query at 20 ms intervals leaves at most one
search task running at any instant (asserted by a counter exported in debug
builds), and CPU time attributable to search after the last keystroke is under
1.5× the cost of a single query. This is the exact defect filed as Priority-1
against Command Palette (`MainListPage doesn't cancel queries`) and it is tested,
not assumed.

**PA-34. Results never reorder under the cursor.**

The precise rule, because "don't reorder" is ambiguous and the ambiguity is where
the bug lives:

- The result list has a **committed prefix**, initially empty.
- While the committed prefix is empty, results may reorder freely: nothing has
  been committed to, and the selection is pinned at index 0.
- The list freezes at whichever of two events comes first. **Commitment:** the
  user moves the selection off index 0 — `ArrowDown`, `ArrowUp`, `Home`, `End`,
  `PageDown`, `PageUp`, `Tab`, `→`, or a mouse hover that sets the selection.
  **Settle:** 250 ms have elapsed since the last keystroke (Section 02, SI-74,
  which justifies the figure against the per-source latency budgets). On either
  event the **entire currently rendered list freezes** and becomes the committed
  prefix, in its current order. The settle trigger exists so that a user who
  pauses to read never sees a re-sort even without touching the keyboard.
- After the freeze, for the same query generation:
  - A late-arriving result **appends below the committed prefix**, in rank order
    among the other late arrivals of its own batch. It is appended even if it
    outranks a row inside the prefix. It is never promoted into the prefix.
  - **Rendering commits.** Once a batch of late arrivals has been painted, those
    rows join the committed prefix, so the batch after it appends below them.
    "Below the last rendered row" reads on every painted batch, not only on the
    first: a second slow source that slotted itself between two rows already on
    screen would be this same bug, one paint later.
  - A late-arriving result whose key (`app:<path>`, `file:<path>`, `tool:<id>`,
    `window:<hwnd>`, `cmd:<id>`) already appears in the prefix is **merged in
    place**: its metadata (icon, subtitle, thumbnail) may update, its position
    may not.
  - A result already in the prefix is never removed, even if a later pass decides
    it no longer matches. Removing a row under the cursor is the same bug wearing
    a different hat.
- The freeze is released, and the prefix cleared, only when: the query text
  changes (which starts a new generation), `Esc` is pressed, or the overlay
  hides.
- Selection is tracked **by key, not by index**, so an append can never shift
  what is selected, and so a merge-in-place cannot move the highlight.
- Row heights are fixed per result kind, so an append below the viewport cannot
  reflow the rows above it.

*Acceptance:* four tests in `src/lib/`, pure and vitest-run.
1. With the selection at index 0 and no cursor movement, a late high-ranking
   result appears at index 0. (Reordering before commitment is allowed.)
2. After one `ArrowDown`, a late result that scores higher than every displayed
   row appears **last**, and the selected key is unchanged.
3. A late result duplicating a displayed key updates that row's subtitle and does
   not move it.
4. Changing the query clears the freeze and the next paint is fully re-ranked.
Plus one integration test that types `tea`, presses `ArrowDown`, waits for a
deliberately delayed slow source to answer, and asserts the row under the cursor
is byte-identical before and after.

---

## 5. Global hotkey robustness

The current implementation in `src-tauri/src/lib.rs` is already careful in ways
this section keeps: registration failure at startup is non-fatal and leaves the
tray as the way in; `set_hotkey` parses before releasing so a malformed string
costs nothing, restores the previous combo on a failed rebind, and marks the
state `None` when even the restore fails; `get_hotkey_status` backs the inline
note Settings shows; and the handler and `set_hotkey` are both documented as
main-thread-only because `RegisterHotKey` binds to the calling thread's message
queue and the plugin holds its registry lock across the handler. All of that
stands.

### 5.1 What `RegisterHotKey` can and cannot do

- One owner per combination, system-wide, first come first served. There is no
  API to ask who owns a combination, so Flux can report *that* a combination is
  taken and never *by what*.
- The registration is bound to the registering thread's message queue and
  `WM_HOTKEY` is **posted**, not sent — which is why the existing lock analysis
  holds and why a rebind cannot interleave with a keypress.
- Some combinations are reserved by the shell and always fail: `Win+L`,
  `Win+G`, `Ctrl+Alt+Del`, and the `Win+Space` input-switcher among others.
- `MOD_NOREPEAT` must be set, or holding the combination fires repeatedly.

**PA-35.** Hotkey registration failure is classified, not lumped.
Three distinct states, three distinct messages in Settings:
- `Invalid` — the string does not parse. "That is not a shortcut Flux
  understands."
- `Taken` — `RegisterHotKey` failed with `ERROR_HOTKEY_ALREADY_REGISTERED`.
  "Another app already owns this shortcut. Flux cannot take it while that app is
  running."
- `Reserved` — the combination is on the known-reserved list. "Windows keeps this
  shortcut for itself. Pick another." Shown as a warning **before** the user
  commits, on the field, not after.
*Acceptance:* three tests drive `set_hotkey` with a malformed string, a
combination pre-registered by the test harness, and `Win+Space`, and assert the
three distinct classifications reach the frontend.

**PA-36.** A hotkey lost to another app is retried. While `HotkeyState` holds
`None`, Flux re-attempts registration every 30 seconds, up to 40 attempts (20
minutes), and stops. The other owner may exit — a chat client quitting should
give the user their launcher back without a visit to Settings.
The retry runs on the main thread via `run_on_main_thread` and must not be
invoked from inside the shortcut handler (the existing deadlock note in
`request_view` applies verbatim: `register`, `unregister` and even
`is_registered` deadlock there).
*Acceptance:* a test registers the combination from a harness process, starts
Flux, releases the combination, and asserts Flux holds it within 35 seconds and
that `get_hotkey_status` flips to true without user action.

**PA-37. `Win+Space` is offered honestly.** It is on the reserved list, Settings
warns before commit, and attempting it anyway produces the `Reserved`
classification within 200 ms rather than a field that looks healthy and does
nothing. Flux does not attempt to steal it with a low-level keyboard hook — PA-19
forbids the hook and the report's AV row is why.
*Acceptance:* selecting `Win+Space` in Settings shows the warning before Save is
pressed; saving it leaves the previous working hotkey in force (the existing
restore-previous path) and the field shows `Reserved`.

**PA-38. Fullscreen exclusive DirectX applications.** Showing a full-screen
always-on-top overlay over an exclusive-fullscreen D3D app forces a display mode
switch, which at best flickers and at worst minimizes the game and loses the
user's session.
Rule: before showing, `SHQueryUserNotificationState` is queried. If the state is
`QUNS_RUNNING_D3D_FULL_SCREEN` or `QUNS_PRESENTATION_MODE`, the overlay does not
show; the tray icon flashes once and a log line is written. A Settings option,
**"Show over full-screen games"**, defaults to off and disables this guard
(`show_over_fullscreen` in the config, a row on Settings → General; ruled
2026-09-05 to ship in 0.2 rather than be deferred).
Borderless-fullscreen — which is what most modern games actually use — reports
neither state and is unaffected: the overlay shows normally over it.
An explicit request for the Settings view is exempt from the guard, because the
switch that turns the guard off is a row on Settings → General and a held
Settings request would leave Flux running and unreachable, which is the state
PA-39 forbids.
*Acceptance:* with a known exclusive-fullscreen D3D sample running, the hotkey
does not switch modes and does not minimize the sample; with the setting on, the
overlay shows. Borderless-fullscreen is asserted to be unaffected in both
configurations.

*Implementation note, 2026-09-04, T13 final review — what shipped.* The guard
is in `request_view_staged`, before `show_overlay` and before FR-1's record of
the prior window, so a held-back showing changes no other state.
`show_verdict` is the decision as a pure function of the notification state, so
the two held states and the five ordinary ones are asserted on every platform;
a query that fails shows, because a guard that cannot read the state must not
become a launcher that will not open.

One deviation, deliberate:

- **The tray icon does not flash; it raises a notification instead.** Neither
  Tauri 2.11's `TrayIcon` nor the `tray-icon` crate under it exposes a flash.
  Since 2026-09-05 the message goes to `notices::raise`, which is now a Windows
  notification and the tray tooltip immediately, plus the red strip on the next
  showing that succeeds. It is still raised **once per full-screen session**
  rather than once per keypress — a user leaning on the hotkey inside a game
  would otherwise queue the same sentence and meet it hours later — and the
  flag clears the first time the state comes back ordinary.

*Amended 2026-09-05: the setting ships.* The note above recorded "Show over
full-screen games" as absent, and the 2026-09-05 ruling put it in 0.2 rather
than leaving the guard unconditional. `show_over_fullscreen` is a config field
with a `false` default, which needs no migration (`FluxConfig` is
`#[serde(default)]`, so a file written before the key existed loads with the
guard on), and it draws as a switch in the Overlay card on Settings → General.
`show_verdict` takes it as its second argument and is still a pure function of
both, so "with the setting on, the overlay shows" is asserted on every platform
alongside the two held states and the five ordinary ones. `hold_for_fullscreen`
reads the config only on a showing the state would otherwise hold: the show
path is a latency budget, and an ordinary showing must not pay a file read for
an answer that cannot change it. A config that will not load leaves the guard
on. The residual in `docs/KNOWN-ISSUES.md` is now the tray flash alone.

**PA-39. The tray is always a way in.** Every hotkey failure mode above leaves
the tray icon functional, with Open and Settings, exactly as
`TrayIconBuilder` provides today. There is no state in which Flux is running and
unreachable.
*Acceptance:* `scripts/verify-tray.ps1` is extended to run with the hotkey
deliberately held by a harness process, and must still open the overlay from the
tray menu.

*Implementation note (2026-09-04, T14) - PA-35 to PA-39 landed.* Five things
this section did not settle, settled by building it.

**A fourth state, `Unbound`.** PA-35 names three failures and ST-3 asks for
three states, but the states are not the same three: a shortcut the user
cleared is not a shortcut Flux could not take, and reporting the first as the
second accuses another app of stealing a field the user emptied themselves. So
`Registration` in `src-tauri/src/hotkeys.rs` carries `Registered`, `Unbound`,
`Invalid`, `Taken` and `Reserved`, and Settings shows the cleared row as
switched off rather than as broken. The launcher has no `Unbound`: clearing it
would leave the tray as the only way in, so an empty chord is refused there the
way a malformed one is.

**Where the reserved list lives, twice.** `RESERVED_CHORDS` in
`src-tauri/src/hotkeys.rs` holds the shell's combinations that carry no `Win`
(`Ctrl+Alt+Delete`, `Ctrl+Shift+Escape`); every `Win` chord is refused by rule
rather than by list, because WS-31 forbids the whole family as a default and as
a fallback. The list is mirrored in `src/lib/commands.ts` as `isReservedChord`,
and the duplication is the requirement: PA-37 wants the warning **before** the
user commits, and a round trip to Rust to be told the chord is refused *is* the
commit. Rust refuses it as well, so a frontend that drifts costs a worse message
rather than a bad registration.

**`Taken` cannot name the app, and does not try.** The plugin flattens every
registration failure to a string, so there is no `ERROR_HOTKEY_ALREADY_REGISTERED`
to match on from Rust - and 5.1's first bullet says there is no API to ask who
owns a combination even if there were. A chord that has parsed and passed the
reserved list can only be refused because somebody else has it, so `refusal`
answers `Taken` and the raw message goes to the log. The message names no app.

**PA-36's retry runs while `HotkeyState` holds `None`, and only then.** A rebind
that fails puts the previous combination back (the existing restore path), and a
launcher that still answers a keypress has nothing to retry - so the worker is
armed from the two states that leave the launcher holding nothing: a refused
registration at startup, and a failed rebind whose restore also failed. One
worker at a time, forty attempts thirty seconds apart, stopped from
`RunEvent::Exit` and sleeping in 250 ms slices so a quit does not wait out an
interval. The attempt itself hops to the main thread; the schedule is a pure
`Retry` state machine, which is what the cadence tests drive.

**How the live acceptance is run.** `scripts/hold-hotkey.ps1` registers a chord
through `RegisterHotKey` and holds it until a key is pressed, and
`scripts/verify-tray.ps1 -HoldHotkey` drives the whole sequence: hold the chord,
start Flux, assert the tray still offers Open and Settings (PA-39), release, and
assert the chord is reclaimed inside 35 seconds (PA-36). The two assertions read
the JSONL log under `%LocalAppData%\Flux\logs` rather than calling
`get_hotkey_status`, which is a Tauri command with no channel a script can
reach; the lines they match are written by the same path the command reports
from. The Rust half of that acceptance is an `#[ignore]` test in `hotkeys.rs`
that pins the budget the live run is graded against.

*Owner rulings (2026-09-04, T14 review).* Three of the implementation's
departures from the text above are accepted, and one is not.

**`Unbound` is accepted as a fourth state, and PA-35 keeps its three.** PA-35
classifies *failures*, and a field the user cleared is not one. Reporting a
cleared row as `Taken` would accuse another app of holding a combination
nobody asked for. So `Registration` carries five variants, PA-35's three
failure classifications are unchanged and keep their wording verbatim, and
`Unbound` is a fifth state that PA-35 never has to name. The launcher having
no `Unbound` — an empty launcher chord is refused as `Invalid` — is right for
the reason PA-39 exists: a launcher the user can clear leaves the tray as the
only way in, and that is a state the product should not offer.

**PA-35's acceptance reads as three classifications, not three `set_hotkey`
calls.** The acceptance asks for "three tests [that] drive `set_hotkey`", and
`set_hotkey` cannot be driven from `cargo test`: `RegisterHotKey` binds to the
calling thread's message queue and a test thread pumps none. The requirement
is satisfied where the classification is decided — `classify` and `refusal` in
`hotkeys.rs`, the serde union that carries the three states across the bridge,
and the Settings snapshots that render their three sentences — with the
harness-held `Taken` case run live by `scripts/verify-tray.ps1 -HoldHotkey`.

**PA-37's "before Save is pressed" reads as "before the capture commits".**
There is no Save button on a hotkey row: `HotkeyCapture` commits the chord it
captures. The warning therefore has to land in `apply`, before any command is
sent, which is where the `guard` prop puts it — and PA-37's "leaves the
previous working hotkey in force" is met by sending nothing at all rather than
by a restore path. Rust refuses the same chord for a frontend that drifts.

**PA-39's acceptance is not met and stands.** It asks that the run "must still
open the overlay from the tray menu"; `-HoldHotkey` asserts only that the menu
*offers* Open and Settings and then dismisses it with Escape. An item that
exists is not an item that works, and the state PA-39 forbids — running and
unreachable — is exactly the one a dead Open item would produce. The script
has to click Open and assert the overlay came up before it releases the chord.

*Met, 2026-09-04 (T17).* `scripts/verify-tray.ps1 -HoldHotkey` now invokes the
tray menu's Open item and waits for the `overlay shown` line in the JSONL log
before releasing the chord, and it fails loudly when the menu carries no Open
item. PA-39's acceptance reads as met.

---

## 6. Configuration & data

### 6.1 Config schema versioning and migration

Today `FluxConfig` in `src-tauri/src/config.rs` is `#[serde(default)]`, so a
partial file is filled in and an unknown key is ignored. That handles *additive*
change and nothing else, which is why the `accent` rename shipped as a permanent
read-time alias (`orange` reads as `amber`, `purple` as `violet`) documented in
`README.md`. That was the right call for one field and does not scale.

**PA-40.** `flux.config.json` gains a `schema: u32` field, and load applies an
ordered migration chain.
- A file with no `schema` key is schema **1** — every file in the wild today.
- The current schema is **2**. Migration 1→2 normalizes the accent aliases on
  disk (`orange` → `amber`, `purple` → `violet`) and stamps `schema: 2`. The
  read-time aliases stay forever regardless, because they cost one match arm and
  a hand-edited file is a supported input.
- Migrations run in order, are pure functions over `serde_json::Value`, and are
  individually unit-tested with a captured real file from the previous schema
  held as a fixture.
- Before the first migration writes anything, the pre-migration file is copied to
  `flux.config.json.v<n>.bak`. Unlike the corruption backup this one is
  timestamp-free and one-per-schema, so it cannot accumulate.
- A file whose `schema` is **higher** than the running build's is loaded with
  serde defaults as today and **never written back**. A user who runs a newer
  build, then downgrades, keeps their settings; the older build refuses to save
  and Settings shows "This settings file was written by a newer version of Flux;
  changes will not be saved." Silently overwriting it with a lossy downgrade is
  the worse failure.
- `#[serde(default)]` stays. Migrations are for structural and semantic changes;
  field addition needs no migration and must not get one.

*Acceptance:* a fixture of a real 0.1.0 config loads, migrates, and round-trips
with every value preserved and `schema: 2` written; a config with `schema: 99`
loads, and a subsequent `set_config` returns an error rather than writing.

### 6.2 Where things live

Two roots, split by "would a user want this to follow them to another machine".

**Roaming — `%AppData%\com.flux.launcher\`** (unchanged; the identifier is not
renamed, because a rename would be a migration with no benefit)

| Path | Contents | Cap |
| --- | --- | --- |
| `flux.config.json` | Settings, pins, workspaces, widget layout, custom commands | — |
| `flux.config.json.bak`, `.v1.bak` | Corruption and migration backups | 1 each |
| `usage.json` | Frecency store, per the search spec | 500 entries |

**Local — `%LocalAppData%\Flux\`** (new; everything below moves or lands here)

| Path | Contents | Cap / retention |
| --- | --- | --- |
| `cache\icons\` | Extracted app icons (moves from `%AppData%\com.flux.launcher\icons`) | 200 MB, 90 days |
| `cache\thumbs\` | Last-good window captures (tier 4 of §3.4) | 500 MB, 30 days |
| `cache\preview\` | Quick Look rendered previews | 200 MB, 7 days |
| `store\clipboard\` | Clipboard history: `clip.db` plus per-item blobs, DPAPI-protected (section 04, CL-10) | Section 04's CL-11 and CL-12 own the caps: 1 GiB default byte budget (configurable 128 MiB–8 GiB), 10,000 items, `clipboard_max_age_days` unset by default |
| `store\snippets.json` | Snippets and expansions (section 04, §3.1) | 5 MB |
| `index\user\` | Per-user index shards (Windows Search fallback cache) | 200 MB |
| `logs\` | `flux-YYYY-MM-DD.jsonl` | 5 files × 5 MB |
| `crashes\` | `crash-<unix-ms>.json` | 10 files |

**Machine — `%ProgramData%\Flux\`** (owned by the helper)

| Path | Contents | ACL |
| --- | --- | --- |
| `index\` | The MFT/USN path index, one file per volume | SYSTEM + Administrators full; Users **denied read** |
| `logs\` | `flux-indexer-YYYY-MM-DD.jsonl` | SYSTEM + Administrators full; Users read |
| `updates\` | Downloaded MSI, `previous.msi`, `blocked.json` | SYSTEM + Administrators full; Users read |

**PA-41.** The machine index is not readable by unprivileged users. It contains
every path on every volume, including other users' profile contents, and PA-6's
per-caller filtering is worthless if the raw file can simply be opened.
*Acceptance:* running as a standard user, `Get-Content %ProgramData%\Flux\index\C.idx`
fails with access denied; the MSI sets this ACL at install and a test asserts it
after a clean install.

*Implementation note (2026-09-04):* the snippet store moves to
`store\snippets.json` above from the roaming `%AppData%\com.flux.launcher\`
path earlier builds wrote, by the same shape PA-42 uses for the icon cache: read
the old, write the new, rename the old aside, in that order, so a crash leaves a
readable file at one of the two paths and never at neither. It is attempted
once, before the first read, and is a no-op from the first save onwards. Every
failure is silent and non-fatal. The 5 MB cap in the table is enforced in bytes
on the serialised JSON before it is written, and an oversized store is
**refused** with a typed error rather than trimmed, leaving what is on disk
exactly as it was. Section 04 §3.4's 2,000 is editor pagination and is not a
store ceiling.

**PA-42.** Moving the icon cache from `%AppData%` to `%LocalAppData%` is done
once, on first run of the new version, by copy-then-delete, and a failure is
non-fatal (the cache refills itself — `README.md` already says deleting it is
safe).
*Acceptance:* with a populated old cache present, first run leaves the new
location populated and the old directory gone; with the old directory
read-only, first run still starts and logs.

### 6.3 Encryption at rest

**PA-43.** The clipboard store is encrypted at rest with DPAPI, user scope.
- `CryptProtectData` / `CryptUnprotectData` with `CRYPTPROTECT_UI_FORBIDDEN` and
  a fixed application entropy blob (32 bytes, compiled in — it is not a secret,
  it prevents another app on the same account from trivially unprotecting the
  file by accident).
- **User scope, not `CRYPTPROTECT_LOCAL_MACHINE`.** Local-machine scope would let
  every account on the machine, and every service, decrypt one user's clipboard.
- The searchable text is as sensitive as the payload, so the **index must not be
  left in the clear** on disk under any layout. **Decided (2026-09-03, the
  engineering question RECONCILIATION §3.3 left open): the seal-and-unseal-into-
  memory shape.** The index is one DPAPI-sealed blob, unsealed into memory on
  open; there is no SQLite database and no WAL journal, so nothing about the
  history — not row counts, not sizes, not timestamps — is left in the clear
  beside it. The alternative, a WAL database in a DPAPI-protected directory with
  per-record sealing, was rejected because it leaves exactly that metadata
  readable and because it costs a bundled C dependency against PA-30's 12 MB
  installer ceiling; the spill rule below bounds what the single blob is asked
  to hold. Section 04's CL-10 carries the same record. The blob is held
  decrypted in memory only while the process runs, and is rewritten atomically
  (via the existing `config::write_atomic`, which writes to a unique temp and
  renames) with a 5-second debounce so a burst of copies is one write.
- Payloads over **64 KiB** — images always, long text and rich text when they
  are that big — are stored as separate DPAPI-protected files under
  `store\clipboard\blobs\`, named for the item's id and never for their content,
  and referenced by the index blob, so a single 4 MB screenshot does not force a
  rewrite of the whole history. CL-10 owns the spill threshold.
- There is no password, no master key, and no "unlock" step. DPAPI user scope
  ties the data to the Windows account, which is the same trust boundary the user
  already accepted by logging in.
- **The snippets store is exempt, decided 2026-09-04.** This requirement named it
  alongside the clipboard, and section 04 §3.1 requires the same file to be
  hand-editable, diffable and exportable — a sealed blob is none of those, and
  SN-4's export exists precisely so the user can take their snippets elsewhere.
  The two stores also have different threat models. The clipboard is a passive
  recording of everything the user copied, including things they never meant to
  keep: passwords pasted from a manager, one-time codes, account numbers. The
  snippet store holds text the user typed on purpose, into an editor, knowing it
  would be saved and re-typed into other applications. Sealing it would buy no
  secrecy the user did not already choose to give up, and would cost the three
  properties §3.1 asks for by name. So `%LocalAppData%\Flux\store\snippets.json`
  is plain JSON (PA-40 bounds it to 5 MB and locates it), and Flux's snippet
  settings carry the note that snippets are **stored in plain text** so the user
  knows not to keep a password in one. PA-44's opt-out markers and SN-11's
  password-field gate are unaffected.

*Acceptance:* the store file's first bytes are not the plaintext of a copied
string (asserted by copying a known sentinel and grepping the file for it);
copying the file to another user account on the same machine and attempting to
read it fails; a corrupt or undecryptable store is logged, moved aside to
`.bak`, and replaced by an empty store rather than blocking startup.

**PA-44.** Clipboard opt-out markers are honoured before anything is written.
`ExcludeClipboardContentFromMonitorProcessing`, `CanIncludeInClipboardHistory`
and `CanUploadToCloudClipboard` are checked (section 04's CL-5 owns the exact
order and the fail-closed rule; section 05's PR-5 makes it a release blocker);
formats are enumerated with
`EnumClipboardFormats` before any `GetClipboardData` call, because some apps use
delayed rendering and a naïve fetch stalls the global clipboard lock for the
whole desktop. Details belong to section 04; the storage-layer rule is recorded
here because it is a data-at-rest commitment: *a marked payload is never
written to disk, not even encrypted.*
*Acceptance:* covered in section 04; this section asserts only that the store
writer rejects a record carrying an exclusion flag.

### 6.4 Uninstall leaves nothing behind

**PA-45.** Uninstall removes every byte Flux wrote, for every user on the
machine, by default.
Order, driven by the MSI:
1. Stop and delete the `FluxIndexer` service.
2. The service, immediately before deletion, runs a `--purge-user-data` pass:
   because it is `LocalSystem`, it enumerates profiles under `ProfileList` in the
   registry and deletes `<profile>\AppData\Local\Flux` and
   `<profile>\AppData\Roaming\com.flux.launcher` for each. This is the only way
   to reach data belonging to accounts that are not the one running the
   uninstaller, and it is why a full uninstall works on a shared machine.
3. Delete `%ProgramData%\Flux\` including the index, logs and updates.
4. Remove the autostart entry (`tauri-plugin-autostart` writes
   `HKCU\...\Run`; the purge pass in step 2 removes it from every loaded and
   unloaded user hive by loading `NTUSER.DAT` where necessary).
5. Remove the Windows Firewall rule created in §8.
6. Remove `%ProgramFiles%\Flux\`.

A single checkbox on the uninstall dialog, **"Keep my settings and clipboard
history"**, unchecked by default, skips steps 2 and 3's user-data portions and
leaves `flux.config.json`, `usage.json` and `store\` behind.

Global state that is not files and needs no cleanup: the global hotkey
registration and the tray icon both die with the process.

*Acceptance:* on a VM with two user accounts that have both run Flux, an
uninstall from account A leaves zero files under either profile, zero Flux
registry keys under either hive, no `FluxIndexer` service, no firewall rule, and
no `%ProgramFiles%\Flux`. A scripted `Compare-Object` of a full filesystem and
registry snapshot taken before install and after uninstall must show no Flux
residue. This test runs on every release, not every commit.

---

## 7. Reliability & observability without telemetry

### 7.1 Logging

Today there are 34 `eprintln!` calls across `src-tauri/src/`. In a release build
`main.rs` sets `windows_subsystem = "windows"`, so the process has no console and
**every one of those lines is written to a handle that goes nowhere**. The
carefully worded diagnostics in `lib.rs`, `thumbs.rs` and `windows_list.rs`
currently exist only for developers running `cargo run`. That is the single
biggest observability gap in the codebase and it is fixed first.

**PA-46.** All diagnostic output goes through `tracing`; `eprintln!` is banned in
`src-tauri/src/` outside tests.
- `tracing` + `tracing-subscriber` + `tracing-appender`, daily rolling files,
  JSON Lines, one object per line: `{ ts, level, target, msg, ...fields }`.
- UI process → `%LocalAppData%\Flux\logs\flux-YYYY-MM-DD.jsonl`.
  Helper → `%ProgramData%\Flux\logs\flux-indexer-YYYY-MM-DD.jsonl`.
- 5 files retained, 5 MB each, oldest deleted. Rotation is by day *and* by size.
- Default level `INFO`. `DEBUG` and `TRACE` are enabled by a Settings toggle
  (which takes effect without restart, via a `reload::Handle`) or the
  `FLUX_LOG` environment variable.
- A failure to open the log file is not fatal: logging falls back to a no-op
  subscriber and the app runs.
*Acceptance:* a clippy lint or a CI grep fails the build on `eprintln!`/`println!`
in non-test Rust code; a test asserts that after 5 MB of writes the file rolls
and that no more than 5 files exist.

**PA-47. Log redaction is structural, not best-effort.**
- Full file paths are logged at `DEBUG` only. At `INFO` a path is reduced to its
  extension alone — `C:\Users\alice\Documents\tax.pdf` becomes `<path>.pdf`, and
  a path with no extension becomes `<path>`. The basename does not survive: a
  filename is content, and `tax.pdf` names the document as plainly as the
  directory above it names the user. "Extension only" is what this requirement's
  own acceptance below has always asserted, and it is the rule.
- The user's profile directory is replaced with `%USERPROFILE%` in every emitted
  path, at the formatting layer, so a forgotten call site cannot leak a username.
- Clipboard contents, snippet contents, and search *queries* are never logged at
  any level, in any build. Query *length* and result *count* may be.
*Acceptance:* a test logs a record containing `C:\Users\alice\Documents\tax.pdf`
at INFO and asserts the emitted line contains neither `alice` nor `tax`; the same
at DEBUG contains `%USERPROFILE%\Documents\tax.pdf` and still not `alice`.

### 7.2 Crash handling

**PA-48. Rust panics are captured.** `std::panic::set_hook` installed as the
first statement in `run()`, writing the panic message, the `Location`, the thread
name and a backtrace (`std::backtrace::Backtrace::force_capture`) to the log at
`ERROR` and to `%LocalAppData%\Flux\crashes\crash-<unix-ms>.json`. The hook must
not allocate on a path that can itself panic and must not attempt IPC.
After writing, the default hook runs. A panic on a worker thread (a capture
worker, an index worker) does not take the process down — the existing
`capture_window` already handles a panicked worker by logging and returning
`Ok(None)`, and that pattern is the model.
*Acceptance:* a debug-only command that panics a worker produces a crash file
with a resolvable backtrace and leaves the app usable; a panic on the main thread
produces a crash file before the process dies.

*Owner ruling, 2026-09-05, narrowing "must not allocate".* Read literally the
sentence forbids the hook from doing the thing the same sentence requires:
`Backtrace::force_capture` allocates, symbolisation allocates, and so does
writing JSON. A hook that allocated nothing could not write a crash file. The
requirement is therefore restated as what it was protecting against — a hook
that cannot finish because it needs something the panicking thread was in the
middle of. The panic hook **must not** perform IPC, must not touch Tauri state
or an `AppHandle`, and must not take any lock a panicking thread may already
hold. Allocation is permitted, because the allocator is not held by the
panicking thread and an allocation failure aborts the process either way. This
is a narrowing of the wording, not of the guarantee: the reason the original
sentence existed was re-entrancy and deadlock, and those are what is now
forbidden by name.

**PA-49. Webview crashes are survived.** WebView2's render process can die
independently of the host. Flux listens for the webview's process-failed
condition and recreates the main window, preserving the current view. At most 3
recreations in 10 minutes; past that, Flux goes tray-only, shows a tray balloon
("Flux's window keeps crashing — see Settings → Diagnostics"), and keeps the
hotkey registered so the next attempt is one keypress away. Widget windows are
recreated independently and do not count against the main window's budget.
*Acceptance:* killing the `msedgewebview2.exe` renderer child while the overlay
is hidden, then pressing the hotkey, shows a working overlay; doing it four times
in five minutes leaves the tray menu functional and the balloon shown.

> **Implementation note — the balloon ships (2026-09-05).** Giving up raises
> through `notices::raise`, which fires a Windows notification titled "Flux"
> with the body `Flux's window keeps crashing — see Settings → Diagnostics`,
> writes the same sentence into the tray tooltip, and queues it for the next
> showing. The blocker the earlier note recorded was that
> `tauri-plugin-notification` was not installed and the Win32 route needs
> private `tray-icon` fields; that note's own upgrade path — "one plugin, one
> capability entry, and both AU-5 and PA-49 get real balloons" — was taken, and
> it covered four requirements rather than two. It needed no capability entry:
> the notification is raised in Rust, so the webview is granted nothing.

**PA-50. On next launch after a crash, the user is told once.** A crash file
newer than the last acknowledged one puts a single dismissible line in Settings —
not a modal, not a strip over the overlay. Dismissing it records the
acknowledgement.
*Acceptance:* with a crash file present, opening Settings shows the line once;
reopening after dismissal does not.

### 7.3 Copy diagnostics

**PA-51.** Settings → Diagnostics has three actions: **Copy diagnostics**,
**Open log folder**, **Save diagnostics bundle (.zip)**.

*Copy diagnostics* puts a Markdown block on the clipboard containing:
Flux version and build SHA; Windows build number and edition; CPU, RAM and GPU
model; WebView2 runtime version; helper state, protocol version and index status;
hotkey combination and status; the active degradation tier and its reason; the
performance percentiles from §4.2; the config with `pins` and `workspaces` paths
reduced to basenames and `weather_place` removed; and the last 200 log lines
after PA-47 redaction.

*Save diagnostics bundle* writes the same content plus the full current log file
and any crash files from the last 7 days into a single `.zip` the user chooses a
location for. It is written, never sent.

*Acceptance:* the copied block contains no string matching the current
`%USERNAME%`; a test constructs a config with pins under a user profile and
asserts only basenames appear. The bundle opens as a valid zip and contains
exactly the declared members.

### 7.4 No network telemetry

**PA-52.** Flux makes exactly three categories of outbound network connection,
and no others, ever:
1. The update check and update download, to the pinned update origin, which can
   be disabled entirely in Settings (§2.6).
2. An action the user explicitly took in that moment: the web-search fallback
   result, opening a URL, a custom `url` command.
3. The weather widget, only when the user has set `weather_place` — and
   `config.rs` already refuses to guess a location from an IP address, on the
   stated grounds that "a location lookup nobody asked for is a network call
   about the user, not for them". That is the standard for this whole product.

There is no analytics endpoint, no crash-reporting service, no "anonymous usage
statistics" toggle — not even one defaulted to off, because the toggle's
existence is the thing the audience objects to.

*Acceptance:* three gates.
- A CI dependency check fails the build if the Rust dependency tree gains
  `reqwest`, `hyper`, `ureq`, `tokio-tungstenite` or any HTTP client outside the
  updater plugin's own subtree, or if the npm tree gains an analytics package
  from a maintained deny-list.
- A CI grep fails on any hardcoded URL in `src/` or `src-tauri/src/` not on an
  allow-list (the search engine, the weather provider, the update origin).
- A release-gate manual test: `pktmon` capture over one hour of idle running with
  updates disabled must show zero packets from `flux.exe` or `flux-indexer.exe`.
  The capture is attached to the release checklist.

---

## 8. Security & privacy posture

### 8.1 Least privilege, per component

| Component | Token | Needs | Explicitly does not have |
| --- | --- | --- | --- |
| `flux.exe` | User, Medium IL, `uiAccess` | Read user profile; enumerate windows; `SetForegroundWindow`; register hotkeys; clipboard; WGC | Volume raw read; write to `%ProgramFiles%` or `%ProgramData%\Flux\index`; any service control except reading `FluxIndexer` status |
| WebView2 children | Inherited, sandboxed by WebView2 | Render the frontend | Node, filesystem, and — via `csp` (see below) — remote script |
| `flux-indexer.exe` | `LocalSystem` + service SID, write-restricted | `\\.\C:` read handle; USN journal; `%ProgramData%\Flux\index` write; `msiexec` for updates | Network (blocked by firewall rule); interactive desktop; COM activation; reading file *contents* |

**PA-53.** The main window's Content Security Policy is set. `tauri.conf.json`
currently has `"csp": null`, which disables Tauri's CSP injection entirely. For a
process with `uiAccess` and a clipboard store, that is not acceptable.
Required policy: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
img-src 'self' asset: http://asset.localhost data: blob:;
media-src 'self' asset: http://asset.localhost blob:; font-src 'self';
connect-src 'self' ipc: http://ipc.localhost;
frame-src http://asset.localhost; object-src 'none'; base-uri 'none'`.
`'unsafe-inline'` for styles is required by framer-motion and Tailwind's runtime
style injection and is the one concession; `script-src` has no such concession.

*Amended 2026-09-04, and the amendment is the record of why.* The policy as
first written said `frame-src 'none'` and named no `media-src`, and it named the
asset protocol only as the `asset:` scheme. All three are wrong against the
product 04 specifies:

* **`frame-src http://asset.localhost`, not `'none'`.** QL-5 renders PDFs in
  WebView2's own viewer in an `<iframe>` on the asset protocol, and `'none'`
  blocks it outright — the requirement and the CSP could not both be satisfied.
  The choice was to amend this row or to fail QL-5's PDF path, and QL-5's own
  rejection of pdf.js already turned on not relaxing CSP for a bundled renderer;
  admitting one local origin for the renderer WebView2 already ships is a
  smaller concession than the ~1.1 MB and `unsafe-eval` it declined. **The
  compensating control, recorded here so it is not lost:** the iframe carries
  `sandbox="allow-same-origin"` and nothing else (QL-15), so the document cannot
  run script, navigate the top frame, submit a form, or open a window; the host
  is a single fixed local origin, not a wildcard; and `script-src 'self'` still
  governs the main frame. If the sandbox attribute is ever removed, this row
  reverts to `'none'` and the PDF path goes with it.
* **`media-src` had to exist.** QL-4 streams video and audio from `<video>` /
  `<audio>` elements on the asset protocol. With no `media-src`, those fall back
  to `default-src 'self'` and are blocked, which would have made QL-4's media
  rows silently blank.
* **`http://asset.localhost` alongside `asset:`.** On Windows the asset protocol
  is served over `http://asset.localhost`, which is the string `convertFileSrc`
  produces; `asset:` alone is the macOS/Linux spelling and matches nothing on
  the only platform Flux ships to. Both are listed so the policy is not
  platform-specific.

*Acceptance:* the built app loads with no CSP violations in the WebView2 console
across every view (overlay, settings, onboarding, each widget); a test page
injected with `<script>` fails to execute; a test asserts the preview iframe's
`sandbox` attribute is exactly `allow-same-origin` (QL-15), since `frame-src` is
only defensible while it is.

**PA-54.** The Tauri capability files stay minimal and are reviewed on every
change. `src-tauri/capabilities/default.json` and `widgets.json` are already
written this way — the widgets capability's own description records that the
overlay's show/hide/focus are "ones it must never have" — and that discipline is
now a rule.
*Acceptance:* a CI check diffs the capability files against a checked-in
snapshot and requires an explicit approval label on any PR that changes them.

*Implementation note (2026-09-04).* The snapshot is
`src-tauri/capabilities.snapshot.json`, a SHA-256 per capability file, and
the label is `capabilities-reviewed`. It sits *beside* `capabilities/`
rather than inside it because `tauri-build` parses every `.json` in that
directory as a capability. The hashes are taken with carriage returns
removed, so a Windows checkout and a Linux one agree.


**PA-55.** The asset protocol scope stays narrow. It is currently
`["$APPDATA/icons/*", "$APPDATA/icons/**"]`; when the icon cache moves to
`%LocalAppData%` (§6.2) the scope moves with it and is not widened. Thumbnails
continue to cross as data URLs rather than being served from disk.

**Ruling, 2026-09-04 — Quick Look does not widen the static scope; it grants per
file at runtime.** QL-4, QL-5 and QL-11 need images, PDFs, video and audio to
reach the webview by URL rather than by IPC payload, and the first implementation
took the obvious route: `"$HOME/**"` in `tauri.conf.json`, mirrored by an
`in_asset_scope` check in `preview.rs`. That is not acceptable, for one reason
that is not about how likely a compromise is:

*The asset protocol does not run through `preview_file`.* Every other guarantee
Quick Look makes — that the frontend never composes a path, that `validate_path`
refuses `..`, device namespaces and wildcards, that nothing is executed — is
enforced in a Tauri command. An `http://asset.localhost/...` request is served by
Tauri's own protocol handler and reaches none of that code. So the static scope
*is* the boundary, and `$HOME/**` sets it to "any renderer-side script can `GET`
any file in the user's profile": `.ssh` keys, browser profiles, `%APPDATA%`
tokens, and Flux's own snippet and clipboard stores. PA-53's CSP (no
`unsafe-eval`, no remote script) makes reaching that position harder; it does not
make the position acceptable, and defence in depth is exactly what this row is.
The backend's `in_asset_scope` mirror does not help either — it decides only
whether Flux *offers* a URL, not what the protocol will serve.

**What ships instead**, and it is implementable today (`tauri` 2.11,
`Manager::asset_protocol_scope()` → `Scope::allow_file` / `forbid_file`):

1. The configured scope stays exactly what it is — the icon cache and nothing
   else. `$HOME/**` is removed from `tauri.conf.json`.
2. `preview_file` takes the `AppHandle`, and after `validate_path` succeeds and
   the file has been classified as one of the streaming variants (image, PDF,
   video, audio) it calls `asset_protocol_scope().allow_file(&path)` for that one
   path, then returns the URL. A path Flux was never asked to preview is never
   servable.
3. ~~The session's grants are bounded and revoked: at most 64 live grants, LRU,
   `forbid_file` on eviction, and all of them dropped when the overlay hides.~~
   **Superseded 2026-09-04 — see "Grants are not revocable in-process" below.**
   A grant lasts until the process exits; the ledger deduplicates rather than
   revokes.
4. Small images may instead cross as `data:` URLs from the command, which is what
   this row already requires of thumbnails; that is an optimisation, not the
   mechanism. PDFs, video and audio must stream, so they take the grant path.

The static-scope objection that "Tauri's scope is fixed at build time" is simply
false for the runtime scope object, which is why the wide-glob trade was
avoidable. `in_asset_scope` and `scope_matches_the_home_check` are replaced by a
test that asserts the *configured* scope contains no `$HOME` entry and that a
grant is issued exactly once per previewed path.

**Grants are not revocable in-process, and `forbid_file` must not be used to
pretend otherwise (ruling, 2026-09-04).** The first implementation of the grant
model above revoked on hide with `Scope::forbid_file`. It does not do what the
name suggests: `forbid_file` appends to a forbidden pattern list that
`is_allowed` consults *first* and that has no removal API (`tauri` 2.11.5,
`src/scope/fs.rs`), so a "revoked" path is dead for the life of the process, and
a later `allow_file` on it does nothing. Verified rather than assumed — a probe
over the shipped ledger returns `re-preview after hide serves = false`. The
user-visible consequence is that **every file previewed once becomes
un-previewable after the next hide**: a photo silently downgrades to its shell
thumbnail, and an MP3, which has no thumbnail, downgrades to a metadata card
reading "No preview for .mp3 files." Flux hides after every use and runs for
weeks, so this is not an edge case; it is the second time you look at anything.

The implementation's fall-through (ask the scope, degrade quietly) is the right
*handling* of a refused grant and stays, but it is here concealing a defect
rather than absorbing one. So:

* **`forbid_file` is not called — not on eviction, not on hide.** Grants are
  allow-only.
* **`revoke_all` goes and nothing replaces it: the ledger is never cleared, on
  hide or otherwise — it is per-process and bounded by the number of distinct
  paths the session previewed.** The
  ledger's job is deduplication: without it every re-preview pushes another
  pattern onto Tauri's allowed list, which grows unboundedly and is walked on
  every `is_allowed`. The 64-entry cap goes with the revocation it existed for —
  an evicted entry is only forgotten, never withdrawn, so capping it makes the
  next preview of that file re-`allow_file` a path that is already allowed.
* **The residual is stated, not hidden: a path granted for a preview stays
  servable over `http://asset.localhost` until Flux exits.**

Why that residual is acceptable, and it is not "the risk is low": **the grant
lifetime was never the load-bearing control.** A renderer that can run script can
call `invoke("preview_file", { path })` for any path `validate_path` admits — any
absolute path without `..` — and get the bytes back, or get a *fresh* grant for
an image, PDF or media file. Revocation cannot close a door the renderer can
reopen by asking. What the narrow static scope genuinely buys is that a path
Flux was never asked to preview is not servable at all, which closes the
no-script paths — an injected `<img src="http://asset.localhost/…id_rsa">`, a
leaked URL fetched by something that cannot invoke — and that property is
unaffected by dropping `forbid_file`. The command surface is the wider hole and
it belongs to PA-54/PA-56, not here; it is named so the next reader does not
mistake the grant ledger for the whole boundary.

*Acceptance:* a request through the asset protocol for a path outside the scope
is refused; a test asserts the configured scope string matches the cache location
exactly and contains no user-profile glob; a test asserts that a path never
passed to `preview_file` is not servable and that a previewed path is; and — the
regression test for this ruling — **a test asserts that a file previewed, hidden,
and previewed again still renders as itself rather than as a thumbnail or a
card.**

### 8.2 The elevated helper's attack surface

The pipe is the whole surface. Enumerated and bounded:

**PA-56.** Input validation, enforced before any parsing of a frame's contents:
- Declared frame length > 1 MiB → close connection, log.
- `Query.text` longer than 256 characters → truncate; longer than 4 KiB → reject.
- `Query.limit` clamped to 1000. `Query.roots` capped at 32 entries, each a
  syntactically valid absolute Windows path; anything containing `..`, a device
  namespace prefix (`\\.\`, `\\?\`), or a UNC path is rejected.
- `Reindex` rate-limited to once per 10 minutes per volume, per connection and
  globally.
- Maximum 8 concurrent connections; maximum 4 in-flight requests per connection;
  the ninth connection is refused rather than queued.
- Every deserialization is into a fixed struct with no untagged or arbitrary-
  `Value` fields. No dynamic type dispatch on wire data.
*Acceptance:* a fuzz target (`cargo-fuzz`) over the frame decoder runs for 10
minutes in CI on every PR touching `flux-ipc` and must find no panic. A test
suite drives each malformed input above and asserts the specified rejection.

**PA-57.** Process mitigations are applied at helper startup, before the pipe is
created: `SetProcessMitigationPolicy` for `ProcessDEPPolicy` (permanent),
`ProcessASLRPolicy` (bottom-up + high-entropy, force relocate),
`ProcessDynamicCodePolicy` (prohibit dynamic code), `ProcessSignaturePolicy`
(Microsoft + Store signed binaries only for loaded modules),
`ProcessExtensionPointDisablePolicy`. The binary is linked with `/DYNAMICBASE
/HIGHENTROPYVA /NXCOMPAT /guard:cf`.
*Acceptance:* `Get-ProcessMitigation -Name flux-indexer.exe` on a running
instance reports each policy enabled; a CI step runs a PE-header check for the
link flags.

**PA-58.** The helper has no network access. The MSI installs an outbound-block
Windows Firewall rule for the `flux-indexer.exe` image path, and the uninstaller
removes it. The one exception the design would otherwise need — downloading
updates — is not an exception: the *UI* downloads, and the helper only installs a
file already on disk that it re-verifies.
*Acceptance:* with the helper running, an attempt to reach any host from within
it (a debug-only command in test builds) fails; `Get-NetFirewallRule -DisplayName
"Flux Indexer (block outbound)"` exists after install and is gone after
uninstall.

**PA-59.** The helper never returns file contents, only paths and metadata.
Content search, when it arrives in section 02, is answered by the Windows Search
index in the *user's* process with the *user's* token, not by the helper.
*Acceptance:* the `Hit` struct has no content field; a test asserts the struct's
field set.

### 8.3 Code-signing key custody

**PA-60.**
- The signing key lives in a hardware-backed store — a cloud signing service with
  HSM key protection, or a FIPS 140-2 Level 2 token — never as a `.pfx` on a
  developer machine, in the repository, or in a CI environment variable. CA/B
  Forum rules have required hardware protection for code-signing keys since 2023
  regardless.
- Signing happens only in a protected CI environment gated on a release tag,
  requiring approval from a named reviewer set. No developer can sign locally.
- Access to the signing identity is audited quarterly; the audit is a checklist
  item on the release calendar.
- A documented revocation and re-key plan exists at
  `docs/release/signing.md`, covering: what to do if the key is suspected
  compromised (revoke, re-key with the **same subject** to preserve SmartScreen
  reputation where the CA permits, re-sign and re-release every supported
  version, publish an advisory), and the fact that timestamped signatures on
  already-shipped binaries remain valid past revocation only if the revocation
  date is set later than the timestamp.
- The certificate thumbprint pinned into `flux-indexer.exe` (PA-5) and into
  `release/pinned-cert.txt` (PA-16) must be updated in the same commit as any
  re-key, and a re-key is therefore a MINOR version bump at minimum.

*Acceptance:* `docs/release/signing.md` exists and covers the four points; CI has
no secret containing a private key; a test build attempted outside the release
workflow produces unsigned artifacts and is rejected by PA-13's verify step.

### 8.4 Supply chain

**PA-61.**
- `Cargo.lock` and `package-lock.json` are committed. CI installs with `npm ci`
  and builds with `cargo build --locked`; a lockfile that would change fails the
  build.
- The Rust toolchain is pinned in `rust-toolchain.toml` (channel and exact
  version); the Node version is pinned in `.nvmrc` and in the CI workflow.
- `cargo audit` and `cargo deny check` (advisories, bans, licenses, sources) run
  on every PR and block on any advisory of severity High or Critical, on any
  duplicate-major-version ban, and on any dependency from a source other than
  crates.io.
- `npm audit --omit=dev --audit-level=high` runs on every PR and blocks.
- New dependencies require an explicit approval label. The bar is the one the
  codebase already applies: `Cargo.toml` currently records that `image` was
  declared because it "is already in the tree as a systemicons dependency, so
  declaring it adds no new crates". That reasoning is the standard.
- Build provenance: release artifacts are built in a workflow that emits a SLSA
  build provenance attestation via GitHub's OIDC-signed attestation, published
  alongside the artifact hashes.

**PA-62. Reproducible up to the signature.** Bit-for-bit reproducibility is not
achievable for a signed, RFC 3161-timestamped binary — the timestamp differs per
build by construction. The requirement is therefore precise: two clean builds of
the same commit, with the same pinned toolchain and `SOURCE_DATE_EPOCH` set to
the commit timestamp, must produce **byte-identical unsigned** `flux.exe`,
`flux-indexer.exe` and frontend bundle.
*Acceptance:* a CI job builds the release commit twice in fresh containers and
compares SHA-256 of the three unsigned artifacts. Any embedded absolute path or
build timestamp that breaks this is a bug to fix (`--remap-path-prefix` for
Rust, deterministic asset hashing for Vite), not a reason to relax the rule.

*Implementation note (2026-09-05, third): found and fixed. It was the codegen
units.* The release default is sixteen, and rustc codegens a 42k-line crate
across all of them in parallel; the object files it hands the linker were not
the same twice. `flux-testwin`, 622 lines in the same package, fits in one unit,
which is why it was byte-identical on every pass and why the toolchain looked
capable of determinism — it was, on a small enough input. Two links that did not
clean the package were identical for the same reason: the object files survived,
and `/Brepro` already makes `link.exe` deterministic given identical inputs.

Measured at adebb59 with `scripts/repro-check.ps1`, which links as many times as
asked rather than twice. Eight clean links on the default profile gave three
distinct binaries, 5/2/1, differing in 4,478 to 11,700 bytes with the image size
unchanged — a faithful reproduction of the three-from-five below. Eight clean
links with `codegen-units = 1` gave one binary. `incremental = false` is written
down beside it although release already implies it, for the reason `debug = 0`
is written down.

**PA-62's acceptance is met for `flux.exe`**, and the `reproducible` job is a
gate rather than a coin. The cost is a clean link going from about 95s to about
210s; the binary shrinks by 1,809,920 B, so the change pays PA-30 back some of
what it takes from build time. LTO was not needed and was not enabled: one unit
was sufficient, and a second change would have cost more build time for no
measured gain. The path-independence residual is unchanged — `--remap-path-prefix`
is still what would provide it, `trim-paths` is still unstable on 1.98, and the
binary is reproducible without yet being path-independent.

*Implementation note (2026-09-05, second): the gate does not hold, and passes
by luck when it passes.* **Superseded by the note above; kept because it is the
measurement that made the fix findable.** Exercised on a desk for the first time
at 139b6b3:
**five clean links of one commit produced three distinct binaries** (three of
one hash, one each of two others). Every link ran `cargo clean --release -p
flux` then `cargo build --release --locked --bin flux` with no `RUSTFLAGS`,
which is exactly what the job below runs, on the pinned 1.98 toolchain.

What it is not, established by measurement rather than by argument. It is not
the embedded build SHA: every link was at one commit, and a link at a *different*
commit differs in exactly the 78 bytes that SHA and the PE content hash account
for. It is not `build.rs`: every file in `OUT_DIR` (the tauri codegen, the
capability manifests, `resource.rc` and the `resource.lib` that `rc.exe` and
`lib.exe` produce) is byte-identical across the passes that differ. It is not
the frontend bundle, which is byte-identical too, and it is not `/Brepro`
failing: the four bytes that move at offset 0x109 are the content hash following
the content. Two links that do *not* clean the package are reliably identical,
so the difference appears only when the crate is compiled from scratch.

The differing bytes are RIP-relative displacements shifted by eight with the
image size unchanged, which is a data object placed differently rather than a
value written differently. `flux-testwin.exe`, linked from the same crate on the
same passes, is byte-identical every time, so the toolchain is capable of
determinism and something specific to this binary's inputs is not.

The consequence for this requirement is stated plainly: **PA-62's acceptance is
not met**, and CI's `reproducible` job is a coin weighted about three to two
rather than a guarantee. A green run of it is not evidence the build is
reproducible. Recorded in `docs/KNOWN-ISSUES.md`; the root cause is not yet
found and the job is deliberately left in place, because a flaky gate that
sometimes catches a real regression is worth more than a deleted one.

*Implementation note (2026-09-05).* The gate is CI's `reproducible` job and it
covers `flux.exe`. Two settings beyond `SOURCE_DATE_EPOCH` turned out to be
required, and were found by measuring rather than by reading:
`-Clink-arg=/Brepro`, because the MSVC linker writes a wall-clock timestamp into
the PE header, and `debug = 0`, because the PDB signature is a fresh GUID per
link. With those, two builds of the same commit are byte-identical.

**Both live with the build, not with the gate.** `/Brepro` is in
`src-tauri/.cargo/config.toml` and `debug = 0` in `[profile.release]`, so
`cargo tauri build`, a developer's release build and CI all link the same
binary — a flag only the gate passed would have had the gate prove something
about a binary nobody ships. The job consequently sets no `RUSTFLAGS` and fails
if it finds one: cargo replaces the configured `rustflags` with the environment
variable rather than merging them.

That is also what happened to `--remap-path-prefix`. It cannot be written in the
config (there is no `$PWD` there), and cargo's `trim-paths`, which can, is
unstable in the pinned 1.98 toolchain. It was not load-bearing for the
comparison — both builds run in the same workspace and embed the same absolute
path — so it is gone until `trim-paths` stabilises, and the binary is
reproducible without yet being path-independent. Recorded in
`docs/KNOWN-ISSUES.md`.

Three artefacts are outside the gate and stay recorded rather than quietly
dropped. There is no `flux-indexer.exe` in 0.2 and no MSI to double-build, so
WiX's own determinism is untested and lands with signing. The frontend bundle is
covered by the `build` job producing it from content-hashed assets; a second
`npm run build` inside this job would compare Vite against itself on one
machine, which says nothing about a fresh container. `flux-testwin.exe` was
compared and no longer is, deliberately: WS-57's harness is not bundled, so its
bytes are not an artefact anyone receives (03 §9.2).


---

## Non-goals

Recorded so they are not proposed again.

1. **MSIX packaging or Microsoft Store distribution.** Ruled out by the report;
   the yellow-border consequence in §3.3 is accepted as its price.
2. **Any telemetry, analytics, crash reporting service, or "anonymous usage
   statistics" toggle.** §7.4. Not even opt-in. The toggle's existence is itself
   the objection.
3. **Cloud sync of settings, clipboard, or index.** There is no account, no
   server, and no plan for one.
4. **macOS or Linux.** Flux is a Windows product built on Win32 specifics —
   `RegisterHotKey`, UIPI, `uiAccess`, WGC, DPAPI, the MFT. A port is a rewrite.
5. **ARM64 Windows.** x64 only for v1. The dependency chain (`systemicons`, the
   WGC/D3D11 path, `ntfs-reader`) is untested there and the audience is
   overwhelmingly x64. Revisit when there is evidence, not before.
6. **Running the UI as a service, or as a different user.** The UI needs the
   interactive desktop and the user's own token.
7. **A kernel driver or a filter driver, and any low-level keyboard hook other
   than section 04's opt-in snippet-expansion hook.** PA-19.
8. **Elevating the UI, ever** — including a "run as administrator" option for
   power users. It breaks drag-and-drop and it is the thing the whole two-process
   split exists to avoid.
9. **Enterprise policy surface (ADMX templates, per-machine config lockdown).**
   The MSI is GPO-deployable, which is the useful 80%. Policy templates wait for
   a customer who asks.
10. **A shared, machine-wide user configuration.** Config is per-user. Two people
    on one PC get two Fluxes.
11. **Portable / no-install builds.** §2.1.
12. **Virtual desktop control.** The report's clearest trap: undocumented COM
    whose GUIDs change with nearly every Windows update, and PowerToys #58 has
    338 👍 and zero maintainer comments in seven years. This is a platform-level
    ruling and belongs here even though the feature would live in section 03.

---

## Open questions

Only the things a product owner must decide; everything else in this document is
decided.

1. **The legal entity name on the code-signing certificate.** This becomes the
   permanent publisher identity users see in the UAC prompt and the SmartScreen
   dialog, and per PA-16 it cannot be changed later without resetting
   reputation. Needs the owner, and it gates the first signed build.
2. **The update origin.** A domain that will still be under the project's control
   in five years, since it is compiled into the binary and pinned. Also decides
   whether release hosting is GitHub Releases behind that domain or object
   storage.
3. **Whether the `beta` channel is public at 1.0.** The mechanism ships either
   way (§2.6); the question is whether the channel is offered in Settings on day
   one or held back until there is a release cadence to justify it.
4. **Whether the helper is installed by default or offered during setup.**
   *Section 05's OB-3 and OB-4 already specify the "offered" path — requested on
   first use of the Flux index, declining a first-class outcome — so answering
   "unconditional" means amending OB-3, and answering "offered" means amending
   §1.6's install step. The two documents are cross-referenced at both points.*
   The
   MSI can install `FluxIndexer` unconditionally, or present it as a checked
   option with a plain-language explanation ("Flux can index your files itself,
   which is much faster than Windows Search. This needs administrator permission
   once, during install."). Unconditional is simpler and the fallback ladder
   means the choice is reversible; offering it is more honest about the one
   elevated component. This is a trust-positioning call, not an engineering one.
