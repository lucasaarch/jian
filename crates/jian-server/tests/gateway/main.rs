//! The gateway end to end: the real `jian_remote` worker against the real server on a real
//! Postgres, and raw sockets for what a well-behaved worker never does.

// clippy.toml excuses `#[test]` bodies, not the helpers they call.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod accounts;
// Features that expose public links are exercised in builds that include their specific capability.
#[cfg(feature = "public-artifacts")]
mod artifact_export;
#[cfg(feature = "public-artifacts")]
mod artifact_sharing;
mod artifacts;
mod channel_answer;
mod channel_hub;
#[cfg(feature = "channel-webhooks")]
mod channel_push;
mod channels;
mod codex;
mod connectors;
mod editions;
mod github;
mod github_items;
#[cfg(all(feature = "github-app", not(feature = "multi-tenant")))]
mod github_items_events;
#[cfg(all(feature = "github-app", not(feature = "multi-tenant")))]
mod github_webhook;
#[cfg(feature = "email-invitations")]
mod invites;
mod isolation;
mod linear;
#[cfg(all(feature = "linear-webhooks", not(feature = "multi-tenant")))]
mod linear_webhook;
#[cfg(feature = "machines")]
mod machine_files;
#[cfg(feature = "machines")]
mod machine_isolation;
#[cfg(feature = "machines")]
mod machine_sockets;
#[cfg(feature = "machines")]
mod machines;
#[cfg(any(feature = "mcp-http", feature = "mcp-stdio"))]
mod mcp_servers;
mod memories;
mod people;
mod projects;
mod providers;
mod runs;
mod schedules;
mod send;
#[cfg(all(
    feature = "github-login",
    feature = "email-login",
    feature = "email-invitations"
))]
mod sign_in;
mod skills;
#[cfg(feature = "channels")]
mod slack;
mod slots;
mod support;
mod threads;
mod usage;
mod wake;

use std::time::Duration;

use jian_protocol::client::{ClientRequest, ErrorCode, Topic};
use jian_server::{Limit, Settings};
use support::{Client, Gateway, http_get};

/// A tenant name no other test has taken: tenant roles belong to the server all the tests'
/// databases share, so `alpha` in two tests at once would collide.
fn named(base: &str) -> String {
    format!("{base}{}", jian_testkit::unique())
}

#[tokio::test]
async fn a_desktop_origin_reads_answers_but_still_needs_a_token() {
    let gateway = Gateway::start(Settings::default()).await;
    let client = reqwest::Client::new();
    let origin = "tauri://localhost";

    let health = client
        .get(format!("http://{}/health", gateway.addr))
        .header(reqwest::header::ORIGIN, origin)
        .send()
        .await
        .unwrap();
    assert_eq!(health.status(), reqwest::StatusCode::OK);
    assert_eq!(
        health
            .headers()
            .get(reqwest::header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .and_then(|value| value.to_str().ok()),
        Some(origin)
    );

    let api = client
        .get(format!("http://{}/v1/me", gateway.addr))
        .header(reqwest::header::ORIGIN, origin)
        .send()
        .await
        .unwrap();
    assert_eq!(api.status(), reqwest::StatusCode::UNAUTHORIZED);
    // Readable, so the desktop sees the refusal and not a network failure.
    assert_eq!(
        api.headers()
            .get(reqwest::header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .and_then(|value| value.to_str().ok()),
        Some(origin)
    );
    gateway.stop().await;
}

#[tokio::test]
async fn too_many_messages_or_attempts_wait_for_the_clock() {
    let settings = Settings {
        messages: Limit {
            burst: 3,
            per_second: 1.0,
        },
        ..Settings::default()
    };
    let gateway = Gateway::start(settings).await;
    let (owner, _) = gateway.tenant(&named("alpha")).await;
    let mut client = Client::open(gateway.addr, &owner).await;
    let ask = || ClientRequest::Unsubscribe {
        topic: Topic::Threads,
    };
    for _ in 0..3 {
        client.call(ask()).await.unwrap();
    }
    let limited = client.call(ask()).await.unwrap_err();
    assert_eq!(limited.code, ErrorCode::RateLimited);
    let wait = limited.retry_after_ms.unwrap();
    assert!((900..=1001).contains(&wait), "{wait}");
    // Nothing was done for the refused message, and the bucket refills with the clock alone.
    gateway.clock.advance(Duration::from_secs(1));
    client.call(ask()).await.unwrap();

    // Guessing tokens from one address is slowed down, and the 429 does not say which was right.
    let mut statuses = Vec::new();
    for _ in 0..70 {
        statuses.push(http_get(gateway.addr, "/v1/me", Some("jo_guess")).await.0);
    }
    assert_eq!(statuses[0], 401);
    assert_eq!(statuses[69], 429);
    gateway.clock.advance(Duration::from_secs(60));
    assert_eq!(http_get(gateway.addr, "/v1/me", Some(&owner)).await.0, 200);
    gateway.stop().await;
}
