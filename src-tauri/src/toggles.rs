//! Quick toggles (spec 04, QT-1 … QT-4).
//!
//! Four things ship in v1 and every one of them is a documented API: Wi-Fi and
//! Bluetooth through `Windows.Devices.Radios`, the power plan through
//! `powrprof`, dark mode through two registry values and one broadcast. Two
//! more — night light and Focus Assist — are behind a flag, because the only
//! way to set either is to write a registry blob nobody documented and whose
//! layout has changed between Windows builds.
//!
//! The rule the flagged pair follow, and the reason they are safe to ship at
//! all, is QT-2's: parse the blob and refuse to write unless it matches the
//! expected shape *exactly*; after writing, read it back; on a mismatch put the
//! original bytes back, disable the toggle for the session, and say so. Flux
//! never guesses at a layout it does not recognise.
//!
//! As in `audio_devices`, the decisions are pure functions at the top of the
//! file and the platform calls are at the bottom, so the sequencing — which
//! registry value is written before which broadcast, what a denied radio reads
//! as, when a bad blob disables its toggle — is tested without touching the
//! machine.

//! What is *not* here: how a toggle is phrased as a row in the ranked pool.
//! That lived here as `command_title` and, identically, in
//! `src/lib/sources/actions.ts` as `toggleTitle`. The pool is built in the
//! frontend, so only the frontend copy was ever called, and two statements of
//! one rule — one of them unreachable — is a rule that drifts. This file
//! answers what each toggle *is*; `actions.ts` decides what to call it.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

// ---------------------------------------------------------------------------
// Settings that live in FluxConfig
// ---------------------------------------------------------------------------

/// `quick_toggles_experimental` (QT-2), `dark_mode_apps_only` (QT-1) and
/// `quick_toggles` (§8) live in `config::FluxConfig` and are read into process
/// state once, by `init`, from `setup`.
///
/// Read here rather than through `config::load` per call because `list_toggles`
/// runs on every showing and a JSON read is not what the 20 ms budget is for.
static EXPERIMENTAL: AtomicBool = AtomicBool::new(false);
static DARK_MODE_APPS_ONLY: AtomicBool = AtomicBool::new(false);
static DRAW_ORDER: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// Called from `setup`, and again whenever Settings writes a new config.
pub fn init(experimental: bool, apps_only: bool, draw_order: Vec<String>) {
    EXPERIMENTAL.store(experimental, Ordering::Relaxed);
    DARK_MODE_APPS_ONLY.store(apps_only, Ordering::Relaxed);
    *DRAW_ORDER
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = draw_order;
    // The cached reading was taken under the old settings — most visibly, the
    // experimental pair's presence — so it is not an answer to the new ones.
    invalidate_toggle_cache();
}

pub fn experimental() -> bool {
    EXPERIMENTAL.load(Ordering::Relaxed)
}

pub fn dark_mode_apps_only() -> bool {
    DARK_MODE_APPS_ONLY.load(Ordering::Relaxed)
}

/// `quick_toggles` — the order the card draws in. Empty means "the order the
/// backend produced", which is what an install that has never touched the
/// setting gets.
pub fn draw_order() -> Vec<String> {
    DRAW_ORDER
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone()
}

/// Reorders rows to match `quick_toggles`, dropping nothing.
///
/// §8's rule is that an unknown id is skipped rather than rejected — so an id
/// in the config that no build produces simply finds no row, and a row the
/// config does not mention keeps its place after the ones it does. A filter
/// here would mean a config from an older build hiding a toggle that exists,
/// which is the mirror of the bug the rule is written against.
pub fn in_draw_order(rows: Vec<ToggleInfo>, order: &[String]) -> Vec<ToggleInfo> {
    if order.is_empty() {
        return rows;
    }
    let rank = |row: &ToggleInfo| {
        order
            .iter()
            .position(|id| id == &row.id)
            .unwrap_or(usize::MAX)
    };
    let mut rows = rows;
    // Stable, so everything the config does not name keeps the backend's order
    // among itself rather than being shuffled by a tie.
    rows.sort_by_key(rank);
    rows
}

/// QT-2's revert-and-disable, remembered for the rest of the session. Once a
/// build has proved it does not honour the write, Flux stops offering it.
static NIGHT_LIGHT_DISABLED: AtomicBool = AtomicBool::new(false);

// ---------------------------------------------------------------------------
// QT-2 — diagnostics
// ---------------------------------------------------------------------------

/// One thing that went wrong with an undocumented blob.
///
/// QT-2: "A Diagnostics entry records the build number and the observed blob
/// length, which is the data needed to fix it later." That is exactly these two
/// numbers, and they are useless without the build they were seen on.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub struct ToggleDiagnostic {
    /// The toggle's id — `night_light`, `focus_assist`.
    pub toggle: String,
    /// What happened, in the vocabulary of QT-2: an unrecognised layout, or a
    /// write the build accepted and then ignored.
    pub reason: String,
    /// `RtlGetVersion`'s build number.
    pub windows_build: u32,
    /// How many bytes the value actually held.
    pub blob_len: usize,
}

pub const REASON_UNKNOWN_LAYOUT: &str = "the blob layout did not match the expected shape";
pub const REASON_NOT_HONOURED: &str = "the write was accepted and then not honoured";
pub const REASON_UNREADABLE: &str = "the setting could not be read";
/// The worst of the three: the write did not take *and* the original bytes
/// could not be put back, so the setting may be sitting in a state Flux wrote.
pub const REASON_REVERT_FAILED: &str = "the write was not honoured and could not be reverted";

static DIAGNOSTICS: Mutex<Vec<ToggleDiagnostic>> = Mutex::new(Vec::new());

/// A handful is plenty: the interesting entry is the first one, and a toggle
/// that keeps failing is disabled for the session after the first failure
/// anyway. The cap exists so a loop nobody predicted cannot grow without bound.
const MAX_DIAGNOSTICS: usize = 16;

/// Records one entry and prints it.
///
/// The print is not redundant with the command: T11 has not built the
/// Diagnostics page yet, and until it does stderr is the only place this is
/// legible — a user reporting "night light stopped working" can be asked for
/// the log rather than for a build number they will have to go and look up.
pub fn record_diagnostic(toggle: &str, reason: &str, blob_len: usize) {
    let entry = ToggleDiagnostic {
        toggle: toggle.to_string(),
        reason: reason.to_string(),
        windows_build: crate::audio_devices::build_number(),
        blob_len,
    };
    tracing::warn!(
        "flux: {} is unavailable on build {} — {} (blob was {} bytes)",
        entry.toggle,
        entry.windows_build,
        entry.reason,
        entry.blob_len
    );
    let mut guard = DIAGNOSTICS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if guard.len() < MAX_DIAGNOSTICS {
        guard.push(entry);
    }
}

pub fn diagnostics() -> Vec<ToggleDiagnostic> {
    DIAGNOSTICS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone()
}

#[cfg(test)]
fn clear_diagnostics() {
    DIAGNOSTICS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clear();
}

// ---------------------------------------------------------------------------
// The rows
// ---------------------------------------------------------------------------

/// Which family a row belongs to. The frontend draws the picker family as a
/// group of mutually exclusive tiles rather than as switches.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ToggleGroup {
    /// A radio: on or off.
    Radio,
    /// A system appearance switch.
    Appearance,
    /// One of several power schemes — a picker, per QT-1, not a switch.
    PowerPlan,
    /// Behind `quick_toggles_experimental`.
    Experimental,
}

/// One row, whether it is drawn as a tile or ranked in the pool as an `action`.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub struct ToggleInfo {
    /// `"wifi"`, `"bluetooth"`, `"dark_mode"`, `"night_light"`,
    /// `"focus_assist"`, or `"power_plan:<scheme guid>"`. The parameterised
    /// form is why this is a string: SI-18 keys a power-plan row on the scheme
    /// GUID so that renaming a scheme does not orphan its usage history.
    pub id: String,
    pub label: String,
    pub group: ToggleGroup,
    /// `None` when the state could not be read. A row with an unknown state is
    /// never drawn as "off", which would be a lie the user might act on.
    pub on: Option<bool>,
    pub available: bool,
    /// QT-4: the reason goes in the tile's `title` and `aria-describedby`, the
    /// way the mic button already behaves with no capture device.
    pub unavailable_reason: Option<String>,
}

impl ToggleInfo {
    fn unavailable(id: &str, label: &str, group: ToggleGroup, reason: &str) -> Self {
        ToggleInfo {
            id: id.into(),
            label: label.into(),
            group,
            on: None,
            available: false,
            unavailable_reason: Some(reason.into()),
        }
    }
}

/// What one `set_toggle` did. QT-4: never a confirmation, always a report.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum ToggleOutcome {
    Ok {
        id: String,
        on: bool,
    },
    /// `RadioAccessStatus` came back as something other than `Allowed`.
    /// Rendered as a disabled tile with a tooltip, not as an error strip.
    Denied {
        id: String,
        message: String,
    },
    /// No API on this build, or the feature flag is off.
    Unsupported {
        id: String,
        message: String,
    },
    /// QT-2's revert-and-disable: the write did not take, the original bytes
    /// went back, and the toggle is off for the session.
    DisabledForSession {
        id: String,
        message: String,
    },
    Failed {
        id: String,
        message: String,
    },
}

// ---------------------------------------------------------------------------
// QT-1 — radios, as pure mappings
// ---------------------------------------------------------------------------

