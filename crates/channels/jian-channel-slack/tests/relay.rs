//! The relay's side of Slack against a scripted Slack on a local port: never the real one.

#![cfg(feature = "relay")]
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};

use axum::extract::State;
use axum::http::HeaderMap;
use axum::routing::post;
use axum::{Form, Json, Router};
use base64::Engine as _;
use jian_channel_slack::relay::{CLIENT_ID, CLIENT_SECRET, SlackRelay};
use jian_protocol::relay::token::TokenPair;
use jian_relay::{
    ExchangeRequest, Provider, ProviderApp, ProviderCtx, RelayError, Secret, StartRequest,
};
use serde_json::{Value, json};

const REDIRECT: &str = "https://relay.example/v1/callback/slack";

/// What the scripted Slack was sent.
#[derive(Default)]
struct Seen {
    forms: Mutex<Vec<HashMap<String, String>>>,
    auth: Mutex<Vec<String>>,
}

/// `oauth.v2.access`: code `good` installs, `no-user` answers without the person who approved,
/// refresh token `rt-good` rotates; Slack answers every refusal with HTTP 200 and `ok: false`.
async fn access(
    State(seen): State<Arc<Seen>>,
    headers: HeaderMap,
    Form(form): Form<HashMap<String, String>>,
) -> Json<Value> {
    seen.forms.lock().unwrap().push(form.clone());
    let auth = headers["authorization"].to_str().unwrap().to_owned();
    seen.auth.lock().unwrap().push(auth);
    let installed = json!({
        "ok": true,
        "access_token": "xoxe.xoxb-synthetic-bot",
        "refresh_token": "xoxe-1-synthetic-refresh",
        "expires_in": 43200,
        "token_type": "bot",
        "bot_user_id": "U0BOT",
        "app_id": "A0APP",
        "team": { "id": "T0TEAM", "name": "Example Workspace" },
        "authed_user": { "id": "U0PERSON" }
    });
    let answer = match (form.get("code"), form.get("refresh_token")) {
        (Some(code), _) if code == "good" => installed,
        (Some(code), _) if code == "no-user" => {
            let mut answer = installed;
            answer.as_object_mut().unwrap().remove("authed_user");
            answer
        }
        (Some(_), _) => json!({ "ok": false, "error": "invalid_code" }),
        (_, Some(token)) if token == "rt-good" => installed,
        (_, Some(token)) if token == "rt-weird" => {
            json!({ "ok": false, "error": "echoes rt-weird back" })
        }
        _ => json!({ "ok": false, "error": "invalid_refresh_token" }),
    };
    Json(answer)
}

async fn slack() -> (SlackRelay, Arc<Seen>) {
    let seen = Arc::new(Seen::default());
    let app = Router::new()
        .route("/oauth.v2.access", post(access))
        .with_state(seen.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await });
    (SlackRelay::new().with_api_base(base), seen)
}

fn app() -> ProviderApp {
    let mut config = json!({});
    config[CLIENT_ID] = json!("synthetic-client");
    ProviderApp {
        config,
        secrets: BTreeMap::from([(
            CLIENT_SECRET.to_owned(),
            Secret::new("synthetic-slack-secret"),
        )]),
    }
}

fn http() -> reqwest::Client {
    let _ = rustls::crypto::ring::default_provider().install_default();
    reqwest::Client::new()
}

async fn exchange(
    slack: &SlackRelay,
    query: &[(String, String)],
) -> Result<jian_relay::Exchange, RelayError> {
    let (http, app) = (http(), app());
    let ctx = ProviderCtx {
        http: &http,
        app: &app,
        public_origin: "https://relay.example",
    };
    slack
        .exchange(
            &ctx,
            ExchangeRequest {
                query,
                code_verifier: "unused-by-slack",
                redirect_uri: REDIRECT,
                params: None,
            },
        )
        .await
}

async fn refresh(slack: &SlackRelay, token: &str) -> Result<TokenPair, RelayError> {
    let (http, app) = (http(), app());
    let ctx = ProviderCtx {
        http: &http,
        app: &app,
        public_origin: "https://relay.example",
    };
    slack.refresh(&ctx, &Secret::new(token)).await
}

