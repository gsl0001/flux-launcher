// The settings catalogue's schema, validation and compiler — SI-35 … SI-44.
//
// Included textually by `build.rs` (`include!("src/catalogue.rs")`) and
// declared as a module by `settings_index.rs`, so exactly one definition of
// the schema and of what makes an entry valid serves both the compile step and
// the runtime loader. A second copy in the build script is how the two drift.
//
// Nothing here touches Tauri, Windows or the filesystem: it is `&str` in,
// `Catalogue` out, which is what lets the validation rules be unit-tested
// against synthetic entries rather than against the shipped file.

use serde::{Deserialize, Serialize};

/// The shipped schema version. Bumped on any incompatible field change; the
/// loader refuses a schema it does not know rather than mis-parsing it (SI-40).
pub const SCHEMA: u32 = 1;

/// The four entry types (SI-35). Closed: the compiler rejects anything else.
pub const TYPES: [&str; 4] = ["ms-settings", "cpl-canonical", "cpl-file", "shell-folder"];

/// The capability predicates an entry may require (SI-41). Closed and small on
/// purpose — every predicate is a runtime probe someone has to write, and an
/// open set turns the catalogue into a scripting surface.
///
/// SI-41 also names `multi-monitor` and `hyper-v`. They are deliberately absent:
/// no page in the documented reference needs either, so the probes for them were
/// code nothing ever ran — and the `hyper-v` one was a guess (does `vmms.exe`
/// exist?) that no test could justify. Naming a predicate here that answers
/// `false` because nobody wrote its probe is worse than not naming it: the
/// entry silently disappears. As it stands, an entry asking for one fails the
/// build with `unknown predicate`, which is the signal to write the probe. Add
/// the name and the probe together, in `Capabilities` and `satisfies`.
pub const PREDICATES: [&str; 5] = ["battery", "bluetooth", "touch", "pen", "domain-joined"];

/// The fourteen groups, and the glyph each one draws (SI-11).
///
/// Fixed rather than open because the glyph set is fixed: a group with no glyph
/// would render as nothing, so a new group is a deliberate change to both.
pub const GROUPS: [(&str, &str); 14] = [
    ("Accounts", "account"),
    ("Apps", "apps"),
    ("Devices", "devices"),
    ("Accessibility", "accessibility"),
    ("Gaming", "gaming"),
    ("Network", "network"),
    ("Personalization", "personalization"),
    ("Privacy", "privacy"),
    ("Search", "search"),
    ("Sound", "sound"),
    ("System", "system"),
    ("Time & language", "time"),
    ("Update & security", "update"),
    ("Control Panel", "controlpanel"),
];

/// Characters that must never reach a shell, an argument vector or a URI.
///
/// `open_setting` builds no command line (SI-44) so none of these could be
/// interpreted today, but the catalogue is a data file with a user-editable
/// overlay (SI-40), and a rule enforced at the door is worth more than one that
/// depends on every future call site staying careful.
const METACHARACTERS: [char; 14] = [
    '&', '|', '<', '>', '^', '"', '\'', '`', ';', '$', '(', ')', '\n', '\r',
];

pub fn glyph_for(group: &str) -> Option<&'static str> {
    GROUPS.iter().find(|(g, _)| *g == group).map(|(_, g)| *g)
}

/// One entry as authored in the TOML: only `id`, `type`, `invoke`, `title` and
/// `group` are required, and every other field defaults, so the ~300 ordinary
/// entries stay short and the interesting ones read as interesting.
// Used by `build.rs`, which includes this file; the crate proper only ever
// reads the compiled JSON, so the compile half looks dead from in here.
#[allow(dead_code)]
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Authored {
    id: String,
    #[serde(rename = "type")]
    kind: String,
    invoke: String,
    title: String,
    group: String,
    path: Option<Vec<String>>,
    #[serde(default)]
    aliases: Vec<String>,
    #[serde(default)]
    keywords: Vec<String>,
    #[serde(default, rename = "minBuild")]
    min_build: u32,
    #[serde(default, rename = "maxBuild")]
    max_build: Option<u32>,
    #[serde(default)]
    requires: Vec<String>,
}