/// `RadioState`'s four values, as their WinRT integers so this maps without a
/// WinRT type in scope.
///
/// `RADIO_UNKNOWN` is the one nothing outside the tests names: `radio_reading`
/// reaches it through its catch-all arm, which is the point — an unrecognised
/// state and the documented "unknown" state must read the same. Kept so the set
/// is the whole enum rather than the three-quarters of it that happen to be
/// matched by name.
#[allow(dead_code)]
pub const RADIO_UNKNOWN: i32 = 0;
pub const RADIO_ON: i32 = 1;
pub const RADIO_OFF: i32 = 2;
pub const RADIO_DISABLED: i32 = 3;

/// `RadioAccessStatus`.
pub const ACCESS_UNSPECIFIED: i32 = 0;
pub const ACCESS_ALLOWED: i32 = 1;
pub const ACCESS_DENIED_BY_USER: i32 = 2;
pub const ACCESS_DENIED_BY_SYSTEM: i32 = 3;

/// What one radio reads as.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RadioReading {
    On,
    Off,
    /// `RadioState::Disabled` — the radio is hard-blocked (a hardware switch,
    /// or airplane mode). Not the same as off: Flux cannot turn it back on.
    HardBlocked,
    Unknown,
}

pub fn radio_reading(state: i32) -> RadioReading {
    match state {
        RADIO_ON => RadioReading::On,
        RADIO_OFF => RadioReading::Off,
        RADIO_DISABLED => RadioReading::HardBlocked,
        _ => RadioReading::Unknown,
    }
}

/// The sentence for an access status that is not `Allowed`, or `None` when it
/// is. QT-1: `DeniedBySystem` is group policy or a hard block, and it is a
/// disabled tile with an explanation, never an error strip.
pub fn access_denial(status: i32) -> Option<&'static str> {
    match status {
        ACCESS_ALLOWED => None,
        ACCESS_DENIED_BY_USER => {
            Some("Windows is not letting Flux control the radios. Turn radio access on in Settings → Privacy.")
        }
        ACCESS_DENIED_BY_SYSTEM => {
            Some("This machine does not allow apps to control the radios — usually group policy, or a hardware switch.")
        }
        _ => Some("Windows did not say whether Flux may control the radios."),
    }
}

/// The row for one radio, from its reading and the access status. Pure, so
/// QT-1's "a state-read test against a fake" needs no radio.
pub fn radio_row(id: &str, label: &str, reading: RadioReading, access: i32) -> ToggleInfo {
    if let Some(reason) = access_denial(access) {
        // Still shows the state it could read — knowing Wi-Fi is on is useful
        // even when Flux may not change it.
        return ToggleInfo {
            id: id.into(),
            label: label.into(),
            group: ToggleGroup::Radio,
            on: match reading {
                RadioReading::On => Some(true),
                RadioReading::Off | RadioReading::HardBlocked => Some(false),
                RadioReading::Unknown => None,
            },
            available: false,
            unavailable_reason: Some(reason.into()),
        };
    }

    match reading {
        RadioReading::On => ToggleInfo {
            id: id.into(),
            label: label.into(),
            group: ToggleGroup::Radio,
            on: Some(true),
            available: true,
            unavailable_reason: None,
        },
        RadioReading::Off => ToggleInfo {
            id: id.into(),
            label: label.into(),
            group: ToggleGroup::Radio,
            on: Some(false),
            available: true,
            unavailable_reason: None,
        },
        RadioReading::HardBlocked => ToggleInfo {
            on: Some(false),
            ..ToggleInfo::unavailable(
                id,
                label,
                ToggleGroup::Radio,
                "The radio is blocked by hardware or by airplane mode.",
            )
        },
        RadioReading::Unknown => ToggleInfo::unavailable(
            id,
            label,
            ToggleGroup::Radio,
            "Windows did not report the state of this radio.",
        ),
    }
}

/// One radio, behind a trait so the request-access-then-set sequence and the
/// read-back can be tested against a fake (QT-1's acceptance) rather than
/// against whatever card is in the machine.
pub trait RadioControl {
    /// `Radio::RequestAccessAsync`. Asked before the first `SetStateAsync`,
    /// which QT-1 requires, and before a read too, so a denied machine renders
    /// a disabled tile rather than one that fails when pressed.
    fn request_access(&self) -> i32;
    /// `Radio.State`, or `None` when there is no radio of this kind.
    fn state(&self) -> Option<i32>;
    /// `SetStateAsync`, answering with the `RadioAccessStatus` it returns.
    fn set_state(&self, on: bool) -> Result<i32, String>;
}

/// The row for one radio, read through the trait.
pub fn read_radio<R: RadioControl>(radio: &R, id: &str, label: &str) -> ToggleInfo {
    let access = radio.request_access();
    let reading = radio.state().map_or(RadioReading::Unknown, radio_reading);
    radio_row(id, label, reading, access)
}

/// QT-1's set path: access first, then the state change, then whatever the
/// change itself reported. A `SetStateAsync` that answers with anything but
/// `Allowed` is a denial, not a failure — the tile explains rather than the
/// strip complains.
pub fn write_radio<R: RadioControl>(radio: &R, id: &str, on: bool) -> ToggleOutcome {
    if let Some(reason) = access_denial(radio.request_access()) {
        return ToggleOutcome::Denied {
            id: id.into(),
            message: reason.into(),
        };
    }
    if radio.state().is_none() {
        return ToggleOutcome::Unsupported {
            id: id.into(),
            message: "This machine has no radio of that kind.".into(),
        };
    }
    match radio.set_state(on) {
        Ok(status) if status == ACCESS_ALLOWED => ToggleOutcome::Ok { id: id.into(), on },
        Ok(status) => ToggleOutcome::Denied {
            id: id.into(),
            message: access_denial(status)
                .unwrap_or("The request was refused.")
                .into(),
        },
        Err(message) => ToggleOutcome::Failed {
            id: id.into(),
            message,
        },
    }
}

// ---------------------------------------------------------------------------
// QT-1 — dark mode
// ---------------------------------------------------------------------------

/// The two values under
/// `HKCU\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize`.
/// Note the polarity: they say *light*, so dark mode writes zero.
pub const APPS_USE_LIGHT_THEME: &str = "AppsUseLightTheme";
pub const SYSTEM_USES_LIGHT_THEME: &str = "SystemUsesLightTheme";

/// The string `WM_SETTINGCHANGE` carries. Explorer and every framework that
/// listens key off exactly this word.
pub const IMMERSIVE_COLOR_SET: &str = "ImmersiveColorSet";

/// The registry writes and the broadcast, behind a trait so their order can be
/// asserted (QT-1's set-then-read-back, without a registry).
pub trait ThemeSink {
    /// Writes one of the two DWORDs. `light` is 1 for light, 0 for dark.
    fn write_light(&self, value_name: &str, light: u32) -> Result<(), String>;
    /// `SendMessageTimeoutW(HWND_BROADCAST, WM_SETTINGCHANGE, 0, param, …)`.
    fn broadcast(&self, param: &str) -> Result<(), String>;
}

/// QT-1's dark-mode toggle. Both values by default; `apps_only` writes just the
/// apps one, for users who keep a light taskbar.
///
/// The broadcast comes last and exactly once. Ordering is the whole point: a
/// broadcast sent between the two writes would repaint Explorer against a
/// half-written theme, which is visible as a flash of the wrong colour.
pub fn apply_dark_mode<S: ThemeSink>(sink: &S, dark: bool, apps_only: bool) -> Result<(), String> {
    let light = u32::from(!dark);
    sink.write_light(APPS_USE_LIGHT_THEME, light)?;
    if !apps_only {
        sink.write_light(SYSTEM_USES_LIGHT_THEME, light)?;
    }
    sink.broadcast(IMMERSIVE_COLOR_SET)
}

// ---------------------------------------------------------------------------
// QT-2 — the CloudStore blob
// ---------------------------------------------------------------------------

/// The night-light state blob's expected shape.
///
/// Every constant here is reverse-engineered, not documented, which is exactly
/// why QT-2 gates this behind a flag: the layout is asserted rather than
/// assumed, and anything that does not match it disables the toggle instead of
/// being written to.
mod layout {
    /// The CloudStore header every one of these values starts with.
    pub const MAGIC: [u8; 4] = [0x43, 0x42, 0x01, 0x00];
    /// Where the enabled marker lives.
    pub const STATE_INDEX: usize = 18;
    pub const STATE_ON: u8 = 0x15;
    pub const STATE_OFF: u8 = 0x13;
    /// The two bytes present only while night light is on, and where they sit.
    pub const ON_PAYLOAD: [u8; 2] = [0x10, 0x00];
    pub const PAYLOAD_INDEX: usize = 23;
    /// Observed lengths bracket both known shapes with a little slack; a blob
    /// outside this is a layout Flux has not seen.
    ///
    /// The floor has to leave room for the *off* form of the shortest blob
    /// Flux will accept: turning night light off removes `ON_PAYLOAD`, so an
    /// on-blob at the floor becomes two bytes shorter, and a floor that did not
    /// account for that would have `night_light_bytes` build a correct off-blob
    /// and then reject its own output. It only has to stay above
    /// `PAYLOAD_INDEX`, which is the last offset the parser reads.
    pub const MIN_LEN: usize = 32;
    pub const MAX_LEN: usize = 48;
}

/// A blob Flux recognises. Anything else is `None`, and `None` means the toggle
/// is unavailable — never "assume off and write".
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NightLightBlob {
    pub enabled: bool,
}

