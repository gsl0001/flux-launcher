//! Audio output and input switching by name (spec 04, AU-1 … AU-6).
//!
//! `actions.rs` already reaches Core Audio for volume and mic mute. This file
//! adds the two things it does not do: *enumerating* every active endpoint, and
//! *setting* which one is the default.
//!
//! Enumeration is documented and dull. Setting a default is neither: Windows
//! has never shipped a public API for it, and the only way anything — Windows'
//! own Settings page included — does it is `IPolicyConfig`, an undocumented COM
//! interface Microsoft is free to remove. So every path here is written twice:
//! once for the machine where the interface answers, and once for the machine
//! where it does not, where Flux stops pretending and hands the user
//! `ms-settings:sound` instead of a button that silently does nothing (AU-2).
//!
//! The COM is confined to the bottom of the file. Everything above it — which
//! roles are set and in what order, what a partial failure reads as, what the
//! cycle hotkey picks next — is pure and unit-tested without a sound card.
//!
//! What is *not* here: AU-4's minimum query length and AU-2's "which row does
//! this become" rule. Both once had a Rust copy alongside the TypeScript one in
//! `src/lib/sources/actions.ts`, and neither had a caller — the pool is built in
//! the frontend, so the frontend is the only place that can enforce them. Two
//! statements of one rule, one of them unreachable, is a rule that drifts. The
//! backend answers `switching_available` and stops there; `actions.ts` decides
//! what that means for a row.

use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

// The policy-config bindings ride on `windows` 0.61 while the rest of Flux is
// on 0.62, so its types are named through this alias rather than the plain
// `windows::` path used everywhere else in the crate. Two versions of the same
// crate coexist happily; confusing one for the other at a call site does not.
#[cfg(windows)]
use windows_pc as wpc;

/// Which way the audio flows. Serialised lowercase because the frontend reads
/// it as a discriminant, not as prose.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    Render,
    Capture,
}

/// The three default-device slots Windows keeps. They are independent, which is
/// the whole reason AU-3 exists: setting one and not the others is what makes a
/// switch look broken.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Console,
    Multimedia,
    Communications,
}

impl Role {
    /// Canonical order, and the order `apply_roles` calls them in. `eConsole`
    /// first because it is the one that moves system sounds, so a switch that
    /// dies half way through has at least moved the audible half.
    pub const ALL: [Role; 3] = [Role::Console, Role::Multimedia, Role::Communications];

    /// What the user is told this role covers. Role names are Microsoft's
    /// vocabulary, not anybody else's, so the strip never uses them raw.
    pub fn label(self) -> &'static str {
        match self {
            Role::Console => "system sounds",
            Role::Multimedia => "media",
            Role::Communications => "calls",
        }
    }
}

/// The roles a switch sets. `keep_comms` is AU-3's `audio_keep_comms_device`:
/// a headset stays the meeting device while everything else moves.
pub fn roles_for(keep_comms: bool) -> Vec<Role> {
    if keep_comms {
        vec![Role::Console, Role::Multimedia]
    } else {
        Role::ALL.to_vec()
    }
}

/// One active endpoint, exactly the shape AU-1 specifies.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub struct AudioEndpoint {
    /// The `IMMDevice` id. Stable across reboots and across renames, which is
    /// why it and not the name is the frecency key (SI-18).
    pub id: String,
    /// `PKEY_Device_FriendlyName` — "Speakers (Realtek(R) Audio)".
    pub name: String,
    /// `PKEY_DeviceInterface_FriendlyName` — the adapter, shown as a subtitle.
    pub adapter: String,
    pub direction: Direction,
    pub default_console: bool,
    pub default_multimedia: bool,
    pub default_communications: bool,
}

/// What `list_audio_devices` answers with.
///
/// The availability bit rides along with the list rather than living in its own
/// command because every caller that wants one wants the other: the rows are
/// drawn differently depending on it (AU-2).
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub struct AudioDevices {
    pub endpoints: Vec<AudioEndpoint>,
    pub switching_available: bool,
}

/// The message AU-2 puts in Settings when the interface is gone.
pub const UNSUPPORTED_MESSAGE: &str =
    "Your version of Windows does not let Flux change the default audio device.";

/// Where an endpoint row goes instead, on such a machine.
pub const SOUND_SETTINGS_URI: &str = "ms-settings:sound";

/// The outcome of one switch attempt. A tagged union rather than
/// `Result<(), String>` because AU-3's partial success is neither success nor
/// failure and the user has to be told which half took.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum SwitchOutcome {
    /// Every requested role took.
    Switched { device: String, roles: Vec<Role> },
    /// Some roles took and some did not — the confusing state AU-3 refuses to
    /// leave silent. `message` names both halves.
    Partial {
        device: String,
        applied: Vec<Role>,
        failed: Vec<Role>,
        message: String,
    },
    /// Nothing took.
    Failed { device: String, message: String },
    /// The endpoint vanished between the listing and the click.
    Gone { device: String, message: String },
    /// `IPolicyConfig` is not on this machine. The row opens Settings instead.
    Unsupported { message: String, open_uri: String },
}

impl SwitchOutcome {
    /// The AU-2 degraded answer. Not a failure — nothing has gone wrong, Flux
    /// simply is not the thing that can do this here.
    pub fn unsupported() -> Self {
        SwitchOutcome::Unsupported {
            message: UNSUPPORTED_MESSAGE.into(),
            open_uri: SOUND_SETTINGS_URI.into(),
        }
    }
}

