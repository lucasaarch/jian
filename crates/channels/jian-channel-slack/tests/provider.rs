//! Slack's install and shared Events API URL, as the gateway drives them through the generic
//! channel hooks.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::fmt::Write as _;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::routing::post;
use axum::{Json, Router};
use futures_util::future::BoxFuture;
use jian_channel_api::{
    ChannelError, ChannelProvider, ConnectFinish, ConnectStart, WebhookOutcome, WebhookRequest,
};
use jian_channel_slack::{SlackConfig, SlackProvider};
use serde_json::{Value, json};

const SIGNING_SECRET: &str = "synthetic-slack-signing-secret";

fn events_only() -> SlackProvider {
    SlackProvider::new(Some(SlackConfig::new(
        None,
        None,
        SIGNING_SECRET.into(),
        None,
        None,
    )))
}

fn signature(secret: &str, timestamp: &str, body: &[u8]) -> String {
    let mut signed = format!("v0:{timestamp}:").into_bytes();
    signed.extend_from_slice(body);
    let key = ring::hmac::Key::new(ring::hmac::HMAC_SHA256, secret.as_bytes());
    let digest = ring::hmac::sign(&key, &signed);
    let hex = digest.as_ref().iter().fold(String::new(), |mut hex, byte| {
        let _ = write!(hex, "{byte:02x}");
        hex
    });
    format!("v0={hex}")
}

fn signed(body: &Value, signature_override: Option<&str>) -> WebhookRequest {
    let body = body.to_string().into_bytes();
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
        .to_string();
    let signature = signature_override.map_or_else(
        || signature(SIGNING_SECRET, &timestamp, &body),
        str::to_owned,
    );
    WebhookRequest {
        headers: vec![
            ("x-slack-request-timestamp".to_owned(), timestamp),
            ("x-slack-signature".to_owned(), signature),
        ],
        body,
    }
}

fn event(team: &str, id: &str) -> Value {
    json!({
        "type": "event_callback",
        "team_id": team,
        "event_id": id,
        "event": {"type": "message", "channel": "C12345", "user": "U12345", "text": "hello", "ts": "1700000000.1"}
    })
}

fn receive(
    provider: &SlackProvider,
    request: &WebhookRequest,
) -> Result<WebhookOutcome, ChannelError> {
    provider.webhook().unwrap().receive(request)
}

#[test]
fn events_verify_raw_body_before_challenge_or_acknowledgement() {
    let provider = events_only();
    let challenge = json!({"type": "url_verification", "challenge": "synthetic-challenge"});
    let WebhookOutcome::Respond(answer) = receive(&provider, &signed(&challenge, None)).unwrap()
    else {
        panic!("a signed challenge is answered");
    };
    let answer: Value = serde_json::from_str(&answer).unwrap();
    assert_eq!(answer["challenge"], "synthetic-challenge");

    let body = event("T12345", "Ev-synthetic-1");
    assert!(matches!(
        receive(&provider, &signed(&body, Some("v0=00"))),
        Err(ChannelError::Unauthorized)
    ));
    // The same bytes with another signature header absent are not trusted either.
    let mut bare = signed(&body, None);
    bare.headers.clear();
    assert!(matches!(
        receive(&provider, &bare),
        Err(ChannelError::Unauthorized)
    ));
    // A signed body that is changed afterwards no longer verifies.
    let mut altered = signed(&body, None);
    altered.body.push(b' ');
    assert!(matches!(
        receive(&provider, &altered),
        Err(ChannelError::Unauthorized)
    ));
    assert!(matches!(
        receive(&provider, &signed(&body, None)),
        Ok(WebhookOutcome::Deliver(_))
    ));
}

#[test]
fn a_verified_event_is_for_its_workspace_and_keyed_by_its_id() {
    let provider = events_only();
    let WebhookOutcome::Deliver(delivery) =
        receive(&provider, &signed(&event("T12345", "Ev-isolation"), None)).unwrap()
    else {
        panic!("an event is delivered");
    };
    assert_eq!(delivery.address, "T12345");
    assert_eq!(delivery.dedup, "Ev-isolation");
    let queued: Value = serde_json::from_slice(&delivery.body).unwrap();
    assert_eq!(queued["team_id"], "T12345");
    assert_eq!(queued["event"]["text"], "hello");
}

