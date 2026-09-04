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

    tauri_build::build()
}
