//! Marketplace files of Claude Code and Codex, read into one list of entries.

// Helpers outside a `#[test]` state their expectations with unwrap and panic too.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
#![allow(
    clippy::assert_is_empty,
    reason = "a bare is_empty() assert reads better than assert_eq! against a typed empty array"
)]

use jian_plugin_formats::{EntrySource, FormatError, Marketplace, parse_marketplace};

const SHA: &str = "0123456789abcdef0123456789abcdef01234567";

fn source<'a>(market: &'a Marketplace, name: &str) -> &'a EntrySource {
    &market
        .entries
        .iter()
        .find(|entry| entry.name == name)
        .unwrap_or_else(|| panic!("no entry {name}"))
        .source
}

fn unavailable_reason(market: &Marketplace, name: &str) -> String {
    match source(market, name) {
        EntrySource::Unavailable { reason } => reason.clone(),
        other => panic!("{name} is available: {other:?}"),
    }
}

#[test]
fn claude_marketplace_with_relative_and_github_sources() {
    let market = parse_marketplace(
        Some(
            r#"{"name":"acme","owner":{"name":"Acme"},"plugins":[
                {"name":"lint","source":"./plugins/lint","description":"Lints"},
                {"name":"deploy","source":{"source":"github","repo":"acme/deploy","ref":"v2"}}]}"#,
        ),
        None,
    )
    .unwrap();

    assert_eq!(market.name, "acme");
    assert_eq!(market.display_name, None);
    assert_eq!(market.entries.len(), 2);
    assert_eq!(market.entries[0].name, "lint");
    assert_eq!(market.entries[0].description.as_deref(), Some("Lints"));
    assert_eq!(
        market.entries[0].source,
        EntrySource::Relative {
            path: "plugins/lint".into()
        }
    );
    assert_eq!(
        market.entries[1].source,
        EntrySource::Github {
            repo: "acme/deploy".into(),
            path: None,
            reference: Some("v2".into()),
            sha: None,
        }
    );
}

#[test]
fn codex_marketplace_with_local_and_git_subdir() {
    let codex = format!(
        r#"{{"name":"northwind","interface":{{"displayName":"Northwind"}},"plugins":[
            {{"name":"docs","source":{{"source":"local","path":"./plugins/docs"}},"category":"Productivity"}},
            {{"name":"sheets","source":{{"source":"git-subdir","url":"https://github.com/northwind/tools.git","path":"sheets","sha":"{SHA}"}}}}]}}"#
    );
    let market = parse_marketplace(None, Some(&codex)).unwrap();

    assert_eq!(market.name, "northwind");
    assert_eq!(market.display_name.as_deref(), Some("Northwind"));
    assert_eq!(market.entries[0].category.as_deref(), Some("Productivity"));
    assert_eq!(
        *source(&market, "docs"),
        EntrySource::Relative {
            path: "plugins/docs".into()
        }
    );
    assert_eq!(
        *source(&market, "sheets"),
        EntrySource::Github {
            repo: "northwind/tools".into(),
            path: Some("sheets".into()),
            reference: None,
            sha: Some(SHA.into()),
        }
    );
}

#[test]
fn sources_outside_github_are_unavailable() {
    let market = parse_marketplace(
        Some(
            r#"{"name":"acme","plugins":[
                {"name":"from-npm","source":{"source":"npm","package":"@acme/lint"}},
                {"name":"from-gitlab","source":{"source":"url","url":"https://gitlab.com/a/b.git"}},
                {"name":"from-command","source":{"source":"command","command":"make"}},
                {"name":"ok","source":"./ok"}]}"#,
        ),
        None,
    )
    .unwrap();

    assert!(unavailable_reason(&market, "from-npm").contains("npm"));
    assert!(unavailable_reason(&market, "from-gitlab").contains("gitlab.com"));
    assert!(unavailable_reason(&market, "from-command").contains("command"));
    assert!(matches!(
        source(&market, "ok"),
        EntrySource::Relative { .. }
    ));
}

#[test]
fn one_malformed_entry_does_not_sink_the_rest() {
    let market = parse_marketplace(
        Some(
            r#"{"name":"acme","plugins":[
                {"name":"before","source":"./before"},
                {"name":"broken"},
                {"name":"climbs","source":"../outside"},
                {"name":"after","source":{"source":"github","repo":"acme/after"}}]}"#,
        ),
        None,
    )
    .unwrap();

    assert_eq!(market.entries.len(), 4);
    assert!(!unavailable_reason(&market, "broken").is_empty());
    assert!(!unavailable_reason(&market, "climbs").is_empty());
    assert!(matches!(
        source(&market, "before"),
        EntrySource::Relative { .. }
    ));
    assert!(matches!(
        source(&market, "after"),
        EntrySource::Github { .. }
    ));
}

#[test]
fn claude_file_wins_on_a_conflict() {
    let market = parse_marketplace(
        Some(r#"{"name":"acme","plugins":[{"name":"lint","source":"./claude/lint"}]}"#),
        Some(
            r#"{"name":"acme-codex","plugins":[
                {"name":"lint","source":{"source":"local","path":"./codex/lint"}},
                {"name":"docs","source":{"source":"local","path":"./codex/docs"}}]}"#,
        ),
    )
    .unwrap();

    assert_eq!(market.name, "acme");
    assert_eq!(market.entries.len(), 2);
    assert_eq!(
        *source(&market, "lint"),
        EntrySource::Relative {
            path: "claude/lint".into()
        }
    );
    assert_eq!(
        *source(&market, "docs"),
        EntrySource::Relative {
            path: "codex/docs".into()
        }
    );
}

#[test]
fn no_file_is_an_error() {
    assert!(matches!(
        parse_marketplace(None, None),
        Err(FormatError::NoMarketplace)
    ));
}

#[test]
fn not_json_is_an_error() {
    match parse_marketplace(None, Some("not json")) {
        Err(FormatError::Json { file, .. }) => assert_eq!(file, ".agents/plugins/marketplace.json"),
        other => panic!("{other:?}"),
    }
    match parse_marketplace(Some(r#"{"name":"acme"}"#), None) {
        Err(FormatError::Json { file, .. }) => assert_eq!(file, ".claude-plugin/marketplace.json"),
        other => panic!("{other:?}"),
    }
}
