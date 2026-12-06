//! A plugin's files read into a bundle: its manifest, its skills and what Jian does not support.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
#![allow(
    clippy::assert_is_empty,
    reason = "a bare is_empty() assert reads better than assert_eq! against a typed empty array"
)]

use jian_plugin_formats::{Bundle, FileTree, UnsupportedKind, read_plugin};

fn tree(files: &[(&str, &str)]) -> FileTree {
    FileTree::new(
        files
            .iter()
            .map(|(path, text)| ((*path).to_owned(), (*text).to_owned())),
    )
}

fn skill_names(bundle: &Bundle) -> Vec<&str> {
    bundle
        .skills
        .iter()
        .map(|skill| skill.name.as_str())
        .collect()
}

const SKILL: &str = "---\nname: check\ndescription: Checks\n---\nCheck the code.\n";

#[test]
fn claude_plugin_with_manifest_and_skills() {
    let bundle = read_plugin(
        "lint",
        &tree(&[
            (
                ".claude-plugin/plugin.json",
                r#"{"name":"lint","displayName":"Acme Lint","description":"Lints the code","version":"1.2.0","author":{"name":"Acme"},"homepage":"https://acme.test"}"#,
            ),
            ("skills/check/SKILL.md", SKILL),
            ("skills/check/reference.md", "More."),
        ]),
    )
    .unwrap();

    assert_eq!(bundle.name, "lint");
    assert_eq!(bundle.display.display_name.as_deref(), Some("Acme Lint"));
    assert_eq!(
        bundle.display.description.as_deref(),
        Some("Lints the code")
    );
    assert_eq!(bundle.display.version.as_deref(), Some("1.2.0"));
    assert_eq!(bundle.display.author.as_deref(), Some("Acme"));
    assert_eq!(
        bundle.display.homepage.as_deref(),
        Some("https://acme.test")
    );
    assert_eq!(skill_names(&bundle), ["check"]);
    let files: Vec<&str> = bundle.skills[0].files.keys().map(String::as_str).collect();
    assert_eq!(files, ["SKILL.md", "reference.md"]);
    assert_eq!(bundle.skills[0].files["SKILL.md"], SKILL);
    assert!(bundle.unsupported.is_empty());
    assert!(bundle.installable());
}

#[test]
fn claude_plugin_without_manifest_takes_the_entry_name() {
    let bundle = read_plugin("lint", &tree(&[("skills/a/SKILL.md", SKILL)])).unwrap();
    assert_eq!(bundle.name, "lint");
    assert_eq!(skill_names(&bundle), ["a"]);
}

#[test]
fn root_skill_md_is_one_skill() {
    let bundle = read_plugin(
        "lint",
        &tree(&[("SKILL.md", SKILL), ("notes.md", "Notes.")]),
    )
    .unwrap();
    assert_eq!(skill_names(&bundle), ["lint"]);
    assert!(bundle.skills[0].files.contains_key("notes.md"));
}

#[test]
fn codex_plugin_display_from_interface() {
    let bundle = read_plugin(
        "docs",
        &tree(&[
            (
                ".codex-plugin/plugin.json",
                r#"{"name":"docs","skills":"./skills/","interface":{"displayName":"Docs","shortDescription":"Writes docs","developerName":"Northwind"}}"#,
            ),
            ("skills/write/SKILL.md", SKILL),
        ]),
    )
    .unwrap();
    assert_eq!(bundle.display.display_name.as_deref(), Some("Docs"));
    assert_eq!(bundle.display.description.as_deref(), Some("Writes docs"));
    assert_eq!(bundle.display.author.as_deref(), Some("Northwind"));
    assert_eq!(skill_names(&bundle), ["write"]);
}

#[test]
fn portable_root_manifest() {
    let bundle = read_plugin(
        "docs",
        &tree(&[
            (
                "plugin.json",
                r#"{"name":"docs","extensions":{"com.openai":{"interface":{"displayName":"Docs","shortDescription":"Writes docs","developerName":"Northwind"}}}}"#,
            ),
            ("skills/write/SKILL.md", SKILL),
        ]),
    )
    .unwrap();
    assert_eq!(bundle.display.display_name.as_deref(), Some("Docs"));
    assert_eq!(bundle.display.author.as_deref(), Some("Northwind"));
}

#[test]
fn unsupported_parts_are_listed() {
    let bundle = read_plugin(
        "kit",
        &tree(&[
            (
                ".claude-plugin/plugin.json",
                r#"{"name":"kit","dependencies":["other-kit"]}"#,
            ),
            ("commands/release.md", "Release."),
            ("agents/reviewer.md", "Review."),
            ("hooks/hooks.json", "{}"),
            (".lsp.json", "{}"),
            ("bin/kit", "#!/bin/sh"),
            (".app.json", "{}"),
            ("skills/check/SKILL.md", SKILL),
        ]),
    )
    .unwrap();

    assert_eq!(skill_names(&bundle), ["check"]);
    for kind in [
        UnsupportedKind::Command,
        UnsupportedKind::Agent,
        UnsupportedKind::Hook,
        UnsupportedKind::Lsp,
        UnsupportedKind::Bin,
        UnsupportedKind::App,
        UnsupportedKind::Dependency,
    ] {
        let part = bundle
            .unsupported
            .iter()
            .find(|part| part.kind == kind)
            .unwrap_or_else(|| panic!("no {kind:?} in {:?}", bundle.unsupported));
        assert!(!part.reason.trim().is_empty(), "{kind:?} has no reason");
    }
    let names = |kind| {
        bundle
            .unsupported
            .iter()
            .filter(|part| part.kind == kind)
            .map(|part| part.name.as_str())
            .collect::<Vec<_>>()
    };
    assert_eq!(names(UnsupportedKind::Command), ["release"]);
    assert_eq!(names(UnsupportedKind::Agent), ["reviewer"]);
    assert_eq!(names(UnsupportedKind::Dependency), ["other-kit"]);
}

#[test]
fn paths_that_leave_the_plugin_are_refused() {
    for path in ["../other", "/etc", "./a/../../b"] {
        let manifest = format!(r#"{{"name":"kit","skills":"{path}"}}"#);
        let bundle = read_plugin(
            "kit",
            &tree(&[
                (".claude-plugin/plugin.json", manifest.as_str()),
                ("skills/check/SKILL.md", SKILL),
            ]),
        )
        .unwrap();
        let refused: Vec<&str> = bundle
            .unsupported
            .iter()
            .filter(|part| part.kind == UnsupportedKind::Path)
            .map(|part| part.name.as_str())
            .collect();
        assert_eq!(refused, [path], "{path}");
        // Only what is inside the plugin was read.
        assert_eq!(skill_names(&bundle), ["check"], "{path}");
    }
}

#[test]
fn a_manifest_that_is_not_json_is_an_error() {
    assert!(read_plugin("kit", &tree(&[(".claude-plugin/plugin.json", "{")])).is_err());
}

#[test]
fn nothing_usable_is_not_installable() {
    let bundle = read_plugin("kit", &tree(&[("commands/release.md", "Release.")])).unwrap();
    assert!(!bundle.installable());
}