/// The one thing `IPolicyConfig` is used for, behind a trait so the ordering and
/// partial-failure rules above can be tested without COM (AU-3's acceptance).
pub trait PolicyConfig {
    fn set_default_endpoint(&self, device_id: &str, role: Role) -> Result<(), String>;
}

/// AU-3, entire. Roles are always attempted in `Role::ALL` order regardless of
/// the order the caller listed them, because a half-applied switch is more
/// survivable when the audible role went first.
pub fn apply_roles<P: PolicyConfig>(
    policy: &P,
    device_id: &str,
    device_name: &str,
    roles: &[Role],
) -> SwitchOutcome {
    let wanted: Vec<Role> = Role::ALL
        .iter()
        .copied()
        .filter(|r| roles.contains(r))
        .collect();

    let mut applied = Vec::new();
    let mut failed = Vec::new();
    let mut first_error: Option<String> = None;

    for role in wanted {
        match policy.set_default_endpoint(device_id, role) {
            Ok(()) => applied.push(role),
            Err(e) => {
                failed.push(role);
                first_error.get_or_insert(e);
            }
        }
    }

    let device = device_name.to_string();
    match (applied.is_empty(), failed.is_empty()) {
        // Nothing was asked for. Treated as done rather than as an error: the
        // caller that passes an empty list has already decided nothing moves.
        (true, true) => SwitchOutcome::Switched {
            device,
            roles: Vec::new(),
        },
        (false, true) => SwitchOutcome::Switched {
            device,
            roles: applied,
        },
        (true, false) => SwitchOutcome::Failed {
            message: format!(
                "{device} could not be made the default device: {}",
                first_error.unwrap_or_else(|| "the request was refused".into())
            ),
            device,
        },
        (false, false) => {
            let message = format!(
                "{device} is now the device for {}, but not for {}: {}",
                join_labels(&applied),
                join_labels(&failed),
                first_error.unwrap_or_else(|| "the request was refused".into())
            );
            SwitchOutcome::Partial {
                device,
                applied,
                failed,
                message,
            }
        }
    }
}

/// "system sounds and media", "calls" — an English list, because this ends up
/// in a sentence the user reads.
fn join_labels(roles: &[Role]) -> String {
    let labels: Vec<&str> = roles.iter().map(|r| r.label()).collect();
    match labels.split_last() {
        None => "nothing".into(),
        Some((last, [])) => (*last).to_string(),
        Some((last, rest)) => format!("{} and {last}", rest.join(", ")),
    }
}

// ---------------------------------------------------------------------------
// AU-2 — the capability probe
// ---------------------------------------------------------------------------

/// What the probe found, once, at startup.
///
/// Cached because the answer is a property of the Windows build and cannot
/// change while the process runs, and because the question costs a COM
/// round-trip that AU-2 keeps off the show path — `init` runs it from `setup`,
/// so by the time the first query is typed the answer is already here.
static PROBE: OnceLock<Probe> = OnceLock::new();

/// The probe's result, kept whole rather than as a bool, because the *reason*
/// is the thing AU-2 wants in Diagnostics: "a future breakage is diagnosable
/// from a screenshot" needs the HRESULT text, not a red cross.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Probe {
    pub available: bool,
    /// `None` when the interface answered.
    pub error: Option<String>,
}

/// The probe, with the COM call injected so both answers are testable.
///
/// It creates the object and immediately drops it — the point is only whether
/// the class is registered, and holding a reference to an undocumented object
/// for the life of the process is a liability with no upside.
pub fn probe_with(create: impl FnOnce() -> Result<(), String>) -> Probe {
    match create() {
        Ok(()) => Probe {
            available: true,
            error: None,
        },
        Err(error) => Probe {
            available: false,
            error: Some(error),
        },
    }
}

/// What Settings → Diagnostics renders for the audio half (AU-2). T11 draws it;
/// this is the whole of what it needs.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub struct AudioDiagnostics {
    pub switching_available: bool,
    /// The HRESULT message from the failed probe, when there was one.
    pub probe_error: Option<String>,
    /// The build the probe ran on. An `IPolicyConfig` that disappears will do
    /// so at a particular build, and this is the number that identifies it.
    pub windows_build: u32,
    pub endpoint_count: usize,
}

// ---------------------------------------------------------------------------
// AU-5 — the cycle
// ---------------------------------------------------------------------------

/// The next render endpoint the cycle hotkey should move to, or `None` when
/// cycling would be a no-op.
///
/// Favourites win when any of them is still connected; otherwise enumeration
/// order. A favourite that is not in `active` is *skipped*, never pruned — the
/// device may be a dock the user plugs in every morning.
pub fn next_render_id(
    active: &[String],
    favourites: &[String],
    current: Option<&str>,
) -> Option<String> {
    let from_favourites: Vec<&String> =
        favourites.iter().filter(|id| active.contains(id)).collect();
    let candidates: Vec<&String> = if from_favourites.is_empty() {
        active.iter().collect()
    } else {
        from_favourites
    };

    // One device, or none, is not a cycle. AU-5 is explicit that this is
    // silence rather than a self-switch with a balloon claiming a change.
    if candidates.len() < 2 {
        return None;
    }

    let next = match current.and_then(|c| candidates.iter().position(|id| id.as_str() == c)) {
        Some(i) => candidates[(i + 1) % candidates.len()],
        // The current default is not in the cycle at all (it is not a
        // favourite). Entering the cycle at its head is the least surprising
        // move.
        None => candidates[0],
    };
    Some(next.clone())
}