fn code(code: &str) -> Vec<(String, String)> {
    vec![("code".to_owned(), code.to_owned())]
}

#[test]
fn the_authorize_url_asks_for_the_bot_scopes_and_carries_the_state() {
    let (http, app) = (http(), app());
    let ctx = ProviderCtx {
        http: &http,
        app: &app,
        public_origin: "https://relay.example",
    };
    let url = SlackRelay::new()
        .authorize_url(
            &ctx,
            &StartRequest {
                state: "signed.state",
                code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
                redirect_uri: REDIRECT,
                params: None,
            },
        )
        .unwrap();

    assert!(url.starts_with("https://slack.com/oauth/v2/authorize?"));
    let url = url::Url::parse(&url).unwrap();
    let query: HashMap<_, _> = url.query_pairs().into_owned().collect();
    assert_eq!(query["client_id"], "synthetic-client");
    assert_eq!(query["redirect_uri"], REDIRECT);
    assert_eq!(query["state"], "signed.state");
    assert!(query["scope"].contains("chat:write"));
    assert!(!url.as_str().contains("synthetic-slack-secret"));
}

#[tokio::test]
async fn an_exchange_binds_the_workspace_the_install_was_approved_in() {
    let (slack, seen) = slack().await;

    let exchange = exchange(&slack, &code("good")).await.unwrap();

    assert_eq!(exchange.external.id, "T0TEAM");
    assert_eq!(
        exchange.external.label.as_deref(),
        Some("Example Workspace")
    );
    assert_eq!(exchange.external.data["botUserId"], "U0BOT");
    assert_eq!(exchange.external.data["appId"], "A0APP");
    let tokens = exchange.tokens.unwrap();
    assert_eq!(tokens.access_token, "xoxe.xoxb-synthetic-bot");
    assert_eq!(
        tokens.refresh_token.as_deref(),
        Some("xoxe-1-synthetic-refresh")
    );
    assert!(tokens.expires_at.is_some());
    let form = seen.forms.lock().unwrap()[0].clone();
    assert_eq!(form["code"], "good");
    assert_eq!(form["redirect_uri"], REDIRECT);
    // The secret goes only in the Basic credentials, never in the form.
    assert!(
        !form
            .values()
            .any(|value| value.contains("synthetic-slack-secret"))
    );
    let basic =
        base64::engine::general_purpose::STANDARD.encode("synthetic-client:synthetic-slack-secret");
    assert_eq!(seen.auth.lock().unwrap()[0], format!("Basic {basic}"));
}

#[tokio::test]
async fn a_refused_code_a_cancelled_install_or_no_approver_proves_nothing() {
    let (slack, _) = slack().await;

    assert!(matches!(
        exchange(&slack, &code("spent")).await,
        Err(RelayError::AccessNotProven)
    ));
    let cancelled = vec![("error".to_owned(), "access_denied".to_owned())];
    assert!(matches!(
        exchange(&slack, &cancelled).await,
        Err(RelayError::AccessNotProven)
    ));
    assert!(matches!(
        exchange(&slack, &code("no-user")).await,
        Err(RelayError::AccessNotProven)
    ));
}

#[tokio::test]
async fn refresh_with_an_invalid_token_answers_refresh_invalid() {
    let (slack, seen) = slack().await;

    assert!(matches!(
        refresh(&slack, "rt-spent").await,
        Err(RelayError::RefreshInvalid)
    ));
    // An error Slack does not name as the token's is not repeated back: it could echo input.
    match refresh(&slack, "rt-weird").await {
        Err(RelayError::Provider { reason, .. }) => assert!(!reason.contains("rt-weird")),
        other => panic!("expected a provider failure, got {:?}", other.err()),
    }
    let pair = refresh(&slack, "rt-good").await.unwrap();
    assert_eq!(pair.access_token, "xoxe.xoxb-synthetic-bot");
    assert_eq!(
        pair.refresh_token.as_deref(),
        Some("xoxe-1-synthetic-refresh")
    );
    let form = seen.forms.lock().unwrap()[2].clone();
    assert_eq!(form["grant_type"], "refresh_token");
    assert_eq!(form["refresh_token"], "rt-good");
}
