//! PA-52's gates, as tests rather than as a promise.
//!
//! "There is no telemetry. Ever." is a positioning commitment, not a default
//! that can be flipped, and a commitment nothing checks is a commitment that
//! survives exactly until somebody adds a convenient crate. So the two
//! statically checkable halves of PA-52 live here and run on every `cargo test`,
//! which is to say on every PR:
//!
//! - no HTTP client crate enters the tree outside the updater's own subtree;
//! - no hardcoded URL appears in `src/` or `src-tauri/src/` that is not on the
//!   allow-list below.
//!
//! The third gate — an hour of `pktmon` showing zero packets from an idle
//! `flux.exe` — is a release-checklist step and cannot be a unit test.
//!
//! This module is tests and the two lists they read. The lists are `pub` because
//! they are also the documentation: the answer to "what is Flux allowed to talk
//! to" should be a list somebody can read, not a claim somebody has to trust.
//!
//! `datastore::network_policy` reads them too: the Privacy page shows the user
//! the same two lists these tests enforce, so the answer on screen cannot drift
//! from the answer in the gate. The `dead_code` allowance is for the items no
//! caller outside the tests happens to name.
#![cfg_attr(not(test), allow(dead_code))]

/// Every host Flux is allowed to name in its own source (PA-52's three
/// categories). Adding to this list is the decision; the test is only the thing
/// that makes the decision explicit.
pub const ALLOWED_HOSTS: &[&str] = &[
    // Category 2: an action the user explicitly took in that moment.
    "www.google.com",
    "github.com",
    // Category 3: the weather widget, only when `weather_place` is set and
    // `weather_connect` is true.
    "api.open-meteo.com",
    "geocoding-api.open-meteo.com",
    // Neither a category nor a call: `example.com` is reserved by RFC 2606 and
    // is what the URL-handling code uses as a placeholder.
    "example.com",
    "www.example.com",
    // Not a call either: the SVG namespace name, which the review page's
    // generated icons declare (`xmlns`) and no browser ever fetches.
    "www.w3.org",
    // Tauri's own loopback origins, named by the CSP (PA-53). Not outbound.
    "ipc.localhost",
    "asset.localhost",
    "localhost:1420",
];

/// One kind of outbound request PR-8 permits, in the words the Privacy page
/// uses to state it.
///
/// PR-8 said "exactly two" and the Privacy statement repeated it, while the
/// weather card had been asking Open-Meteo for a place and a forecast since
/// before either sentence was written. The list is the fix: the surface reads
/// its clauses from here, so a fourth kind cannot be added without the page
/// that promises there are only three changing with it.
pub struct Outbound {
    /// Stable id, so the frontend can key prose to a row without matching text.
    pub id: &'static str,
    /// What the request is.
    pub what: &'static str,
    /// The condition under which it happens at all.
    pub when: &'static str,
    /// The hosts it reaches. Every one is on `ALLOWED_HOSTS`, asserted below.
    pub hosts: &'static [&'static str],
    /// Whether the user asked for this one in the moment it happened. The
    /// updater is the only row that is not, which is why it is the only one
    /// with a switch.
    pub user_initiated: bool,
}

/// Every kind of outbound request a shipping build makes (PR-8, as amended
/// 2026-09-04).
pub const OUTBOUND: &[Outbound] = &[
    Outbound {
        id: "updater",
        what: "Checks whether there is a new version of Flux",
        when: "Only while update checks are on, which you can turn off",
        hosts: &["github.com"],
        user_initiated: false,
    },
    Outbound {
        id: "web_search",
        what: "Opens a web search in your browser",
        when: "Only when you press Enter on a \"search the web\" result",
        hosts: &["www.google.com"],
        user_initiated: true,
    },
    Outbound {
        id: "weather",
        what: "Asks Open-Meteo where your place is and what the weather there is",
        when:
            "Only while the weather card is on, you have set a place and you have pressed Connect",
        hosts: &["geocoding-api.open-meteo.com", "api.open-meteo.com"],
        user_initiated: true,
    },
];