/// QT-2's parser. Strict on purpose: the failure mode of a lenient parser here
/// is a corrupted CloudStore value and a user whose night light never comes
/// back.
pub fn parse_night_light(bytes: &[u8]) -> Option<NightLightBlob> {
    // The ceiling is for the off form; turning on grows a blob by
    // `ON_PAYLOAD`, so an off-blob at the ceiling must still produce an
    // on-blob this accepts — the mirror of the floor's reasoning above.
    if bytes.len() < layout::MIN_LEN || bytes.len() > layout::MAX_LEN + layout::ON_PAYLOAD.len() {
        return None;
    }
    if bytes[..4] != layout::MAGIC {
        return None;
    }
    if bytes.get(layout::STATE_INDEX) == Some(&layout::STATE_OFF) && bytes.len() > layout::MAX_LEN {
        return None;
    }
    match bytes[layout::STATE_INDEX] {
        layout::STATE_ON => {
            // An "on" blob must actually carry the payload that makes it on.
            // A blob claiming on without it is a layout Flux does not know.
            let end = layout::PAYLOAD_INDEX + layout::ON_PAYLOAD.len();
            if bytes.len() < end || bytes[layout::PAYLOAD_INDEX..end] != layout::ON_PAYLOAD {
                return None;
            }
            Some(NightLightBlob { enabled: true })
        }
        layout::STATE_OFF => Some(NightLightBlob { enabled: false }),
        _ => None,
    }
}

/// The bytes that would put night light in the requested state, or `None` when
/// the input is a layout Flux does not recognise.
pub fn night_light_bytes(bytes: &[u8], on: bool) -> Option<Vec<u8>> {
    let current = parse_night_light(bytes)?;
    if current.enabled == on {
        return Some(bytes.to_vec());
    }
    let mut out = bytes.to_vec();
    if on {
        out[layout::STATE_INDEX] = layout::STATE_ON;
        out.splice(
            layout::PAYLOAD_INDEX..layout::PAYLOAD_INDEX,
            layout::ON_PAYLOAD,
        );
    } else {
        out[layout::STATE_INDEX] = layout::STATE_OFF;
        out.drain(layout::PAYLOAD_INDEX..layout::PAYLOAD_INDEX + layout::ON_PAYLOAD.len());
    }
    // The result has to be a blob this same parser accepts, or the write would
    // be a guess. This is the belt to the read-back's braces.
    parse_night_light(&out).filter(|b| b.enabled == on)?;
    Some(out)
}

/// The registry value the flagged toggles live in, behind a trait.
pub trait BlobStore {
    fn read(&self) -> Result<Vec<u8>, String>;
    fn write(&self, bytes: &[u8]) -> Result<(), String>;
}

/// The message QT-2 puts on screen when a build refuses the write.
pub fn disabled_message(label: &str) -> String {
    format!(
        "Flux could not change {label} on this build of Windows; the toggle has been turned off."
    )
}

