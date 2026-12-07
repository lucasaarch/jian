//! A bundle's bounds and hash: what the Cloud checks before serving one and the gateway again on
//! receipt.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use jian_plugin_formats::{
    Bundle, FileTree, FormatError, Limits, Server, ServerAuth, check_marketplace,
    parse_marketplace, read_plugin, validate,
};

fn tree(files: &[(&str, &str)]) -> FileTree {
    FileTree::new(
        files
            .iter()
            .map(|(path, text)| ((*path).to_owned(), (*text).to_owned())),
    )
}

const MCP_AB: &str = r#"{"mcpServers":{
    "a":{"type":"http","url":"https://a.acme.test","headers":{"X-One":"${ONE}","X-Two":"${TWO}"}},
    "b":{"type":"http","url":"https://b.acme.test"}}}"#;
const MCP_BA: &str = r#"{"mcpServers":{
    "b":{"url":"https://b.acme.test","type":"http"},
    "a":{"headers":{"X-Two":"${TWO}","X-One":"${ONE}"},"url":"https://a.acme.test","type":"http"}}}"#;

fn sample() -> Bundle {
    read_plugin(
        "acme",
        &tree(&[
            ("skills/check/SKILL.md", "Check `Bash`."),
            ("skills/check/more.md", "More."),
            (".mcp.json", MCP_AB),
        ]),
    )
    .unwrap()
}

#[test]
fn same_files_any_order_same_hash() {
    let first = sample();
    let second = read_plugin(
        "acme",
        &tree(&[
            (".mcp.json", MCP_BA),
            ("skills/check/more.md", "More."),
            ("skills/check/SKILL.md", "Check `Bash`."),
        ]),
    )
    .unwrap();
    assert_eq!(first.hash.len(), 64);
    assert_eq!(first.hash, second.hash);
    assert_eq!(first, second);
}

#[test]
fn a_changed_skill_changes_the_hash() {
    let changed = read_plugin(
        "acme",
        &tree(&[
            ("skills/check/SKILL.md", "Check `Bash` twice."),
            ("skills/check/more.md", "More."),
            (".mcp.json", MCP_AB),
        ]),
    )
    .unwrap();
    assert_ne!(sample().hash, changed.hash);
}

fn rehashed(mut bundle: Bundle) -> Bundle {
    bundle.hash = bundle.compute_hash();
    bundle
}

#[test]
fn the_default_limits_take_an_ordinary_bundle() {
    validate(&sample(), &Limits::DEFAULT).unwrap();
}

#[test]
fn the_default_file_limit_allows_large_marketplace_plugins() {
    let files = (0..201).map(|index| {
        (
            format!("skills/skill-{index}/SKILL.md"),
            "A useful skill.".to_owned(),
        )
    });
    let bundle = read_plugin("acme", &FileTree::new(files)).unwrap();

    validate(&bundle, &Limits::DEFAULT).unwrap();
}

#[test]
fn validate_refuses_each_limit() {
    let limits = Limits {
        file_bytes: 10,
        bundle_bytes: 1000,
        files: 10,
        entries: 10,
    };
    let big_file =
        read_plugin("acme", &tree(&[("skills/check/SKILL.md", "twelve bytes")])).unwrap();
    assert!(matches!(
        validate(&big_file, &limits),
        Err(FormatError::TooLarge { limit: 10, .. })
    ));

    let many: Vec<(String, String)> = (0..20)
        .map(|i| (format!("skills/s{i}/SKILL.md"), "x".repeat(9)))
        .collect();
    let many = read_plugin("acme", &FileTree::new(many)).unwrap();
    let big_bundle = Limits {
        files: 100,
        bundle_bytes: 100,
        ..limits
    };
    assert!(matches!(
        validate(&many, &big_bundle),
        Err(FormatError::TooLarge { limit: 100, .. })
    ));
    assert!(matches!(
        validate(&many, &limits),
        Err(FormatError::TooLarge { limit: 10, .. })
    ));

    let mut bad_name = sample();
    bad_name.skills[0].name = "Bad Name".into();
    match validate(&rehashed(bad_name), &Limits::DEFAULT) {
        Err(FormatError::BadName { name }) => assert_eq!(name, "Bad Name"),
        other => panic!("{other:?}"),
    }

    let mut climbing = sample();
    let text = climbing.skills[0].files.remove("more.md").unwrap();
    climbing.skills[0].files.insert("../more.md".into(), text);
    assert!(matches!(
        validate(&rehashed(climbing), &Limits::DEFAULT),
        Err(FormatError::BadName { .. })
    ));

    // `read_plugin` never yields a plain http server, so it is built by hand.
    let mut plain = sample();
    plain.servers.push(Server {
        name: "plain".into(),
        url: "http://plain.acme.test".into(),
        headers: Vec::new(),
        auth: ServerAuth::None,
        fields: Vec::new(),
    });
    match validate(&rehashed(plain), &Limits::DEFAULT) {
        Err(FormatError::NotHttps { server }) => assert_eq!(server, "plain"),
        other => panic!("{other:?}"),
    }

    let mut tampered = sample();
    tampered.skills[0]
        .files
        .insert("SKILL.md".into(), "Something else.".into());
    assert!(matches!(
        validate(&tampered, &Limits::DEFAULT),
        Err(FormatError::HashMismatch)
    ));
}

#[test]
fn serde_round_trip() {
    let bundle = sample();
    let json = serde_json::to_string(&bundle).unwrap();
    let back: Bundle = serde_json::from_str(&json).unwrap();
    assert_eq!(back, bundle);
    validate(&back, &Limits::DEFAULT).unwrap();
    // The wire is camelCase.
    assert!(json.contains("\"withoutCounterpart\""));
}

#[test]
fn check_marketplace_refuses_too_many_entries() {
    let plugins: Vec<String> = (0..3)
        .map(|i| format!(r#"{{"name":"p{i}","source":"./p{i}"}}"#))
        .collect();
    let text = format!(r#"{{"name":"acme","plugins":[{}]}}"#, plugins.join(","));
    let market = parse_marketplace(Some(&text), None).unwrap();
    let limits = |entries| Limits {
        entries,
        ..Limits::DEFAULT
    };
    check_marketplace(&market, &limits(3)).unwrap();
    assert!(matches!(
        check_marketplace(&market, &limits(2)),
        Err(FormatError::TooLarge { limit: 2, .. })
    ));
}