// Used by `build.rs`, which includes this file; the crate proper only ever
// reads the compiled JSON, so the compile half looks dead from in here.
#[allow(dead_code)]
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AuthoredFile {
    schema: u32,
    generated: String,
    #[serde(default, rename = "entry")]
    entries: Vec<Authored>,
}

/// One compiled entry.
///
/// `build.rs` always *writes* every field, which is what SI-37's schema
/// describes. Reading is deliberately more forgiving: everything a human would
/// not want to type by hand carries `#[serde(default)]`, because the same type
/// parses the SI-40 user overlay, and an overlay file is hand-written. Without
/// the defaults, `settings-index.user.json` needed all eleven fields — including
/// `glyph`, which is derived, and `path`, which is a breadcrumb — and one
/// missing field discarded that entry silently. `fill_derived` puts back what
/// can be derived, so the smallest useful overlay entry is five fields.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Entry {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub invoke: String,
    pub title: String,
    pub group: String,
    /// Derived from `group`; never authored, and filled in when absent.
    #[serde(default)]
    pub glyph: String,
    /// Breadcrumb for the subtitle. Defaults to `[group, title]`.
    #[serde(default)]
    pub path: Vec<String>,
    /// Full alternative titles, matched at full weight (SI-38).
    #[serde(default)]
    pub aliases: Vec<String>,
    /// Single words, matched at 0.7 weight (SI-38).
    #[serde(default)]
    pub keywords: Vec<String>,
    #[serde(default, rename = "minBuild")]
    pub min_build: u32,
    #[serde(default, rename = "maxBuild")]
    pub max_build: Option<u32>,
    #[serde(default)]
    pub requires: Vec<String>,
}