// ---------------------------------------------------------------------------
// The live COM half
// ---------------------------------------------------------------------------

#[cfg(windows)]
mod live {
    use super::*;
    use windows::core::{IUnknown, Interface, GUID, PWSTR};
    use windows::Win32::Devices::FunctionDiscovery::{
        PKEY_DeviceInterface_FriendlyName, PKEY_Device_FriendlyName,
    };
    use windows::Win32::Foundation::PROPERTYKEY;
    use windows::Win32::Media::Audio::{
        eCapture, eCommunications, eConsole, eMultimedia, eRender, EDataFlow, ERole, IMMDevice,
        IMMDeviceEnumerator, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
    };
    use windows::Win32::System::Com::StructuredStorage::PropVariantClear;
    use windows::Win32::System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_ALL, STGM_READ};
    use windows::Win32::System::Variant::VT_LPWSTR;

    use crate::actions::ComGuard;

    /// The 0.61 `ERole` the policy-config bindings want. Kept as its own
    /// function so the version split has exactly one crossing point.
    fn policy_role(role: Role) -> wpc::Win32::Media::Audio::ERole {
        match role {
            Role::Console => wpc::Win32::Media::Audio::eConsole,
            Role::Multimedia => wpc::Win32::Media::Audio::eMultimedia,
            Role::Communications => wpc::Win32::Media::Audio::eCommunications,
        }
    }

    /// Reads one string property, or an empty string. A device with no
    /// interface name is odd but not a reason to drop it from the list, so
    /// every failure here is absence rather than an error.
    ///
    /// The property store hands back a `PROPVARIANT` the caller owns; it is
    /// cleared on every path, including the one where the variant turned out
    /// not to hold a string at all.
    ///
    /// # Safety
    ///
    /// `key` must point to a valid `PROPERTYKEY` for the duration of the call.
    /// Every caller passes `&PKEY_…`, a `'static` constant.
    unsafe fn string_property(device: &IMMDevice, key: *const PROPERTYKEY) -> String {
        let Ok(store) = device.OpenPropertyStore(STGM_READ) else {
            return String::new();
        };
        let Ok(mut value) = store.GetValue(key) else {
            return String::new();
        };
        // SAFETY: reading `pwszVal` out of the PROPVARIANT union is sound only
        // for the variant the tag says it holds, which is what the `VT_LPWSTR`
        // check establishes. `PWSTR::to_string` then requires the pointer be
        // valid up to its NUL, which the property store guarantees for a
        // string variant it just filled in.
        let text = if value.Anonymous.Anonymous.vt == VT_LPWSTR {
            value
                .Anonymous
                .Anonymous
                .Anonymous
                .pwszVal
                .to_string()
                .unwrap_or_default()
        } else {
            String::new()
        };
        // SAFETY: `value` was filled in by `GetValue` and is owned by this
        // frame; clearing it exactly once, here, on both the string and
        // non-string paths, is the documented way to release it. Nothing reads
        // it afterwards.
        let _ = PropVariantClear(&mut value);
        text
    }

    /// The endpoint id, freeing the buffer COM allocated for it — the same
    /// ownership rule as `packaged::display_name`.
    unsafe fn device_id(device: &IMMDevice) -> Option<String> {
        let raw: PWSTR = device.GetId().ok()?;
        if raw.is_null() {
            return None;
        }
        // SAFETY: `GetId` hands back a NUL-terminated buffer this frame now
        // owns. It is read before the free and never after, and the free
        // happens on both the decoded and the undecodable path — `to_string`'s
        // `Result` is discarded into an `Option` rather than propagated with
        // `?`, precisely so it cannot skip the `CoTaskMemFree` below.
        let text = raw.to_string().ok();
        CoTaskMemFree(Some(raw.0 as *const _));
        text
    }

    /// The current default for one role and direction, or `None` when there is
    /// none — a machine with no microphone is normal.
    ///
    /// # Safety
    ///
    /// Inherits `device_id`'s: nothing more than a live enumerator.
    unsafe fn default_id(
        enumerator: &IMMDeviceEnumerator,
        flow: EDataFlow,
        role: ERole,
    ) -> Option<String> {
        enumerator
            .GetDefaultAudioEndpoint(flow, role)
            .ok()
            .and_then(|d| device_id(&d))
    }

    /// # Safety
    ///
    /// Inherits `string_property`'s and `device_id`'s.
    unsafe fn collect(
        enumerator: &IMMDeviceEnumerator,
        flow: EDataFlow,
        direction: Direction,
        out: &mut Vec<AudioEndpoint>,
    ) -> windows::core::Result<()> {
        let console = default_id(enumerator, flow, eConsole);
        let multimedia = default_id(enumerator, flow, eMultimedia);
        let communications = default_id(enumerator, flow, eCommunications);

        let collection = enumerator.EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE)?;
        for i in 0..collection.GetCount()? {
            let device = collection.Item(i)?;
            // Without an id there is nothing to key, rank or switch to, so the
            // row would be decoration. Skipped rather than shown.
            let Some(id) = device_id(&device) else {
                continue;
            };
            out.push(AudioEndpoint {
                default_console: console.as_deref() == Some(id.as_str()),
                default_multimedia: multimedia.as_deref() == Some(id.as_str()),
                default_communications: communications.as_deref() == Some(id.as_str()),
                name: string_property(&device, &PKEY_Device_FriendlyName),
                adapter: string_property(&device, &PKEY_DeviceInterface_FriendlyName),
                direction,
                id,
            });
        }
        Ok(())
    }

    /// Every active endpoint, both directions. AU-1's "a machine with no audio
    /// device returns an empty list rather than an error" is why the per-flow
    /// failures are swallowed: only failing to reach the enumerator at all is
    /// an error.
    /// It takes its own apartment: `list_endpoints` is called both from inside
    /// `on_apartment` and — through `cached_endpoints` — from `audio_diagnostics`,
    /// which is not COM work otherwise. A nested `CoInitializeEx` in the same
    /// mode returns `S_FALSE` and is refcounted, so the inner guard's
    /// `CoUninitialize` leaves an outer apartment standing.
    pub fn list_endpoints() -> Result<Vec<AudioEndpoint>, String> {
        let _com = ComGuard::new();
        // SAFETY: every call below is made on the thread whose apartment
        // `_com` is holding open, and it outlives the enumerator and every
        // device the two `collect` calls touch. `collect`'s own preconditions
        // are satisfied by handing it a live enumerator.
        unsafe {
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                    .map_err(|e| format!("could not reach the audio service: {e}"))?;
            let mut out = Vec::new();
            let _ = collect(&enumerator, eRender, Direction::Render, &mut out);
            let _ = collect(&enumerator, eCapture, Direction::Capture, &mut out);
            Ok(out)
        }
    }

    /// Runs `work` on a blocking thread that owns a COM apartment for all of
    /// it, mirroring `toggles::on_apartment`.
    ///
    /// This is not a convenience. `IPolicyConfig` is created per role write, so
    /// a switch is three `CoCreateInstance` calls; without an apartment that
    /// spans them, every one returns `CO_E_NOTINITIALIZED` and the switch fails
    /// on a machine the startup probe called capable. The probe runs in its own
    /// apartment and tears it down, and `cached_endpoints` on a hit does no COM
    /// at all — so there is nothing keeping one alive between the two, and
    /// Tauri's command threads have none of their own.
    ///
    /// No multithreaded-apartment check, unlike `media` and `toggles`: nothing
    /// here awaits a WinRT completion, so a single-threaded apartment serves
    /// these synchronous calls perfectly well. That matches `actions.rs`, which
    /// has taken the same view of the same audio interfaces since the volume
    /// slider shipped.
    pub async fn on_apartment<T, F>(work: F) -> Result<T, String>
    where
        F: FnOnce() -> Result<T, String> + Send + 'static,
        T: Send + 'static,
    {
        tauri::async_runtime::spawn_blocking(move || {
            let _com = ComGuard::new();
            work()
        })
        .await
        .unwrap_or_else(|e| Err(format!("the audio worker went away: {e}")))
    }

    /// The real `IPolicyConfig`, created per switch. Creation is microseconds
    /// and the object is undocumented; there is no reason to hold one.
    ///
    /// The caller must already be in an apartment — see `on_apartment`.
    pub struct RealPolicy;

    impl PolicyConfig for RealPolicy {
        fn set_default_endpoint(&self, device_id: &str, role: Role) -> Result<(), String> {
            let wide: Vec<u16> = device_id.encode_utf16().chain(std::iter::once(0)).collect();
            // SAFETY: `create_policy_raw` returns a pointer carrying one
            // reference, which `from_raw` consumes — `policy` owns it and
            // releases it at the end of this block, so the count balances. The
            // `PCWSTR` borrows `wide`, which is NUL-terminated by construction
            // and outlives the call it is passed to.
            unsafe {
                let policy: com_policy_config::IPolicyConfig =
                    wpc::core::Interface::from_raw(create_policy_raw()?);
                policy
                    .SetDefaultEndpoint(wpc::core::PCWSTR(wide.as_ptr()), policy_role(role))
                    .map_err(|e| e.message())
            }
        }
    }

    /// `CoCreateInstance` for the policy-config class, returning the raw
    /// pointer so the two `windows` versions never have to agree on a type.
    ///
    /// Also the AU-2 probe: this succeeding *is* the capability. Creating the
    /// object through the 0.62 bindings and handing the raw interface pointer
    /// to the 0.61 wrapper is safe because an interface pointer is an interface
    /// pointer — the vtable is the ABI, and the ABI has not moved.
    ///
    /// # Safety
    ///
    /// The caller must be in a COM apartment, and **owns one reference** on the
    /// returned pointer. Exactly two callers exist and each consumes it through
    /// `Interface::from_raw`: `RealPolicy::set_default_endpoint`, which uses the
    /// object, and `probe`, which drops it immediately. Losing the pointer
    /// without doing one of those leaks the object.
    unsafe fn create_policy_raw() -> Result<*mut std::ffi::c_void, String> {
        let unknown: IUnknown = CoCreateInstance(&POLICY_CONFIG_CLSID, None, CLSCTX_ALL)
            .map_err(|e| format!("the audio policy service is unavailable: {}", e.message()))?;
        let mut raw = std::ptr::null_mut();
        // SAFETY: `query` writes an AddRef'd interface pointer into `raw` on
        // success and leaves it null otherwise, so the `?` below can neither
        // hand back a dangling pointer nor leak a reference. The `unknown`
        // released at the end of this frame is a different reference from the
        // one handed out.
        unknown
            .query(&IPOLICY_CONFIG_IID, &mut raw)
            .ok()
            .map_err(|e| format!("this build has no IPolicyConfig: {}", e.message()))?;
        Ok(raw)
    }

    /// Both GUIDs are restated against the 0.62 bindings rather than converted
    /// from `com_policy_config`'s, so the constant a `CoCreateInstance` call
    /// sees is spelled in the same crate as the call.
    const POLICY_CONFIG_CLSID: GUID = GUID::from_u128(0x870af99c_171d_4f9e_af0d_e63df40c2bc9);
    const IPOLICY_CONFIG_IID: GUID = GUID::from_u128(0xf8679f50_850a_41cf_9c72_430f290290c8);

    /// AU-2's startup probe: create it once, release it, remember the answer.
    ///
    /// Called through a `OnceLock`, so the log line below is printed exactly
    /// once per process however many times the config is saved.
    pub fn probe() -> Probe {
        let _com = ComGuard::new();
        // SAFETY: `_com` holds this thread's apartment open across both calls.
        // `create_policy_raw`'s reference is consumed by `from_raw`, and the
        // wrapper releases it when it drops at the end of the closure — which
        // is the whole point: the probe asks whether the class is registered,
        // and holding an undocumented object for the life of the process would
        // be a liability with nothing to show for it.
        let probe = super::probe_with(|| unsafe {
            let raw = create_policy_raw()?;
            let _released: com_policy_config::IPolicyConfig = wpc::core::Interface::from_raw(raw);
            Ok(())
        });
        if !probe.available {
            // Until T11 draws the Diagnostics page this is where the answer is
            // legible; `audio_diagnostics` is the same fact, structured.
            tracing::warn!(
                "flux: build {} has no IPolicyConfig, so Flux cannot change the default audio device ({})",
                windows_build(),
                probe.error.as_deref().unwrap_or("no reason given"),
            );
        }
        probe
    }

    /// The build number, for Diagnostics.
    ///
    /// `RtlGetVersion` rather than `GetVersionExW`, which lies to a process
    /// with no compatibility manifest and reports 6.2 forever — precisely the
    /// number that would make a future `IPolicyConfig` breakage undiagnosable.
    pub fn windows_build() -> u32 {
        use windows::Wdk::System::SystemServices::RtlGetVersion;
        use windows::Win32::System::SystemInformation::OSVERSIONINFOW;

        let mut info = OSVERSIONINFOW {
            dwOSVersionInfoSize: std::mem::size_of::<OSVERSIONINFOW>() as u32,
            ..Default::default()
        };
        // SAFETY: `RtlGetVersion` fills in the caller's `OSVERSIONINFOW` and
        // reads nothing but `dwOSVersionInfoSize`, which is set above to the
        // size of the struct actually passed. `info` is a live local for the
        // whole call and is read only after it returns.
        if unsafe { RtlGetVersion(&mut info) }.is_ok() {
            info.dwBuildNumber
        } else {
            0
        }
    }
}

