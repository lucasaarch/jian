//! The JSON the Cloud returns and the gateway reads, and the repositories an owner may add.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use jian_plugin_formats::{
    CloudError, CloudErrorCode, FileTree, FormatError, MarketplaceSnapshot, PluginSnapshot,
    parse_marketplace, parse_repo, read_plugin,
};
use serde_json::{Value, json};

const COMMIT: &str = "0123456789abcdef0123456789abcdef01234567";

fn round_trip<T>(value: &T) -> Value
where
    T: serde::Serialize + serde::de::DeserializeOwned + PartialEq + std::fmt::Debug,
{
    let json = serde_json::to_value(value).unwrap();
    let back: T = serde_json::from_value(json.clone()).unwrap();
    assert_eq!(&back, value);
    json
}

#[test]
fn marketplace_snapshot_round_trips_in_camel_case() {
    let snapshot = MarketplaceSnapshot {
        repo: "acme/plugins".into(),
        reference: Some("v2".into()),
        commit: COMMIT.into(),
        marketplace: parse_marketplace(
            Some(r#"{"name":"acme","plugins":[{"name":"lint","source":"./lint"}]}"#),
            None,
        )
        .unwrap(),
    };
    let json = round_trip(&snapshot);
    assert_eq!(json["reference"], "v2");
    assert_eq!(
        json["marketplace"]["entries"][0]["source"]["kind"],
        "relative"
    );
}

#[test]
fn plugin_snapshot_round_trips_in_camel_case() {
    let tree = FileTree::new([("skills/check/SKILL.md".to_owned(), "Check.".to_owned())]);
    let snapshot = PluginSnapshot {
        marketplace_repo: "acme/plugins".into(),
        marketplace_commit: COMMIT.into(),
        entry: "lint".into(),
        source_repo: "acme/lint".into(),
        source_commit: COMMIT.into(),
        bundle: read_plugin("lint", &tree).unwrap(),
    };
    let json = round_trip(&snapshot);
    for key in [
        "marketplaceRepo",
        "marketplaceCommit",
        "entry",
        "sourceRepo",
        "sourceCommit",
        "bundle",
    ] {
        assert!(json.get(key).is_some(), "{key} in {json}");
    }
}

#[test]
fn cloud_error_codes_are_snake_case() {
    for (code, text) in [
        (CloudErrorCode::Unauthorized, "unauthorized"),
        (CloudErrorCode::RateLimited, "rate_limited"),
        (CloudErrorCode::NotFound, "not_found"),
        (CloudErrorCode::Invalid, "invalid"),
        (CloudErrorCode::Upstream, "upstream"),
    ] {
        let error = CloudError {
            code,
            message: "Something went wrong.".into(),
        };
        assert_eq!(
            round_trip(&error),
            json!({ "code": text, "message": "Something went wrong." })
        );
    }
}

fn repo(input: &str) -> (String, Option<String>) {
    parse_repo(input).unwrap_or_else(|error| panic!("{input}: {error}"))
}

#[test]
fn parse_repo_takes_each_form() {
    let plain = ("acme/plugins".to_owned(), None);
    let at = |reference: &str| ("acme/plugins".to_owned(), Some(reference.to_owned()));
    assert_eq!(repo("acme/plugins"), plain);
    assert_eq!(repo("  acme/plugins \n"), plain);
    assert_eq!(repo("acme/plugins@v2"), at("v2"));
    assert_eq!(repo("acme/plugins@release/2.0"), at("release/2.0"));
    assert_eq!(repo("https://github.com/acme/plugins"), plain);
    assert_eq!(repo("https://github.com/acme/plugins.git"), plain);
    assert_eq!(repo("https://github.com/acme/plugins/"), plain);
    assert_eq!(
        repo("https://github.com/acme/plugins/tree/main"),
        at("main")
    );
    assert_eq!(
        repo("https://github.com/acme/plugins/tree/release/2.0"),
        at("release/2.0")
    );
    assert_eq!(
        repo("Acme-Co/my.plugins_1"),
        ("Acme-Co/my.plugins_1".into(), None)
    );
}

#[test]
fn parse_repo_refuses_anything_else() {
    for input in [
        "",
        "acme",
        "acme/plugins/extra",
        "gitlab.com/acme/plugins",
        "github.com/acme/plugins",
        "https://gitlab.com/acme/plugins",
        "http://github.com/acme/plugins",
        "https://github.com/acme",
        "https://github.com/acme/plugins/blob/main/README.md",
        "https://github.com/acme/plugins?tab=readme",
        "acme/plugins@",
        "acme/plugins@a..b",
        "acme/plugins@-x",
        "acme/plug ins",
        "acme/..",
        "acme_co/plugins",
        "git@github.com:acme/plugins.git",
    ] {
        match parse_repo(input) {
            Err(FormatError::BadRepo { input: given }) => assert_eq!(given, input, "{input}"),
            other => panic!("{input} was taken: {other:?}"),
        }
    }
}
