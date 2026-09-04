//! Compiles the settings catalogue, then runs the ordinary Tauri build.
//!
//! `resources/settings-index.toml` is what people edit; `resources/settings-index.json`
//! is what ships (SI-37, SI-39). The compile step validates every entry and
//! **fails the build** on a bad one — a catalogue that silently loses a page is
//! the defect this whole section exists to fix, so it may not be a warning.
//!
//! The generated JSON is committed alongside the TOML so a reviewer can see
//! exactly what the app will read; `shipped_json_matches_the_toml` in
//! `settings_index.rs` is the check that the two have not drifted (SI-39).

include!("src/catalogue.rs");

const TOML_PATH: &str = "resources/settings-index.toml";
const JSON_PATH: &str = "resources/settings-index.json";

fn main() {
    println!("cargo:rerun-if-changed={TOML_PATH}");
    println!("cargo:rerun-if-changed=src/catalogue.rs");
    // Also the output. `settings_index.rs` bakes it in with `include_str!`, so a
    // JSON edited or reverted by hand has to be repaired before the next
    // compile rather than at the next TOML change — without this, cargo sees no
    // changed input and the stale file goes on being compiled into the binary.
    println!("cargo:rerun-if-changed={JSON_PATH}");

    let source = std::fs::read_to_string(TOML_PATH)
        .unwrap_or_else(|e| panic!("flux: cannot read {TOML_PATH}: {e}"));
    let catalogue = compile(&source)
        .unwrap_or_else(|e| panic!("flux: {TOML_PATH} is not a valid settings catalogue: {e}"));

    let json = serde_json::to_string_pretty(&catalogue)
        .unwrap_or_else(|e| panic!("flux: cannot serialise the settings catalogue: {e}"));

    // Written only when it differs, so an unchanged catalogue does not touch the
    // file's mtime and re-trigger everything downstream of it on every build.
    let current = std::fs::read_to_string(JSON_PATH).unwrap_or_default();
    if current.trim() != json.trim() {
        std::fs::write(JSON_PATH, format!("{json}\n"))
            .unwrap_or_else(|e| panic!("flux: cannot write {JSON_PATH}: {e}"));
    }

    emit_build_sha();

    tauri_build::build()
}

/// PA-22: the commit SHA is build metadata, shown in Diagnostics, and never part
/// of the version string the installer uses — MSI `ProductVersion` accepts three
/// numeric fields and nothing else.
///
/// A build with no git (a source tarball, a vendored crate) simply does not set
/// the variable, and `diagnostics::build_sha` reports `unknown`. Failing the
/// build over a missing SHA would make a supported way of building Flux stop
/// working for the sake of a diagnostic line.
fn emit_build_sha() {
    // Not `rerun-if-changed=.git/HEAD`: on a detached head or a worktree that is
    // the wrong file, and a stale SHA in a dev build is a smaller problem than a
    // rebuild rule that quietly stops firing.
    println!("cargo:rerun-if-env-changed=FLUX_BUILD_SHA");
    if std::env::var_os("FLUX_BUILD_SHA").is_some() {
        return;
    }
    let sha = std::process::Command::new("git")
        .args(["rev-parse", "--short=12", "HEAD"])
        .output()
        .ok()
        .filter(|out| out.status.success())
        .and_then(|out| String::from_utf8(out.stdout).ok());
    if let Some(sha) = sha {
        println!("cargo:rustc-env=FLUX_BUILD_SHA={}", sha.trim());
    }
}