#[cfg(windows)]
pub use live::{list_endpoints, on_apartment, windows_build, RealPolicy};

/// The probe's answer, running it if `init` somehow did not.
///
/// AU-2 wants the COM round-trip off the show path, and `init` is what keeps it
/// there. The lazy fallback stays because a command must never be the thing
/// that discovers startup did not run — that would cost one keystroke, once,
/// rather than failing.
pub fn probe_result() -> &'static Probe {
    #[cfg(windows)]
    {
        PROBE.get_or_init(live::probe)
    }
    #[cfg(not(windows))]
    {
        PROBE.get_or_init(|| Probe {
            available: false,
            error: Some("audio switching is a Windows feature".into()),
        })
    }
}

/// Whether this build of Windows lets Flux change the default device (AU-2).
pub fn switching_available() -> bool {
    probe_result().available
}

// ---------------------------------------------------------------------------
// Settings, seeded from the config at startup (AU-3, AU-5)
// ---------------------------------------------------------------------------

/// A `Mutex` read once per command rather than a `config::load` per command:
/// switching devices sits behind a hotkey, and putting a JSON read between the
/// keypress and the sound moving is a cost with nothing to show for it.
static SETTINGS: Mutex<AudioSettings> = Mutex::new(AudioSettings::new());

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AudioSettings {
    /// AU-3's `audio_keep_comms_device`.
    pub keep_comms_device: bool,
    /// AU-5's `audio_favourites`, in cycle order.
    pub favourites: Vec<String>,
}

