//! What a person may change on an installation account: the agent that reviews, and nothing else.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
#![allow(
    clippy::assert_is_empty,
    reason = "a bare is_empty() assert reads better"
)]

use jian_plugin_api::{AgentId, Plugin};
use jian_plugin_github::GithubPlugin;
use serde_json::json;

#[test]
fn the_review_agent_is_set_and_cleared_and_the_rest_of_the_settings_stay() {
    let current = json!({ "login": "acme", "installationId": 7 });
    let set = GithubPlugin
        .account_settings(&current, &json!({ "reviewAgent": "agt_1" }))
        .unwrap();
    assert_eq!(
        set.config,
        json!({ "login": "acme", "installationId": 7, "reviewAgent": "agt_1" })
    );
    assert_eq!(set.agents, [AgentId::new("agt_1")]);

    for off in [json!(null), json!(""), json!(5)] {
        let cleared = GithubPlugin
            .account_settings(&set.config, &json!({ "reviewAgent": off }))
            .unwrap();
        assert_eq!(cleared.config, current);
        assert!(cleared.agents.is_empty());
    }
}

#[test]
fn any_other_setting_is_refused() {
    for patch in [
        json!({ "login": "evil" }),
        json!({ "reviewAgent": "agt_1", "login": "evil" }),
        json!({}),
        json!("reviewAgent"),
    ] {
        let refused = GithubPlugin.account_settings(&json!({}), &patch);
        assert!(refused.is_err(), "{patch}");
    }
}

#[test]
fn accounts_are_named_uniquely() {
    assert!(GithubPlugin.unique_account_names());
}