/// Where update checks look, named here so the product surface can state it.
///
/// ST-15 requires Settings → Privacy to carry "a single line stating the
/// network policy with the updater's URL", and PR-8 makes the updater one of
/// only three outbound calls a shipping build makes; the other two are the
/// browser launch for a web-search result and the weather card's place lookup
/// and forecast. Releases are published as
/// GitHub release assets (PA-30), so this names the `github.com` entry above
/// rather than adding a host — a second origin here would be a second thing to
/// keep in step with the allow-list.
pub const UPDATER_ORIGIN: &str = "https://github.com";

/// HTTP and WebSocket clients that must not enter the dependency tree.
///
/// PA-52 names these five. When the updater lands (§2.6) it brings its own
/// client, and the exemption is the updater plugin's subtree specifically — not
/// a hole in this list.
pub const BANNED_CLIENTS: &[&str] = &["reqwest", "hyper", "ureq", "tokio-tungstenite", "isahc"];

/// The banned clients that are *already* in `Cargo.lock`, and why.
///
/// `reqwest` and the `hyper` it brings are dependencies of `tauri` itself, for
/// targets and features Flux does not build: `cargo tree -i reqwest
/// --target x86_64-pc-windows-msvc` reports nothing, so no HTTP client is
/// linked into `flux.exe`. They are in the lockfile because a lockfile is the
/// union over every target.
///
/// This list is the point of the test below. A banned client appearing that is
/// *not* on it is a new one, and a new one is the thing PA-52 exists to stop.
/// `tauri-plugin-updater` will join it when §2.6 lands, which is the exemption
/// PA-52 names.
pub const KNOWN_CLIENT_OWNERS: &[&str] = &["reqwest", "hyper"];

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::{Path, PathBuf};

    /// ST-15: the line Settings shows names an origin that is actually allowed.
    /// A URL in the product surface that the allow-list does not carry would be
    /// a promise the network gate never checked.
    #[test]
    fn the_updater_origin_is_on_the_allow_list() {
        let host = UPDATER_ORIGIN
            .strip_prefix("https://")
            .expect("the updater origin is https");
        assert!(
            ALLOWED_HOSTS.contains(&host),
            "{host} is shown in Settings but is not on the PA-52 allow-list"
        );
    }

    /// The same rule as the updater origin, over every row: a request the
    /// product surface describes must be one the network gate already permits.
    #[test]
    fn every_outbound_row_names_only_allowed_hosts() {
        assert!(!OUTBOUND.is_empty());
        for row in OUTBOUND {
            assert!(!row.hosts.is_empty(), "{} names no host", row.id);
            for host in row.hosts {
                assert!(
                    ALLOWED_HOSTS.contains(host),
                    "PR-8: {} names {host}, which is not on the PA-52 allow-list",
                    row.id
                );
            }
        }
    }

    /// PR-9: the one request the user did not ask for in the moment is the one
    /// with a switch. If a second such row is ever added, this fails and the
    /// Privacy statement has to be rewritten before it can ship.
    #[test]
    fn only_the_updater_is_not_user_initiated() {
        let unattended: Vec<&str> = OUTBOUND
            .iter()
            .filter(|row| !row.user_initiated)
            .map(|row| row.id)
            .collect();
        assert_eq!(unattended, vec!["updater"]);
    }

    fn repo_root() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .expect("src-tauri has a parent")
            .to_path_buf()
    }

    /// Every `.ts`, `.tsx` and `.rs` file under a directory.
    ///
    /// The walk collects test files too; it is each caller that decides what to
    /// do with them. `no_source_file_names_a_host_outside_the_allow_list` skips
    /// `*.test.*` and `*.fixture.*` — a host named as a fixture is not a call
    /// Flux makes — while the `eprintln!` gate reads every file and cuts each
    /// one at its first `#[cfg(test)]` instead.
    fn sources(dir: &Path, out: &mut Vec<PathBuf>) {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                sources(&path, out);
            } else if matches!(
                path.extension().and_then(|e| e.to_str()),
                Some("ts" | "tsx" | "rs")
            ) {
                out.push(path);
            }
        }
    }

    /// True for a file under this crate's `src/bin/`, and nothing else.
    ///
    /// `src/bin/` is not shipping Rust: WS-57's `flux-testwin` is a test harness
    /// whose stdout *is* its protocol, and a `tracing` line there would go to a
    /// subscriber it never installs while the integration tests read nothing.
    ///
    /// Anchored at the manifest directory rather than matched anywhere in the
    /// path, because "any component named `bin`" also exempts a future
    /// `src/shell/bin/` and every checkout that happens to sit under a `bin`
    /// directory — which would turn PA-46's gate off for the whole crate on one
    /// developer's machine and nowhere else.
    fn is_harness_bin(file: &Path) -> bool {
        let Ok(relative) = file.strip_prefix(env!("CARGO_MANIFEST_DIR")) else {
            return false;
        };
        let mut parts = relative.components();
        matches!(
            (parts.next(), parts.next()),
            (Some(first), Some(second))
                if first.as_os_str() == "src" && second.as_os_str() == "bin"
        )
    }

    /// Pulls the host out of every `http://` or `https://` in `text`.
    fn hosts_in(text: &str) -> Vec<String> {
        let mut found = Vec::new();
        for (index, _) in text.match_indices("//") {
            let before = &text[..index];
            if !before.ends_with("http:") && !before.ends_with("https:") {
                continue;
            }
            let rest = &text[index + 2..];
            let host: String = rest
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':'))
                .collect();
            // A trailing colon is a URL's port separator with nothing after it,
            // which means the "port" was a template hole rather than a port.
            let host = host.trim_end_matches(':').to_string();
            if !host.is_empty() {
                found.push(host);
            }
        }
        found
    }

    /// PA-52's second gate. A URL that is not on the list fails the build, and
    /// the fix is either to remove it or to add it here deliberately.
    #[test]
    fn no_source_file_names_a_host_outside_the_allow_list() {
        let root = repo_root();
        let mut files = Vec::new();
        sources(&root.join("src"), &mut files);
        sources(&root.join("src-tauri").join("src"), &mut files);
        assert!(files.len() > 20, "the file walk found almost nothing");

        let mut offences = Vec::new();
        for file in files {
            let Ok(text) = std::fs::read_to_string(&file) else {
                continue;
            };
            // Test files name hosts as fixtures — `mail.google.com` in a custom
            // command's expected output is not a call Flux makes. The rule is
            // about shipping code, so shipping code is what is checked.
            if file
                .file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.contains(".test.") || n.contains(".fixture."))
            {
                continue;
            }
            for host in hosts_in(&text) {
                if !ALLOWED_HOSTS.contains(&host.as_str()) {
                    offences.push(format!("{}: {host}", file.display()));
                }
            }
        }
        assert!(
            offences.is_empty(),
            "PA-52: hosts named in source but not on the allow-list:\n{}",
            offences.join("\n")
        );
    }

    /// PA-52's first gate. Read from `Cargo.lock` rather than `Cargo.toml`,
    /// because the requirement is about the *tree*: a banned client arriving as
    /// somebody else's transitive dependency is exactly the case worth catching,
    /// and it never appears in our own manifest.
    #[test]
    fn no_http_client_is_in_the_dependency_tree() {
        let lock = std::fs::read_to_string(repo_root().join("src-tauri").join("Cargo.lock"))
            .expect("Cargo.lock is committed (PA-61)");

        let names: Vec<&str> = lock
            .lines()
            .filter_map(|line| line.strip_prefix("name = \""))
            .filter_map(|rest| rest.strip_suffix('"'))
            .collect();

        let unexplained: Vec<&&str> = BANNED_CLIENTS
            .iter()
            .filter(|banned| names.contains(*banned))
            .filter(|banned| !KNOWN_CLIENT_OWNERS.contains(*banned))
            .collect();

        assert!(
            unexplained.is_empty(),
            "PA-52: an HTTP client entered the tree: {unexplained:?}. \
             It is either a mistake or a decision — if a decision, record it in \
             `KNOWN_CLIENT_OWNERS` with the reason, and check \
             `cargo tree -i <crate> --target x86_64-pc-windows-msvc` is empty."
        );
    }

    /// The npm side of PA-52's first gate: no analytics package.
    ///
    /// A deny-list rather than an allow-list, because the frontend's dependency
    /// tree is thousands of packages and an allow-list there would be a lie
    /// nobody maintains. The list is the categories that exist to phone home.
    #[test]
    fn no_analytics_package_is_in_the_npm_tree() {
        const DENIED: &[&str] = &[
            "@sentry/",
            "posthog-js",
            "mixpanel",
            "amplitude-js",
            "@amplitude/",
            "analytics-node",
            "@segment/",
            "react-ga",
            "logrocket",
            "bugsnag",
            "@datadog/browser",
            "hotjar",
        ];
        let lock = std::fs::read_to_string(repo_root().join("package-lock.json"))
            .expect("package-lock.json is committed (PA-61)");
        let found: Vec<&&str> = DENIED
            .iter()
            .filter(|needle| lock.contains(&format!("node_modules/{needle}")))
            .collect();
        assert!(
            found.is_empty(),
            "PA-52: analytics packages in the npm tree: {found:?}"
        );
    }

    /// PA-53. The policy is asserted here as well as in the file, so a merge that
    /// drops it back to `null` — which is what it was, and which disables Tauri's
    /// CSP injection entirely — fails a test rather than shipping.
    ///
    /// **The manual half.** PA-53's acceptance is "the built app loads with no
    /// CSP violations across every view", and no test in this crate can open a
    /// WebView2 console. The check that remains manual, once per release:
    ///
    /// 1. `npm run tauri dev`, then F12 → Console on the overlay.
    /// 2. Visit each view — overlay, Settings, onboarding, and each widget
    ///    window — and confirm the console holds no
    ///    `Refused to … because it violates the … Content Security Policy`.
    /// 3. Confirm an app icon renders (that is `img-src asset:` and the asset
    ///    protocol) and a window thumbnail renders (that is `img-src data:`).
    ///
    /// Dev and release do not share a policy: `devCsp` additionally allows
    /// `http://localhost:1420` and its HMR websocket, which the shipped `csp`
    /// must never contain. The assertions below are against `csp`.
    /// A CSP as its directives: name to the set of source expressions it names.
    ///
    /// Parsed rather than substring-matched, because a substring match on a CSP
    /// is wrong in both directions. `csp.contains("script-src 'self'")` passes
    /// on `script-src 'self' 'unsafe-inline'` — the exact concession PA-53
    /// forbids, waved through by the assertion meant to catch it. And an exact
    /// match on a whole directive fails when somebody reorders two source
    /// expressions that a browser treats as a set, which is a build failure
    /// with nothing in it to say what went wrong.
    fn directives(csp: &str) -> std::collections::BTreeMap<&str, Vec<&str>> {
        csp.split(';')
            .filter_map(|directive| {
                let mut parts = directive.split_whitespace();
                let name = parts.next()?;
                Some((name, parts.collect()))
            })
            .collect()
    }

    /// Asserts a directive is present and its sources are exactly `expected`,
    /// in any order.
    fn assert_sources(csp: &str, name: &str, expected: &[&str]) {
        let map = directives(csp);
        let Some(actual) = map.get(name) else {
            panic!("PA-53: `{name}` is missing from the policy: {csp}");
        };
        let mut got: Vec<&str> = actual.clone();
        got.sort_unstable();
        let mut want: Vec<&str> = expected.to_vec();
        want.sort_unstable();
        assert_eq!(got, want, "PA-53: `{name}` does not name what it must");
    }

    #[test]
    fn the_content_security_policy_is_set_and_has_no_script_concession() {
        let conf: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("tauri.conf.json"))
                .expect("tauri.conf.json"),
        )
        .expect("tauri.conf.json parses");

        let csp = conf["app"]["security"]["csp"]
            .as_str()
            .expect("PA-53: csp must not be null");
        let dev_csp = conf["app"]["security"]["devCsp"].as_str().unwrap_or("");

        assert_sources(csp, "default-src", &["'self'"]);
        assert_sources(csp, "font-src", &["'self'"]);
        assert_sources(csp, "object-src", &["'none'"]);
        assert_sources(csp, "base-uri", &["'none'"]);

        // Icons come through the asset protocol and thumbnails cross as data
        // URLs, so both have to be allowed for images and nothing else.
        assert_sources(
            csp,
            "img-src",
            &[
                "'self'",
                "asset:",
                "http://asset.localhost",
                "data:",
                "blob:",
            ],
        );

        // PA-52 again, from the other side: the webview may talk to Tauri's own
        // IPC origins and to the weather row's two hosts, and to nothing else.
        // `devCsp` adds the Vite server and its HMR socket; this is the shipped
        // policy, which must not.
        //
        // The weather hosts were missing from here for as long as the card
        // shipped, so the one outbound request the privacy page describes was
        // refused by Flux's own policy and the card only ever said
        // "Weather unavailable". They are taken from `OUTBOUND`, so a host
        // added to the row without the policy, or the other way round, fails.
        let weather = OUTBOUND
            .iter()
            .find(|kind| kind.id == "weather")
            .expect("the weather row");
        let weather_origins: Vec<String> = weather
            .hosts
            .iter()
            .map(|host| format!("https://{host}"))
            .collect();
        let mut connect = vec!["'self'", "ipc:", "http://ipc.localhost"];
        connect.extend(weather_origins.iter().map(String::as_str));
        assert_sources(csp, "connect-src", &connect);

        // The one concession is `'unsafe-inline'` for styles, which Tailwind's
        // runtime injection and framer-motion both need.
        assert_sources(csp, "style-src", &["'self'", "'unsafe-inline'"]);

        // `script-src` gets no such concession, and these are the assertions
        // that say so — on the directive's own token set, so a reordered
        // `script-src 'unsafe-inline' 'self'` cannot slip past a substring
        // match the way it used to.
        assert_sources(csp, "script-src", &["'self'"]);
        let script = directives(csp);
        let script = script
            .get("script-src")
            .expect("PA-53: script-src is missing");
        for banned in ["'unsafe-inline'", "'unsafe-eval'", "'wasm-unsafe-eval'"] {
            assert!(
                !script.contains(&banned),
                "PA-53: script-src must have no {banned} concession, in any position"
            );
        }
        assert!(
            !csp.contains("'unsafe-eval'") && !dev_csp.contains("'unsafe-eval'"),
            "PA-53: no eval, in any directive, ever"
        );

        // PA-53's 2026-09-04 amendment (T8). `frame-src` moved from `'none'` to
        // the asset origin, because QL-5 renders PDFs in WebView2's own viewer
        // in an `<iframe>` on the asset protocol and `'none'` blocked it
        // outright; the compensating control is the iframe's
        // `sandbox="allow-same-origin"` (QL-15), asserted on the frontend in
        // `QuickLook.test.tsx`. And `media-src` had to exist at all, because
        // QL-4's `<video>`/`<audio>` otherwise fall back to `default-src 'self'`
        // and its media rows go silently blank.
        assert_sources(csp, "frame-src", &["http://asset.localhost"]);
        assert_sources(
            csp,
            "media-src",
            &["'self'", "asset:", "http://asset.localhost", "blob:"],
        );

        // Both spellings of the asset protocol, in the rows that serve files.
        // `asset:` is the macOS/Linux scheme and matches nothing on Windows;
        // `http://asset.localhost` is what `convertFileSrc` actually produces
        // and so what has to be admitted on the only platform Flux ships to.
        // Neither row is platform-specific, so both carry both — except
        // `frame-src`, which admits the one origin the PDF viewer loads from
        // and deliberately nothing else.
        let map = directives(csp);
        for row in ["img-src", "media-src", "frame-src"] {
            let sources = map
                .get(row)
                .unwrap_or_else(|| panic!("PA-53: no {row} in {csp}"));
            assert!(
                sources.contains(&"http://asset.localhost"),
                "PA-53: {row} must admit the Windows asset origin: {sources:?}"
            );
            if row != "frame-src" {
                assert!(
                    sources.contains(&"asset:"),
                    "PA-53: {row} must admit the asset: scheme too: {sources:?}"
                );
            }
        }
    }

    /// PA-53 against PA-32: the pre-hydration buffer's script must survive the
    /// content security policy.
    ///
    /// This is the interaction that would otherwise ship broken and be found by
    /// a user. `script-src 'self'` forbids inline script, and Tauri's nonce
    /// injection does **not** cover it — `tauri_utils::html::inject_nonce_token`
    /// only matches `script[src^='http']`, so an inline `<script>` in
    /// `index.html` is blocked at runtime, in the real build only, with no
    /// error anywhere a test would look. The keystroke buffer would simply stop
    /// existing and PA-32 would regress silently.
    ///
    /// So the rule is: `index.html` carries no inline script at all.
    #[test]
    fn the_document_has_no_inline_script_for_the_csp_to_block() {
        let html = std::fs::read_to_string(repo_root().join("index.html"))
            .expect("index.html is at the repo root");

        // Every `<script>` must carry a `src`. An opening tag that reaches `>`
        // without one is an inline block.
        let mut at = 0;
        while let Some(hit) = html[at..].find("<script") {
            let start = at + hit;
            let end = start
                + html[start..]
                    .find('>')
                    .expect("an unclosed <script> tag in index.html");
            let tag = &html[start..end];
            assert!(
                tag.contains("src="),
                "PA-53 blocks inline script, and Tauri does not nonce it: {tag}"
            );
            at = end;
        }

        // And PA-32's two halves are both actually referenced.
        assert!(
            html.contains(r#"id="flux-preboot""#),
            "PA-32: the pre-hydration input is missing from index.html"
        );
        assert!(
            html.contains(r#"<script src="/preboot.js"></script>"#),
            "PA-32: the buffer's script must be a classic same-origin file — a \
             module would be deferred past the gap it exists to cover"
        );
        assert!(
            repo_root().join("public").join("preboot.js").exists(),
            "PA-32: public/preboot.js is missing, so the buffer captures nothing"
        );
    }

    /// PA-61: the toolchain is pinned, and the pin is in one place.
    ///
    /// `rust-toolchain.toml` is what `rustup` reads and therefore what a
    /// contributor gets; the CI workflow names the same version because
    /// `dtolnay/rust-toolchain` needs it inline. Two copies of a version number
    /// is exactly the drift PA-22 guards against for the release version, so it
    /// is guarded here too.
    #[test]
    fn ci_uses_the_pinned_toolchain() {
        let root = repo_root();
        let pinned = std::fs::read_to_string(root.join("rust-toolchain.toml"))
            .expect("rust-toolchain.toml exists (PA-61)");
        let channel = pinned
            .lines()
            .find_map(|line| line.trim().strip_prefix("channel = "))
            .map(|v| v.trim().trim_matches('"').to_string())
            .expect("rust-toolchain.toml names a channel");

        let workflow = std::fs::read_to_string(root.join(".github/workflows/ci.yml"))
            .expect("the CI workflow exists");
        for (n, line) in workflow.lines().enumerate() {
            if let Some(rest) = line.trim().strip_prefix("toolchain: ") {
                let named = rest.trim().trim_matches('"');
                assert_eq!(
                    named,
                    channel,
                    "ci.yml line {} pins {named}, rust-toolchain.toml pins {channel}",
                    n + 1
                );
            }
        }
        assert!(
            workflow.contains("toolchain:"),
            "PA-61: CI must pin the toolchain rather than track `stable`"
        );
        assert!(
            !workflow.contains("rust-toolchain@stable"),
            "PA-61: CI still tracks `stable` somewhere"
        );
        // And the lockfile gate, which is the other half of PA-61's first bullet.
        assert!(
            workflow.contains("cargo build --locked"),
            "PA-61: CI must build with --locked"
        );
    }

    /// PA-61's Node pin, on the same terms.
    #[test]
    fn ci_reads_the_node_version_from_nvmrc() {
        let root = repo_root();
        let nvmrc = std::fs::read_to_string(root.join(".nvmrc")).expect(".nvmrc exists (PA-61)");
        assert!(
            nvmrc.trim().starts_with("22"),
            ".nvmrc pins {}, CI expects 22.x",
            nvmrc.trim()
        );
        let workflow = std::fs::read_to_string(root.join(".github/workflows/ci.yml"))
            .expect("the CI workflow exists");
        assert!(
            workflow.contains("node-version-file: .nvmrc"),
            "PA-61: CI must read the Node version from .nvmrc rather than repeat it"
        );
    }

    /// The exemption above is a hole if it is not anchored, so it is tested
    /// against paths that contain `bin` somewhere it does not mean the harness.
    #[test]
    fn the_pa46_exemption_is_anchored_at_src_bin() {
        let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
        assert!(is_harness_bin(&manifest.join("src/bin/flux-testwin.rs")));

        assert!(
            !is_harness_bin(&manifest.join("src/bin.rs")),
            "a module named bin is shipping Rust"
        );
        assert!(
            !is_harness_bin(&manifest.join("src/shell/bin/mod.rs")),
            "a bin directory that is not the crate's is shipping Rust"
        );
        assert!(
            !is_harness_bin(&manifest.join("src/recycle_bin/mod.rs")),
            "a component ending in bin is not a component named bin"
        );
        assert!(
            !is_harness_bin(Path::new("C:/bin/checkout/src/netpolicy.rs")),
            "a checkout sitting under a bin directory does not exempt itself"
        );
    }

    /// PA-46's ban, checked where CI would otherwise have to grep.
    #[test]
    fn no_shipping_rust_writes_to_a_console_nobody_has() {
        let mut files = Vec::new();
        sources(&repo_root().join("src-tauri").join("src"), &mut files);

        let mut offences = Vec::new();
        for file in files {
            if is_harness_bin(&file) {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(&file) else {
                continue;
            };
            // Everything from the first `#[cfg(test)]` at column zero is test
            // code, where PA-46's ban does not apply — a diagnostic test that
            // prints what it found is the point of that test.
            let shipping = match text.find("\n#[cfg(test)]") {
                Some(at) => &text[..at],
                None => &text[..],
            };
            for (line, body) in shipping.lines().enumerate() {
                // A comment naming the macro is prose about the ban, not a
                // breach of it — this module's own header is the first example.
                if body.trim_start().starts_with("//") {
                    continue;
                }
                if body.contains("eprintln!") || body.contains("println!") {
                    // `build.rs` talks to cargo through stdout; that is a
                    // protocol, not a diagnostic. It is not under this walk, but
                    // `catalogue.rs` is `include!`d by it.
                    if body.contains("cargo:") {
                        continue;
                    }
                    offences.push(format!("{}:{}", file.display(), line + 1));
                }
            }
        }
        assert!(
            offences.is_empty(),
            "PA-46: `eprintln!`/`println!` goes nowhere in a release build; use `tracing`:\n{}",
            offences.join("\n")
        );
    }

    /// PR-4: "the published page and this table are generated from one source."
    ///
    /// One source, enforced rather than promised. `docs/threat-model.md` is the
    /// published page and §7.3 of the specification is the source; this fails
    /// the build if a row is added, reworded, or — the case PR-4 is actually
    /// about — has its "residual risk" column softened on one side only.
    #[test]
    fn no_threat_row_is_lost_on_the_way_to_the_docs() {
        fn table(text: &str) -> Vec<String> {
            let start = text
                .lines()
                .position(|l| l.starts_with("| Threat | What Flux does | Residual risk |"))
                .expect("the threat-model table starts with its header row");
            text.lines()
                .skip(start)
                .take_while(|l| l.starts_with('|'))
                .map(|l| l.trim().to_string())
                .collect()
        }

        let root = repo_root();
        let spec = std::fs::read_to_string(
            root.join("docs/superpowers/specs/production/05-product-surface-quality-release.md"),
        )
        .expect("section 05 exists");
        let page = std::fs::read_to_string(root.join("docs/threat-model.md"))
            .expect("PR-4's published page exists");

        let from_spec = table(&spec);
        let published = table(&page);
        assert!(
            from_spec.len() > 2,
            "the specification's table has rows to publish"
        );
        assert_eq!(
            published, from_spec,
            "PR-4: docs/threat-model.md and §7.3 are one table. Copy the rows across \
             rather than editing one side."
        );
    }
}