impl AudioSettings {
    const fn new() -> Self {
        AudioSettings {
            keep_comms_device: false,
            favourites: Vec::new(),
        }
    }
}

/// Takes the settings lock, stepping over poisoning — the same reasoning as
/// `lib::lock_hotkeys`. There is no invariant here a panic could half-write,
/// and refusing the data would leave audio switching broken for the session.
fn settings() -> AudioSettings {
    SETTINGS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone()
}

/// Called from `setup`, and again whenever Settings writes a new config.
///
/// Two jobs, both of which have to happen before the first showing: seed the
/// AU-3/AU-5 settings, and run the AU-2 probe here rather than on whichever
/// keystroke reaches it first.
pub fn init(keep_comms_device: bool, favourites: Vec<String>) {
    {
        let mut guard = SETTINGS
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = AudioSettings {
            keep_comms_device,
            favourites,
        };
    }

    // Forces the AU-2 probe on the first call — which is `setup`, so the COM
    // round-trip is off the show path. Every later call is a `OnceLock` read,
    // which is why `set_config` can call this on every save. The probe logs its
    // own failure, once, from inside the lock.
    let _ = probe_result();
}

/// The build number, or 0 off Windows.
pub fn build_number() -> u32 {
    #[cfg(windows)]
    {
        windows_build()
    }
    #[cfg(not(windows))]
    {
        0
    }
}