impl Entry {
    /// Fills in the two fields that follow from the others. Idempotent, and a
    /// no-op for anything `build.rs` produced, which always carries both.
    pub fn fill_derived(&mut self) {
        if self.glyph.is_empty() {
            if let Some(glyph) = glyph_for(&self.group) {
                self.glyph = glyph.to_string();
            }
        }
        if self.path.is_empty() {
            self.path = vec![self.group.clone(), self.title.clone()];
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Catalogue {
    pub schema: u32,
    pub generated: String,
    pub entries: Vec<Entry>,
}

/// True when `invoke` is safe and shaped correctly for `kind` (SI-44).
pub fn validate_invoke(kind: &str, invoke: &str) -> Result<(), String> {
    if invoke.trim().is_empty() {
        return Err("invoke is empty".into());
    }
    if let Some(c) = invoke
        .chars()
        .find(|c| METACHARACTERS.contains(c) || *c == '\t')
    {
        return Err(format!("invoke contains the shell metacharacter {c:?}"));
    }

    match kind {
        "ms-settings" => {
            let page = invoke
                .strip_prefix("ms-settings:")
                .ok_or_else(|| "an ms-settings entry must start with `ms-settings:`".to_string())?;
            if page.is_empty() {
                return Err("ms-settings: with no page".into());
            }
            // No `&`: the metacharacter sweep above rejects it for every type
            // before this runs, so listing it here only pretended to allow
            // something. That is the right call rather than exempting
            // `ms-settings` from the sweep — the URI does reach `ShellExecuteW`
            // rather than a shell, but it is also the one field a user's
            // overlay file can set, and a single allow-list is easier to be
            // sure of than one with an exception in it. The consequence is
            // documented rather than hidden: a catalogued `ms-settings:` URI
            // may carry **one** query parameter (`?cameraId=…`,
            // `?endpointId=…`, `?registeredAUMID=…` — every parameterised page
            // the reference documents takes exactly one), and a page needing
            // two would have to be launched some other way.
            let ok = page.chars().all(|c| {
                c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '?' | '=' | '%')
            });
            if !ok {
                return Err(format!("`{page}` is not a valid ms-settings page"));
            }
        }
        "cpl-canonical" => {
            let ok = !invoke.is_empty()
                && invoke
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_'));
            if !ok {
                return Err(format!("`{invoke}` is not a valid canonical name"));
            }
        }
        // `^[A-Za-z0-9_.]+\.cpl(,,[0-9]+)?$` — the file name from the catalogue,
        // and an optional documented tab index. Hand-checked rather than via a
        // regex crate: one pattern does not earn a dependency.
        "cpl-file" => {
            let (file, tab) = match invoke.split_once(",,") {
                Some((file, tab)) => (file, Some(tab)),
                None => (invoke, None),
            };
            let stem_ok = file.strip_suffix(".cpl").is_some_and(|stem| {
                !stem.is_empty()
                    && stem
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_'))
            });
            if !stem_ok {
                return Err(format!("`{file}` is not a valid .cpl name"));
            }
            if let Some(tab) = tab {
                if tab.is_empty() || !tab.chars().all(|c| c.is_ascii_digit()) {
                    return Err(format!("`{tab}` is not a tab index"));
                }
            }
        }
        "shell-folder" => {
            if !invoke.starts_with("shell:") || invoke.len() <= "shell:".len() {
                return Err("a shell-folder entry must start with `shell:`".into());
            }
        }
        other => return Err(format!("unknown entry type `{other}`")),
    }
    Ok(())
}

/// The `.cpl` file name an entry probes for, without its tab index. `None` for
/// every other type — nothing else is probed (SI-41).
pub fn cpl_file_name(entry: &Entry) -> Option<&str> {
    if entry.kind != "cpl-file" {
        return None;
    }
    Some(match entry.invoke.split_once(",,") {
        Some((file, _)) => file,
        None => entry.invoke.as_str(),
    })
}

fn check(entry: &Entry) -> Result<(), String> {
    if entry.id.trim().is_empty() {
        return Err("empty id".into());
    }
    if entry.title.trim().is_empty() {
        return Err(format!("{}: empty title", entry.id));
    }
    if !TYPES.contains(&entry.kind.as_str()) {
        return Err(format!("{}: unknown type `{}`", entry.id, entry.kind));
    }
    if glyph_for(&entry.group).is_none() {
        return Err(format!("{}: unknown group `{}`", entry.id, entry.group));
    }
    if entry.glyph.is_empty() {
        return Err(format!("{}: no glyph, and none could be derived", entry.id));
    }
    if let Some(bad) = entry
        .requires
        .iter()
        .find(|p| !PREDICATES.contains(&p.as_str()))
    {
        return Err(format!("{}: unknown predicate `{bad}`", entry.id));
    }
    if let Some(max) = entry.max_build {
        if max <= entry.min_build {
            return Err(format!(
                "{}: maxBuild {max} is not above minBuild {}",
                entry.id, entry.min_build
            ));
        }
    }
    if entry.aliases.iter().any(|a| a.trim().is_empty()) {
        return Err(format!("{}: empty alias", entry.id));
    }
    if entry.keywords.iter().any(|k| k.contains(' ')) {
        return Err(format!(
            "{}: a keyword is a single word; multi-word text is an alias (SI-38)",
            entry.id
        ));
    }
    validate_invoke(&entry.kind, &entry.invoke).map_err(|e| format!("{}: {e}", entry.id))
}

#[allow(dead_code)]
fn lift(a: Authored) -> Entry {
    let mut entry = Entry {
        id: a.id,
        kind: a.kind,
        invoke: a.invoke,
        title: a.title,
        group: a.group,
        glyph: String::new(),
        path: a.path.unwrap_or_default(),
        aliases: a.aliases,
        keywords: a.keywords,
        min_build: a.min_build,
        max_build: a.max_build,
        requires: a.requires,
    };
    entry.fill_derived();
    entry
}

/// Whole-catalogue rules: unique ids, and no alias reachable from two different
/// groups (SI-93 — the second copy is the one the user never gets to).
#[allow(dead_code)]
fn check_collectively(entries: &[Entry]) -> Result<(), String> {
    let mut ids: std::collections::HashMap<&str, ()> = std::collections::HashMap::new();
    for entry in entries {
        if ids.insert(entry.id.as_str(), ()).is_some() {
            return Err(format!("duplicate id `{}`", entry.id));
        }
    }

    let mut owner: std::collections::HashMap<String, (&str, &str)> =
        std::collections::HashMap::new();
    for entry in entries {
        for alias in &entry.aliases {
            let key = alias.to_lowercase();
            match owner.get(&key) {
                Some((group, first)) if *group != entry.group => {
                    return Err(format!(
                        "alias `{alias}` is claimed by `{first}` in {group} and by `{}` in {}",
                        entry.id, entry.group
                    ));
                }
                _ => {
                    owner.insert(key, (entry.group.as_str(), entry.id.as_str()));
                }
            }
        }
    }
    Ok(())
}

/// Parses and validates authored TOML, failing on the first bad entry.
///
/// This is what `build.rs` calls, so a malformed catalogue is a failed build
/// rather than a silently thinner result list. The runtime path is `sanitize`,
/// which is deliberately lenient for the opposite reason: a bad entry in a
/// user's overlay file must not cost them the other three hundred.
#[allow(dead_code)]
pub fn compile(source: &str) -> Result<Catalogue, String> {
    let parsed: AuthoredFile = toml::from_str(source).map_err(|e| e.to_string())?;
    if parsed.schema != SCHEMA {
        return Err(format!(
            "catalogue declares schema {} but this build knows {SCHEMA}",
            parsed.schema
        ));
    }

    let entries: Vec<Entry> = parsed.entries.into_iter().map(lift).collect();
    for entry in &entries {
        check(entry)?;
    }
    check_collectively(&entries)?;

    Ok(Catalogue {
        schema: parsed.schema,
        generated: parsed.generated,
        entries,
    })
}

/// Drops the entries that fail validation and reports why, keeping the rest.
/// Returns the kept entries and one message per rejection (SI-44).
pub fn sanitize(entries: Vec<Entry>) -> (Vec<Entry>, Vec<String>) {
    let mut kept = Vec::with_capacity(entries.len());
    let mut errors = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    for mut entry in entries {
        // A hand-written overlay entry omits the derived fields; a shipped one
        // already has them and this changes nothing.
        entry.fill_derived();
        match check(&entry) {
            Err(e) => errors.push(e),
            Ok(()) if !seen.insert(entry.id.clone()) => {
                errors.push(format!("duplicate id `{}`", entry.id));
            }
            Ok(()) => kept.push(entry),
        }
    }
    (kept, errors)
}

#[cfg(test)]
mod catalogue_tests {
    use super::*;

    fn entry(kind: &str, invoke: &str) -> Entry {
        Entry {
            id: "test.entry".into(),
            kind: kind.into(),
            invoke: invoke.into(),
            title: "Test".into(),
            group: "System".into(),
            glyph: "system".into(),
            path: vec!["System".into(), "Test".into()],
            aliases: vec![],
            keywords: vec![],
            min_build: 0,
            max_build: None,
            requires: vec![],
        }
    }

    #[test]
    fn accepts_every_documented_invocation_shape() {
        for (kind, invoke) in [
            ("ms-settings", "ms-settings:powersleep"),
            ("ms-settings", "ms-settings:appsfeatures-app"),
            ("cpl-canonical", "Microsoft.PowerOptions"),
            ("cpl-file", "powercfg.cpl"),
            ("cpl-file", "powercfg.cpl,,3"),
            ("shell-folder", "shell:ControlPanelFolder"),
            ("shell-folder", "shell:Common Startup"),
        ] {
            assert!(
                validate_invoke(kind, invoke).is_ok(),
                "{kind} / {invoke} should be valid"
            );
        }
    }

    #[test]
    fn rejects_shell_metacharacters_in_every_type() {
        for (kind, invoke) in [
            ("ms-settings", "ms-settings:powersleep & calc.exe"),
            ("cpl-canonical", "Microsoft.PowerOptions | calc"),
            ("cpl-file", "powercfg.cpl;calc"),
            ("shell-folder", "shell:Foo`calc`"),
        ] {
            assert!(
                validate_invoke(kind, invoke).is_err(),
                "{kind} / {invoke} should be rejected"
            );
        }
    }

    #[test]
    fn rejects_malformed_cpl_names_and_tabs() {
        for invoke in [
            "powercfg.exe",
            "powercfg",
            ".cpl",
            "powercfg.cpl,,",
            "powercfg.cpl,,x",
            "..\\..\\evil.cpl",
        ] {
            assert!(
                validate_invoke("cpl-file", invoke).is_err(),
                "{invoke} should be rejected"
            );
        }
    }

    #[test]
    fn cpl_file_name_drops_the_tab_index() {
        assert_eq!(
            cpl_file_name(&entry("cpl-file", "powercfg.cpl,,3")),
            Some("powercfg.cpl")
        );
        assert_eq!(
            cpl_file_name(&entry("cpl-file", "main.cpl")),
            Some("main.cpl")
        );
        assert_eq!(
            cpl_file_name(&entry("cpl-canonical", "Microsoft.Sound")),
            None
        );
    }

    #[test]
    fn rejects_unknown_type_group_and_predicate() {
        let mut bad = entry("wishful-thinking", "whatever");
        assert!(check(&bad).is_err());

        bad = entry("cpl-file", "main.cpl");
        bad.group = "Vibes".into();
        assert!(check(&bad).is_err());

        bad = entry("cpl-file", "main.cpl");
        bad.requires = vec!["quantum-tunnel".into()];
        assert!(check(&bad).is_err());

        bad = entry("cpl-file", "main.cpl");
        bad.requires = PREDICATES.iter().map(|p| p.to_string()).collect();
        assert!(
            check(&bad).is_ok(),
            "every closed predicate must be accepted"
        );
    }

    #[test]
    fn rejects_an_empty_title_and_a_multi_word_keyword() {
        let mut bad = entry("cpl-file", "main.cpl");
        bad.title = "   ".into();
        assert!(check(&bad).is_err());

        bad = entry("cpl-file", "main.cpl");
        bad.keywords = vec!["usb selective suspend".into()];
        assert!(
            check(&bad).is_err(),
            "multi-word text is an alias, not a keyword (SI-38)"
        );
    }

    #[test]
    fn rejects_an_upside_down_build_range() {
        let mut bad = entry("ms-settings", "ms-settings:tabletmode");
        bad.min_build = 22000;
        bad.max_build = Some(19045);
        assert!(check(&bad).is_err());
    }

    #[test]
    fn rejects_duplicate_ids_and_cross_group_aliases() {
        let a = entry("cpl-file", "main.cpl");
        let b = entry("cpl-file", "desk.cpl");
        assert!(check_collectively(&[a.clone(), b]).is_err(), "duplicate id");

        let mut first = entry("ms-settings", "ms-settings:display");
        first.id = "one".into();
        first.aliases = vec!["Screen Resolution".into()];
        let mut second = entry("cpl-file", "desk.cpl");
        second.id = "two".into();
        second.group = "Control Panel".into();
        second.aliases = vec!["screen resolution".into()];
        assert!(
            check_collectively(&[first.clone(), second]).is_err(),
            "an alias reachable from two groups makes one entry unreachable"
        );

        let mut sibling = entry("cpl-file", "desk.cpl");
        sibling.id = "three".into();
        sibling.aliases = vec!["screen resolution".into()];
        assert!(
            check_collectively(&[first, sibling]).is_ok(),
            "the same group may share an alias"
        );
    }

    #[test]
    fn compile_fills_the_defaults_in() {
        let compiled = compile(
            r#"
schema = 1
generated = "2026-09-03"

[[entry]]
id = "power.advanced"
type = "cpl-file"
invoke = "powercfg.cpl,,3"
title = "Power Options (advanced)"
group = "Control Panel"
aliases = ["usb selective suspend"]
"#,
        )
        .expect("a well-formed catalogue compiles");

        let entry = &compiled.entries[0];
        assert_eq!(entry.glyph, "controlpanel");
        assert_eq!(
            entry.path,
            vec!["Control Panel", "Power Options (advanced)"]
        );
        assert_eq!(entry.keywords, Vec::<String>::new());
        assert_eq!(entry.min_build, 0);
        assert_eq!(entry.max_build, None);
    }

    #[test]
    fn compile_refuses_an_unknown_schema_and_an_unknown_field() {
        assert!(compile("schema = 2\ngenerated = \"x\"\n").is_err());
        assert!(compile(
            r#"
schema = 1
generated = "x"
[[entry]]
id = "a"
type = "cpl-file"
invoke = "main.cpl"
title = "A"
group = "System"
colour = "puce"
"#
        )
        .is_err());
    }

    #[test]
    fn sanitize_keeps_the_good_entries_and_reports_the_rest() {
        let mut good = entry("cpl-file", "main.cpl");
        good.id = "good".into();
        let mut bad = entry("cpl-file", "main.cpl & calc");
        bad.id = "bad".into();

        let (kept, errors) = sanitize(vec![good, bad]);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].id, "good");
        assert_eq!(errors.len(), 1);
        assert!(errors[0].contains("bad"));
    }
}
