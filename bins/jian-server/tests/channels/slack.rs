//! Slack through the real server: the workspace install, the signed Events API ingress and its
//! fan-out, and an agent holding several workspaces. The channel's own behaviour is tested in
//! `jian-channel-slack`; here the gateway and the channel meet.

use std::fmt::Write as _;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::routing::post;
use axum::{Json, Router};
use jian_channel_slack::SlackConfig;
use jian_server::{CHANNEL_WEBHOOK_KIND, PublicUrl, Settings};
use jian_server_bin::channels::registry;
use jian_store::ChannelAccountId;
use reqwest::Method;
use serde_json::{Value, json};

use super::support::Gateway;

const SIGNING_SECRET: &str = "synthetic-slack-signing-secret";

fn events_only() -> SlackConfig {
    SlackConfig::new(None, None, SIGNING_SECRET.into(), None, None)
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

async fn post_signed(
    gateway: &Gateway,
    body: &str,
    signature_override: Option<&str>,
) -> reqwest::Response {
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
        .to_string();
    let signature = signature_override.map_or_else(
        || signature(SIGNING_SECRET, &timestamp, body.as_bytes()),
        str::to_owned,
    );
    reqwest::Client::new()
        .post(gateway.url("/v1/public/channel-events/slack"))
        .header("x-slack-request-timestamp", timestamp)
        .header("x-slack-signature", signature)
        .header("content-type", "application/json")
        .body(body.to_owned())
        .send()
        .await
        .unwrap()
}

fn event(team: &str, id: &str) -> String {
    json!({
        "type": "event_callback",
        "team_id": team,
        "event_id": id,
        "event": {"type": "message", "channel": "C12345", "user": "U12345", "text": "hello", "ts": "1700000000.1"}
    })
    .to_string()
}

async fn workspace_account(
    gateway: &Gateway,
    token: &str,
    name: &str,
    team: &str,
) -> ChannelAccountId {
    let side = if token == gateway.tenants.a.session {
        &gateway.tenants.a
    } else {
        &gateway.tenants.b
    };
    let agent = gateway.agent(token, name).await;
    let (status, made) = gateway
        .account(token, &agent, json!({"provider": "slack"}))
        .await;
    assert_eq!(status, 201, "{made}");
    let account = ChannelAccountId::new(made["id"].as_str().unwrap());
    assert!(
        gateway
            .db
            .bind_channel_address(&side.ctx, &account, team)
            .await
            .unwrap()
    );
    account
}

#[tokio::test]
async fn events_verify_raw_body_before_challenge_or_acknowledgement() {
    let gateway = Gateway::start(registry(Some(events_only())), Settings::default()).await;
    let challenge = json!({"type": "url_verification", "challenge": "synthetic-challenge"});
    let response = post_signed(&gateway, &challenge.to_string(), None).await;
    assert_eq!(response.status(), reqwest::StatusCode::OK);
    assert_eq!(
        response.json::<Value>().await.unwrap()["challenge"],
        "synthetic-challenge"
    );

    let body = event("T12345", "Ev-synthetic-1");
    let response = post_signed(&gateway, &body, Some("v0=00")).await;
    assert_eq!(response.status(), reqwest::StatusCode::UNAUTHORIZED);

    let response = post_signed(&gateway, &body, None).await;
    assert_eq!(response.status(), reqwest::StatusCode::ACCEPTED);
    gateway.stop().await;
}

#[tokio::test]
async fn a_gateway_without_the_slack_app_answers_not_configured() {
    let gateway = Gateway::start(registry(None), Settings::default()).await;
    let body = event("T12345", "Ev-1");
    let response = post_signed(&gateway, &body, None).await;
    assert_eq!(response.status(), reqwest::StatusCode::SERVICE_UNAVAILABLE);

    let token = gateway.tenants.a.session.clone();
    let account = workspace_account(&gateway, &token, "slack plain", "T12345").await;
    let (status, answer) = gateway
        .call(
            Method::POST,
            &format!("/v1/channels/{account}/connect"),
            &token,
            None,
        )
        .await;
    assert_eq!(status, 503, "{answer}");
    assert_eq!(answer["error"], "not_configured");
    gateway.stop().await;
}

#[tokio::test]
async fn slack_events_are_queued_only_for_the_matching_workspace_and_fan_out_per_account() {
    let gateway = Gateway::start(registry(Some(events_only())), Settings::default()).await;
    let (a, b) = (
        gateway.tenants.a.session.clone(),
        gateway.tenants.b.session.clone(),
    );
    let first = workspace_account(&gateway, &a, "Slack A", "T12345").await;
    // A workspace can hold several Jian accounts: its events reach each of them.
    let second = workspace_account(&gateway, &a, "Slack A2", "T12345").await;
    let _other_workspace = workspace_account(&gateway, &a, "Slack A3", "T11111").await;
    let _other_tenant = workspace_account(&gateway, &b, "Slack B", "T67890").await;

    let body = event("T12345", "Ev-isolation");
    assert_eq!(
        post_signed(&gateway, &body, None).await.status(),
        reqwest::StatusCode::ACCEPTED
    );
    // A redelivery queues nothing more.
    assert_eq!(
        post_signed(&gateway, &body, None).await.status(),
        reqwest::StatusCode::ACCEPTED
    );

    let jobs = gateway.claim(CHANNEL_WEBHOOK_KIND).await;
    assert_eq!(jobs.len(), 2, "{jobs:?}");
    assert!(jobs.iter().all(|job| job.tenant == gateway.tenants.a.id));
    let mut queued: Vec<&str> = jobs
        .iter()
        .map(|job| job.payload["accountId"].as_str().unwrap())
        .collect();
    queued.sort_unstable();
    let mut expected = [first.as_str(), second.as_str()];
    expected.sort_unstable();
    assert_eq!(queued, expected);
    gateway.stop().await;
}

#[tokio::test]
async fn an_agent_holds_one_account_per_workspace_not_one_per_provider() {
    let gateway = Gateway::start(registry(Some(events_only())), Settings::default()).await;
    let token = gateway.tenants.a.session.clone();
    let ctx = gateway.tenants.a.ctx.clone();
    let agent = gateway.agent(&token, "pear").await;
    let make = || gateway.account(&token, &agent, json!({"provider": "slack"}));
    let (first, second, spare) = (make().await, make().await, make().await);
    for made in [&first, &second, &spare] {
        assert_eq!(made.0, 201, "{}", made.1);
    }
    let id = |made: &(u16, Value)| ChannelAccountId::new(made.1["id"].as_str().unwrap());
    let (first, second, spare) = (id(&first), id(&second), id(&spare));
    assert!(
        gateway
            .db
            .bind_channel_address(&ctx, &first, "T-SYNTHETIC-ONE")
            .await
            .unwrap()
    );
    assert!(
        gateway
            .db
            .bind_channel_address(&ctx, &second, "T-SYNTHETIC-TWO")
            .await
            .unwrap()
    );
    // The same workspace twice on one agent is refused.
    assert!(matches!(
        gateway
            .db
            .bind_channel_address(&ctx, &spare, "T-SYNTHETIC-ONE")
            .await,
        Err(jian_store::StoreError::Conflict(_))
    ));
    gateway
        .db
        .put_channel_session(&ctx, &first, "token", b"xoxb.synthetic.one")
        .await
        .unwrap();
    assert_eq!(
        gateway
            .db
            .channel_session(&ctx, &first, "token")
            .await
            .unwrap()
            .as_deref(),
        Some(b"xoxb.synthetic.one".as_slice())
    );
    assert!(
        gateway
            .db
            .channel_session(&gateway.tenants.b.ctx, &first, "token")
            .await
            .unwrap()
            .is_none()
    );
    assert_eq!(
        gateway
            .db
            .channel_accounts_by_address(&ctx, "slack", "T-SYNTHETIC-ONE")
            .await
            .unwrap()
            .len(),
        1
    );
    gateway.stop().await;
}

async fn exchange() -> Json<Value> {
    Json(json!({
        "ok": true,
        "access_token": "xoxb-synthetic-installation",
        "bot_user_id": "U12345",
        "team": {"id": "T12345"}
    }))
}

async fn auth_test() -> Json<Value> {
    Json(json!({"ok": true, "user_id": "U12345", "team_id": "T12345"}))
}

#[tokio::test]
async fn oauth_installs_a_workspace_and_keeps_its_token_in_its_tenant_session() {
    let api = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let api_addr = api.local_addr().unwrap();
    let mock = tokio::spawn(async move {
        axum::serve(
            api,
            Router::new()
                .route("/oauth.v2.access", post(exchange))
                .route("/auth.test", post(auth_test)),
        )
        .await
        .unwrap();
    });
    let public = PublicUrl::parse("https://jian.example").unwrap();
    let config = SlackConfig::new(
        Some("synthetic-client".into()),
        Some("synthetic-client-secret".into()),
        SIGNING_SECRET.into(),
        None,
        public.channel_callback("slack"),
    )
    .with_api_base(format!("http://{api_addr}"));
    let settings = Settings {
        public_url: Some(public),
        ..Settings::default()
    };
    let gateway = Gateway::start(registry(Some(config)), settings).await;
    let admin = gateway.tenants.a.session.clone();
    let agent = gateway.agent(&admin, "slack oauth").await;
    let (status, made) = gateway
        .account(&admin, &agent, json!({"provider": "slack"}))
        .await;
    assert_eq!(status, 201, "{made}");
    let account_id = made["id"].as_str().unwrap().to_owned();

    let (status, install) = gateway
        .call(
            Method::POST,
            &format!("/v1/channels/{account_id}/connect"),
            &admin,
            None,
        )
        .await;
    assert_eq!(status, 200, "{install}");
    let authorization = url::Url::parse(install["openUrl"].as_str().unwrap()).unwrap();
    assert_eq!(authorization.host_str(), Some("slack.com"));
    let query: std::collections::HashMap<_, _> = authorization.query_pairs().into_owned().collect();
    assert_eq!(
        query["redirect_uri"],
        "https://jian.example/v1/public/channel-callback/slack"
    );
    let mut callback = url::Url::parse(&gateway.url("/v1/public/channel-callback/slack")).unwrap();
    callback
        .query_pairs_mut()
        .append_pair("code", "synthetic-oauth-code")
        .append_pair("state", &query["state"]);
    let response = reqwest::Client::new().get(callback).send().await.unwrap();
    assert_eq!(response.status(), reqwest::StatusCode::OK);
    let answer = response.json::<Value>().await.unwrap();
    assert_eq!(answer["address"], "T12345");

    let account = ChannelAccountId::new(&account_id);
    assert_eq!(
        gateway
            .db
            .channel_session(&gateway.tenants.a.ctx, &account, "token")
            .await
            .unwrap()
            .as_deref(),
        Some(b"xoxb-synthetic-installation".as_slice())
    );
    assert!(
        gateway
            .db
            .channel_session(&gateway.tenants.b.ctx, &account, "token")
            .await
            .unwrap()
            .is_none()
    );
    assert_eq!(
        gateway
            .db
            .channel_account(&gateway.tenants.a.ctx, &account)
            .await
            .unwrap()
            .unwrap()
            .provider_address
            .as_deref(),
        Some("T12345")
    );
    mock.abort();
    gateway.stop().await;
}