// ---------------------------------------------------------------------------
// AU-1's 5 s enumeration cache
// ---------------------------------------------------------------------------

/// The budget table: "cached for 5 s", because enumeration is a COM round-trip
/// and the overlay asks for it on every showing.
const ENDPOINT_CACHE_TTL: Duration = Duration::from_secs(5);

static ENDPOINT_CACHE: Mutex<Option<(Instant, Vec<AudioEndpoint>)>> = Mutex::new(None);

/// The endpoint list, enumerated at most once every five seconds.
///
/// A switch drops the cache rather than waiting the five out: the default-role
/// flags it carries are exactly what a switch changes, and a stale "Currently
/// default" on the row you just pressed is the one wrong answer a user is
/// guaranteed to be looking at.
/// The lock is taken twice and held across neither the COM enumeration nor the
/// `?` that a failed one returns through. Two threads that both miss will both
/// enumerate, and the second store wins — which is a duplicated COM call once
/// every five seconds at worst, and cheaper than the alternative: a mutex held
/// across a cross-process call, where one blocked enumeration would block every
/// other caller and a failure would carry the guard out through the `?`.
pub fn cached_endpoints() -> Result<Vec<AudioEndpoint>, String> {
    let fresh = {
        let guard = ENDPOINT_CACHE
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.as_ref().and_then(|(at, endpoints)| {
            (at.elapsed() < ENDPOINT_CACHE_TTL).then(|| endpoints.clone())
        })
    };
    if let Some(endpoints) = fresh {
        return Ok(endpoints);
    }

    let endpoints = list_endpoints()?;
    *ENDPOINT_CACHE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) =
        Some((Instant::now(), endpoints.clone()));
    Ok(endpoints)
}

