//! Plugin-owned pages against a fake GitHub.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod support;

use jian_plugin_api::Plugin;
use jian_plugin_github::GithubPlugin;
use serde_json::json;
use support::{TestHost, account, context, serve};

#[tokio::test]
async fn a_team_review_inbox_uses_one_graphql_request_instead_of_fetching_each_pull() {
    let (fake, base) = serve().await;
    fake.route(
        "POST /graphql",
        200,
        json!({
            "data": { "search": { "nodes": [{
                "number": 7,
                "title": "Make it quicker",
                "url": "https://github.com/acme/widgets/pull/7",
                "updatedAt": "2026-12-09T13:00:00Z",
                "isDraft": false,
                "repository": { "nameWithOwner": "acme/widgets" },
                "author": { "login": "lucas", "avatarUrl": "https://avatars.githubusercontent.com/u/1" },
                "reviewRequests": {
                    "nodes": [{ "requestedReviewer": { "__typename": "Team" } }],
                    "pageInfo": { "hasNextPage": false }
                }
            }] }}
        }),
    );
    let host = TestHost::new();
    let mut account = account("acme", "acme", &base);
    account.config["accountType"] = json!("Organization");
    let ctx = context(&host, &account);

    let answer = GithubPlugin
        .page_data(&ctx, "pull-requests", &json!({ "sections": "team-review" }))
        .await
        .unwrap();

    assert_eq!(answer["sections"]["team-review"][0]["number"], 7);
    assert_eq!(answer["sections"]["team-review"][0]["author"], "lucas");
    assert_eq!(fake.requests("POST", "/graphql").len(), 1);
    assert!(
        fake.requests("GET", "/repos/acme/widgets/pulls/7")
            .is_empty()
    );
}