#[test]
fn events_that_cannot_be_queued_are_refused() {
    let provider = events_only();
    let mut huge = event("T12345", "Ev-big");
    huge["event"]["text"] = json!("x".repeat(70 * 1024));
    assert!(matches!(
        receive(&provider, &signed(&huge, None)),
        Err(ChannelError::TooLarge)
    ));
    assert!(matches!(
        receive(&provider, &signed(&event("not a team", "Ev-1"), None)),
        Err(ChannelError::Unauthorized)
    ));
    assert!(matches!(
        receive(&provider, &signed(&event("T12345", "bad id!"), None)),
        Err(ChannelError::InvalidTarget(_))
    ));
    let other = json!({"type": "app_rate_limited"});
    assert!(matches!(
        receive(&provider, &signed(&other, None)),
        Ok(WebhookOutcome::Ignore)
    ));
}

#[test]
fn a_gateway_without_the_app_answers_not_configured() {
    let provider = SlackProvider::new(None);
    assert!(matches!(
        receive(&provider, &signed(&event("T12345", "Ev-1"), None)),
        Err(ChannelError::NotConfigured)
    ));
    assert!(provider.open(std::sync::Arc::new(NoStore)).is_none());
}

struct NoStore;

impl jian_channel_api::SessionStore for NoStore {
    fn get(&self, _: &str) -> BoxFuture<'_, Result<Option<Vec<u8>>, ChannelError>> {
        Box::pin(async { Ok(None) })
    }
    fn put(&self, _: &str, _: &[u8]) -> BoxFuture<'_, Result<(), ChannelError>> {
        Box::pin(async { Ok(()) })
    }
    fn delete(&self, _: &str) -> BoxFuture<'_, Result<(), ChannelError>> {
        Box::pin(async { Ok(()) })
    }
    fn keys(&self, _: &str) -> BoxFuture<'_, Result<Vec<String>, ChannelError>> {
        Box::pin(async { Ok(Vec::new()) })
    }
}

#[test]
fn slack_declares_what_the_gateway_needs_to_route_it() {
    let provider = events_only();
    let spec = provider.spec();
    assert_eq!(spec.kind.as_str(), "slack");
    assert!(spec.multi_account);
    assert!(spec.credential.is_none());
    assert_eq!(
        spec.ingress.webhook_headers,
        ["x-slack-request-timestamp", "x-slack-signature"]
    );
}

#[tokio::test]
async fn the_install_keeps_state_and_exchanges_the_code_for_a_workspace() {
    let api = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let api_addr = api.local_addr().unwrap();
    let mock = tokio::spawn(async move {
        let router = Router::new().route(
            "/oauth.v2.access",
            post(|| async {
                Json(json!({
                    "ok": true,
                    "access_token": "xoxb-synthetic-installation",
                    "bot_user_id": "U12345",
                    "team": {"id": "T12345"}
                }))
            }),
        );
        axum::serve(api, router).await.unwrap();
    });
    let provider = SlackProvider::new(Some(
        SlackConfig::new(
            Some("synthetic-client".into()),
            Some("synthetic-client-secret".into()),
            SIGNING_SECRET.into(),
            None,
            Some("https://jian.example/callback".into()),
        )
        .with_api_base(format!("http://{api_addr}")),
    ));
    let connect = provider.connect().unwrap();

    let started = connect
        .start(ConnectStart {
            state: "tenant:account:nonce".to_owned(),
        })
        .await
        .unwrap();
    let url = url::Url::parse(&started.open_url).unwrap();
    let query: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
    assert_eq!(query["state"], "tenant:account:nonce");
    assert_eq!(query["client_id"], "synthetic-client");
    assert!(!started.open_url.contains("synthetic-client-secret"));

    let install = connect
        .finish(ConnectFinish {
            code: Some("synthetic-oauth-code".to_owned()),
        })
        .await
        .unwrap();
    assert_eq!(install.address, "T12345");
    let token = install
        .session
        .iter()
        .find(|(key, _)| key == "token")
        .unwrap();
    assert_eq!(token.1.as_slice(), b"xoxb-synthetic-installation");
    assert!(install.session.iter().any(|(key, _)| key == "bot_user_id"));
    assert!(matches!(
        connect.finish(ConnectFinish { code: None }).await,
        Err(ChannelError::InvalidTarget(_))
    ));
    mock.abort();
}

#[tokio::test]
async fn a_gateway_without_the_app_cannot_start_an_install() {
    let provider = SlackProvider::new(None);
    let result = provider
        .connect()
        .unwrap()
        .start(ConnectStart {
            state: "s".to_owned(),
        })
        .await;
    assert!(matches!(result, Err(ChannelError::NotConfigured)));
}