pub fn invalidate_endpoint_cache() {
    *ENDPOINT_CACHE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/// AU-1. Every active endpoint, plus whether switching works here at all.
#[tauri::command(async)]
pub fn list_audio_devices() -> Result<AudioDevices, String> {
    Ok(AudioDevices {
        endpoints: cached_endpoints()?,
        switching_available: switching_available(),
    })
}

/// AU-2. What Settings → Diagnostics shows for the audio half.
#[tauri::command(async)]
pub fn audio_diagnostics() -> Result<AudioDiagnostics, String> {
    let probe = probe_result();
    Ok(AudioDiagnostics {
        switching_available: probe.available,
        probe_error: probe.error.clone(),
        windows_build: build_number(),
        // Counted rather than listed: Diagnostics is a screenshot somebody
        // pastes into an issue, and device names are the user's hardware.
        endpoint_count: cached_endpoints().map(|e| e.len()).unwrap_or(0),
    })
}

/// AU-2, AU-3. `roles` omitted follows `audio_keep_comms_device`; the caller
/// passes an explicit list for the "set as the communications device" family.
///
/// The whole switch — the enumeration that finds the device and all three role
/// writes — happens inside one apartment. `IPolicyConfig` is created per role,
/// so without that, each `CoCreateInstance` lands on a Tauri worker thread that
/// has never called `CoInitializeEx` and comes back `CO_E_NOTINITIALIZED`.
#[tauri::command]
pub async fn set_default_audio_device(
    id: String,
    roles: Option<Vec<Role>>,
) -> Result<SwitchOutcome, String> {
    if !switching_available() {
        return Ok(SwitchOutcome::unsupported());
    }

    on_apartment(move || {
        let endpoints = cached_endpoints()?;
        let Some(endpoint) = endpoints.into_iter().find(|e| e.id == id) else {
            // The failure table's first row: listed a moment ago, unplugged
            // since. The cache is dropped first, so the list the user is
            // looking at refreshes rather than repeating the missing device.
            invalidate_endpoint_cache();
            return Ok(SwitchOutcome::Gone {
                message: "That device is no longer connected.".into(),
                device: id,
            });
        };

        let roles = roles.unwrap_or_else(|| roles_for(settings().keep_comms_device));
        let outcome = apply_roles(&RealPolicy, &endpoint.id, &endpoint.name, &roles);
        invalidate_endpoint_cache();
        Ok(outcome)
    })
    .await
}

/// What the cycle hotkey did. `None` when there was nothing to cycle to — a
/// single-device machine stays silent rather than announcing a change it did
/// not make (AU-5).
#[tauri::command]
pub async fn cycle_output_device(app: tauri::AppHandle) -> Result<Option<SwitchOutcome>, String> {
    if !switching_available() {
        return Ok(Some(SwitchOutcome::unsupported()));
    }

    // Same apartment for the enumeration and the writes, per
    // `set_default_audio_device`. The announcement is not COM and happens after
    // the worker has given its thread back.
    let outcome = on_apartment(|| {
        let endpoints = cached_endpoints()?;
        let render: Vec<&AudioEndpoint> = endpoints
            .iter()
            .filter(|e| e.direction == Direction::Render)
            .collect();
        let ids: Vec<String> = render.iter().map(|e| e.id.clone()).collect();
        let current = render
            .iter()
            .find(|e| e.default_console)
            .map(|e| e.id.as_str());

        let Some(next) = next_render_id(&ids, &settings().favourites, current) else {
            return Ok(None);
        };
        let target = render
            .iter()
            .find(|e| e.id == next)
            .expect("next_render_id only ever returns an id it was given");
        let outcome = apply_roles(
            &RealPolicy,
            &target.id,
            &target.name,
            &roles_for(settings().keep_comms_device),
        );
        invalidate_endpoint_cache();
        Ok(Some(outcome))
    })
    .await?;

    if let Some(SwitchOutcome::Switched { device, .. }) = &outcome {
        announce(&app, device);
    }
    Ok(outcome)
}

/// The name of the new device, where a user who is not looking at the overlay
/// can see it (AU-5's "fires a tray balloon naming the new device").
///
/// Three surfaces, and the first of them is the balloon the requirement asked
/// for: `tauri-plugin-notification` is installed, so a switch announces itself
/// over whatever the user is doing and stays in the Action Centre. The tray
/// tooltip is the durable half — hover the icon and it says which device is
/// live — and the `flux://notice` event is the transient one the frontend
/// renders through the same strip as every other notice. The overlay is not
/// summoned by any of the three, which is the point of the hotkey.
///
/// `notices::raise` is deliberately not used, although it fires the same
/// balloon: it also *queues* its message for the next showing, and a device the
/// user switched to twenty minutes ago is not something to greet them with when
/// they next open the launcher. A switch is news now and nothing later.
fn announce(app: &tauri::AppHandle, device: &str) {
    use tauri::Emitter;

    let message = format!("Output: {device}");
    crate::notices::balloon(app, crate::notices::BALLOON_TITLE, &message);
    crate::notices::set_tooltip(app, &message);
    let _ = app.emit("flux://notice", message);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    /// Records every call and answers from a script, so the ordering and
    /// partial-failure rules can be asserted without a sound card.
    struct FakePolicy {
        calls: RefCell<Vec<(String, Role)>>,
        fail: Vec<Role>,
    }

    impl FakePolicy {
        fn new(fail: &[Role]) -> Self {
            FakePolicy {
                calls: RefCell::new(Vec::new()),
                fail: fail.to_vec(),
            }
        }
        fn roles_called(&self) -> Vec<Role> {
            self.calls.borrow().iter().map(|(_, r)| *r).collect()
        }
    }

    impl PolicyConfig for FakePolicy {
        fn set_default_endpoint(&self, device_id: &str, role: Role) -> Result<(), String> {
            self.calls.borrow_mut().push((device_id.into(), role));
            if self.fail.contains(&role) {
                Err("the device is not present".into())
            } else {
                Ok(())
            }
        }
    }

    #[test]
    fn all_three_roles_are_set_in_order_by_default() {
        let policy = FakePolicy::new(&[]);
        let outcome = apply_roles(&policy, "{0.0.0}", "Headphones", &roles_for(false));
        assert_eq!(
            policy.roles_called(),
            vec![Role::Console, Role::Multimedia, Role::Communications]
        );
        assert!(matches!(outcome, SwitchOutcome::Switched { .. }));
    }

    #[test]
    fn keeping_the_comms_device_sets_two() {
        let policy = FakePolicy::new(&[]);
        apply_roles(&policy, "{0.0.0}", "Speakers", &roles_for(true));
        assert_eq!(
            policy.roles_called(),
            vec![Role::Console, Role::Multimedia],
            "eCommunications must be left alone"
        );
    }

    #[test]
    fn roles_are_applied_in_canonical_order_whatever_order_they_arrive_in() {
        let policy = FakePolicy::new(&[]);
        apply_roles(
            &policy,
            "{0.0.0}",
            "Speakers",
            &[Role::Communications, Role::Multimedia, Role::Console],
        );
        assert_eq!(
            policy.roles_called(),
            vec![Role::Console, Role::Multimedia, Role::Communications]
        );
    }

    #[test]
    fn a_partial_failure_names_which_roles_took_effect() {
        let policy = FakePolicy::new(&[Role::Communications]);
        let outcome = apply_roles(&policy, "{0.0.0}", "Arctis Nova", &Role::ALL);
        match outcome {
            SwitchOutcome::Partial {
                device,
                applied,
                failed,
                message,
            } => {
                assert_eq!(device, "Arctis Nova");
                assert_eq!(applied, vec![Role::Console, Role::Multimedia]);
                assert_eq!(failed, vec![Role::Communications]);
                assert!(message.contains("Arctis Nova"), "{message}");
                assert!(message.contains("system sounds"), "{message}");
                assert!(message.contains("calls"), "{message}");
                assert!(message.contains("not present"), "{message}");
            }
            other => panic!("expected a partial failure, got {other:?}"),
        }
    }

    #[test]
    fn a_total_failure_is_a_failure_not_a_partial() {
        let policy = FakePolicy::new(&Role::ALL);
        let outcome = apply_roles(&policy, "{0.0.0}", "Speakers", &Role::ALL);
        match outcome {
            SwitchOutcome::Failed { device, message } => {
                assert_eq!(device, "Speakers");
                assert!(message.contains("Speakers"), "{message}");
            }
            other => panic!("expected a failure, got {other:?}"),
        }
    }

    #[test]
    fn the_capability_probe_believes_the_com_call_both_ways() {
        assert_eq!(
            probe_with(|| Ok(())),
            Probe {
                available: true,
                error: None
            }
        );
        assert_eq!(
            probe_with(|| Err("class not registered".into())),
            Probe {
                available: false,
                // AU-2 wants a future breakage diagnosable from a screenshot,
                // which means keeping the reason and not just the verdict.
                error: Some("class not registered".into())
            }
        );
    }

    #[test]
    fn init_seeds_the_settings_the_commands_read() {
        // AU-3 and AU-5's config, read once rather than per command.
        init(true, vec!["{fav}".into()]);
        let read = settings();
        assert!(read.keep_comms_device);
        assert_eq!(read.favourites, vec!["{fav}".to_string()]);
        assert_eq!(
            roles_for(read.keep_comms_device),
            vec![Role::Console, Role::Multimedia]
        );

        init(false, Vec::new());
        assert_eq!(roles_for(settings().keep_comms_device), Role::ALL.to_vec());
    }

    #[test]
    fn the_degraded_answer_points_at_windows_own_page() {
        // AU-2. What the pool does with this — drop the rows, and make `/audio`
        // a link — is `actions.ts`'s, and tested there. What the backend owes
        // it is this outcome, with the URI to send the user to.
        match SwitchOutcome::unsupported() {
            SwitchOutcome::Unsupported { message, open_uri } => {
                assert_eq!(open_uri, "ms-settings:sound");
                assert!(message.contains("does not let Flux"), "{message}");
            }
            other => panic!("expected unsupported, got {other:?}"),
        }
    }

    fn ids(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn the_cycle_wraps_through_enumeration_order() {
        let active = ids(&["a", "b", "c"]);
        assert_eq!(
            next_render_id(&active, &[], Some("a")).as_deref(),
            Some("b")
        );
        assert_eq!(
            next_render_id(&active, &[], Some("c")).as_deref(),
            Some("a"),
            "the last device wraps to the first"
        );
    }

    #[test]
    fn the_cycle_skips_a_favourite_that_is_unplugged() {
        let active = ids(&["a", "b", "c"]);
        let favourites = ids(&["a", "gone", "c"]);
        assert_eq!(
            next_render_id(&active, &favourites, Some("a")).as_deref(),
            Some("c"),
            "the disconnected favourite is stepped over, not pruned"
        );
        assert_eq!(
            next_render_id(&active, &favourites, Some("c")).as_deref(),
            Some("a")
        );
    }

    #[test]
    fn a_current_device_outside_the_favourites_enters_at_the_head() {
        let active = ids(&["a", "b", "c"]);
        let favourites = ids(&["b", "c"]);
        assert_eq!(
            next_render_id(&active, &favourites, Some("a")).as_deref(),
            Some("b")
        );
    }

    #[test]
    fn a_single_device_machine_does_not_cycle() {
        assert_eq!(next_render_id(&ids(&["a"]), &[], Some("a")), None);
        assert_eq!(next_render_id(&[], &[], None), None);
        assert_eq!(
            next_render_id(&ids(&["a", "b"]), &ids(&["a", "gone"]), Some("a")),
            None,
            "one surviving favourite is not a cycle either"
        );
    }

    #[test]
    fn role_labels_read_as_a_sentence() {
        assert_eq!(join_labels(&[]), "nothing");
        assert_eq!(join_labels(&[Role::Console]), "system sounds");
        assert_eq!(
            join_labels(&[Role::Console, Role::Multimedia]),
            "system sounds and media"
        );
        assert_eq!(join_labels(&Role::ALL), "system sounds, media and calls");
    }

    /// Only ever run by hand: `cargo test -- --ignored live_endpoint_listing`.
    #[test]
    #[ignore]
    fn live_endpoint_listing() {
        let devices = list_audio_devices().unwrap();
        let render: Vec<_> = devices
            .endpoints
            .iter()
            .filter(|e| e.direction == Direction::Render)
            .collect();
        assert!(!render.is_empty(), "no render endpoints on this machine");
        assert_eq!(
            render.iter().filter(|e| e.default_console).count(),
            1,
            "exactly one render endpoint is the console default"
        );
    }

    /// Switches to another output device and puts the original back. In the
    /// shape of `actions::live_audio_roundtrip`; run by hand only.
    ///
    /// This is the only test that catches a missing COM apartment. Every unit
    /// test above drives `apply_roles` through a fake, and a fake needs no
    /// apartment — so `CO_E_NOTINITIALIZED` from the real `CoCreateInstance`
    /// is invisible until a real switch is attempted, which is exactly what
    /// this does. If `set_default_audio_device` ever stops taking an apartment
    /// again, this reports `Failed` where it expects `Switched`.
    #[test]
    #[ignore]
    fn live_switch_and_restore() {
        // `set_default_audio_device` is async now — one apartment has to span
        // all three role writes — so the test drives it the way Tauri does.
        // `list_audio_devices` stays synchronous: it takes its own apartment
        // inside `list_endpoints`, because it is also reached from
        // `audio_diagnostics`, which does no other COM work.
        let block = tauri::async_runtime::block_on;

        if !switching_available() {
            eprintln!("IPolicyConfig is not available here; nothing to test");
            return;
        }
        let devices = list_audio_devices().unwrap();
        let render: Vec<_> = devices
            .endpoints
            .iter()
            .filter(|e| e.direction == Direction::Render)
            .collect();
        let before = render
            .iter()
            .find(|e| e.default_console)
            .expect("a default output device");
        let Some(other) = render.iter().find(|e| e.id != before.id) else {
            eprintln!("only one output device; nothing to switch to");
            return;
        };

        let outcome = block(set_default_audio_device(other.id.clone(), None)).unwrap();
        assert!(
            matches!(outcome, SwitchOutcome::Switched { .. }),
            "{outcome:?}"
        );
        let after = list_audio_devices().unwrap();
        assert!(after
            .endpoints
            .iter()
            .any(|e| e.id == other.id && e.default_console));

        block(set_default_audio_device(before.id.clone(), None)).unwrap();
    }
}