/// QT-2, entire: validate, write, read back, and on a mismatch put the original
/// bytes back, record why, and disable the toggle for the session.
///
/// `on_failure` is handed the reason and the observed blob length. It both
/// records the diagnostic entry QT-2 asks for and sets the session flag; a
/// single closure rather than two so there is no path that disables a toggle
/// without saying why, which is the failure mode that makes a build-specific
/// breakage impossible to fix later.
pub fn set_blob_state<S: BlobStore>(
    store: &S,
    id: &str,
    label: &str,
    on: bool,
    on_failure: &dyn Fn(&str, usize),
) -> ToggleOutcome {
    let original = match store.read() {
        Ok(bytes) => bytes,
        Err(e) => {
            // Not a disable: a value that is not there yet is a machine that
            // has never turned night light on, not a build Flux cannot read.
            on_failure(REASON_UNREADABLE, 0);
            return ToggleOutcome::Failed {
                id: id.into(),
                message: format!("could not read the {label} setting: {e}"),
            };
        }
    };

    // An unrecognised layout is never written to. This is the whole reason the
    // flagged toggles are shippable at all.
    let Some(next) = night_light_bytes(&original, on) else {
        on_failure(REASON_UNKNOWN_LAYOUT, original.len());
        return ToggleOutcome::DisabledForSession {
            id: id.into(),
            message: disabled_message(label),
        };
    };

    if let Err(e) = store.write(&next) {
        return ToggleOutcome::Failed {
            id: id.into(),
            message: format!("could not change {label}: {e}"),
        };
    }

    // The read-back. A build that accepts the write and then ignores it is the
    // failure this exists to catch, and it is silent without this step.
    let read_back = store.read().ok();
    let verified = read_back
        .as_deref()
        .and_then(parse_night_light)
        .map(|blob| blob.enabled == on)
        .unwrap_or(false);

    if verified {
        return ToggleOutcome::Ok { id: id.into(), on };
    }

    // Put it back exactly as it was. The toggle is disabled either way, but
    // whether the revert *took* changes what the user has to be told: the
    // ordinary message says the toggle has been turned off, which reads as
    // "nothing changed" — and that is a lie if the setting is sitting in a
    // state Flux wrote and could not undo.
    let observed = read_back.map(|b| b.len()).unwrap_or(original.len());
    match store.write(&original) {
        Ok(()) => {
            on_failure(REASON_NOT_HONOURED, observed);
            ToggleOutcome::DisabledForSession {
                id: id.into(),
                message: disabled_message(label),
            }
        }
        Err(e) => {
            on_failure(REASON_REVERT_FAILED, observed);
            ToggleOutcome::DisabledForSession {
                id: id.into(),
                message: format!(
                    "Flux could not change {label} on this build of Windows and could not undo \
                     the attempt ({e}); the toggle has been turned off, but {label} may have \
                     been left changed. Check it in Windows Settings."
                ),
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Row assembly
// ---------------------------------------------------------------------------

/// The flagged pair's rows. Off by default; when the flag is on they are still
/// only available if their blob parses (QT-2) and the session has not disabled
/// them.
pub fn experimental_rows(
    flag_on: bool,
    night_light: Option<bool>,
    night_light_disabled: bool,
    focus_assist: Option<bool>,
) -> Vec<ToggleInfo> {
    if !flag_on {
        return Vec::new();
    }

    let night = match (night_light, night_light_disabled) {
        (_, true) => ToggleInfo::unavailable(
            "night_light",
            "Night light",
            ToggleGroup::Experimental,
            &disabled_message("Night light"),
        ),
        (Some(on), false) => ToggleInfo {
            id: "night_light".into(),
            label: "Night light".into(),
            group: ToggleGroup::Experimental,
            on: Some(on),
            available: true,
            unavailable_reason: None,
        },
        (None, false) => ToggleInfo::unavailable(
            "night_light",
            "Night light",
            ToggleGroup::Experimental,
            "This build of Windows stores night light in a layout Flux does not recognise.",
        ),
    };

    // Focus Assist reads through `SHQueryUserNotificationState`, which is
    // documented — and which cannot set anything. QT-2 names that directly:
    // there is no supported write path, and the Windows 11 notification revamp
    // moved the setting again. So the row shows the truth and refuses the
    // write rather than shipping a second undocumented blob writer.
    let focus = ToggleInfo {
        id: "focus_assist".into(),
        label: "Focus assist".into(),
        group: ToggleGroup::Experimental,
        on: focus_assist,
        available: false,
        unavailable_reason: Some(
            "Windows lets Flux read Focus assist but not change it. Use the notification centre."
                .into(),
        ),
    };

    vec![night, focus]
}

/// Power schemes as rows: one per scheme, `on` for the active one (SI-18's
/// `Power plan: <name>` provider).
pub fn power_rows(schemes: &[(String, String)], active: Option<&str>) -> Vec<ToggleInfo> {
    schemes
        .iter()
        .map(|(guid, name)| ToggleInfo {
            id: format!("power_plan:{guid}"),
            label: format!("Power plan: {name}"),
            group: ToggleGroup::PowerPlan,
            on: Some(active == Some(guid.as_str())),
            available: true,
            unavailable_reason: None,
        })
        .collect()
}

/// What `set_toggle`'s id means.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Target {
    Wifi,
    Bluetooth,
    DarkMode,
    NightLight,
    FocusAssist,
    PowerPlan(String),
}

pub fn parse_target(id: &str) -> Option<Target> {
    Some(match id {
        "wifi" => Target::Wifi,
        "bluetooth" => Target::Bluetooth,
        "dark_mode" => Target::DarkMode,
        "night_light" => Target::NightLight,
        "focus_assist" => Target::FocusAssist,
        other => Target::PowerPlan(other.strip_prefix("power_plan:")?.to_string()),
    })
}

// ---------------------------------------------------------------------------
// The live half
// ---------------------------------------------------------------------------

#[cfg(windows)]
mod live {
    use super::*;
    use std::future::{Future, IntoFuture};
    use std::pin::pin;
    use std::sync::Arc;
    use std::task::{Context, Poll, Wake, Waker};

    use windows::core::HSTRING;
    use windows::Devices::Radios::{Radio, RadioKind, RadioState};
    use windows::Win32::Foundation::{ERROR_SUCCESS, LPARAM, WPARAM};
    use windows::Win32::System::Power::{
        PowerEnumerate, PowerGetActiveScheme, PowerReadFriendlyName, PowerSetActiveScheme,
        ACCESS_SCHEME,
    };
    use windows::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegGetValueW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
        KEY_READ, KEY_SET_VALUE, REG_BINARY, REG_DWORD, REG_OPTION_NON_VOLATILE, RRF_RT_REG_BINARY,
        RRF_RT_REG_DWORD,
    };
    use windows::Win32::UI::Shell::{
        SHQueryUserNotificationState, QUNS_ACCEPTS_NOTIFICATIONS, QUNS_APP,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE,
    };

    use crate::actions::ComGuard;

    /// A copy of `media::block_on`, for the same reason it exists there: these
    /// are WinRT operations and the thread that starts them has to be the
    /// thread that finishes them. Copied rather than shared because the two
    /// files are owned by different pieces of work; if a third appears, it
    /// should move somewhere common.
    struct ThreadWaker(std::thread::Thread);

    impl Wake for ThreadWaker {
        fn wake(self: Arc<Self>) {
            self.0.unpark();
        }
        fn wake_by_ref(self: &Arc<Self>) {
            self.0.unpark();
        }
    }

    fn block_on<F: Future>(future: F) -> F::Output {
        let mut future = pin!(future);
        let waker = Waker::from(Arc::new(ThreadWaker(std::thread::current())));
        let mut context = Context::from_waker(&waker);
        loop {
            match future.as_mut().poll(&mut context) {
                Poll::Ready(value) => return value,
                Poll::Pending => std::thread::park(),
            }
        }
    }

    /// Runs `work` on a blocking thread that owns a multithreaded apartment.
    /// The single-threaded case is refused rather than attempted — see the note
    /// on `media::on_apartment`, which this mirrors.
    pub async fn on_apartment<T, F>(work: F) -> Result<T, String>
    where
        F: FnOnce() -> Result<T, String> + Send + 'static,
        T: Send + 'static,
    {
        tauri::async_runtime::spawn_blocking(move || {
            let com = ComGuard::new();
            if !com.multithreaded() {
                return Err("this thread is not in the multithreaded apartment".into());
            }
            work()
        })
        .await
        .unwrap_or_else(|e| Err(format!("the toggle worker went away: {e}")))
    }

    // -- radios -------------------------------------------------------------

    fn radios() -> Result<Vec<Radio>, String> {
        let op = Radio::GetRadiosAsync().map_err(|e| e.message())?;
        let view = block_on(op.into_future()).map_err(|e| e.message())?;
        Ok(view.into_iter().collect())
    }

    fn find(kind: RadioKind) -> Option<Radio> {
        radios()
            .ok()?
            .into_iter()
            .find(|r| r.Kind().map(|k| k == kind).unwrap_or(false))
    }

    /// One kind of radio, as the trait the pure rules above are written
    /// against. The lookup happens per call because a Bluetooth adapter can be
    /// unplugged between one listing and the next.
    pub struct WinRadio(pub RadioKind);

    impl RadioControl for WinRadio {
        fn request_access(&self) -> i32 {
            Radio::RequestAccessAsync()
                .and_then(|op| block_on(op.into_future()))
                .map(|status| status.0)
                .unwrap_or(ACCESS_UNSPECIFIED)
        }

        fn state(&self) -> Option<i32> {
            find(self.0)?.State().ok().map(|s| s.0)
        }

        fn set_state(&self, on: bool) -> Result<i32, String> {
            let radio = find(self.0).ok_or("the radio went away")?;
            let want = if on { RadioState::On } else { RadioState::Off };
            radio
                .SetStateAsync(want)
                .and_then(|op| block_on(op.into_future()))
                .map(|status| status.0)
                .map_err(|e| e.message())
        }
    }

    pub fn radio_rows() -> Vec<ToggleInfo> {
        vec![
            read_radio(&WinRadio(RadioKind::WiFi), "wifi", "Wi-Fi"),
            read_radio(&WinRadio(RadioKind::Bluetooth), "bluetooth", "Bluetooth"),
        ]
    }

    pub fn set_radio(id: &str, kind: RadioKind, on: bool) -> ToggleOutcome {
        write_radio(&WinRadio(kind), id, on)
    }

    // -- power plans --------------------------------------------------------

    /// The canonical 8-4-4-4-12 spelling, written out rather than taken from
    /// `Debug`.
    ///
    /// This string is not a log line: it is half of `power_plan:<guid>`, which
    /// is a `ToggleInfo::id`, an `act:power.plan:` frecency key and a value in
    /// `FluxConfig.quick_toggles`. All three are persisted, so the format has
    /// to be a decision this code makes and keeps, not whatever a derived
    /// `Debug` impl happens to print this version of `windows-rs`.
    fn guid_text(guid: &windows::core::GUID) -> String {
        let [d, e, f, g, h, i, j, k] = guid.data4;
        format!(
            "{:08x}-{:04x}-{:04x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
            guid.data1, guid.data2, guid.data3, d, e, f, g, h, i, j, k
        )
    }

    /// Every power scheme on the machine, as `(guid, friendly name)`.
    ///
    /// One loop rather than the two that had drifted apart in `power_plan_rows`
    /// and `set_power_plan`: enumerating is the same walk either way, and the
    /// two copies were one edit away from disagreeing about what a scheme is.
    ///
    /// # Safety
    ///
    /// None beyond being on Windows; the buffer handed to `PowerEnumerate` is a
    /// local `GUID` and the size passed is its own.
    unsafe fn enumerate_schemes() -> Vec<(windows::core::GUID, String)> {
        let mut schemes = Vec::new();
        let mut index = 0u32;
        loop {
            let mut guid = windows::core::GUID::zeroed();
            let mut size = std::mem::size_of::<windows::core::GUID>() as u32;
            // SAFETY: `PowerEnumerate` writes at most `size` bytes into the
            // buffer, and `size` is `size_of::<GUID>()` for a buffer that is
            // exactly one live `GUID` — the cast is a reinterpretation of that
            // local's address, not a claim about any other allocation. A
            // non-success status means nothing was written, and the loop stops
            // without reading `guid`.
            let status = PowerEnumerate(
                None,
                None,
                None,
                ACCESS_SCHEME,
                index,
                Some(&mut guid as *mut _ as *mut u8),
                &mut size,
            );
            if status != ERROR_SUCCESS {
                return schemes;
            }
            let name = scheme_name(&guid);
            schemes.push((guid, name));
            index += 1;
        }
    }

    /// # Safety
    ///
    /// `guid` must point to a live `GUID` for the call.
    unsafe fn scheme_name(guid: &windows::core::GUID) -> String {
        let mut size = 0u32;
        // SAFETY: the documented two-call pattern. The first call is given a
        // null buffer and writes only `size`; the second is given a buffer of
        // exactly that many bytes and the same `size`, so it cannot overrun.
        // The friendly name is localised with no documented ceiling, which is
        // why it is asked for rather than guessed at.
        if PowerReadFriendlyName(None, Some(guid), None, None, None, &mut size) != ERROR_SUCCESS {
            return String::new();
        }
        let mut buffer = vec![0u8; size as usize];
        // SAFETY: `buffer` is `size` bytes and lives past the call; a
        // non-success status leaves it untouched and is returned before it is
        // read.
        if PowerReadFriendlyName(
            None,
            Some(guid),
            None,
            None,
            Some(buffer.as_mut_ptr()),
            &mut size,
        ) != ERROR_SUCCESS
        {
            return String::new();
        }
        // The buffer is UTF-16LE bytes. `as_chunks` gives fixed-size arrays, so
        // the pair indexes below cannot be out of bounds by construction; its
        // remainder — a trailing odd byte, which a well-formed string value
        // cannot have — is dropped rather than guessed at.
        let wide: Vec<u16> = buffer
            .as_chunks::<2>()
            .0
            .iter()
            .map(|pair| u16::from_le_bytes(*pair))
            .take_while(|&unit| unit != 0)
            .collect();
        String::from_utf16_lossy(&wide)
    }

    /// The active scheme's GUID, or `None`.
    ///
    /// # Safety
    ///
    /// None beyond being on Windows.
    unsafe fn active_scheme() -> Option<String> {
        let mut active_ptr: *mut windows::core::GUID = std::ptr::null_mut();
        // SAFETY: `PowerGetActiveScheme` allocates a `GUID` with `LocalAlloc`
        // and writes the pointer into `active_ptr`, which the caller then owns.
        // It is dereferenced only after the status is checked and the pointer
        // is confirmed non-null, and freed exactly once, on that same path;
        // `text` is a copy, so nothing outlives the free.
        if PowerGetActiveScheme(None, &mut active_ptr) != ERROR_SUCCESS || active_ptr.is_null() {
            return None;
        }
        let text = guid_text(&*active_ptr);
        windows::Win32::Foundation::LocalFree(Some(windows::Win32::Foundation::HLOCAL(
            active_ptr as *mut _,
        )));
        Some(text)
    }

    pub fn power_plan_rows() -> Vec<ToggleInfo> {
        // SAFETY: both helpers document that they need nothing of the caller.
        let (schemes, active) = unsafe {
            let schemes: Vec<(String, String)> = enumerate_schemes()
                .into_iter()
                .map(|(guid, name)| (guid_text(&guid), name))
                .collect();
            (schemes, active_scheme())
        };
        power_rows(&schemes, active.as_deref())
    }

    pub fn set_power_plan(id: &str, guid_text_wanted: &str) -> ToggleOutcome {
        // SAFETY: as above — one enumeration, then one call whose argument is a
        // `GUID` this frame owns.
        let found = unsafe {
            enumerate_schemes()
                .into_iter()
                .find(|(guid, _)| guid_text(guid) == guid_text_wanted)
                .map(|(guid, _)| PowerSetActiveScheme(None, Some(&guid)))
        };

        match found {
            Some(ERROR_SUCCESS) => ToggleOutcome::Ok {
                id: id.into(),
                on: true,
            },
            Some(e) => ToggleOutcome::Failed {
                id: id.into(),
                message: format!("Windows refused the power plan change (error {})", e.0),
            },
            // Enumerated a moment ago on the card, gone by the time it was
            // pressed — a scheme can be deleted while the overlay is open.
            None => ToggleOutcome::Failed {
                id: id.into(),
                message: "That power plan is no longer on this machine.".into(),
            },
        }
    }

    // -- dark mode ----------------------------------------------------------

    const PERSONALIZE: &str = r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize";

    pub struct RegistryTheme;

    impl ThemeSink for RegistryTheme {
        fn write_light(&self, value_name: &str, light: u32) -> Result<(), String> {
            // SAFETY: `key` is closed on every path out of this block —
            // success, a failed write, and the early return above it — and the
            // handle is never used after `RegCloseKey`. `RegSetValueExW` is
            // handed a slice, so its length is the buffer's own; the `HSTRING`
            // temporaries outlive the calls that borrow them.
            unsafe {
                let mut key = HKEY::default();
                let status = RegCreateKeyExW(
                    HKEY_CURRENT_USER,
                    &HSTRING::from(PERSONALIZE),
                    None,
                    None,
                    REG_OPTION_NON_VOLATILE,
                    KEY_SET_VALUE,
                    None,
                    &mut key,
                    None,
                );
                if status != ERROR_SUCCESS {
                    return Err(format!("could not open the theme key (error {})", status.0));
                }
                let bytes = light.to_le_bytes();
                let status = RegSetValueExW(
                    key,
                    &HSTRING::from(value_name),
                    None,
                    REG_DWORD,
                    Some(&bytes),
                );
                let _ = RegCloseKey(key);
                if status != ERROR_SUCCESS {
                    return Err(format!("could not write {value_name} (error {})", status.0));
                }
                Ok(())
            }
        }

        fn broadcast(&self, param: &str) -> Result<(), String> {
            let wide: Vec<u16> = param.encode_utf16().chain(std::iter::once(0)).collect();
            // SAFETY: `LPARAM` carries a pointer into `wide`, which is
            // NUL-terminated by construction and outlives the call — this is a
            // synchronous broadcast, so no window can still be reading it after
            // `SendMessageTimeoutW` returns.
            unsafe {
                // The return value is deliberately ignored: a hung window is
                // exactly what SMTO_ABORTIFHUNG is for, and the theme has
                // already changed by the time this is sent. Waiting on it, or
                // reporting it as a failure, would make a slow third-party
                // window look like Flux's bug.
                SendMessageTimeoutW(
                    HWND_BROADCAST,
                    WM_SETTINGCHANGE,
                    WPARAM(0),
                    LPARAM(wide.as_ptr() as isize),
                    SMTO_ABORTIFHUNG,
                    100,
                    None,
                );
            }
            Ok(())
        }
    }

    /// Reads the theme back out of the registry. `None` when the value is
    /// missing, which is a fresh profile rather than an error.
    pub fn dark_mode_state() -> Option<bool> {
        // SAFETY: the out-buffer is one `u32` and `size` is `size_of::<u32>()`,
        // so `RegGetValueW` cannot write past it; `RRF_RT_REG_DWORD` makes it
        // refuse any value that is not a DWORD rather than coercing one. On a
        // non-success status nothing was written and `value` is not read.
        unsafe {
            let mut value = 0u32;
            let mut size = std::mem::size_of::<u32>() as u32;
            let status = RegGetValueW(
                HKEY_CURRENT_USER,
                &HSTRING::from(PERSONALIZE),
                &HSTRING::from(APPS_USE_LIGHT_THEME),
                RRF_RT_REG_DWORD,
                None,
                Some(&mut value as *mut _ as *mut _),
                Some(&mut size),
            );
            (status == ERROR_SUCCESS).then_some(value == 0)
        }
    }

    // -- night light --------------------------------------------------------

    const NIGHT_LIGHT_KEY: &str = concat!(
        r"Software\Microsoft\Windows\CurrentVersion\CloudStore\Store\DefaultAccount\Current\",
        r"default$windows.data.bluelightreduction.bluelightreductionstate\",
        r"windows.data.bluelightreduction.bluelightreductionstate"
    );
    const NIGHT_LIGHT_VALUE: &str = "Data";

    pub struct RegistryBlob;

    impl BlobStore for RegistryBlob {
        fn read(&self) -> Result<Vec<u8>, String> {
            // SAFETY: the documented size-then-fill pattern. The first call
            // passes a null buffer and only learns `size`; the second passes a
            // buffer of exactly `size` bytes with `size` still holding that
            // number, so it cannot overrun. Windows may write fewer bytes than
            // it asked for and updates `size` to say so, which is why the
            // buffer is truncated to the returned length rather than the
            // requested one — an untruncated tail of zeroes would be a
            // different blob, and this parser is deliberately strict about
            // length.
            unsafe {
                let mut size = 0u32;
                let status = RegGetValueW(
                    HKEY_CURRENT_USER,
                    &HSTRING::from(NIGHT_LIGHT_KEY),
                    &HSTRING::from(NIGHT_LIGHT_VALUE),
                    RRF_RT_REG_BINARY,
                    None,
                    None,
                    Some(&mut size),
                );
                if status != ERROR_SUCCESS {
                    return Err(format!("the setting is not present (error {})", status.0));
                }
                let mut buffer = vec![0u8; size as usize];
                let status = RegGetValueW(
                    HKEY_CURRENT_USER,
                    &HSTRING::from(NIGHT_LIGHT_KEY),
                    &HSTRING::from(NIGHT_LIGHT_VALUE),
                    RRF_RT_REG_BINARY,
                    None,
                    Some(buffer.as_mut_ptr() as *mut _),
                    Some(&mut size),
                );
                if status != ERROR_SUCCESS {
                    return Err(format!(
                        "the setting could not be read (error {})",
                        status.0
                    ));
                }
                buffer.truncate(size as usize);
                Ok(buffer)
            }
        }

        fn write(&self, bytes: &[u8]) -> Result<(), String> {
            // SAFETY: as `RegistryTheme::write_light` — the key is closed on
            // every path out, including the failed write, and `bytes` is passed
            // as a slice so its length is its own.
            unsafe {
                let mut key = HKEY::default();
                let status = RegCreateKeyExW(
                    HKEY_CURRENT_USER,
                    &HSTRING::from(NIGHT_LIGHT_KEY),
                    None,
                    None,
                    REG_OPTION_NON_VOLATILE,
                    KEY_SET_VALUE | KEY_READ,
                    None,
                    &mut key,
                    None,
                );
                if status != ERROR_SUCCESS {
                    return Err(format!("could not open the setting (error {})", status.0));
                }
                let status = RegSetValueExW(
                    key,
                    &HSTRING::from(NIGHT_LIGHT_VALUE),
                    None,
                    REG_BINARY,
                    Some(bytes),
                );
                let _ = RegCloseKey(key);
                if status != ERROR_SUCCESS {
                    return Err(format!("the write was refused (error {})", status.0));
                }
                Ok(())
            }
        }
    }

    /// Night light's state, and — when the blob is there but unreadable — the
    /// diagnostic entry that says which build and how many bytes (QT-2).
    ///
    /// A missing value is silent: it means the user has never turned night
    /// light on, not that this build stores it in a shape Flux cannot parse.
    pub fn night_light_state() -> Option<bool> {
        let bytes = RegistryBlob.read().ok()?;
        match parse_night_light(&bytes) {
            Some(blob) => Some(blob.enabled),
            None => {
                record_diagnostic("night_light", REASON_UNKNOWN_LAYOUT, bytes.len());
                None
            }
        }
    }

    /// Focus Assist, through the one documented door. It reads; it does not
    /// write (QT-2).
    pub fn focus_assist_state() -> Option<bool> {
        // SAFETY: `SHQueryUserNotificationState` takes no arguments, writes
        // nothing through a pointer, and returns the state by value.
        unsafe {
            let state = SHQueryUserNotificationState().ok()?;
            // Anything that is not "notifications are accepted" is some form of
            // quiet hours, presentation or full-screen suppression.
            Some(state != QUNS_ACCEPTS_NOTIFICATIONS && state != QUNS_APP)
        }
    }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// QT-1's 2 s state cache
// ---------------------------------------------------------------------------

/// The budget table: "toggle state read, all toggles, p99 20 ms (cached 2 s
/// while visible)". Two seconds is also the poll interval the card uses, so a
/// state changed outside Flux shows up within QT-1's 500 ms of the next poll
/// rather than being served stale from here.
const TOGGLE_CACHE_TTL: Duration = Duration::from_secs(2);

static TOGGLE_CACHE: Mutex<Option<(Instant, Vec<ToggleInfo>)>> = Mutex::new(None);

/// Dropped whenever something changes the answer: any successful `set_toggle`,
/// and `init`. A toggle that still read "off" for two seconds after the user
/// turned it on would look broken.
pub fn invalidate_toggle_cache() {
    *TOGGLE_CACHE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
}

/// Every toggle, its state, and — when it cannot be used — why (QT-1, QT-4).
#[tauri::command]
pub async fn list_toggles() -> Result<Vec<ToggleInfo>, String> {
    {
        let guard = TOGGLE_CACHE
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some((at, rows)) = guard.as_ref() {
            if at.elapsed() < TOGGLE_CACHE_TTL {
                return Ok(rows.clone());
            }
        }
    }

    #[cfg(windows)]
    let rows = live::on_apartment(|| {
        let mut rows = live::radio_rows();
        rows.push(ToggleInfo {
            id: "dark_mode".into(),
            label: "Dark mode".into(),
            group: ToggleGroup::Appearance,
            on: live::dark_mode_state(),
            available: true,
            unavailable_reason: None,
        });
        rows.extend(live::power_plan_rows());
        rows.extend(experimental_rows(
            experimental(),
            live::night_light_state(),
            NIGHT_LIGHT_DISABLED.load(Ordering::Relaxed),
            live::focus_assist_state(),
        ));
        Ok(rows)
    })
    .await?;
    #[cfg(not(windows))]
    let rows: Vec<ToggleInfo> = Vec::new();

    let rows = in_draw_order(rows, &draw_order());
    *TOGGLE_CACHE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some((Instant::now(), rows.clone()));
    Ok(rows)
}

/// QT-2. What Settings → Diagnostics shows for the flagged toggles: which build
/// refused what, and how long the blob it refused was.
#[tauri::command]
pub fn toggles_diagnostics() -> Result<Vec<ToggleDiagnostic>, String> {
    Ok(diagnostics())
}

/// Sets one toggle. `id` is a `ToggleInfo::id`, so a power plan carries its
/// scheme GUID and `on` is ignored for it — selecting a scheme is the action.
#[tauri::command]
pub async fn set_toggle(id: String, on: bool) -> Result<ToggleOutcome, String> {
    let Some(target) = parse_target(&id) else {
        return Err(format!("unknown toggle: {id}"));
    };

    #[cfg(windows)]
    {
        use windows::Devices::Radios::RadioKind;
        let outcome = live::on_apartment(move || {
            Ok(match target {
                Target::Wifi => live::set_radio(&id, RadioKind::WiFi, on),
                Target::Bluetooth => live::set_radio(&id, RadioKind::Bluetooth, on),
                Target::DarkMode => {
                    match apply_dark_mode(&live::RegistryTheme, on, dark_mode_apps_only()) {
                        Ok(()) => ToggleOutcome::Ok { id, on },
                        Err(message) => ToggleOutcome::Failed { id, message },
                    }
                }
                Target::PowerPlan(guid) => live::set_power_plan(&id, &guid),
                Target::NightLight => {
                    if !experimental() {
                        ToggleOutcome::Unsupported {
                            id,
                            message: "Night light is an experimental toggle; turn experimental toggles on in Settings.".into(),
                        }
                    } else if NIGHT_LIGHT_DISABLED.load(Ordering::Relaxed) {
                        ToggleOutcome::DisabledForSession {
                            id,
                            message: disabled_message("Night light"),
                        }
                    } else {
                        set_blob_state(
                            &live::RegistryBlob,
                            &id.clone(),
                            "Night light",
                            on,
                            &|reason, blob_len| {
                                record_diagnostic("night_light", reason, blob_len);
                                // A read that simply found nothing is not a
                                // build that refuses the write, so it does not
                                // cost the toggle the rest of the session.
                                if reason != REASON_UNREADABLE {
                                    NIGHT_LIGHT_DISABLED.store(true, Ordering::Relaxed);
                                }
                            },
                        )
                    }
                }
                // QT-2: the documented read path cannot write, and Flux is not
                // shipping a second undocumented blob writer to do it.
                Target::FocusAssist => ToggleOutcome::Unsupported {
                    id,
                    message:
                        "Windows lets Flux read Focus assist but not change it. Use the notification centre."
                            .into(),
                },
            })
        })
        .await;
        // Any answer but "nothing happened" means the cached reading is now a
        // description of the past. Dropped on every outcome rather than only on
        // `Ok`, because a denial can itself be new information.
        invalidate_toggle_cache();
        outcome
    }
    #[cfg(not(windows))]
    {
        let _ = (target, on);
        Ok(ToggleOutcome::Unsupported {
            id,
            message: "Toggles are a Windows feature.".into(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[test]
    fn radio_states_map_to_readings() {
        assert_eq!(radio_reading(RADIO_ON), RadioReading::On);
        assert_eq!(radio_reading(RADIO_OFF), RadioReading::Off);
        assert_eq!(radio_reading(RADIO_DISABLED), RadioReading::HardBlocked);
        assert_eq!(radio_reading(RADIO_UNKNOWN), RadioReading::Unknown);
        assert_eq!(radio_reading(99), RadioReading::Unknown);
    }

    #[test]
    fn an_allowed_radio_is_a_live_tile() {
        let row = radio_row("wifi", "Wi-Fi", RadioReading::On, ACCESS_ALLOWED);
        assert!(row.available);
        assert_eq!(row.on, Some(true));
        assert_eq!(row.unavailable_reason, None);
    }

    #[test]
    fn a_denied_radio_is_disabled_with_a_reason_not_an_error() {
        // QT-1: DeniedBySystem renders a disabled tile with a tooltip.
        let row = radio_row("wifi", "Wi-Fi", RadioReading::On, ACCESS_DENIED_BY_SYSTEM);
        assert!(!row.available);
        assert_eq!(row.on, Some(true), "the state it could read is still shown");
        let reason = row.unavailable_reason.unwrap();
        assert!(reason.contains("group policy"), "{reason}");

        let by_user = radio_row("wifi", "Wi-Fi", RadioReading::Off, ACCESS_DENIED_BY_USER);
        assert!(!by_user.available);
        assert!(by_user.unavailable_reason.unwrap().contains("Privacy"));
    }

    #[test]
    fn a_hard_blocked_radio_cannot_be_turned_on() {
        let row = radio_row(
            "bluetooth",
            "Bluetooth",
            RadioReading::HardBlocked,
            ACCESS_ALLOWED,
        );
        assert!(!row.available);
        assert_eq!(row.on, Some(false));
        assert!(row.unavailable_reason.unwrap().contains("hardware"));
    }

    #[test]
    fn an_unreadable_radio_is_never_drawn_as_off() {
        let row = radio_row("wifi", "Wi-Fi", RadioReading::Unknown, ACCESS_ALLOWED);
        assert_eq!(row.on, None);
        assert!(!row.available);
    }

    /// A radio that remembers what it was told, so the set-then-read-back
    /// QT-1 asks for needs no radio.
    struct FakeRadio {
        access: i32,
        state: RefCell<Option<i32>>,
        /// What `SetStateAsync` answers with; `Allowed` unless a test says
        /// otherwise. `None` makes the call itself fail.
        set_status: Option<i32>,
        calls: RefCell<Vec<String>>,
    }

    impl FakeRadio {
        fn new(state: Option<i32>) -> Self {
            FakeRadio {
                access: ACCESS_ALLOWED,
                state: RefCell::new(state),
                set_status: Some(ACCESS_ALLOWED),
                calls: RefCell::new(Vec::new()),
            }
        }
    }

    impl RadioControl for FakeRadio {
        fn request_access(&self) -> i32 {
            self.calls.borrow_mut().push("access".into());
            self.access
        }
        fn state(&self) -> Option<i32> {
            *self.state.borrow()
        }
        fn set_state(&self, on: bool) -> Result<i32, String> {
            self.calls.borrow_mut().push(format!("set {on}"));
            let status = self.set_status.ok_or("the radio is busy".to_string())?;
            if status == ACCESS_ALLOWED {
                *self.state.borrow_mut() = Some(if on { RADIO_ON } else { RADIO_OFF });
            }
            Ok(status)
        }
    }

    #[test]
    fn a_radio_is_set_and_reads_back_changed() {
        let radio = FakeRadio::new(Some(RADIO_OFF));
        assert_eq!(read_radio(&radio, "wifi", "Wi-Fi").on, Some(false));

        let outcome = write_radio(&radio, "wifi", true);
        assert_eq!(
            outcome,
            ToggleOutcome::Ok {
                id: "wifi".into(),
                on: true
            }
        );
        assert_eq!(read_radio(&radio, "wifi", "Wi-Fi").on, Some(true));
        assert_eq!(
            radio.calls.borrow()[0],
            "access",
            "RequestAccessAsync must come before the first SetStateAsync (QT-1)"
        );
    }

    #[test]
    fn a_denied_radio_is_never_asked_to_change() {
        let radio = FakeRadio {
            access: ACCESS_DENIED_BY_SYSTEM,
            ..FakeRadio::new(Some(RADIO_OFF))
        };
        let outcome = write_radio(&radio, "wifi", true);
        assert!(matches!(outcome, ToggleOutcome::Denied { .. }));
        assert!(
            !radio.calls.borrow().iter().any(|c| c.starts_with("set")),
            "a denied machine must not be asked to change the radio"
        );
    }

    #[test]
    fn a_missing_radio_is_unsupported_not_a_failure() {
        let radio = FakeRadio::new(None);
        assert!(matches!(
            write_radio(&radio, "bluetooth", true),
            ToggleOutcome::Unsupported { .. }
        ));
    }

    #[test]
    fn a_set_that_answers_denied_is_a_denial_not_a_failure() {
        let radio = FakeRadio {
            set_status: Some(ACCESS_DENIED_BY_USER),
            ..FakeRadio::new(Some(RADIO_OFF))
        };
        match write_radio(&radio, "wifi", true) {
            ToggleOutcome::Denied { message, .. } => assert!(message.contains("Privacy")),
            other => panic!("expected a denial, got {other:?}"),
        }
        assert_eq!(read_radio(&radio, "wifi", "Wi-Fi").on, Some(false));
    }

    #[test]
    fn a_set_that_throws_is_a_failure() {
        let radio = FakeRadio {
            set_status: None,
            ..FakeRadio::new(Some(RADIO_OFF))
        };
        assert!(matches!(
            write_radio(&radio, "wifi", true),
            ToggleOutcome::Failed { .. }
        ));
    }

    /// Records the theme writes and the broadcast in order.
    #[derive(Default)]
    struct RecordingTheme {
        calls: RefCell<Vec<String>>,
    }

    impl ThemeSink for RecordingTheme {
        fn write_light(&self, value_name: &str, light: u32) -> Result<(), String> {
            self.calls
                .borrow_mut()
                .push(format!("write {value_name}={light}"));
            Ok(())
        }
        fn broadcast(&self, param: &str) -> Result<(), String> {
            self.calls.borrow_mut().push(format!("broadcast {param}"));
            Ok(())
        }
    }

    #[test]
    fn dark_mode_writes_both_values_then_broadcasts_once() {
        let sink = RecordingTheme::default();
        apply_dark_mode(&sink, true, false).unwrap();
        assert_eq!(
            *sink.calls.borrow(),
            vec![
                "write AppsUseLightTheme=0".to_string(),
                "write SystemUsesLightTheme=0".to_string(),
                "broadcast ImmersiveColorSet".to_string(),
            ],
            "the broadcast must come after both writes, and exactly once"
        );
    }

    #[test]
    fn light_mode_writes_one_not_zero() {
        let sink = RecordingTheme::default();
        apply_dark_mode(&sink, false, false).unwrap();
        assert!(sink.calls.borrow()[0].ends_with("=1"));
    }

    #[test]
    fn apps_only_leaves_the_taskbar_alone() {
        let sink = RecordingTheme::default();
        apply_dark_mode(&sink, true, true).unwrap();
        assert_eq!(
            *sink.calls.borrow(),
            vec![
                "write AppsUseLightTheme=0".to_string(),
                "broadcast ImmersiveColorSet".to_string(),
            ]
        );
    }

    #[test]
    fn a_failed_write_does_not_broadcast() {
        struct Failing;
        impl ThemeSink for Failing {
            fn write_light(&self, _: &str, _: u32) -> Result<(), String> {
                Err("access denied".into())
            }
            fn broadcast(&self, _: &str) -> Result<(), String> {
                panic!("a broadcast after a failed write would repaint a lie");
            }
        }
        assert!(apply_dark_mode(&Failing, true, false).is_err());
    }

    // -- QT-2 fixtures ------------------------------------------------------
    //
    // Synthesised to the layout `layout` declares rather than captured from
    // real machines. The two shapes below stand in for the two builds QT-2's
    // acceptance asks for; capturing genuine blobs is noted as outstanding.

    fn blob_off(len: usize) -> Vec<u8> {
        let mut v = vec![0u8; len];
        v[..4].copy_from_slice(&layout::MAGIC);
        v[layout::STATE_INDEX] = layout::STATE_OFF;
        v
    }

    fn blob_on(len: usize) -> Vec<u8> {
        let mut v = blob_off(len - layout::ON_PAYLOAD.len());
        v[layout::STATE_INDEX] = layout::STATE_ON;
        v.splice(
            layout::PAYLOAD_INDEX..layout::PAYLOAD_INDEX,
            layout::ON_PAYLOAD,
        );
        v
    }

    /// The checked-in fixtures under `tests/fixtures/`. QT-2's acceptance asks
    /// for blobs captured from at least two Windows builds; these are two
    /// *lengths* built to the documented-by-nobody layout above, which proves
    /// the parser handles both shapes but does not prove the shapes are real.
    /// Replacing them with genuine captures is outstanding work, and it is the
    /// one thing that would let this toggle leave the experimental flag.
    fn fixture(name: &str) -> Vec<u8> {
        std::fs::read(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("tests/fixtures")
                .join(name),
        )
        .unwrap_or_else(|e| panic!("fixture {name}: {e}"))
    }

    #[test]
    fn the_checked_in_synthetic_fixtures_parse_to_the_states_their_names_claim() {
        assert_eq!(
            parse_night_light(&fixture("night_light_off_35.synthetic.bin")),
            Some(NightLightBlob { enabled: false })
        );
        assert_eq!(
            parse_night_light(&fixture("night_light_on_41.synthetic.bin")),
            Some(NightLightBlob { enabled: true })
        );
    }

    #[test]
    fn a_known_blob_parses_in_both_states_and_both_lengths() {
        for len in [35usize, 41] {
            assert_eq!(
                parse_night_light(&blob_off(len)),
                Some(NightLightBlob { enabled: false }),
                "len {len}"
            );
            assert_eq!(
                parse_night_light(&blob_on(len)),
                Some(NightLightBlob { enabled: true }),
                "len {len}"
            );
        }
    }

    #[test]
    fn an_unknown_layout_is_refused_rather_than_guessed_at() {
        // Wrong magic, out-of-range length, an unrecognised state byte, and an
        // "on" blob missing the payload that makes it on.
        let mut wrong_magic = blob_off(41);
        wrong_magic[0] = 0x00;
        assert_eq!(parse_night_light(&wrong_magic), None);

        assert_eq!(parse_night_light(&blob_off(200)), None);
        assert_eq!(parse_night_light(&[]), None);

        let mut odd_state = blob_off(41);
        odd_state[layout::STATE_INDEX] = 0x77;
        assert_eq!(parse_night_light(&odd_state), None);

        let mut lying = blob_off(41);
        lying[layout::STATE_INDEX] = layout::STATE_ON;
        assert_eq!(
            parse_night_light(&lying),
            None,
            "a blob claiming on without the payload is a layout Flux has not seen"
        );

        assert_eq!(night_light_bytes(&wrong_magic, true), None);
    }

    #[test]
    fn flipping_a_known_blob_round_trips() {
        let off = blob_off(39);
        let on = night_light_bytes(&off, true).unwrap();
        assert!(parse_night_light(&on).unwrap().enabled);
        let back = night_light_bytes(&on, false).unwrap();
        assert_eq!(back, off, "the flip is its own inverse");
    }

    /// A store that can be told to swallow writes, which is the failure QT-2's
    /// read-back exists to catch.
    struct FakeBlobStore {
        bytes: RefCell<Vec<u8>>,
        writes: RefCell<Vec<Vec<u8>>>,
        honour_writes: bool,
    }

    impl FakeBlobStore {
        fn new(initial: Vec<u8>, honour_writes: bool) -> Self {
            FakeBlobStore {
                bytes: RefCell::new(initial),
                writes: RefCell::new(Vec::new()),
                honour_writes,
            }
        }
    }

    impl BlobStore for FakeBlobStore {
        fn read(&self) -> Result<Vec<u8>, String> {
            Ok(self.bytes.borrow().clone())
        }
        fn write(&self, bytes: &[u8]) -> Result<(), String> {
            self.writes.borrow_mut().push(bytes.to_vec());
            if self.honour_writes {
                *self.bytes.borrow_mut() = bytes.to_vec();
            }
            Ok(())
        }
    }

    /// Everything `on_failure` was told, so a test can assert the diagnostic
    /// QT-2 requires rather than merely that something went wrong.
    #[derive(Default)]
    struct Failures(RefCell<Vec<(String, usize)>>);

    impl Failures {
        fn record(&self) -> impl Fn(&str, usize) + '_ {
            move |reason, len| self.0.borrow_mut().push((reason.to_string(), len))
        }
        fn only(&self) -> (String, usize) {
            let calls = self.0.borrow();
            assert_eq!(calls.len(), 1, "expected exactly one failure: {calls:?}");
            calls[0].clone()
        }
    }

    #[test]
    fn a_write_that_takes_is_reported_as_done() {
        let store = FakeBlobStore::new(blob_off(39), true);
        let failures = Failures::default();
        let outcome = set_blob_state(
            &store,
            "night_light",
            "Night light",
            true,
            &failures.record(),
        );
        assert_eq!(
            outcome,
            ToggleOutcome::Ok {
                id: "night_light".into(),
                on: true
            }
        );
        assert!(failures.0.borrow().is_empty());
        assert!(parse_night_light(&store.read().unwrap()).unwrap().enabled);
    }

    #[test]
    fn a_write_that_does_not_take_is_reverted_disabled_and_recorded() {
        let original = blob_off(39);
        let store = FakeBlobStore::new(original.clone(), false);
        let failures = Failures::default();

        let outcome = set_blob_state(
            &store,
            "night_light",
            "Night light",
            true,
            &failures.record(),
        );

        match outcome {
            ToggleOutcome::DisabledForSession { id, message } => {
                assert_eq!(id, "night_light");
                assert!(message.contains("Night light"), "{message}");
                assert!(message.contains("turned off"), "{message}");
            }
            other => panic!("expected the toggle to be disabled, got {other:?}"),
        }
        assert_eq!(
            failures.only(),
            (REASON_NOT_HONOURED.to_string(), original.len()),
            "QT-2 wants the observed blob length recorded, not only the failure"
        );
        assert_eq!(
            store.writes.borrow().last().unwrap(),
            &original,
            "the last write must put the original bytes back"
        );
    }

    #[test]
    fn an_unrecognised_blob_is_never_written_to_and_its_length_is_recorded() {
        let bytes = vec![0xde, 0xad, 0xbe, 0xef];
        let store = FakeBlobStore::new(bytes.clone(), true);
        let failures = Failures::default();
        let outcome = set_blob_state(
            &store,
            "night_light",
            "Night light",
            true,
            &failures.record(),
        );
        assert!(matches!(outcome, ToggleOutcome::DisabledForSession { .. }));
        assert!(
            store.writes.borrow().is_empty(),
            "an unknown layout must not be written to at all"
        );
        assert_eq!(
            failures.only(),
            (REASON_UNKNOWN_LAYOUT.to_string(), bytes.len())
        );
    }

    #[test]
    fn a_setting_that_is_not_there_is_a_failure_rather_than_a_disable() {
        // A machine that has never turned night light on has no value to read.
        // That is not a build whose layout Flux cannot parse, and it must not
        // cost the toggle the rest of the session.
        struct Absent;
        impl BlobStore for Absent {
            fn read(&self) -> Result<Vec<u8>, String> {
                Err("the setting is not present".into())
            }
            fn write(&self, _: &[u8]) -> Result<(), String> {
                panic!("nothing should be written when the value cannot be read");
            }
        }
        let failures = Failures::default();
        let outcome = set_blob_state(
            &Absent,
            "night_light",
            "Night light",
            true,
            &failures.record(),
        );
        assert!(matches!(outcome, ToggleOutcome::Failed { .. }));
        assert_eq!(failures.only(), (REASON_UNREADABLE.to_string(), 0));
    }

    #[test]
    fn a_revert_that_also_fails_says_the_setting_may_have_been_left_changed() {
        /// Accepts the change and then refuses to take it back — the worst of
        /// the three, and the one where the ordinary "the toggle has been
        /// turned off" message would be a lie.
        struct RefusesToRevert {
            original: Vec<u8>,
            bytes: RefCell<Vec<u8>>,
        }
        impl BlobStore for RefusesToRevert {
            fn read(&self) -> Result<Vec<u8>, String> {
                Ok(self.bytes.borrow().clone())
            }
            fn write(&self, bytes: &[u8]) -> Result<(), String> {
                if bytes == self.original {
                    return Err("the key is locked".into());
                }
                // Accepted, but not honoured: the read-back still says off.
                Ok(())
            }
        }

        let original = blob_off(39);
        let store = RefusesToRevert {
            original: original.clone(),
            bytes: RefCell::new(original.clone()),
        };
        let failures = Failures::default();

        let outcome = set_blob_state(
            &store,
            "night_light",
            "Night light",
            true,
            &failures.record(),
        );

        match outcome {
            ToggleOutcome::DisabledForSession { message, .. } => {
                assert!(
                    message.contains("may have been left changed"),
                    "the user must not be told nothing happened: {message}"
                );
                assert!(message.contains("Windows Settings"), "{message}");
            }
            other => panic!("expected the toggle to be disabled, got {other:?}"),
        }
        assert_eq!(
            failures.only(),
            (REASON_REVERT_FAILED.to_string(), original.len()),
            "a failed revert is its own diagnostic, not the ordinary one"
        );
    }

    #[test]
    fn the_shortest_accepted_blob_can_still_be_turned_off() {
        // The floor has to leave room for the off form, which is two bytes
        // shorter. A floor of 34 made `night_light_bytes` build a correct
        // 32-byte off-blob and then reject its own output.
        let on = blob_on(layout::MIN_LEN + layout::ON_PAYLOAD.len());
        assert!(parse_night_light(&on).unwrap().enabled);
        let off = night_light_bytes(&on, false).expect("the off form must survive the floor");
        assert_eq!(off.len(), layout::MIN_LEN);
        assert!(!parse_night_light(&off).unwrap().enabled);
    }

    #[test]
    fn a_recorded_diagnostic_carries_the_build_and_the_length() {
        clear_diagnostics();
        record_diagnostic("night_light", REASON_UNKNOWN_LAYOUT, 37);
        let entries = diagnostics();
        let entry = entries.last().expect("one entry");
        assert_eq!(entry.toggle, "night_light");
        assert_eq!(entry.reason, REASON_UNKNOWN_LAYOUT);
        assert_eq!(entry.blob_len, 37);
        // Zero off Windows and a real build number on it — either way the field
        // is filled in, which is what makes the entry actionable later.
        assert_eq!(entry.windows_build, crate::audio_devices::build_number());
        clear_diagnostics();
    }

    fn toggle_row(id: &str, group: ToggleGroup) -> ToggleInfo {
        ToggleInfo {
            id: id.into(),
            label: id.into(),
            group,
            on: Some(false),
            available: true,
            unavailable_reason: None,
        }
    }

    #[test]
    fn the_draw_order_reorders_without_dropping() {
        let rows = vec![
            toggle_row("dark_mode", ToggleGroup::Appearance),
            toggle_row("wifi", ToggleGroup::Radio),
            toggle_row("bluetooth", ToggleGroup::Radio),
        ];
        let ordered = in_draw_order(rows.clone(), &["wifi".into(), "bluetooth".into()]);
        assert_eq!(
            ordered.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
            vec!["wifi", "bluetooth", "dark_mode"],
            "a row the config does not name keeps its place after the ones it does"
        );

        // An id no build produces finds no row and changes nothing (§8).
        let ordered = in_draw_order(rows.clone(), &["airplane_mode".into(), "bluetooth".into()]);
        assert_eq!(ordered.len(), 3);
        assert_eq!(ordered[0].id, "bluetooth");

        // An empty list means "whatever the backend produced".
        assert_eq!(in_draw_order(rows.clone(), &[]), rows);
    }

    #[test]
    fn the_experimental_pair_is_absent_until_the_flag_is_on() {
        assert!(experimental_rows(false, Some(true), false, Some(false)).is_empty());
        let rows = experimental_rows(true, Some(true), false, Some(false));
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].id, "night_light");
        assert!(rows[0].available);
        assert_eq!(rows[1].id, "focus_assist");
        assert!(
            !rows[1].available,
            "Focus assist can be read but not written (QT-2)"
        );
    }

    #[test]
    fn a_session_disabled_night_light_stays_disabled() {
        let rows = experimental_rows(true, Some(true), true, None);
        assert!(!rows[0].available);
        assert!(rows[0]
            .unavailable_reason
            .as_deref()
            .unwrap()
            .contains("turned off"));
    }

    #[test]
    fn an_unparseable_night_light_blob_disables_the_row() {
        let rows = experimental_rows(true, None, false, None);
        assert!(!rows[0].available);
        assert!(rows[0]
            .unavailable_reason
            .as_deref()
            .unwrap()
            .contains("does not recognise"));
    }

    #[test]
    fn power_rows_mark_exactly_the_active_scheme() {
        let schemes = vec![
            ("{381b}".to_string(), "Balanced".to_string()),
            ("{8c5e}".to_string(), "Power saver".to_string()),
        ];
        let rows = power_rows(&schemes, Some("{8c5e}"));
        assert_eq!(rows[0].id, "power_plan:{381b}");
        assert_eq!(rows[0].label, "Power plan: Balanced");
        assert_eq!(rows[0].on, Some(false));
        assert_eq!(rows[1].on, Some(true));
        assert_eq!(rows.iter().filter(|r| r.on == Some(true)).count(), 1);
    }

    #[test]
    fn toggle_ids_round_trip_including_the_parameterised_one() {
        assert_eq!(parse_target("wifi"), Some(Target::Wifi));
        assert_eq!(parse_target("bluetooth"), Some(Target::Bluetooth));
        assert_eq!(parse_target("dark_mode"), Some(Target::DarkMode));
        assert_eq!(parse_target("night_light"), Some(Target::NightLight));
        assert_eq!(parse_target("focus_assist"), Some(Target::FocusAssist));
        assert_eq!(
            parse_target("power_plan:{381b4222}"),
            Some(Target::PowerPlan("{381b4222}".into()))
        );
        assert_eq!(parse_target("airplane_mode"), None, "QT-3 is not built");
    }

    /// Run by hand: `cargo test -- --ignored live_dark_mode_roundtrip`.
    /// Flips the system theme, asserts the read-back, and restores it. Explorer
    /// repainting is a manual observation — watch the taskbar while it runs.
    #[test]
    #[ignore]
    fn live_dark_mode_roundtrip() {
        #[cfg(windows)]
        {
            let before = live::dark_mode_state().expect("a theme value");
            apply_dark_mode(&live::RegistryTheme, !before, false).unwrap();
            assert_eq!(live::dark_mode_state(), Some(!before));
            apply_dark_mode(&live::RegistryTheme, before, false).unwrap();
            assert_eq!(live::dark_mode_state(), Some(before));
        }
    }

    /// Run by hand. Lists what this machine actually reports, which is the only
    /// way to see the radio and power halves without a fake.
    #[test]
    #[ignore]
    fn live_toggle_listing() {
        let rows = tauri::async_runtime::block_on(list_toggles()).unwrap();
        assert!(rows.iter().any(|r| r.id == "wifi"));
        assert!(rows.iter().any(|r| r.id == "dark_mode"));
        assert!(
            rows.iter().any(|r| r.id.starts_with("power_plan:")),
            "every machine has at least one power scheme"
        );
    }
}
